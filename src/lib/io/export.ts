import JSZip from 'jszip';
import type { SongJson } from '../model/song';
import type { LevelJson } from '../model/level';
import { stripId } from '../model/notes';
import { validateForExport, type ValidationIssue } from './validate';

export interface ExportInput {
  song: SongJson;
  // Keyed by level Path (matches each Levels[].Path entry).
  levels: Map<string, LevelJson>;
  audio: { filename: string; bytes: ArrayBuffer } | null;
  // Optional cosmetic asset — null when the song has no Icon.
  icon: { filename: string; bytes: ArrayBuffer } | null;
  modFolderName: string;
  // When provided, validation warns about notes that start after the audio ends.
  audioDurationSec?: number;
}

export interface ExportResult {
  ok: true;
  blob: Blob;
  filename: string;
}

export interface ExportError {
  ok: false;
  issues: ValidationIssue[];
}

export async function buildZip(input: ExportInput): Promise<ExportResult | ExportError> {
  const issues = validateForExport(input.song, input.levels, input.audio !== null, {
    audioDurationSec: input.audioDurationSec,
    hasIcon: input.icon !== null,
  });
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) return { ok: false, issues };

  const zip = new JSZip();
  const dir = zip.folder(input.modFolderName);
  if (!dir) throw new Error('zip folder creation failed');

  dir.file('song.json', stringifySong(input.song));

  const written = new Set<string>();
  for (const ref of input.song.Levels) {
    if (written.has(ref.Path)) continue;
    written.add(ref.Path);
    const lvl = input.levels.get(ref.Path);
    if (!lvl) continue; // already an error above
    dir.file(ref.Path, stringifyLevel(lvl));
  }

  if (input.audio) {
    dir.file(input.song.Audio || input.audio.filename, input.audio.bytes);
  }

  // song.Icon is always emitted (even as "") by stringifySong; only the bytes are conditional.
  if (input.icon) {
    dir.file(input.song.Icon || input.icon.filename, input.icon.bytes);
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return { ok: true, blob, filename: `${input.modFolderName}.zip` };
}

export function stringifySong(song: SongJson): string {
  return stringifyJsonWithDoubles(song, '\t') + '\n';
}

export function stringifyLevel(level: LevelJson): string {
  // Strip in-memory uuids and force ShiftNotes to []. v1 doesn't edit ShiftNotes; preserving
  // imported contents would contradict the documented contract ("always emit []").
  // TODO(shift-notes): widen when v2 exposes ShiftNote editing.
  // Markers are an editor-only annotation — omit the key entirely (not []), it has no place in
  // the on-disk chart format.
  const { Markers: _markers, ...rest } = level;
  const out = {
    ...rest,
    SingleNotes: level.SingleNotes.map(stripId),
    HoldNotes: level.HoldNotes.map(stripId),
    ShiftNotes: [],
    RushNotes: level.RushNotes.map(stripId),
  };
  return stringifyJsonWithDoubles(out, '\t') + '\n';
}

// The loader treats Bpm and ScoreOffset as `double` (and PreviewTime as `float`). JS collapses
// `120.0` to the integer 120 on parse, and JSON.stringify emits `120` — which would diverge
// byte-for-byte from a hand-written chart. Round-trip the trailing `.0` so a re-export of the
// bundled Example matches the source.
const DOUBLE_FIELDS = new Set(['Bpm', 'ScoreOffset', 'PreviewTime']);
const DOUBLE_PLACEHOLDER = '__YYDOUBLE_';

function stringifyJsonWithDoubles(obj: unknown, indent: string): string {
  const json = JSON.stringify(
    obj,
    (key, value) => {
      // From 1e21 up JavaScript prints exponent form ("1e+21"), which the placeholder pattern
      // below doesn't match — the field would be left in the file as a quoted string. Exponent
      // form is already a valid double literal, so those go through as plain numbers.
      if (DOUBLE_FIELDS.has(key) && typeof value === 'number' && Number.isInteger(value) && Math.abs(value) < 1e21) {
        return `${DOUBLE_PLACEHOLDER}${value}__`;
      }
      return value;
    },
    indent,
  );
  return json.replace(new RegExp(`"${DOUBLE_PLACEHOLDER}(-?\\d+)__"`, 'g'), '$1.0');
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename: string, mime = 'application/json'): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

export function downloadBytes(bytes: ArrayBuffer, filename: string, mime = 'application/octet-stream'): void {
  downloadBlob(new Blob([bytes], { type: mime }), filename);
}

export function sanitizeFolderName(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_');
  return trimmed || 'mod';
}
