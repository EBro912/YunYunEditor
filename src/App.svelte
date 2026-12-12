<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Toolbar from './components/Layout/Toolbar.svelte';
  import SidebarLeft from './components/Layout/SidebarLeft.svelte';
  import SidebarRight from './components/Layout/SidebarRight.svelte';
  import Transport from './components/Layout/Transport.svelte';
  import ChartCanvas from './components/Chart/ChartCanvas.svelte';
  import ChartScrollbar from './components/Chart/ChartScrollbar.svelte';
  import ImportDrop from './components/Modals/ImportDrop.svelte';
  import ExportDialog from './components/Modals/ExportDialog.svelte';
  import AboutDialog from './components/Modals/AboutDialog.svelte';
  import KeybindsDialog from './components/Modals/KeybindsDialog.svelte';

  import { chart, activeLevel, dirtyTick, loadFromImport, setChart, mutateActiveLevel, hasUnsavedWork } from './lib/state/chartStore';
  import { editor, setPlayhead, setTool, setSnapDivision, clearSelection, selectMany, cancelActiveDrag, setAudioReady } from './lib/state/editorStore';
  import { get } from 'svelte/store';
  import { undo, redo, pushHistory, clearHistory } from './lib/state/history';
  import { copySelection, pasteAtPlayhead } from './lib/state/clipboard';
  import { readCurrent, quarantineCurrent, CURRENT_ID, reassignNoteIds } from './lib/storage/drafts';
  import { getAudio, deleteAudio, audioWriteCount } from './lib/storage/audioStore';
  import { deleteImage } from './lib/storage/imageStore';
  import { scheduleAutosave, flushNow, setupBeforeUnloadFlush } from './lib/storage/autosave';
  import { emptySong } from './lib/model/song';
  import type { ImportedMod } from './lib/io/import';
  import { transport } from './lib/audio/engine';
  import { playbackFx } from './lib/audio/playbackFx';
  import { buildTempoMap, secondsToTick, tickToSeconds } from './lib/timing/ticks';
  import { SNAP_DIVISIONS, snapTick, type SnapDivision } from './lib/timing/snap';
  import { mirrorLane, newId, type SingleNote } from './lib/model/notes';
  import { occupiedCells, cellKey, shiftSelectedNotes } from './lib/model/occupancy';

  let exportOpen = $state(false);
  let aboutOpen = $state(false);
  let keybindsOpen = $state(false);
  let importer: ImportDrop | null = $state(null);
  let centerEl: HTMLElement | null = $state(null);
  let centerHeight = $state(0);

  let currentSec = $state(0);
  let durationSec = $state(0);
  let playing = $state(false);
  let raf = 0;

  // 'superseded' = a newer load or an unload replaced this one mid-decode; whoever replaced it
  // owns durationSec / audioReady now, so this call must not touch them.
  async function loadAudioFromBytes(bytes: ArrayBuffer): Promise<'ok' | 'failed' | 'superseded'> {
    try {
      const installed = await transport.load(bytes);
      if (!installed) return 'superseded';
      durationSec = transport.duration();
      // transport.isLoaded() isn't reactive; mirror it into editorStore for UI that needs to
      // react to audio availability (e.g. the Detect BPM button).
      setAudioReady(true);
      return 'ok';
    } catch (err: any) {
      console.error('audio decode failed', err);
      alert(`Audio decode failed: ${err?.message ?? err}\n\nNote: Safari does not decode .ogg Vorbis natively. Use Chrome or Firefox.`);
      transport.unload();
      durationSec = 0;
      setAudioReady(false);
      return 'failed';
    }
  }

  // Convert songSeconds → playheadTick on each frame while playing.
  function tick() {
    const snap = transport.snapshot();
    currentSec = snap.songSeconds;
    playing = snap.playing;
    durationSec = snap.durationSeconds;
    const lvl = $activeLevel;
    if (lvl) {
      const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
      if (snap.playing) {
        const t = secondsToTick(snap.songSeconds, map, lvl.ScoreOffset);
        setPlayhead(Math.max(0, t));
      }
      // Drive the metronome / hit-sound scheduler. pump() no-ops while paused but still flushes
      // anything it had queued (the transport epoch bumps on pause/seek), so call it every frame.
      const ed = $editor;
      playbackFx.pump({
        level: lvl,
        tempoMap: map,
        songSeconds: snap.songSeconds,
        metronome: ed.metronome,
        metronomeVolume: ed.metronomeVolume,
        hitSounds: ed.hitSounds,
        hitSoundVolume: ed.hitSoundVolume,
      });
    } else {
      // No active level → pump() won't run, so it can't observe an epoch bump from an
      // unload/new-project. Flush directly so a queued looped sustain can't outlive the chart.
      playbackFx.flush();
    }
    raf = requestAnimationFrame(tick);
  }

  onMount(() => {
    setupBeforeUnloadFlush();
    // Persisted playback rate lives on editorStore (restored from localStorage at module load).
    // Push it into the transport so the first play() picks it up.
    transport.setPlaybackRate(get(editor).playbackRate);
    raf = requestAnimationFrame(tick);
    if (centerEl) {
      centerHeight = centerEl.getBoundingClientRect().height;
      const ro = new ResizeObserver(() => {
        if (centerEl) centerHeight = centerEl.getBoundingClientRect().height;
      });
      ro.observe(centerEl);
      // ResizeObserver lifecycle is tied to the App component; it is cleaned up implicitly when
      // the document is torn down. No explicit disconnect needed for a top-level singleton.
    }
    // Try to restore the current draft. This must stay synchronous: the chart lives in
    // localStorage, and awaiting IndexedDB first left the blank starting chart in the store long
    // enough for autosave (or a quick second reload's beforeunload) to write it over the saved
    // one. The audio and icon bytes are picked up from IndexedDB afterwards by the rehydrate
    // effect below and by the Song panel.
    try {
      const cur = readCurrent();
      if (cur) {
        reassignNoteIds(cur);
        const mod: ImportedMod = {
          song: cur.song,
          levels: new Map(Object.entries(cur.levels)),
          audio: { filename: cur.song.Audio || 'audio.ogg', mime: 'audio/ogg', bytes: new ArrayBuffer(0) },
          icon: null,
          modFolderName: cur.song.ID || 'mod',
          warnings: [],
        };
        // Mark the autoloaded cache as dirty: it's unsaved work that lives only in localStorage.
        // A subsequent draft load would clobber it, so the Drafts panel needs to prompt.
        loadFromImport(mod, { dirty: true });
      }
    } catch (err) {
      // A working copy that parses but can't be applied (damaged or hand-edited storage) used to
      // throw out of here before `restored` was set, which left autosave off for the whole
      // session with no sign of it. Start blank instead, and set the damaged copy aside first:
      // the next autosave replaces it.
      console.error('autosave restore failed', err);
      const kept = quarantineCurrent();
      setChart({ song: emptySong(), levels: {}, activeLevelPath: null });
      alert(
        'Your autosaved project could not be restored because its saved data is damaged. A blank project was started.' +
          (kept ? `\n\nThe damaged data was kept in this browser's local storage under "${kept}".` : ''),
      );
    }
    // First run (no saved draft) starts with an empty song; the user can import a .zip to populate.
    clearHistory();
    restored = true;
  });

  onDestroy(() => {
    if (raf) cancelAnimationFrame(raf);
    // rAF is already cancelled, so tick()/pump() won't run again to flush — do it explicitly
    // before tearing down the transport.
    playbackFx.flush();
    transport.unload();
  });

  // Whenever the chart's audio bytes change, rehydrate the transport. Every path that changes
  // them (zip/.ogg import, draft load, the startup restore) writes IndexedDB and then bumps
  // dirtyTick, so this effect is the one place audio gets loaded — watch the IndexedDB key
  // indirectly via dirtyTick + audio fetch.
  // Dedupe by filename + byteLength AND transport.isLoaded(): newProject and decode failures call
  // transport.unload() externally, and without the isLoaded check the stale key would block a
  // legitimate re-import of the same file (player gets stuck at 0:00 / 0:00).
  let lastAudioKey = $state('');
  // This effect re-runs on every chart edit, and transport.isLoaded() is false both while a decode
  // is in flight and after one fails. Without these two keys each edit made during a decode
  // started another decode of the same bytes, and audio the browser can't decode re-alerted on
  // every edit (and again on every reload, since the bytes stay in IndexedDB).
  let loadingAudioKey = '';
  let failedAudioKey = '';
  $effect(() => {
    void $dirtyTick;
    void $chart.song.Audio;
    void (async () => {
      const audio = await getAudio(CURRENT_ID).catch(() => undefined);
      if (!audio || audio.bytes.byteLength === 0) {
        if (transport.isLoaded() || loadingAudioKey) {
          transport.unload();
          durationSec = 0;
          setAudioReady(false);
        }
        lastAudioKey = '';
        loadingAudioKey = '';
        failedAudioKey = '';
        return;
      }
      // The write count is part of the key so that importing the same undecodable file again is
      // a new attempt (and a new alert) rather than silence; plain chart edits don't write audio.
      const key = `${audio.filename}::${audio.bytes.byteLength}::${audioWriteCount(CURRENT_ID)}`;
      if (key === loadingAudioKey || key === failedAudioKey) return;
      if (key === lastAudioKey && transport.isLoaded()) return;
      lastAudioKey = key;
      loadingAudioKey = key;
      // Not ready while the new audio decodes: this also bumps audioVersion, so a Detect BPM
      // result from the previous song can't be applied to this one during the decode.
      setAudioReady(false);
      const result = await loadAudioFromBytes(audio.bytes);
      if (loadingAudioKey === key) loadingAudioKey = '';
      if (result === 'failed') failedAudioKey = key;
      else if (result === 'ok') failedAudioKey = '';
    })();
  });

  // Each level has its own tempo map and ScoreOffset, so the same tick is a different moment of
  // the song in another level. On a level switch keep the audio position and re-derive the tick,
  // or the canvas shows one place while the time readout and scrollbar show another. (While
  // playing, the rAF loop already does this every frame.)
  let lastLevelPath: string | null = null;
  $effect(() => {
    const path = $chart.activeLevelPath;
    if (path === lastLevelPath) return;
    lastLevelPath = path;
    const lvl = path ? $chart.levels[path] : null;
    if (!lvl || !transport.isLoaded() || transport.isPlaying()) return;
    const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
    setPlayhead(Math.max(0, secondsToTick(transport.songSeconds(), map, lvl.ScoreOffset)));
  });

  // Set once onMount has put the saved chart (if any) into the store. Until then the store holds
  // the blank starting chart, and autosaving that would overwrite the saved one.
  let restored = $state(false);

  // Autosave on every dirty tick.
  $effect(() => {
    void $dirtyTick;
    const c = $chart;
    if (!restored || !c.song) return;
    scheduleAutosave({ song: c.song, levels: c.levels });
  });

  async function newProject() {
    // New wipes the chart, the stored audio/icon and the undo history, and autosave then
    // overwrites the working copy — nothing brings it back, so ask first (as draft load does).
    if (hasUnsavedWork() && !confirm('Starting a new project will discard your current unsaved work. Continue?')) {
      return;
    }
    flushNow();
    // Drop the IDB audio first — otherwise the audio rehydrate $effect (triggered by setChart's
    // dirtyTick bump) finds the leftover bytes and reloads them straight back into the transport.
    await deleteAudio(CURRENT_ID).catch(() => undefined);
    await deleteImage(CURRENT_ID).catch(() => undefined);
    setChart({ song: emptySong(), levels: {}, activeLevelPath: null });
    // History snapshots are chart-only; an undo across a project swap would restore the previous
    // chart against the new (empty) audio. Drop history so undo can't desync them.
    clearHistory();
    transport.unload();
    playbackFx.flush();
    durationSec = 0;
    setAudioReady(false);
  }

  // The tick the transport's current position corresponds to in the active level.
  function tickAtTransport(): number | null {
    const lvl = $activeLevel;
    if (!lvl) return null;
    const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
    return Math.max(0, secondsToTick(transport.songSeconds(), map, lvl.ScoreOffset));
  }

  function play() {
    // Re-seek from the playhead only when it has been moved off the transport's position (the
    // paths that move it without seeking, e.g. with no audio loaded yet). Re-seeking every time
    // made the audio before a positive ScoreOffset unreachable from pause — tick 0 maps to
    // ScoreOffset seconds, never to 0 — and rewound every resume by up to a frame.
    const lvl = $activeLevel;
    const at = tickAtTransport();
    if (lvl && at !== $editor.playheadTick) {
      const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
      transport.seek(tickToSeconds($editor.playheadTick, map, lvl.ScoreOffset));
    }
    transport.play();
  }
  function pause() {
    transport.pause();
    // The playhead was last set by the previous animation frame; put it where the audio stopped.
    const at = tickAtTransport();
    if (at !== null) setPlayhead(at);
  }
  function seekStart() {
    setPlayhead(0);
    transport.seek(0);
  }
  function seekEnd() {
    const lvl = $activeLevel;
    if (!lvl) return;
    const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
    transport.seek(transport.duration());
    // Clamp like the other seek paths — a ScoreOffset larger than the audio duration would
    // otherwise land the playhead on a negative tick.
    setPlayhead(Math.max(0, secondsToTick(transport.duration(), map, lvl.ScoreOffset)));
  }
  function seekToSec(sec: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const dur = transport.duration();
    const clamped = Math.max(0, Math.min(dur, sec));
    transport.seek(clamped);
    const map = buildTempoMap(lvl.InitBpm, lvl.BpmChangeEvents);
    setPlayhead(Math.max(0, secondsToTick(clamped, map, lvl.ScoreOffset)));
  }

  // Coarsest first, by tick size — "[" and "]" step through this. Listing by label put the
  // triplet divisions between the straight ones, so "coarser" from 1/8 landed on the finer 1/6.
  const SNAP_LIST = (Object.keys(SNAP_DIVISIONS) as SnapDivision[]).sort(
    (a, b) => SNAP_DIVISIONS[b] - SNAP_DIVISIONS[a],
  );

  const LAYOUT_CHARS = new Set(['[', ']', '<', '>', ',', '.', '?']);

  // Controls that take typed text keep their keystrokes. Checkboxes, sliders and buttons don't:
  // counting every <input> as a text field left Space and all other shortcuts dead after clicking
  // a toggle or dragging a slider, until something else was clicked.
  const NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'image']);
  function isTextEntry(el: HTMLElement | null): boolean {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true;
    return el.tagName === 'INPUT' && !NON_TEXT_INPUT_TYPES.has((el as HTMLInputElement).type);
  }

  function nudgeSelectionByBeatFraction(num: 1, den: number, sign: -1 | 1) {
    void num;
    const ids = new Set($editor.selection);
    if (ids.size === 0) return;
    const lvl = $activeLevel;
    if (!lvl) return;
    const dTick = sign * Math.round(480 / den);
    const next = shiftSelectedNotes(lvl, ids, dTick, 0, { preventDuplicates: $editor.preventDuplicates });
    // null = the nudge would stack notes onto occupied cells — block it entirely.
    if (!next) return;
    pushHistory();
    mutateActiveLevel(() => next);
  }

  function deleteSelection() {
    const ids = new Set($editor.selection);
    if (ids.size === 0) return;
    pushHistory();
    mutateActiveLevel((lvl) => ({
      ...lvl,
      SingleNotes: lvl.SingleNotes.filter((n) => !n.id || !ids.has(n.id)),
      HoldNotes: lvl.HoldNotes.filter((n) => !n.id || !ids.has(n.id)),
      RushNotes: lvl.RushNotes.filter((n) => !n.id || !ids.has(n.id)),
    }));
    clearSelection();
  }

  function onKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    const inField = isTextEntry(target);

    if (e.key === 'Escape' && inField) {
      (target as HTMLElement).blur();
      return;
    }

    if (inField) {
      // Let inputs handle their own keys (incl. native undo). Only intercept truly global shortcuts below if needed.
      return;
    }

    // Dialogs don't trap focus, so when a dialog is open but focus sits on the body, keystrokes
    // would fall through to the global shortcuts below and edit the chart behind it (SDKL placing
    // notes, Delete removing the selection, Space starting playback). Swallow everything except
    // Escape, which closes the topmost dialog.
    if (exportOpen || aboutOpen || keybindsOpen) {
      if (e.key === 'Escape') {
        if (keybindsOpen) keybindsOpen = false;
        else if (aboutOpen) aboutOpen = false;
        else exportOpen = false;
      }
      return;
    }
    if (e.key === 'Escape') {
      // No dialog open: abandon any in-progress canvas drag (marquee/move/placement).
      cancelActiveDrag();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && e.shiftKey) ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y')) {
      e.preventDefault();
      redo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushNow();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      exportOpen = true;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      importer?.pickFile();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copySelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      pasteAtPlayhead();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const lvl = $activeLevel;
      if (lvl) {
        selectMany([...lvl.SingleNotes, ...lvl.HoldNotes, ...lvl.RushNotes].flatMap((n) => (n.id ? [n.id] : [])));
      }
      return;
    }

    // Everything below is a bare-key shortcut. With a modifier held it is the browser's (Ctrl+D,
    // Ctrl+L, Alt+D, Ctrl+K…) — without this they placed notes and swallowed the browser action.
    // Punctuation is the exception: it is matched by the character typed, and many layouts only
    // reach [ ] < > through Option (macOS) or AltGr (which Windows reports as Ctrl+Alt). There the
    // modifier is part of typing the key, not a chord.
    const typedWithAlt = e.altKey && !e.metaKey && LAYOUT_CHARS.has(e.key);
    if ((e.ctrlKey || e.metaKey || e.altKey) && !typedWithAlt) return;

    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (transport.isPlaying()) pause();
      else play();
      return;
    }
    if (e.key === 'Home') { e.preventDefault(); seekStart(); return; }
    if (e.key === 'End') { e.preventDefault(); seekEnd(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelection();
      return;
    }
    if (e.key === '1') { setTool('single'); return; }
    if (e.key === '2') { setTool('hold'); return; }
    if (e.key === '3') { setTool('rush'); return; }
    if (e.key === '4') { setTool('eraser'); return; }
    if (e.key.toLowerCase() === 'v') { setTool('select'); return; }
    // SDKL → lanes 2..5 at the playhead. Matches in-game keybinds. S replaces the previous
    // snap-toggle hotkey since the snap checkbox in the transport bar covers that intent.
    if (e.key.toLowerCase() === 's') { e.preventDefault(); placeSingleAtPlayhead(2); return; }
    if (e.key.toLowerCase() === 'd') { e.preventDefault(); placeSingleAtPlayhead(3); return; }
    if (e.key.toLowerCase() === 'k') { e.preventDefault(); placeSingleAtPlayhead(4); return; }
    if (e.key.toLowerCase() === 'l') { e.preventDefault(); placeSingleAtPlayhead(5); return; }
    if (e.key === '[' || e.key === ']') {
      const dir = e.key === '[' ? -1 : 1;
      const arr = SNAP_LIST;
      const i = arr.indexOf($editor.snapDivision);
      const next = arr[Math.max(0, Math.min(arr.length - 1, i + dir))];
      setSnapDivision(next);
      return;
    }
    if (e.key === ',') { nudgeSelectionByBeatFraction(1, snapDenom($editor.snapDivision), -1); return; }
    if (e.key === '.') { nudgeSelectionByBeatFraction(1, snapDenom($editor.snapDivision), +1); return; }
    if (e.key === '<') { nudgeSelectionByBeatFraction(1, 1, -1); return; }
    if (e.key === '>') { nudgeSelectionByBeatFraction(1, 1, +1); return; }
    if (e.key === '?') { e.preventDefault(); keybindsOpen = true; return; }
  }

  function snapDenom(d: SnapDivision): number {
    return Math.round(480 / SNAP_DIVISIONS[d]);
  }

  // SDKL key handler: drop a single note at the current playhead tick in the given lane. Snaps
  // when snap is enabled, respects preventDuplicates, mirrors when mirrorPlacement is on. Matches
  // in-game keybinds so muscle memory carries over for chart authors.
  function placeSingleAtPlayhead(lane: number) {
    const lvl = $activeLevel;
    if (!lvl) return;
    const tick = $editor.snapEnabled
      ? Math.max(0, snapTick($editor.playheadTick, lvl.InitTimeSignature, lvl.TimeSignature, $editor.snapDivision))
      : Math.max(0, $editor.playheadTick);
    const mirror = $editor.mirrorPlacement ? mirrorLane(lane) : null;
    const occupied = $editor.preventDuplicates ? occupiedCells(lvl) : null;
    const primaryBlocked = !!occupied && occupied.has(cellKey(tick, lane));
    const mirrorBlocked = mirror != null && !!occupied && occupied.has(cellKey(tick, mirror));
    if (primaryBlocked && (mirror == null || mirrorBlocked)) return;
    pushHistory();
    mutateActiveLevel((l) => {
      const adds: SingleNote[] = [];
      if (!primaryBlocked) adds.push({ id: newId(), Tick: tick, Lane: lane, Type: 0 } as SingleNote);
      if (mirror != null && !mirrorBlocked && mirror !== lane) {
        adds.push({ id: newId(), Tick: tick, Lane: mirror, Type: 0 } as SingleNote);
      }
      return { ...l, SingleNotes: [...l.SingleNotes, ...adds] };
    });
  }
