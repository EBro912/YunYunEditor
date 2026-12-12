import type { SongJson } from '../model/song';
import { emptySong, normalizeSong } from '../model/song';
import type { LevelJson } from '../model/level';
import { stripId } from '../model/notes';
import { newId } from '../model/notes';
import { deleteAudio } from './audioStore';
import { deleteImage } from './imageStore';

const INDEX_KEY = 'yyedit.drafts.v1';
const CHART_KEY = (id: string) => `yyedit.draft.${id}.chart`;

export interface DraftMeta {
  id: string;
  name: string;
  updatedAt: number;
  songId: string;
}

export interface DraftChart {
  song: SongJson;
  // levels keyed by Path
  levels: Record<string, LevelJson>;
}

export function listDrafts(): DraftMeta[] {
  const raw = localStorage.getItem(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as DraftMeta[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIndex(items: DraftMeta[]): void {
  localStorage.setItem(INDEX_KEY, JSON.stringify(items));
}

export function readDraft(id: string): DraftChart | null {
  const raw = localStorage.getItem(CHART_KEY(id));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DraftChart;
    // mostRecentTsTick() and the bar-line walker assume timing event arrays are sorted by Tick.
    // A draft autosaved mid-edit (before the blur-time sort in EventEditor) or hand-edited
    // localStorage may not be — sort defensively on read, same as zip import does.
    for (const lvl of Object.values(parsed.levels ?? {})) {
      lvl.BpmChangeEvents?.sort((a, b) => a.Tick - b.Tick);
      lvl.TimeSignature?.sort((a, b) => a.Tick - b.Tick);
      lvl.PhaseChangeEvents?.sort((a, b) => a.Tick - b.Tick);
    }
    // Drafts/current autosaves written by an older editor carry no ListArtist/Icon/PreviewTime.
    // Normalize here (same coercion as zip import) so a revived draft can't export a song.json
    // missing a field the loader rejects.
    return { ...parsed, song: normalizeSong(parsed.song ?? emptySong()) };
  } catch {
    return null;
  }
}

export function writeDraft(id: string, chart: DraftChart): void {
  // Strip in-memory uuids before writing to localStorage so a reload doesn't drift ids around.
  const cleaned: DraftChart = {
    song: chart.song,
    levels: Object.fromEntries(
      Object.entries(chart.levels).map(([k, lvl]) => [
        k,
        {
          ...lvl,
          SingleNotes: lvl.SingleNotes.map(stripId),
          HoldNotes: lvl.HoldNotes.map(stripId),
          ShiftNotes: lvl.ShiftNotes.map(stripId),
          RushNotes: lvl.RushNotes.map(stripId),
        },
      ]),
    ) as DraftChart['levels'],
  };
  localStorage.setItem(CHART_KEY(id), JSON.stringify(cleaned));
}

export function reassignNoteIds(chart: DraftChart): DraftChart {
  for (const lvl of Object.values(chart.levels)) {
    for (const n of lvl.SingleNotes) n.id = newId();
    for (const n of lvl.HoldNotes) n.id = newId();
    for (const n of lvl.ShiftNotes) n.id = newId();
    for (const n of lvl.RushNotes) n.id = newId();
  }
  return chart;
}

export function upsertDraftMeta(meta: DraftMeta): void {
  const all = listDrafts();
  const i = all.findIndex((d) => d.id === meta.id);
  if (i >= 0) all[i] = meta;
  else all.push(meta);
  writeIndex(all);
}

export async function deleteDraft(id: string): Promise<void> {
  const all = listDrafts().filter((d) => d.id !== id);
  writeIndex(all);
  localStorage.removeItem(CHART_KEY(id));
  await deleteAudio(id).catch(() => undefined);
  await deleteImage(id).catch(() => undefined);
}

// "Current" is the always-live working draft. Survives reload even if the user never explicitly saves.
export const CURRENT_ID = '__current__';

export function readCurrent(): DraftChart | null {
  return readDraft(CURRENT_ID);
}

export function writeCurrent(chart: DraftChart): void {
  writeDraft(CURRENT_ID, chart);
}

// Copies the raw working copy to a side key and returns that key (null if there was nothing to
// keep or no room for it). For a working copy that failed to restore, since autosave overwrites it.
export function quarantineCurrent(): string | null {
  const raw = localStorage.getItem(CHART_KEY(CURRENT_ID));
  if (raw === null) return null;
  const key = `${CHART_KEY(CURRENT_ID)}.unreadable`;
  try {
    localStorage.setItem(key, raw);
    return key;
  } catch {
    return null;
  }
}

export function newDraftId(): string {
  return newId();
}

export const DRAFT_LIMIT = 20;
