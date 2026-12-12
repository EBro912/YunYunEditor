// Centralized (Tick, Lane) occupancy — the single source of the "no stacked notes" rule that
// every mutation path (placement, drag-move, nudges, paste, resnap) checks against. "Occupied"
// means the exact same start Tick and Lane; hold/rush duration spans are deliberately ignored
// (a tap inside a hold's span in the same lane is a legitimate charting pattern). Rush notes
// occupy two adjacent lanes (Lane, Lane+1), so their collision footprint is wider than their
// stored Lane. ShiftNotes are ignored throughout — not editable in v1.

import type { LevelJson } from './level';
import { LANE_RANGE, type NoteKind } from './notes';

export function cellKey(tick: number, lane: number): string {
  return `${tick}/${lane}`;
}

export function noteCells(tick: number, lane: number, kind: NoteKind): string[] {
  return kind === 'rush' ? [cellKey(tick, lane), cellKey(tick, lane + 1)] : [cellKey(tick, lane)];
}

// All cells occupied by the level's Single/Hold/Rush notes, excluding notes whose id is in
// excludeIds — a move must not collide with the notes being moved. Notes without an id are
// always included. Levels are small (thousands of notes at most), so callers rebuild this
// per operation rather than caching.
export function occupiedCells(lvl: LevelJson, excludeIds?: ReadonlySet<string>): Set<string> {
  const occupied = new Set<string>();
  const excluded = (id: string | undefined) => !!id && !!excludeIds && excludeIds.has(id);
  for (const n of lvl.SingleNotes) if (!excluded(n.id)) occupied.add(cellKey(n.Tick, n.Lane));
  for (const n of lvl.HoldNotes) if (!excluded(n.id)) occupied.add(cellKey(n.Tick, n.Lane));
  for (const n of lvl.RushNotes) {
    if (excluded(n.id)) continue;
    occupied.add(cellKey(n.Tick, n.Lane));
    occupied.add(cellKey(n.Tick, n.Lane + 1));
  }
  return occupied;
}

export interface Candidate {
  Tick: number;
  Lane: number;
  kind: NoteKind;
}

// True if any candidate's footprint hits `occupied`. Inserts each candidate's cells as it
// walks, so collisions between candidates themselves (two entries landing on the same cell)
// are caught too. MUTATES `occupied` — pass a freshly built set.
export function anyCollision(candidates: readonly Candidate[], occupied: Set<string>): boolean {
  for (const c of candidates) {
    for (const k of noteCells(c.Tick, c.Lane, c.kind)) {
      if (occupied.has(k)) return true;
      occupied.add(k);
    }
  }
  return false;
}

// The single Tick/Lane shift shared by drag-move, keyboard nudges, and the NoteProperties
// buttons. The selection moves as a rigid group: the delta is clamped ONCE, by whichever selected
// note would leave the chart first, and then applied to every note unchanged. Clamping each note
// on its own let the ones that hit tick 0 or a lane edge stop while the rest kept moving, which
// permanently collapsed the group's spacing. The lane ceiling is per-kind: rush notes occupy
// Lane and Lane+1, so their left lane must stay within [min, max-1] — LANE_RANGE.max would push
// the right half off the visible playfield, where the renderer silently skips it.
// With preventDuplicates, returns null — blocking the WHOLE move — when any shifted note would
// land on a cell occupied by an unmoved note.
export function shiftSelectedNotes(
  lvl: LevelJson,
  ids: ReadonlySet<string>,
  dTick: number,
  dLane: number,
  opts: { preventDuplicates: boolean },
): LevelJson | null {
  const selected = (n: { id?: string }) => !!n.id && ids.has(n.id);

  let minTick = Number.POSITIVE_INFINITY;
  let minLane = Number.POSITIVE_INFINITY;
  let laneRoom = Number.POSITIVE_INFINITY;
  const measure = (arr: { id?: string; Tick: number; Lane: number }[], laneMax: number) => {
    for (const n of arr) {
      if (!selected(n)) continue;
      minTick = Math.min(minTick, n.Tick);
      minLane = Math.min(minLane, n.Lane);
      laneRoom = Math.min(laneRoom, laneMax - n.Lane);
    }
  };
  measure(lvl.SingleNotes, LANE_RANGE.max);
  measure(lvl.HoldNotes, LANE_RANGE.max);
  measure(lvl.RushNotes, LANE_RANGE.max - 1);
  if (minTick === Number.POSITIVE_INFINITY) return lvl;

  // The min(0, …)/max(0, …) keep a note that is already out of range (an imported lane-1 or
  // lane-6 note) from dragging the whole group sideways on a pure tick nudge.
  const dT = Math.max(dTick, Math.min(0, -minTick));
  const dL = Math.max(Math.min(0, LANE_RANGE.min - minLane), Math.min(Math.max(0, laneRoom), dLane));

  const move = <T extends { id?: string; Tick: number; Lane: number }>(n: T): T =>
    selected(n) ? { ...n, Tick: n.Tick + dT, Lane: n.Lane + dL } : n;
  const moveSimple = move;
  const moveRush = move;

  if (opts.preventDuplicates) {
    const occupied = occupiedCells(lvl, ids);
    const candidates: Candidate[] = [];
    for (const n of lvl.SingleNotes) if (selected(n)) { const m = moveSimple(n); candidates.push({ Tick: m.Tick, Lane: m.Lane, kind: 'single' }); }
    for (const n of lvl.HoldNotes) if (selected(n)) { const m = moveSimple(n); candidates.push({ Tick: m.Tick, Lane: m.Lane, kind: 'hold' }); }
    for (const n of lvl.RushNotes) if (selected(n)) { const m = moveRush(n); candidates.push({ Tick: m.Tick, Lane: m.Lane, kind: 'rush' }); }
    if (anyCollision(candidates, occupied)) return null;
  }

  return {
    ...lvl,
    SingleNotes: lvl.SingleNotes.map(moveSimple),
    HoldNotes: lvl.HoldNotes.map(moveSimple),
    RushNotes: lvl.RushNotes.map(moveRush),
  };
}

