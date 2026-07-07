import type { DraftChart } from './drafts';
import { writeCurrent } from './drafts';

const AUTOSAVE_DELAY_MS = 2000;

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: DraftChart | null = null;
// One-shot latch so a full localStorage doesn't alert on every 2s autosave tick. Reset on the
// first successful write so a later failure alerts again.
let warnedFailure = false;

export function scheduleAutosave(chart: DraftChart): void {
  pending = chart;
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushNow, AUTOSAVE_DELAY_MS);
}

export function flushNow(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pending) return;
  const chart = pending;
  pending = null;
  try {
    writeCurrent(chart);
    warnedFailure = false;
  } catch (err) {
    // Never rethrow: flushNow usually runs inside setTimeout, where a throw is an uncaught error
    // the user never sees — autosave would silently stay wedged with `pending` stuck forever.
    // Keep the chart pending so the next dirty tick or Ctrl+S retries, and warn the user once.
    pending = chart;
    console.error('autosave failed', err);
    if (!warnedFailure) {
      warnedFailure = true;
      alert(
        'Autosave failed — browser storage may be full. Your latest changes are NOT saved.\n\n' +
          'Free up space (e.g. delete old drafts) and edit again to retry, or export your work now.',
      );
    }
  }
}

export function setupBeforeUnloadFlush(): void {
  window.addEventListener('beforeunload', () => {
    if (pending) {
      try {
        writeCurrent(pending);
      } catch {
        // best effort; ignore here so we don't block unload
      }
    }
  });
}
