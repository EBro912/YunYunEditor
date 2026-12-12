import { get } from 'svelte/store';
import { chart, markDirty, type ChartState } from './chartStore';
import { cancelActiveDrag } from './editorStore';

const HISTORY_LIMIT = 50;

interface Snapshot {
  state: ChartState;
  json: string;
}

const past: Snapshot[] = [];
const future: Snapshot[] = [];

// pushHistory() fires speculatively — every input focus calls it "in case an edit follows". The
// snapshot is parked here and only committed to `past` (which also clears the redo stack) once
// the chart has actually diverged from it. Committing eagerly on focus meant merely clicking
// into a field after an undo wiped `future` and bloated `past` with no-op duplicates.
let pending: Snapshot | null = null;

function snapshot(): Snapshot {
  // Deep-clone via JSON — chart state is plain data (numbers, strings, arrays of plain objects).
  const json = JSON.stringify(get(chart));
  return { state: JSON.parse(json) as ChartState, json };
}

function settlePending(): void {
  if (!pending) return;
  const snap = pending;
  pending = null;
  // No edit followed the speculative push — drop it so redo survives and past stays clean.
  if (JSON.stringify(get(chart)) === snap.json) return;
  past.push(snap);
  if (past.length > HISTORY_LIMIT) past.shift();
  future.length = 0;
}

// song.Icon is an IndexedDB-backed asset (bytes keyed by CURRENT_ID), not undoable document
// state — same model as audio. Keep the live song.Icon when time-travelling so undo/redo can't
// roll the JSON reference back/forward out of sync with the stored bytes (a dangling reference
// exports a song.json pointing at a missing file; a stale one writes the wrong image).
function withLiveAssets(target: ChartState, live: ChartState): ChartState {
  return { ...target, song: { ...target.song, Icon: live.song.Icon } };
}

export function pushHistory(): void {
  settlePending();
  pending = snapshot();
}

export function undo(): boolean {
  settlePending();
  if (past.length === 0) return false;
  // A live canvas drag holds ids/deltas computed against the pre-undo chart; committing it after
  // the swap would apply that delta to dead state. Cancel it before time-travelling.
  cancelActiveDrag();
  const cur = snapshot();
  const prev = past.pop()!;
  future.push(cur);
  chart.set(withLiveAssets(prev.state, cur.state));
  // chart.set bypasses the store helpers, so the chart no longer matches whatever draft was last
  // saved — without this a draft load after an undo skips the "unsaved work" prompt.
  markDirty();
  return true;
}

export function redo(): boolean {
  settlePending();
  if (future.length === 0) return false;
  cancelActiveDrag();
  const cur = snapshot();
  const next = future.pop()!;
  past.push(cur);
  chart.set(withLiveAssets(next.state, cur.state));
  markDirty();
  return true;
}

export function clearHistory(): void {
  past.length = 0;
  future.length = 0;
  pending = null;
}
