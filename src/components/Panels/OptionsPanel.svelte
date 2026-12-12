<script lang="ts">
  import {
    editor,
    setPreventDuplicates,
    setLockNotes,
    setMirrorPlacement,
    setOffsetInMs,
    setMetronome,
    setMetronomeVolume,
    setHitSounds,
    setHitSoundVolume,
    setShowWaveform,
  } from '../../lib/state/editorStore';
  import { activeLevel, mutateActiveLevel, patchActiveLevel } from '../../lib/state/chartStore';
  import { pushHistory } from '../../lib/state/history';
  import { snapTick } from '../../lib/timing/snap';
  import type { LevelJson } from '../../lib/model/level';
  import type { HoldNote, RushNote, SingleNote } from '../../lib/model/notes';
  import { dedupeStackedNotes } from '../../lib/model/occupancy';

  function patchScoreOffset(v: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    patchActiveLevel({ ScoreOffset: v });
  }

  // The model stores ScoreOffset in seconds (preserved as a C# double on export). The ms toggle
  // is purely a display affordance — convert on the way in/out of the input.
  function offsetDisplayValue(secs: number): number {
    return $editor.offsetInMs ? Math.round(secs * 1000) : secs;
  }
  function offsetFromInput(raw: number): number {
    return $editor.offsetInMs ? raw / 1000 : raw;
  }
  function bumpOffset(lvl: LevelJson, sign: -1 | 1) {
    pushHistory();
    // Round to the millisecond: repeated float adds drift (nine +1ms steps gave
    // 0.009000000000000001), and that value is what lands in the level JSON.
    patchScoreOffset(Math.round(((lvl.ScoreOffset ?? 0) + sign * 0.001) * 1000) / 1000);
  }

  function resnapNotes(lvl: LevelJson, predicate: (id: string | undefined) => boolean): LevelJson {
    const snap = (tick: number) =>
      snapTick(tick, lvl.InitTimeSignature, lvl.TimeSignature, $editor.snapDivision);
    const apply = <T extends { id?: string; Tick: number }>(arr: T[]): T[] =>
      arr.map((n) => (predicate(n.id) ? { ...n, Tick: snap(n.Tick) } : n));
    const snapped: LevelJson = {
      ...lvl,
      SingleNotes: apply(lvl.SingleNotes) as SingleNote[],
      HoldNotes: apply(lvl.HoldNotes) as HoldNote[],
      RushNotes: apply(lvl.RushNotes) as RushNote[],
    };
    // Resnapping can collapse notes that sat at different ticks onto the same cell. When
    // preventDuplicates is on, drop the redundant copies — only notes the predicate actually
    // snapped are eligible; the rest seed the occupied set (see dedupeStackedNotes) so a
    // "resnap selected" can never silently delete unselected notes.
    return $editor.preventDuplicates ? dedupeStackedNotes(snapped, predicate).level : snapped;
  }

  function resnapSelected() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const sel = $editor.selection;
    if (sel.size === 0) return;
    pushHistory();
    mutateActiveLevel((l) => resnapNotes(l, (id) => !!id && sel.has(id)));
  }

  function resnapAll() {
    const lvl = $activeLevel;
    if (!lvl) return;
    pushHistory();
    mutateActiveLevel((l) => resnapNotes(l, () => true));
  }

  const selectionCount = $derived($editor.selection.size);
</script>

