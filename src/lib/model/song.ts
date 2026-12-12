// Mirrors YunYunLoader/ModdedScoreData.cs and ModdedLevelData.cs (the JSON-faced fields).
// The loader rejects ANY null field via reflection, so non-emptiness here is load-bearing.

export interface SongLevelRef {
  Editor: string;
  Difficulty: number;
  Path: string;
}

// ListArtist and Icon were added in YunYunLoader v1.2.0 — older mods don't carry them. Unlike the
// strict string fields above (ID..Arranger), parseSongJson coerces these to "" instead of
// hard-rejecting so pre-1.2.0 mods still import; export validation flags an empty ListArtist.
// Icon is optional (a .png/.jpg/.jpeg filename, "" when unset) and its bytes follow the audio
// lifecycle (zip → IndexedDB → drafts → export).
// PreviewTime (loader v1.5.0) is where the song-select preview starts, in seconds into the audio
// file. The loader only honours it when 0 < PreviewTime < audio length and otherwise previews
// from the start; older loaders ignore the key. It is a C# float, so it must never be null.
export interface SongJson {
  ID: string;
  Audio: string;
  Title: string;
  Artist: string;
  ListArtist: string;
  Lyricist: string;
  Composer: string;
  Arranger: string;
  Icon: string;
  PreviewTime: number;
  Levels: SongLevelRef[];
}

// No song is a day long. The bound keeps absurd input (1e21 typed into the field) inside the range
// JavaScript prints as plain digits; past it the value would reach song.json in exponent form.
export const MAX_PREVIEW_TIME = 86400;

// Anything that isn't a usable preview position (missing, non-numeric, NaN, negative) becomes 0,
// which the loader reads as "preview from the start". Rounded to milliseconds so float noise from
// tick→seconds math doesn't end up in song.json.
export function normalizePreviewTime(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 0;
  return Math.min(MAX_PREVIEW_TIME, Math.round(v * 1000) / 1000);
}

// The loader reads Difficulty into a C# int: null or a fractional value fails the whole song.json
// parse. The game shows it as a star rating from 1 to 20.
export function clampDifficulty(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(20, n));
}

// Single source of truth for the lenient coercion of fields added after the first loader release.
// Any path that revives a SongJson from outside the editor — zip import (parseSongJson) or a
// persisted draft/current autosave (readDraft) — must run it through here: drafts written by an
// older editor carry no ListArtist/Icon/PreviewTime, and JSON.stringify drops `undefined`, so an
// un-normalized song exports a song.json missing a field the loader rejects. validateForExport
// remains the gate for an *empty* ListArtist. The object is rebuilt key by key so a revived draft
// serializes in the same order as a fresh project.
export function normalizeSong(raw: SongJson): SongJson {
  return {
    ID: raw.ID,
    Audio: raw.Audio,
    Title: raw.Title,
    Artist: raw.Artist,
    ListArtist: typeof raw.ListArtist === 'string' ? raw.ListArtist : '',
    Lyricist: raw.Lyricist,
    Composer: raw.Composer,
    Arranger: raw.Arranger,
    Icon: typeof raw.Icon === 'string' ? raw.Icon : '',
    PreviewTime: normalizePreviewTime(raw.PreviewTime),
    Levels: raw.Levels,
  };
}

export function emptySong(): SongJson {
  return {
    ID: '',
    Audio: '',
    Title: '',
    Artist: '',
    ListArtist: '',
    Lyricist: '',
    Composer: '',
    Arranger: '',
    Icon: '',
    PreviewTime: 0,
    Levels: [],
  };
}
