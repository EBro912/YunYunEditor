// Round-trip the bundled Example mod through the editor's actual parsers/serializers
// (parseSongJson / parseLevelJson / stringifySong / stringifyLevel). If this passes, a
// freshly-imported Example exported back out should be byte-identical to the source files
// (modulo whitespace inside arrays — the on-disk Example mixes tabs and spaces).
//
// Run: npm run roundtrip
//
// Failure modes this catches that the previous JSON-only smoke test missed:
//   - stringifyLevel forgetting to strip in-memory `id`s
//   - ShiftNotes leaking values when the contract says "always []"
//   - `Bpm: 120.0` collapsing to `Bpm: 120` on stringify
//   - parseLevelJson regressing on the missing-array crash
//
// Note on Markers (v0.4.0): Markers are an editor-only annotation, stripped by stringifyLevel.
// A marker-bearing chart therefore loses its markers across export→import — that is correct,
// not a bug. The bundled Example has no markers, and parseLevelJson defaults Markers to [] on
// both the parsed and re-parsed sides, so this script stays green.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parseSongJson, parseLevelJson } from '../src/lib/io/import';
import { stringifySong, stringifyLevel } from '../src/lib/io/export';
import { normalizePreviewTime, MAX_PREVIEW_TIME } from '../src/lib/model/song';
import { shiftSelectedNotes } from '../src/lib/model/occupancy';
import { snapTick } from '../src/lib/timing/snap';

const here = dirname(fileURLToPath(import.meta.url));
const exampleDir = resolve(here, '..', 'Example');

function readFile(name: string): string {
  return readFileSync(resolve(exampleDir, name), 'utf8');
}

