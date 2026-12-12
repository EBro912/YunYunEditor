<script lang="ts">
  interface Props {
    open: boolean;
    onClose: () => void;
  }
  const { open, onClose }: Props = $props();

  const version = __APP_VERSION__;

  interface ChangelogEntry {
    version: string;
    date?: string;
    changes: string[];
  }

  const changelog: ChangelogEntry[] = [
    {
      version: '0.6.0',
      changes: [
        'Added support for the new "Preview start" field (PreviewTime), which sets where the in-game song preview begins. Type a time in seconds or use "Set from playhead". Requires YunYunLoader 1.5.0 or newer; older loaders ignore it.',
        'The selection box now stays attached to the chart while scrolling or zooming mid-drag, so you can box-select more than one screen of notes.',
        'Starting a new project or importing a mod now asks before discarding unsaved work.',
        'Export now checks that the audio and icon files are actually present, and no longer exports a Difficulty or icon reference the game would reject.',
        'Fixed a reload shortly after opening the editor being able to overwrite the autosaved audio, and an endless error popup when the saved audio could not be decoded.',
        'Fixed moving a group of notes against the start of the chart or the edge lanes squashing them together.',
        'Fixed clicking a note in a multi-selection deselecting the others, which made dragging a group impossible.',
        'Fixed right and middle mouse clicks placing notes, and a drag getting stuck after the mouse button was released outside the window.',
        'Fixed the playhead keeping its old position after loading a different project or switching levels.',
        'Fixed browser shortcuts such as Ctrl+D and Ctrl+L placing notes, and keyboard shortcuts stopping after clicking a checkbox or slider.',
        'Fixed "[" and "]" stepping through snap divisions out of order, and "<" / ">" nudging by a quarter beat instead of a full beat.',
        'Fixed Escape not closing dialogs.',
        'Fixed number fields (BPM, time signature, Difficulty, offset) rewriting themselves while typing, and the offset field refusing a minus sign.',
        'Fixed deleting an event right after editing its tick removing the wrong event.',
        'Fixed the audio before a positive offset being unreachable from pause.',
        'Fixed hold and rush hit sounds going silent after seeking, pausing or changing speed mid-note.',
        'Fixed the zoom buttons jumping the wrong way beyond the preset range, and unmute returning to full volume.',
        'Fixed a stale "Detect BPM" result staying on screen after loading different audio.',
        'Fixed undo and redo not marking the project as changed.',
        'Updated dependencies.',
      ],
    },
    {
      version: '0.5.0',
      changes: [
        'Added drag-select. With the Select tool, drag on empty space to box-select notes. Hold Shift to add to the current selection, or press Ctrl+A to select everything.',
        'Added a Note Counts panel showing per-type and total note counts for the active level.',
        'Added automatic BPM detection. The "Detect BPM" button in the Events BPM tab estimates the tempo from the loaded audio.',
        '"Prevent duplicate notes" now also covers dragging, nudging, and pasting. Imports now clean up already-stacked notes, and Export now warns if any stacks remain.',
        'Export now warns about notes that start after the audio ends.',
        'Fixed keyboard shortcuts triggering behind open dialogs.',
        'Fixed pasting near the end of the song creating zero-length notes piled on the final tick.',
        'Fixed undo during a drag corrupting the chart, and clicking into a field wiping the redo stack.',
        "Fixed editing a BPM or Time Signature event's Tick onto another event silently disabling it.",
        'Fixed imported charts with invalid BPM values rendering a blank canvas.',
        'Fixed the song icon preview flickering (and the panels below it jumping) while editing notes.',
        'Autosave now warns instead of silently stopping when browser storage is full.',
        'Fixed hit sounds being too loud by lowering the internal default volume.',
      ],
    },
    {
      version: '0.4.1',
      changes: [
        'Added support for the new "List Artist" field, shown beneath the song title in the in-game song list.',
        'Added support for the new "Icon" field, an optional song icon (.png or .jpg) that displays in-game when the song is selected.',
      ],
    },
    {
      version: '0.4.0',
      changes: [
        'Added a toggleable metronome with an adjustable volume, consisting of simple blips with a special blip on each downbeat.',
        'Added toggleable hit sounds utilizing the real in-game sounds, with an adjustable volume.',
        'Added a toggleable scrolling waveform display behind the chart.',
        'Added timeline markers for adding reminders or notes on the chart in the Events section. These are editor-only and persist in drafts, but are not exported.',
        'Fixed BPM and Tick values being able to go negative.',
      ],
    },
    {
      version: '0.3.0',
      changes: [
        'Added an Options panel with toggles for preventing duplicate notes, locking notes, mirroring placement, and note snapping.',
        'Moved the ScoreOffset section to the new Options panel with a new \'ms\' toggle to display the ScoreOffset in milliseconds.',
        'Added a playback speed slider.',
        'Added S/D/K/L keybinds to place a single note in each respective lane at the playhead.',
        'Added a keybinds dialog accessible from the toolbar or the ? key.',
        'A level will now be auto-created when an .ogg is dropped into a fresh project.',
        'Added a confirmation prompt for deleting levels (can still be undone with Ctrl+Z).',
        'Added collapsible panel headers on both sidebars.',
        'Zoom now displays as a percentage with direct numeric input.',
        'Inverted the scrollbar to match the playfield direction.',
        'Fixed 1/16th Hold and Rush note tails not ending exactly on the beat grid.',
        'Fixed notes drifting off the snap grid when dragged.',
      ],
    },
    {
      version: '0.2.2',
      changes: [
        'Added dropdowns for selecting a level. If a level slot is already taken, a swap prompt will appear.',
        'Events now spawn relative to the current scroll position rather than the next valid TPQN from zero ticks.',
        'Fixed levels being able to go above five.',
        'Fixed levels being able to have the same level number.',
        'Improved visibilty of the level add section being disabled when level slots are full.',
      ],
    },
    {
      version: '0.2.1',
      changes: [
        'Added copy / paste for selected notes (Ctrl+C / Ctrl+V). Pasted notes anchor to the playhead and preserve relative timing.',
        'Loading a draft now prompts for confirmation when you have unsaved work.',
        'Fixed long Hold and Rush notes disappearing when their tail scrolled off the top of the screen.',
      ],
    },
    {
      version: '0.2.0',
      changes: [
        'Added a volume slider to the transport bar (persists across sessions).',
        'Added a vertical chart scrollbar with jump-to-start / jump-to-end controls.',
        'Added this About dialog with version info and changelog.',
        'Various bugfixes and improvements.',
      ],
    },
    {
      version: '0.1.0',
      changes: [
        'Initial public release: import / edit / export YunYunLoader mods entirely in the browser.',
        'Drafts panel with up to 20 saved local sessions.',
      ],
    },
  ];