<div class="options">
  <label class="row">
    <input
      type="checkbox"
      checked={$editor.preventDuplicates}
      onchange={(e) => setPreventDuplicates((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>Prevent duplicate notes</span>
  </label>
  <label class="row">
    <input
      type="checkbox"
      checked={$editor.lockNotes}
      onchange={(e) => setLockNotes((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>Lock notes</span>
  </label>
  <label class="row">
    <input
      type="checkbox"
      checked={$editor.mirrorPlacement}
      onchange={(e) => setMirrorPlacement((e.currentTarget as HTMLInputElement).checked)}
    />
    <span>Mirror placement</span>
  </label>

  <div class="fx">
    <label class="row">
      <input
        type="checkbox"
        checked={$editor.metronome}
        onchange={(e) => setMetronome((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>Metronome</span>
    </label>
    {#if $editor.metronome}
      <label class="vol" title="Metronome click volume">
        <span>vol</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={$editor.metronomeVolume}
          oninput={(e) => setMetronomeVolume(Number((e.currentTarget as HTMLInputElement).value))}
        />
        <span class="mono">{Math.round($editor.metronomeVolume * 100)}%</span>
      </label>
    {/if}

    <label class="row">
      <input
        type="checkbox"
        checked={$editor.hitSounds}
        onchange={(e) => setHitSounds((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>Hit sounds</span>
    </label>
    {#if $editor.hitSounds}
      <label class="vol" title="Hit sound volume">
        <span>vol</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={$editor.hitSoundVolume}
          oninput={(e) => setHitSoundVolume(Number((e.currentTarget as HTMLInputElement).value))}
        />
        <span class="mono">{Math.round($editor.hitSoundVolume * 100)}%</span>
      </label>
    {/if}

    <label class="row" title="Render a scrolling waveform behind the chart. May cause performance issues on lower end systems.">
      <input
        type="checkbox"
        checked={$editor.showWaveform}
        onchange={(e) => setShowWaveform((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>Show waveform</span>
    </label>
  </div>

  {#if $activeLevel}
    {@const lvl = $activeLevel as LevelJson}
    <div class="offset-row">
      <span class="label">ScoreOffset ({$editor.offsetInMs ? 'ms' : 's'})</span>
      <input
        type="number"
        step={$editor.offsetInMs ? 1 : 0.001}
        value={offsetDisplayValue(lvl.ScoreOffset)}
        onfocus={() => pushHistory()}
        oninput={(e) => {
          // Only text the store would render back unchanged is applied while typing. "-" reports
          // as "", and "-0" (on the way to "-0.25") parses to 0, which re-rendered the field as
          // "0" and ate the minus sign. The rest is applied on change.
          const raw = (e.currentTarget as HTMLInputElement).value.trim();
          const n = Number(raw);
          if (raw !== '' && Number.isFinite(n) && String(n) === raw) patchScoreOffset(offsetFromInput(n));
        }}
        onchange={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          const n = Number(el.value);
          const next = el.value.trim() !== '' && Number.isFinite(n) ? offsetFromInput(n) : lvl.ScoreOffset;
          patchScoreOffset(next);
          el.value = String(offsetDisplayValue(next));
        }}
      />
      <button class="mini" onclick={() => bumpOffset(lvl, -1)} title="−1ms">−</button>
      <button class="mini" onclick={() => bumpOffset(lvl, +1)} title="+1ms">+</button>
      <label class="ms-toggle" title="Toggle displayed unit">
        <input
          type="checkbox"
          checked={$editor.offsetInMs}
          onchange={(e) => setOffsetInMs((e.currentTarget as HTMLInputElement).checked)}
        />
        <span>ms</span>
      </label>
    </div>
  {/if}

  <div class="resnap">
    <button type="button" onclick={resnapSelected} disabled={selectionCount === 0} title="Snap selected notes' Tick to the current snap division">
      Resnap selected{selectionCount > 0 ? ` (${selectionCount})` : ''}
    </button>
    <button type="button" onclick={resnapAll} disabled={!$activeLevel} title="Snap every note's Tick to the current snap division. Hold/Rush durations are not resnapped.">
      Resnap all
    </button>
  </div>
</div>

<style>
  .options {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    color: var(--fg-dim);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
  .row input[type='checkbox'] {
    margin: 0;
    accent-color: var(--accent);
  }
  .row:hover span {
    color: var(--fg);
  }
  .offset-row {
    display: grid;
    grid-template-columns: 1fr 70px auto auto auto;
    gap: 4px;
    align-items: center;
    margin-top: 4px;
    padding-top: 6px;
    border-top: var(--hairline-soft);
    font-size: 11px;
  }
  .label {
    font-size: 11px;
  }
  .offset-row > input[type='number'] {
    background: var(--bg-2);
    border: var(--hairline);
    color: var(--fg);
    padding: 2px 4px;
    border-radius: 2px;
    font-family: var(--font-mono);
    font-size: 11px;
    min-width: 0;
  }
  .ms-toggle {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 11px;
    cursor: pointer;
    padding-left: 4px;
  }
  .ms-toggle input[type='checkbox'] {
    margin: 0;
    accent-color: var(--accent);
  }
  .ms-toggle:hover span {
    color: var(--fg);
  }
  .mini {
    background: transparent;
    border: var(--hairline-soft);
    color: var(--fg-dim);
    cursor: pointer;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 2px;
  }
  .mini:hover {
    background: var(--bg-3);
    color: var(--fg);
  }
  .resnap {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    margin-top: 4px;
    padding-top: 6px;
    border-top: var(--hairline-soft);
  }
  .resnap button {
    background: var(--bg-2);
    border: var(--hairline);
    color: var(--fg);
    padding: 4px 6px;
    font-size: 11px;
    border-radius: 2px;
    cursor: pointer;
  }
  .resnap button:hover:not(:disabled) {
    background: var(--bg-3);
  }
  .resnap button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .fx {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .vol {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: 20px;
    font-size: 11px;
    color: var(--fg-mute);
  }
  .vol input[type='range'] {
    flex: 1;
    accent-color: var(--accent);
    min-width: 0;
  }
  .vol .mono {
    min-width: 32px;
    text-align: right;
  }
</style>