// Collapse notes sharing an occupied cell, keep-first-wins in array order Singles → Holds →
// Rushes. Notes where movable(id) is false are seeded into the occupied set first and never
// dropped — a "resnap selected" can never silently delete unselected notes. The default
// (everything movable) suits boundary cleanup like zip import.
export function dedupeStackedNotes(
  lvl: LevelJson,
  movable: (id: string | undefined) => boolean = () => true,
): { level: LevelJson; removed: number } {
  const seen = new Set<string>();
  for (const n of lvl.SingleNotes) if (!movable(n.id)) seen.add(cellKey(n.Tick, n.Lane));
  for (const n of lvl.HoldNotes) if (!movable(n.id)) seen.add(cellKey(n.Tick, n.Lane));
  for (const n of lvl.RushNotes) {
    if (movable(n.id)) continue;
    // Register both rush slots so a later single/hold can't sneak into the right half.
    seen.add(cellKey(n.Tick, n.Lane));
    seen.add(cellKey(n.Tick, n.Lane + 1));
  }
  let removed = 0;
  const keep =
    (kind: NoteKind) =>
    (n: { id?: string; Tick: number; Lane: number }): boolean => {
      if (!movable(n.id)) return true;
      const cells = noteCells(n.Tick, n.Lane, kind);
      if (cells.some((k) => seen.has(k))) {
        removed += 1;
        return false;
      }
      for (const k of cells) seen.add(k);
      return true;
    };
  const level: LevelJson = {
    ...lvl,
    SingleNotes: lvl.SingleNotes.filter(keep('single')),
    HoldNotes: lvl.HoldNotes.filter(keep('hold')),
    RushNotes: lvl.RushNotes.filter(keep('rush')),
  };
  return { level, removed };
}

// Read-only scan for export validation: every cell claimed by two or more note footprints.
export function findStackedNotes(lvl: LevelJson): { Tick: number; Lane: number }[] {
  const seen = new Set<string>();
  const reported = new Set<string>();
  const stacked: { Tick: number; Lane: number }[] = [];
  const visit = (tick: number, lane: number, kind: NoteKind) => {
    for (const k of noteCells(tick, lane, kind)) {
      if (seen.has(k) && !reported.has(k)) {
        reported.add(k);
        const [t, l] = k.split('/');
        stacked.push({ Tick: Number(t), Lane: Number(l) });
      }
      seen.add(k);
    }
  };
  for (const n of lvl.SingleNotes) visit(n.Tick, n.Lane, 'single');
  for (const n of lvl.HoldNotes) visit(n.Tick, n.Lane, 'hold');
  for (const n of lvl.RushNotes) visit(n.Tick, n.Lane, 'rush');
  return stacked;
}