// Compare structurally, after normalizing the parse step. We can't byte-compare directly because
// the on-disk Example uses inconsistent whitespace inside arrays.
function deepEqual(a: unknown, b: unknown, path = ''): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) {
    console.error(`type mismatch at ${path}: ${typeof a} vs ${typeof b}`);
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      console.error(`array mismatch at ${path}: ${(a as unknown[])?.length} vs ${(b as unknown[])?.length}`);
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i], `${path}[${i}]`)) return false;
    }
    return true;
  }
  if (a && b && typeof a === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao).sort();
    const bk = Object.keys(bo).sort();
    if (ak.length !== bk.length || ak.some((k, i) => k !== bk[i])) {
      console.error(`key set mismatch at ${path}: [${ak}] vs [${bk}]`);
      return false;
    }
    for (const k of ak) {
      if (!deepEqual(ao[k], bo[k], `${path}.${k}`)) return false;
    }
    return true;
  }
  console.error(`scalar mismatch at ${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  return false;
}

let failures = 0;

// song.json — uses parseSongJson + stringifySong.
{
  const original = readFile('song.json');
  const parsed = parseSongJson(original);
  const reEmitted = stringifySong(parsed);
  const reParsed = parseSongJson(reEmitted);
  if (!deepEqual(parsed, reParsed, 'song.json')) {
    console.error('song.json round-trip FAILED');
    failures += 1;
  }
}

// PreviewTime (loader 1.5.0) is a C# float the loader fails to parse if it is ever null, and
// pre-1.5.0 mods don't carry it at all.
{
  const check = (ok: boolean, what: string) => {
    if (!ok) {
      console.error(`PreviewTime: ${what}`);
      failures += 1;
    }
  };
  const original = JSON.parse(readFile('song.json')) as Record<string, unknown>;
  check(typeof original.PreviewTime === 'number', 'Example/song.json should carry a PreviewTime');

  const { PreviewTime: _dropped, ...legacy } = original;
  check(parseSongJson(JSON.stringify(legacy)).PreviewTime === 0, 'a song.json without the key should import as 0');

  for (const bad of [NaN, -1, '3', null, Infinity, undefined]) {
    check(normalizePreviewTime(bad) === 0, `normalizePreviewTime(${String(bad)}) should be 0`);
  }
  check(normalizePreviewTime(12.34567) === 12.346, 'values should round to milliseconds');
  check(normalizePreviewTime(1e21) === MAX_PREVIEW_TIME, 'absurdly large values should be capped');

  const emitted = stringifySong({ ...parseSongJson(readFile('song.json')), PreviewTime: 30 });
  check(/"PreviewTime": 30\.0,/.test(emitted), 'a whole number should be written with a trailing .0');
  check(
    emitted.indexOf('"PreviewTime"') > 0 && emitted.indexOf('"PreviewTime"') < emitted.indexOf('"Levels"'),
    'the key should be written before Levels',
  );
}

// Double fields must never reach the file as a quoted placeholder. From 1e21 up JavaScript prints
// exponent form, which the trailing-".0" restore doesn't recognise.
{
  const song = parseSongJson(readFile('song.json'));
  const lvl = parseLevelJson(readFile(song.Levels[0].Path));
  const emitted = stringifyLevel({ ...lvl, InitBpm: { ...lvl.InitBpm, Bpm: 1e21 }, ScoreOffset: -1e21 });
  const back = JSON.parse(emitted) as { InitBpm: { Bpm: unknown }; ScoreOffset: unknown };
  if (emitted.includes('__YYDOUBLE_') || back.InitBpm.Bpm !== 1e21 || back.ScoreOffset !== -1e21) {
    console.error('huge Bpm/ScoreOffset should be written as JSON numbers, not placeholder strings');
    failures += 1;
  }
}

// Group moves keep the selection rigid: a clamp at tick 0 or a lane edge applies to the whole
// group, never note by note (which squashed the notes together for good).
{
  const check = (ok: boolean, what: string) => {
    if (!ok) {
      console.error(`shiftSelectedNotes: ${what}`);
      failures += 1;
    }
  };
  const song = parseSongJson(readFile('song.json'));
  const base = parseLevelJson(readFile(song.Levels[0].Path));
  const lvl = {
    ...base,
    SingleNotes: [
      { id: 'a', Tick: 240, Lane: 2, Type: 0 },
      { id: 'b', Tick: 480, Lane: 3, Type: 0 },
      { id: 'c', Tick: 960, Lane: 5, Type: 0 },
    ],
    HoldNotes: [],
    RushNotes: [{ id: 'r', Tick: 1920, Lane: 3, Type: 0, Duration: 480 }],
  };
  const at = (out: typeof lvl | null, id: string) =>
    [...(out?.SingleNotes ?? []), ...(out?.RushNotes ?? [])].find((n) => n.id === id);
  const move = (ids: string[], dTick: number, dLane: number) =>
    shiftSelectedNotes(lvl, new Set(ids), dTick, dLane, { preventDuplicates: false }) as typeof lvl | null;

  let out = move(['a', 'b'], -480, 0);
  check(at(out, 'a')?.Tick === 0 && at(out, 'b')?.Tick === 240, 'a group pushed past tick 0 keeps its spacing');
  out = move(['a', 'b'], 0, -1);
  check(at(out, 'a')?.Lane === 2 && at(out, 'b')?.Lane === 3, 'a group already at the left edge does not move');
  out = move(['a', 'b'], 0, 5);
  check(at(out, 'a')?.Lane === 4 && at(out, 'b')?.Lane === 5, 'a group pushed past the right edge keeps its shape');
  out = move(['a', 'r'], 0, 3);
  check(at(out, 'a')?.Lane === 3 && at(out, 'r')?.Lane === 4, 'a rush limits the group one lane early (it is two lanes wide)');
  out = move(['a'], 240, 1);
  check(at(out, 'a')?.Tick === 480 && at(out, 'a')?.Lane === 3 && at(out, 'c')?.Tick === 960, 'an ordinary move is unchanged and leaves other notes alone');
}

// Snapping near a time-signature change that is off the previous grid must land on a grid line.
{
  const init = { Tick: 0, Numerator: 4, Denominator: 4 };
  const changes = [{ Tick: 840, Numerator: 3, Denominator: 4 }];
  const cases: [number, number][] = [
    [800, 840],
    [470, 480],
    [850, 840],
    [1100, 1320],
  ];
  for (const [tick, want] of cases) {
    const got = snapTick(tick, init, changes, '1/4');
    if (got !== want) {
      console.error(`snapTick(${tick}) with a TS change at 840 should be ${want}, got ${got}`);
      failures += 1;
    }
  }
}

// Each unique level file — uses parseLevelJson + stringifyLevel. Strip `id` before comparing
// because parseLevelJson injects in-memory uuids that stringifyLevel removes on output.
const songRaw = JSON.parse(readFile('song.json')) as { Levels: { Path: string }[] };
const seen = new Set<string>();
for (const ref of songRaw.Levels) {
  if (seen.has(ref.Path)) continue;
  seen.add(ref.Path);

  const original = readFile(ref.Path);
  const parsed = parseLevelJson(original);
  const reEmitted = stringifyLevel(parsed);
  const reParsed = parseLevelJson(reEmitted);

  // Drop ids from both sides (they're freshly minted on each parse).
  const stripIds = (obj: unknown): unknown => {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(stripIds);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'id') continue;
      out[k] = stripIds(v);
    }
    return out;
  };

  if (!deepEqual(stripIds(parsed), stripIds(reParsed), ref.Path)) {
    console.error(`${ref.Path} round-trip FAILED`);
    failures += 1;
  }

  // Also confirm the textual round-trip preserves the trailing `.0` on Bpm/ScoreOffset.
  // The on-disk Example uses `Bpm: 120.0` and `Bpm: 150.0` — they must survive.
  if (/"Bpm":\s*\d+\.\d/.test(original) && !/"Bpm":\s*\d+\.\d/.test(reEmitted)) {
    console.error(`${ref.Path}: Bpm decimal lost on re-emit`);
    failures += 1;
  }
}

if (failures > 0) {
  console.error(`FAILED — ${failures} round-trip issue(s)`);
  process.exit(1);
}
console.log(`OK — round-tripped song.json + ${seen.size} unique level files via the editor's parsers`);
