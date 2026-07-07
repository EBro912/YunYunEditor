// In-memory note clipboard. Copy snapshots the current selection with ticks made relative to the
// earliest selected note; paste re-anchors those relative ticks to the playhead.

import { get } from 'svelte/store';
import { chart, mutateActiveLevel } from './chartStore';
import { editor } from './editorStore';
import { pushHistory } from './history';
import { LANE_RANGE, newId, type SingleNote, type HoldNote, type RushNote } from '../model/notes';
import { occupiedCells, anyCollision, type Candidate } from '../model/occupancy';
import { transport } from '../audio/engine';
import { buildTempoMap, secondsToTick } from '../timing/ticks';

interface BaseEntry {
  relTick: number;
  Lane: number;
  Type: 0;
}
interface SingleEntry extends BaseEntry { kind: 'single'; }
interface HoldEntry extends BaseEntry { kind: 'hold'; Duration: number; }
interface RushEntry extends BaseEntry { kind: 'rush'; Duration: number; }
type ClipboardEntry = SingleEntry | HoldEntry | RushEntry;

let clipboard: ClipboardEntry[] = [];

export function copySelection(): boolean {
  const sel = get(editor).selection;
  if (sel.size === 0) return false;
  const c = get(chart);
  const path = c.activeLevelPath;
  if (!path) return false;
  const lvl = c.levels[path];
  if (!lvl) return false;

  const entries: ClipboardEntry[] = [];
  let minTick = Number.POSITIVE_INFINITY;
  for (const n of lvl.SingleNotes) {
    if (n.id && sel.has(n.id)) {
      entries.push({ kind: 'single', relTick: n.Tick, Lane: n.Lane, Type: 0 });
      if (n.Tick < minTick) minTick = n.Tick;
    }
  }
  for (const n of lvl.HoldNotes) {
    if (n.id && sel.has(n.id)) {
      entries.push({ kind: 'hold', relTick: n.Tick, Lane: n.Lane, Type: 0, Duration: n.Duration });
      if (n.Tick < minTick) minTick = n.Tick;
    }
  }
  for (const n of lvl.RushNotes) {
    if (n.id && sel.has(n.id)) {
      entries.push({ kind: 'rush', relTick: n.Tick, Lane: n.Lane, Type: 0, Duration: n.Duration });
      if (n.Tick < minTick) minTick = n.Tick;
    }
  }
  if (entries.length === 0) return false;
  for (const e of entries) e.relTick -= minTick;
  clipboard = entries;
  return true;
}

export function pasteAtPlayhead(): boolean {
  if (clipboard.length === 0) return false;
  const baseTick = get(editor).playheadTick;

  // Mirror the song-end clamp ChartCanvas applies to direct placement: when audio is loaded,
  // no note (or its trailing edge) may extend past transport.duration() in tick space.
  const c = get(chart);
  const path = c.activeLevelPath;
  const lvl = path ? c.levels[path] : null;
  if (!lvl) return false;
  const dur = transport.duration();
  const maxTick = dur > 0
    ? secondsToTick(dur, buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents), lvl.ScoreOffset)
    : Number.POSITIVE_INFINITY;

  // Precompute what actually fits. Entries that would start past the song end are skipped
  // outright — clamping them (the old behavior) pinned every overflowing note onto the same
  // final tick, stacking them, and collapsed hold/rush durations to 0, which exported
  // invisibly broken notes. Durations still clamp to the song end but never below 1 tick.
  interface PasteTarget { kind: ClipboardEntry['kind']; tick: number; lane: number; duration: number }
  const targets: PasteTarget[] = [];
  for (const e of clipboard) {
    const tick = Math.max(0, baseTick + e.relTick);
    if (tick > maxTick) continue;
    if (e.kind === 'single') {
      targets.push({ kind: e.kind, tick, lane: clampLane(e.Lane, LANE_RANGE.max), duration: 0 });
    } else {
      const duration = Math.min(e.Duration, maxTick - tick);
      if (duration < 1) continue;
      // Rush spans Lane and Lane+1, so clamp the left lane to max-1 to keep both halves visible.
      const laneMax = e.kind === 'rush' ? LANE_RANGE.max - 1 : LANE_RANGE.max;
      targets.push({ kind: e.kind, tick, lane: clampLane(e.Lane, laneMax), duration });
    }
  }
  if (targets.length === 0) return false;

  // Same rule as placement and drag-move: pasting onto occupied cells would stack notes, so
  // block the whole paste. Pasted notes are all new — no id exclusions. anyCollision also
  // catches two clipboard entries landing on the same cell.
  if (get(editor).preventDuplicates) {
    const candidates: Candidate[] = targets.map((t) => ({ Tick: t.tick, Lane: t.lane, kind: t.kind }));
    if (anyCollision(candidates, occupiedCells(lvl))) return false;
  }

  pushHistory();
  const newIds = new Set<string>();
  mutateActiveLevel((cur) => {
    const next = {
      ...cur,
      SingleNotes: cur.SingleNotes.slice(),
      HoldNotes: cur.HoldNotes.slice(),
      RushNotes: cur.RushNotes.slice(),
    };
    for (const t of targets) {
      const id = newId();
      newIds.add(id);
      if (t.kind === 'single') {
        next.SingleNotes.push({ id, Tick: t.tick, Lane: t.lane, Type: 0 } as SingleNote);
      } else if (t.kind === 'hold') {
        next.HoldNotes.push({ id, Tick: t.tick, Lane: t.lane, Type: 0, Duration: t.duration } as HoldNote);
      } else {
        next.RushNotes.push({ id, Tick: t.tick, Lane: t.lane, Type: 0, Duration: t.duration } as RushNote);
      }
    }
    return next;
  });
  // Select the freshly-pasted notes so the user can immediately nudge or re-paste.
  editor.update((s) => ({ ...s, selection: newIds }));
  return true;
}

function clampLane(lane: number, laneMax: number): number {
  return Math.max(LANE_RANGE.min, Math.min(laneMax, lane));
}

export function hasClipboard(): boolean {
  return clipboard.length > 0;
}
