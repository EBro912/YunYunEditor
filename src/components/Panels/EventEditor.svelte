<script lang="ts">
  import { activeLevel, patchActiveLevel } from '../../lib/state/chartStore';
  import { get } from 'svelte/store';
  import { editor } from '../../lib/state/editorStore';
  import { pushHistory } from '../../lib/state/history';
  import { snapTick } from '../../lib/timing/snap';
  import { transport } from '../../lib/audio/engine';
  import { detectBpm, type BpmDetectResult } from '../../lib/audio/bpmDetect';
  import type { BpmEvent, TimeSignatureEvent, PhaseEvent, Marker, LevelJson } from '../../lib/model/level';

  type Tab = 'bpm' | 'ts' | 'phase' | 'markers';
  let tab = $state<Tab>('bpm');

  // Tick value captured when a Tick input gains focus, used to revert a colliding edit at commit.
  // Only one input can be focused at a time, so a single slot shared by all rows/tabs suffices.
  let tickBeforeEdit = $state<number | null>(null);

  // Detect BPM (BPM tab): analyze the loaded audio and offer the estimate for InitBpm.
  let detectState = $state<'idle' | 'busy' | 'done' | 'error'>('idle');
  let detectResult = $state<BpmDetectResult | null>(null);
  let detectError = $state('');
  // editor.audioVersion the result was measured on. A result (and its Apply button) from the
  // previous song must not linger after an import or draft load swaps the audio.
  let detectFor = $state(-1);

  function confidenceLabel(c: number): string {
    if (c >= 0.5) return 'high confidence';
    if (c >= 0.25) return 'medium confidence';
    return 'low confidence — verify by ear';
  }

  async function runDetectBpm() {
    const buf = transport.getAudioBuffer();
    if (!buf || detectState === 'busy') return;
    const version = get(editor).audioVersion;
    detectState = 'busy';
    detectResult = null;
    detectFor = version;
    try {
      const res = await detectBpm(buf);
      if (get(editor).audioVersion !== version) {
        detectState = 'idle';
        return;
      }
      if (!res) {
        detectError = 'Could not detect a steady tempo in this audio.';
        detectState = 'error';
        return;
      }
      detectResult = res;
      detectState = 'done';
    } catch (err: any) {
      detectError = `Detection failed: ${err?.message ?? err}`;
      detectState = 'error';
    }
  }

  function applyDetectedBpm() {
    const lvl = $activeLevel;
    if (!lvl || !detectResult || detectFor !== $editor.audioVersion) return;
    pushHistory();
    patchActiveLevel({ InitBpm: { ...lvl.InitBpm, Bpm: detectResult.bpm } });
  }

  function spawnTick(lvl: LevelJson): number {
    const t = $editor.playheadTick;
    if (!$editor.snapEnabled) return Math.max(0, t);
    return Math.max(0, snapTick(t, lvl.InitTimeSignature, lvl.TimeSignature, $editor.snapDivision));
  }

  // Field parsers. null means "not a usable value (yet)": empty, half-typed, or out of range. The
  // store is only ever patched with a real value, and the field is put back in step with the
  // store when the edit is committed (resync). Coercing garbage to a fallback on every keystroke
  // wrote that fallback into the field under the cursor: backspacing "90" to empty turned it into
  // "1", and typing 85 then produced 185.

  // Time-signature numerator/denominator feed barTicks() = TPQN*num*4/den, which the grid loop
  // increments by. Zero, negative, or non-finite values can hang or break rendering.
  function parsePositiveInt(v: string): number | null {
    const n = Number(v);
    return v.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : null;
  }

  // Ticks are non-negative integers; a negative tick (reachable via the spinbox down-arrow)
  // desyncs every downstream timing lookup.
  function parseTick(v: string): number | null {
    const n = Number(v);
    return v.trim() !== '' && Number.isInteger(n) && n >= 0 ? n : null;
  }

  // Bpm feeds bpmToSpt() = 60 / (bpm * TPQN): zero or negative produces Infinity / reversed
  // time and corrupts the tempo map.
  function parsePositiveBpm(v: string): number | null {
    const n = Number(v);
    return v.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null;
  }

  // While typing, a value only goes to the store if the store would render it back as the exact
  // text in the field. "120.0" on the way to "120.05" parses to 120, and patching that re-renders
  // the field as "120" — the ".0" disappears under the cursor. Anything else waits for commit.
  function typed(e: Event, parse: (v: string) => number | null, apply: (n: number) => void): void {
    const raw = (e.currentTarget as HTMLInputElement).value.trim();
    const n = parse(raw);
    if (n !== null && String(n) === raw) apply(n);
  }
  // On change (blur / Enter): apply whatever valid value is in the field. Returns it, or null when
  // the text isn't usable and the field should fall back to the stored value.
  function commitTyped(e: Event, parse: (v: string) => number | null, apply: (n: number) => void): number | null {
    const n = parse((e.currentTarget as HTMLInputElement).value);
    if (n !== null) apply(n);
    return n;
  }
  function resync(e: Event, v: number): void {
    (e.currentTarget as HTMLInputElement).value = String(v);
  }

  // Rows are keyed by the identity of their event, carried across edits, so a row's DOM follows
  // its event when the list re-sorts. Keyed by index, the sort that runs when a Tick edit commits
  // swapped the events under the rows: focus, and the ✕ under the mouse, ended up on a different
  // event than the one the user was working on.
  const rowKeys = new WeakMap<object, number>();
  let nextRowKey = 0;
  function rowKey(ev: object): number {
    let k = rowKeys.get(ev);
    if (k === undefined) {
      k = nextRowKey++;
      rowKeys.set(ev, k);
    }
    return k;
  }
  function carryKey<T extends object>(from: T, to: T): T {
    rowKeys.set(to, rowKey(from));
    return to;
  }
  // Row handlers find their event by key, never by a captured index. Deleting a row removes its
  // focused field, the browser then fires that field's change event, and an index-addressed
  // handler would apply the stale edit to whichever event had shifted into that slot. -1 means
  // the event is gone and the handler has nothing to do.
  function indexOfRow(arr: readonly object[], ev: object): number {
    const k = rowKeys.get(ev);
    return k === undefined ? -1 : arr.findIndex((x) => rowKeys.get(x) === k);
  }
  // On the ✕ buttons: stop the press from pulling focus out of a Tick field mid-edit. That blur
  // commits and re-sorts the list between mousedown and mouseup, so the click never lands.
  function keepFocus(e: MouseEvent): void {
    e.preventDefault();
  }

  // Last event strictly before `tick`. New events inherit values from the segment they're being
  // inserted into, not from the final event in the array — `at(-1)` would silently change the
  // active tempo/meter between the new event and the next later event when inserting earlier.
  function lastBefore<T extends { Tick: number }>(arr: T[], tick: number): T | undefined {
    let found: T | undefined;
    for (const e of arr) {
      if (e.Tick < tick) {
        if (!found || e.Tick > found.Tick) found = e;
      }
    }
    return found;
  }

  function addBpm() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const tick = spawnTick(lvl);
    if (tick === lvl.InitBpm.Tick) {
      alert(`Tick ${tick} is the init BPM row — edit it directly instead of adding a change.`);
      return;
    }
    if (lvl.BpmChangeEvents.some((e) => e.Tick === tick)) {
      alert(`A BPM change already exists at tick ${tick}.`);
      return;
    }
    pushHistory();
    const active = lastBefore(lvl.BpmChangeEvents, tick) ?? lvl.InitBpm;
    const newEv: BpmEvent = { Tick: tick, Bpm: active.Bpm };
    patchActiveLevel({ BpmChangeEvents: [...lvl.BpmChangeEvents, newEv].sort((a, b) => a.Tick - b.Tick) });
  }
  function addTs() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const tick = spawnTick(lvl);
    if (tick === lvl.InitTimeSignature.Tick) {
      alert(`Tick ${tick} is the init time signature row — edit it directly instead of adding a change.`);
      return;
    }
    if (lvl.TimeSignature.some((e) => e.Tick === tick)) {
      alert(`A TS change already exists at tick ${tick}.`);
      return;
    }
    pushHistory();
    const active = lastBefore(lvl.TimeSignature, tick) ?? lvl.InitTimeSignature;
    const newEv: TimeSignatureEvent = {
      Tick: tick,
      Numerator: active.Numerator,
      Denominator: active.Denominator,
    };
    patchActiveLevel({ TimeSignature: [...lvl.TimeSignature, newEv].sort((a, b) => a.Tick - b.Tick) });
  }
  function addPhase() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const tick = spawnTick(lvl);
    if (lvl.PhaseChangeEvents.some((e) => e.Tick === tick)) {
      alert(`A Phase change already exists at tick ${tick}.`);
      return;
    }
    pushHistory();
    const newEv: PhaseEvent = { Tick: tick };
    patchActiveLevel({ PhaseChangeEvents: [...lvl.PhaseChangeEvents, newEv].sort((a, b) => a.Tick - b.Tick) });
  }

  // Markers are editor-only annotations (stripped on export). Optional on the level, so read
  // through a [] fallback everywhere.
  function markersOf(lvl: LevelJson): Marker[] {
    return lvl.Markers ?? [];
  }
  function addMarker() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const tick = spawnTick(lvl);
    pushHistory();
    const next: Marker = { Tick: tick, Label: '', Note: '' };
    patchActiveLevel({ Markers: [...markersOf(lvl), next].sort((a, b) => a.Tick - b.Tick) });
  }
  function patchMarkerAt(mk: Marker, field: keyof Marker, v: string | number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = markersOf(lvl).slice();
    const idx = indexOfRow(arr, mk);
    if (idx < 0) return;
    arr[idx] = carryKey(arr[idx], { ...arr[idx], [field]: v });
    patchActiveLevel({ Markers: arr });
  }
  function commitMarkerSort() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = markersOf(lvl).slice().sort((a, b) => a.Tick - b.Tick);
    patchActiveLevel({ Markers: arr });
  }
  function deleteMarkerAt(mk: Marker) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const idx = indexOfRow(markersOf(lvl), mk);
    if (idx < 0) return;
    pushHistory();
    patchActiveLevel({ Markers: markersOf(lvl).filter((_, i) => i !== idx) });
  }

  function patchInitBpm<K extends keyof BpmEvent>(field: K, v: BpmEvent[K]) {
    if (field === 'Tick') return; // init is always at tick 0
    const lvl = $activeLevel;
    if (!lvl) return;
    patchActiveLevel({ InitBpm: { ...lvl.InitBpm, [field]: v } });
  }
  // Patches without sorting — sorting on every keystroke would move the row out from under the
  // cursor while its tick is still half-typed. Defer the sort to the field's commit (blur/Enter)
  // via the *commit* helpers below.
  function patchBpmAt(ev: BpmEvent, field: keyof BpmEvent, v: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.BpmChangeEvents.slice();
    const idx = indexOfRow(arr, ev);
    if (idx < 0) return;
    arr[idx] = carryKey(arr[idx], { ...arr[idx], [field]: v });
    patchActiveLevel({ BpmChangeEvents: arr });
  }
  function commitBpmSort() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.BpmChangeEvents.slice().sort((a, b) => a.Tick - b.Tick);
    patchActiveLevel({ BpmChangeEvents: arr });
  }
  // Editing a row's Tick onto another event of the same kind (or the init row) silently voids
  // it: buildTempoMap drops any event with `ev.Tick <= prevTick`, so the row keeps displaying
  // its value but stops affecting timing. The add buttons already reject these ticks — enforce
  // the same rule when an existing row's Tick is edited. Validate at commit (onchange), not per
  // keystroke: typing "1200" transits "1", which may collide even though the final value doesn't.
  // Returns the tick the row ended up with, for the field to resync to.
  function commitBpmTick(ev: BpmEvent): number {
    const lvl = $activeLevel;
    const idx = lvl ? indexOfRow(lvl.BpmChangeEvents, ev) : -1;
    if (!lvl || idx < 0) return ev.Tick;
    let tick = lvl.BpmChangeEvents[idx].Tick;
    if (tick === lvl.InitBpm.Tick) {
      alert(`Tick ${tick} is the init BPM row — edit its value directly instead.`);
      tick = tickBeforeEdit ?? 0;
      patchBpmAt(ev, 'Tick', tick);
    } else if (lvl.BpmChangeEvents.some((e, j) => j !== idx && e.Tick === tick)) {
      alert(`A BPM change already exists at tick ${tick}.`);
      tick = tickBeforeEdit ?? 0;
      patchBpmAt(ev, 'Tick', tick);
    }
    commitBpmSort();
    // The field can stay focused after an Enter-commit; a second edit reverts to this tick.
    tickBeforeEdit = tick;
    return tick;
  }
  function deleteBpmAt(ev: BpmEvent) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const idx = indexOfRow(lvl.BpmChangeEvents, ev);
    if (idx < 0) return;
    pushHistory();
    patchActiveLevel({ BpmChangeEvents: lvl.BpmChangeEvents.filter((_, i) => i !== idx) });
  }

  function patchInitTs(field: keyof TimeSignatureEvent, v: number) {
    if (field === 'Tick') return;
    const lvl = $activeLevel;
    if (!lvl) return;
    patchActiveLevel({ InitTimeSignature: { ...lvl.InitTimeSignature, [field]: v } });
  }
  function patchTsAt(ev: TimeSignatureEvent, field: keyof TimeSignatureEvent, v: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.TimeSignature.slice();
    const idx = indexOfRow(arr, ev);
    if (idx < 0) return;
    arr[idx] = carryKey(arr[idx], { ...arr[idx], [field]: v });
    patchActiveLevel({ TimeSignature: arr });
  }
  function commitTsSort() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.TimeSignature.slice().sort((a, b) => a.Tick - b.Tick);
    patchActiveLevel({ TimeSignature: arr });
  }
  // Same collision rule as commitBpmTick — see the comment there.
  function commitTsTick(ev: TimeSignatureEvent): number {
    const lvl = $activeLevel;
    const idx = lvl ? indexOfRow(lvl.TimeSignature, ev) : -1;
    if (!lvl || idx < 0) return ev.Tick;
    let tick = lvl.TimeSignature[idx].Tick;
    if (tick === lvl.InitTimeSignature.Tick) {
      alert(`Tick ${tick} is the init time signature row — edit its values directly instead.`);
      tick = tickBeforeEdit ?? 0;
      patchTsAt(ev, 'Tick', tick);
    } else if (lvl.TimeSignature.some((e, j) => j !== idx && e.Tick === tick)) {
      alert(`A TS change already exists at tick ${tick}.`);
      tick = tickBeforeEdit ?? 0;
      patchTsAt(ev, 'Tick', tick);
    }
    commitTsSort();
    tickBeforeEdit = tick;
    return tick;
  }
  function deleteTsAt(ev: TimeSignatureEvent) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const idx = indexOfRow(lvl.TimeSignature, ev);
    if (idx < 0) return;
    pushHistory();
    patchActiveLevel({ TimeSignature: lvl.TimeSignature.filter((_, i) => i !== idx) });
  }

  function patchPhaseAt(ev: PhaseEvent, v: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.PhaseChangeEvents.slice();
    const idx = indexOfRow(arr, ev);
    if (idx < 0) return;
    arr[idx] = carryKey(arr[idx], { Tick: v });
    patchActiveLevel({ PhaseChangeEvents: arr });
  }
  function commitPhaseSort() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const arr = lvl.PhaseChangeEvents.slice().sort((a, b) => a.Tick - b.Tick);
    patchActiveLevel({ PhaseChangeEvents: arr });
  }
  // Same collision rule as commitBpmTick (phases have no init row, so siblings only).
  function commitPhaseTick(ev: PhaseEvent): number {
    const lvl = $activeLevel;
    const idx = lvl ? indexOfRow(lvl.PhaseChangeEvents, ev) : -1;
    if (!lvl || idx < 0) return ev.Tick;
    let tick = lvl.PhaseChangeEvents[idx].Tick;
    if (lvl.PhaseChangeEvents.some((e, j) => j !== idx && e.Tick === tick)) {
      alert(`A Phase change already exists at tick ${tick}.`);
      tick = tickBeforeEdit ?? 0;
      patchPhaseAt(ev, tick);
    }
    commitPhaseSort();
    tickBeforeEdit = tick;
    return tick;
  }
  function deletePhaseAt(ev: PhaseEvent) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const idx = indexOfRow(lvl.PhaseChangeEvents, ev);
    if (idx < 0) return;
    pushHistory();
    patchActiveLevel({ PhaseChangeEvents: lvl.PhaseChangeEvents.filter((_, i) => i !== idx) });
  }