</script>

{#if open}
  <div
    class="backdrop"
    onclick={onClose}
    onkeydown={(e) => e.key === 'Escape' && onClose()}
    role="button"
    tabindex="-1"
  >
    <div
      class="dialog"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        // Escape has to reach the backdrop's close handler; stopping it here meant Esc did nothing
        // as soon as focus was anywhere inside the dialog.
        if (e.key !== 'Escape') e.stopPropagation();
      }}
      role="dialog"
      aria-labelledby="about-title"
      tabindex="-1"
    >
      <header>
        <h3 id="about-title">About</h3>
        <button class="close" onclick={onClose} aria-label="Close">×</button>
      </header>

      <section class="intro">
        <div class="title-row">
          <span class="app-name">YunYunEditor</span>
          <span class="version mono">v{version}</span>
        </div>
        <p>
          A web-based visual chart editor for
          <a href="https://github.com/EBro912/YunYunLoader" target="_blank" rel="noopener noreferrer">YunYunLoader</a>
          mods. Runs entirely in your browser; no account, no ads.
          Your work is autosaved locally and can be exported as a YunYunLoader-ready mod in a single click.
        </p>
      </section>

      <section>
        <h4>Changelog</h4>
        <div class="changelog">
          {#each changelog as entry}
            <div class="entry">
              <div class="entry-head">
                <span class="entry-ver mono">v{entry.version}</span>
                {#if entry.date}
                  <span class="entry-date dim">{entry.date}</span>
                {/if}
              </div>
              <ul>
                {#each entry.changes as line}
                  <li>{line}</li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      </section>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.6);
    display: grid;
    place-items: center;
    z-index: 50;
  }
  .dialog {
    background: var(--bg-1);
    border: var(--hairline);
    padding: var(--sp-4);
    width: 480px;
    max-width: 90vw;
    max-height: 80vh;
    overflow-y: auto;
    border-radius: 4px;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h3 {
    margin: 0;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--fg-dim);
  }
  .close {
    background: transparent;
    border: none;
    color: var(--fg-mute);
    font-size: 18px;
    cursor: pointer;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    border-top: var(--hairline-soft);
    padding-top: var(--sp-2);
  }
  section:first-of-type {
    border-top: none;
    padding-top: 0;
  }
  h4 {
    margin: 0;
    font-size: 11px;
    color: var(--fg-mute);
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
  p {
    margin: 0;
    color: var(--fg);
    font-size: 13px;
    line-height: 1.5;
  }
  p.dim {
    color: var(--fg-dim);
    font-size: 12px;
  }
  a {
    color: var(--accent);
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }
  .title-row {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .app-name {
    font-size: 16px;
    font-weight: 600;
  }
  .version {
    color: var(--fg-mute);
    font-size: 12px;
  }
  .changelog {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .entry {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .entry-head {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
  }
  .entry-ver {
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
  }
  .entry-date {
    font-size: 11px;
  }
  .entry ul {
    margin: 0;
    padding-left: var(--sp-4);
    color: var(--fg);
    font-size: 13px;
    line-height: 1.5;
  }
  .entry li {
    margin: 2px 0;
  }
</style>