</script>

<svelte:window on:keydown={onKeydown} />

<div class="app">
  <Toolbar
    onNew={newProject}
    onImport={() => importer?.pickFile()}
    onImportAudio={() => importer?.pickAudio()}
    onExport={() => (exportOpen = true)}
    onAbout={() => (aboutOpen = true)}
    onKeybinds={() => (keybindsOpen = true)}
  />

  <div class="body">
    <SidebarLeft />
    <main class="center" bind:this={centerEl}>
      <ChartCanvas />
      <ChartScrollbar
        currentSec={currentSec}
        durationSec={durationSec}
        pixelsPerSecond={$editor.pixelsPerSecond}
        canvasHeight={centerHeight}
        onSeek={seekToSec}
      />
    </main>
    <SidebarRight />
  </div>

  <Transport
    {currentSec}
    {durationSec}
    {playing}
    onPlay={play}
    onPause={pause}
    onSeekStart={seekStart}
    onSeekEnd={seekEnd}
  />
</div>

<ImportDrop bind:this={importer} />
<ExportDialog open={exportOpen} onClose={() => (exportOpen = false)} />
<AboutDialog open={aboutOpen} onClose={() => (aboutOpen = false)} />
<KeybindsDialog open={keybindsOpen} onClose={() => (keybindsOpen = false)} />

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--bg-1);
  }
  .body {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .center {
    flex: 1;
    display: flex;
    flex-direction: row;
    min-width: 0;
    background: var(--bg-1);
  }
</style>