</script>

{#if !$activeLevel}
  <div class="empty">Select a level to edit events.</div>
{:else}
  {@const lvl = $activeLevel as LevelJson}
  <div class="tabs">
    <button class:active={tab === 'bpm'} onclick={() => (tab = 'bpm')}>BPM</button>
    <button class:active={tab === 'ts'} onclick={() => (tab = 'ts')}>Time Sig</button>
    <button class:active={tab === 'phase'} onclick={() => (tab = 'phase')}>Phase</button>
    <button class:active={tab === 'markers'} onclick={() => (tab = 'markers')}>Markers</button>
  </div>

  {#if tab === 'bpm'}
    <table class="ev">
      <thead><tr><th>Tick</th><th>BPM</th><th></th></tr></thead>
      <tbody>
        <tr class="init">
          <td class="mono">{lvl.InitBpm.Tick}</td>
          <td>
            <input
              type="number"
              min="0"
              step="0.001"
              value={lvl.InitBpm.Bpm}
              onfocus={() => pushHistory()}
              oninput={(e) => typed(e, parsePositiveBpm, (n) => patchInitBpm('Bpm', n))}
              onchange={(e) => resync(e, commitTyped(e, parsePositiveBpm, (n) => patchInitBpm('Bpm', n)) ?? lvl.InitBpm.Bpm)}
            />
          </td>
          <td><span class="lock" title="initial — cannot delete">init</span></td>
        </tr>
        {#each lvl.BpmChangeEvents as ev (rowKey(ev))}
          <tr>
            <td>
              <input
                type="number"
                min="0"
                value={ev.Tick}
                onfocus={() => { pushHistory(); tickBeforeEdit = ev.Tick; }}
                onchange={(e) => {
                  commitTyped(e, parseTick, (n) => patchBpmAt(ev, 'Tick', n));
                  resync(e, commitBpmTick(ev));
                }}
                oninput={(e) => typed(e, parseTick, (n) => patchBpmAt(ev, 'Tick', n))}
              />
            </td>
            <td>
              <input
                type="number"
                min="0"
                step="0.001"
                value={ev.Bpm}
                onfocus={() => pushHistory()}
                oninput={(e) => typed(e, parsePositiveBpm, (n) => patchBpmAt(ev, 'Bpm', n))}
                onchange={(e) => resync(e, commitTyped(e, parsePositiveBpm, (n) => patchBpmAt(ev, 'Bpm', n)) ?? ev.Bpm)}
              />
            </td>
            <td><button class="mini" onmousedown={keepFocus} onclick={() => deleteBpmAt(ev)}>✕</button></td>
          </tr>
        {/each}
      </tbody>
    </table>
    <button class="add" onclick={addBpm}>+ BPM change</button>
    <div class="detect">
      <button
        class="add"
        onclick={runDetectBpm}
        disabled={detectState === 'busy' || !$editor.audioReady}
        title={$editor.audioReady ? 'Estimate the song tempo from the loaded audio' : 'Load audio first'}
      >
        {detectState === 'busy' ? 'Analyzing…' : 'Detect BPM'}
      </button>
      {#if detectState === 'done' && detectResult && detectFor === $editor.audioVersion}
        <div class="detect-result">
          <span class="mono">≈ {detectResult.bpm} BPM</span>
          <span class="conf">{confidenceLabel(detectResult.confidence)}</span>
          <button class="mini" onclick={applyDetectedBpm} title="Set the initial BPM to this estimate">Apply</button>
        </div>
      {:else if detectState === 'error' && detectFor === $editor.audioVersion}
        <div class="detect-error">{detectError}</div>
      {/if}
    </div>
  {:else if tab === 'ts'}
    <table class="ev">
      <thead><tr><th>Tick</th><th>Num</th><th>Den</th><th></th></tr></thead>
      <tbody>
        <tr class="init">
          <td class="mono">{lvl.InitTimeSignature.Tick}</td>
          <td>
            <input
              type="number"
              min="1"
              value={lvl.InitTimeSignature.Numerator}
              onfocus={() => pushHistory()}
              oninput={(e) => typed(e, parsePositiveInt, (n) => patchInitTs('Numerator', n))}
              onchange={(e) => resync(e, commitTyped(e, parsePositiveInt, (n) => patchInitTs('Numerator', n)) ?? lvl.InitTimeSignature.Numerator)}
            />
          </td>
          <td>
            <input
              type="number"
              min="1"
              value={lvl.InitTimeSignature.Denominator}
              onfocus={() => pushHistory()}
              oninput={(e) => typed(e, parsePositiveInt, (n) => patchInitTs('Denominator', n))}
              onchange={(e) => resync(e, commitTyped(e, parsePositiveInt, (n) => patchInitTs('Denominator', n)) ?? lvl.InitTimeSignature.Denominator)}
            />
          </td>
          <td><span class="lock">init</span></td>
        </tr>
        {#each lvl.TimeSignature as ev (rowKey(ev))}
          <tr>
            <td>
              <input
                type="number"
                min="0"
                value={ev.Tick}
                onfocus={() => { pushHistory(); tickBeforeEdit = ev.Tick; }}
                onchange={(e) => {
                  commitTyped(e, parseTick, (n) => patchTsAt(ev, 'Tick', n));
                  resync(e, commitTsTick(ev));
                }}
                oninput={(e) => typed(e, parseTick, (n) => patchTsAt(ev, 'Tick', n))}
              />
            </td>
            <td>
              <input
                type="number"
                min="1"
                value={ev.Numerator}
                onfocus={() => pushHistory()}
                oninput={(e) => typed(e, parsePositiveInt, (n) => patchTsAt(ev, 'Numerator', n))}
                onchange={(e) => resync(e, commitTyped(e, parsePositiveInt, (n) => patchTsAt(ev, 'Numerator', n)) ?? ev.Numerator)}
              />
            </td>
            <td>
              <input
                type="number"
                min="1"
                value={ev.Denominator}
                onfocus={() => pushHistory()}
                oninput={(e) => typed(e, parsePositiveInt, (n) => patchTsAt(ev, 'Denominator', n))}
                onchange={(e) => resync(e, commitTyped(e, parsePositiveInt, (n) => patchTsAt(ev, 'Denominator', n)) ?? ev.Denominator)}
              />
            </td>
            <td><button class="mini" onmousedown={keepFocus} onclick={() => deleteTsAt(ev)}>✕</button></td>
          </tr>
        {/each}
      </tbody>
    </table>
    <button class="add" onclick={addTs}>+ TS change</button>
  {:else if tab === 'phase'}
    <table class="ev">
      <thead><tr><th>Tick</th><th></th></tr></thead>
      <tbody>
        {#each lvl.PhaseChangeEvents as ev (rowKey(ev))}
          <tr>
            <td>
              <input
                type="number"
                min="0"
                value={ev.Tick}
                onfocus={() => { pushHistory(); tickBeforeEdit = ev.Tick; }}
                onchange={(e) => {
                  commitTyped(e, parseTick, (n) => patchPhaseAt(ev, n));
                  resync(e, commitPhaseTick(ev));
                }}
                oninput={(e) => typed(e, parseTick, (n) => patchPhaseAt(ev, n))}
              />
            </td>
            <td><button class="mini" onmousedown={keepFocus} onclick={() => deletePhaseAt(ev)}>✕</button></td>
          </tr>
        {:else}
          <tr><td colspan="2" class="empty">No phase changes.</td></tr>
        {/each}
      </tbody>
    </table>
    <button class="add" onclick={addPhase}>+ Phase change</button>
  {:else}
    <p class="hint">Editor-only timeline notes. Persists in drafts, but will not be exported.</p>
    <table class="ev">
      <thead><tr><th>Tick</th><th>Label</th><th>Note</th><th></th></tr></thead>
      <tbody>
        {#each markersOf(lvl) as mk (rowKey(mk))}
          <tr>
            <td>
              <input
                type="number"
                min="0"
                value={mk.Tick}
                onfocus={() => pushHistory()}
                onchange={(e) => {
                  const tick = commitTyped(e, parseTick, (n) => patchMarkerAt(mk, 'Tick', n)) ?? mk.Tick;
                  commitMarkerSort();
                  resync(e, tick);
                }}
                oninput={(e) => typed(e, parseTick, (n) => patchMarkerAt(mk, 'Tick', n))}
              />
            </td>
            <td>
              <input
                type="text"
                value={mk.Label}
                onfocus={() => pushHistory()}
                oninput={(e) => patchMarkerAt(mk, 'Label', (e.currentTarget as HTMLInputElement).value)}
              />
            </td>
            <td>
              <textarea
                rows="2"
                value={mk.Note ?? ''}
                onfocus={() => pushHistory()}
                oninput={(e) => patchMarkerAt(mk, 'Note', (e.currentTarget as HTMLTextAreaElement).value)}
              ></textarea>
            </td>
            <td><button class="mini" onmousedown={keepFocus} onclick={() => deleteMarkerAt(mk)}>✕</button></td>
          </tr>
        {:else}
          <tr><td colspan="4" class="empty">No markers.</td></tr>
        {/each}
      </tbody>
    </table>
    <button class="add" onclick={addMarker}>+ Marker</button>
  {/if}
{/if}

<style>
  .empty {
    color: var(--fg-mute);
    font-size: 11px;
  }
  .tabs {
    display: flex;
    gap: 0;
    margin-bottom: var(--sp-2);
  }
  .tabs button {
    flex: 1;
    background: var(--bg-2);
    border: var(--hairline);
    color: var(--fg-dim);
    padding: 4px 0;
    cursor: pointer;
    font-size: 11px;
  }
  .tabs button:not(:first-child) {
    border-left: none;
  }
  .tabs button.active {
    background: var(--bg-3);
    color: var(--fg);
    border-color: var(--accent);
  }
  .ev {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
  }
  .ev th {
    text-align: left;
    color: var(--fg-mute);
    border-bottom: var(--hairline);
    padding: 2px 4px;
    font-weight: 500;
  }
  .ev td {
    padding: 1px 2px;
    border-bottom: var(--hairline-soft);
  }
  .ev input {
    width: 100%;
    background: var(--bg-2);
    border: var(--hairline-soft);
    color: var(--fg);
    padding: 2px 4px;
    border-radius: 2px;
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .ev textarea {
    width: 100%;
    background: var(--bg-2);
    border: var(--hairline-soft);
    color: var(--fg);
    padding: 2px 4px;
    border-radius: 2px;
    font-family: var(--font-mono);
    font-size: 11px;
    resize: vertical;
  }
  .hint {
    color: var(--fg-mute);
    font-size: 10px;
    margin: 0 0 var(--sp-2);
  }
  .ev .init {
    background: rgba(106, 169, 255, 0.04);
  }
  .lock {
    font-size: 9px;
    color: var(--accent-dim);
    text-transform: uppercase;
  }
  .mini {
    background: transparent;
    border: var(--hairline-soft);
    color: var(--fg-dim);
    cursor: pointer;
    font-size: 10px;
    padding: 1px 4px;
    border-radius: 2px;
  }
  .mini:hover {
    background: var(--bg-3);
    color: var(--fg);
  }
  .add {
    margin-top: var(--sp-2);
    width: 100%;
    background: var(--bg-2);
    border: var(--hairline);
    color: var(--fg);
    padding: 4px 0;
    cursor: pointer;
    border-radius: 2px;
    font-size: 11px;
  }
  .add:hover {
    background: var(--bg-3);
  }
  .add:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .detect {
    margin-top: var(--sp-2);
    padding-top: var(--sp-2);
    border-top: var(--hairline-soft);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .detect-result {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--fg);
  }
  .detect-result .conf {
    color: var(--fg-mute);
    font-size: 10px;
  }
  .detect-error {
    color: var(--error);
    font-size: 10px;
  }
</style>
