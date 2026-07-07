// Constant-BPM estimation from decoded audio, entirely client-side with zero dependencies.
// Runs on the main thread by design: an AudioBuffer can't be transferred to a worker (its
// channel data would have to be copied out anyway), and after downmix + decimation the whole
// analysis is a few million float ops — well under a couple hundred ms on target machines.
// detectBpm is async and yields to the event loop between phases so the UI can paint its
// busy state. No Svelte/DOM/transport imports — keep this module independently testable.

export interface BpmDetectResult {
  // Rounded to 2 decimals (snapped to the nearest integer when within 0.03 — most songs
  // are authored at integer tempos and the comb refinement jitters by a few hundredths).
  bpm: number;
  // 0..1 — salience of the winning peak relative to the in-range autocorrelation spread.
  confidence: number;
}

const TARGET_RATE = 11025;
const FRAME = 512;
const HOP = 128;
const BPM_MIN = 60;
const BPM_MAX = 200;
// Octave errors (half/double tempo) are the classic failure mode of autocorrelation pickers;
// candidates outside this band get folded back in when the folded lag scores comparably.
const PREF_MIN = 90;
const PREF_MAX = 180;

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function detectBpm(buffer: AudioBuffer): Promise<BpmDetectResult | null> {
  if (buffer.duration < 2 || buffer.numberOfChannels === 0) return null;

  // Phase 1 — downmix to mono and boxcar-decimate to ~11 kHz. Beat energy lives far below the
  // decimated Nyquist, and fewer samples make every later phase proportionally cheaper.
  const factor = Math.max(1, Math.round(buffer.sampleRate / TARGET_RATE));
  const rate = buffer.sampleRate / factor;
  const outLen = Math.floor(buffer.length / factor);
  const mono = new Float32Array(outLen);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < outLen; i++) {
      let sum = 0;
      const base = i * factor;
      for (let j = 0; j < factor; j++) sum += data[base + j];
      mono[i] += sum / factor / buffer.numberOfChannels;
    }
  }
  await yieldToUi();

  // Phase 2 — onset-strength envelope: half-wave-rectified frame-energy difference, then
  // zero-meaned so the autocorrelation isn't dominated by the DC component.
  const frames = Math.floor((outLen - FRAME) / HOP);
  if (frames < 32) return null;
  const envelope = new Float32Array(frames);
  let prevEnergy = 0;
  for (let f = 0; f < frames; f++) {
    let energy = 0;
    const base = f * HOP;
    for (let i = 0; i < FRAME; i++) {
      const v = mono[base + i];
      energy += v * v;
    }
    envelope[f] = Math.max(0, energy - prevEnergy);
    prevEnergy = energy;
  }
  let mean = 0;
  for (let f = 0; f < frames; f++) mean += envelope[f];
  mean /= frames;
  if (mean <= 0) return null; // silence
  for (let f = 0; f < frames; f++) envelope[f] -= mean;
  await yieldToUi();

  // Phase 3 — autocorrelation over the lag range for 60..200 BPM.
  const fps = rate / HOP; // envelope frames per second
  const lagMin = Math.max(1, Math.floor((60 / BPM_MAX) * fps));
  const lagMax = Math.min(frames - 1, Math.ceil((60 / BPM_MIN) * fps));
  if (lagMax <= lagMin) return null;
  const ac = (lag: number): number => {
    let s = 0;
    for (let i = 0; i + lag < frames; i++) s += envelope[i] * envelope[i + lag];
    return s / (frames - lag);
  };
  const maxScoredLag = Math.min(frames - 1, lagMax * 2);
  const scores = new Float32Array(maxScoredLag + 1);
  for (let lag = lagMin; lag <= maxScoredLag; lag++) scores[lag] = ac(lag);
  await yieldToUi();

  // A true beat period T also produces peaks at 2T, 3T, … (but T/2 only peaks if it's real).
  // So among all lags scoring within 80% of the maximum, the SMALLEST is the fundamental —
  // the canonical anti-octave-error rule. Peaks can be narrow, so treat a lag and its ±1
  // neighbors as one peak when applying the threshold.
  let maxScore = -Infinity;
  for (let lag = lagMin; lag <= lagMax; lag++) if (scores[lag] > maxScore) maxScore = scores[lag];
  const peakAt = (lag: number): number =>
    Math.max(scores[lag], lag > lagMin ? scores[lag - 1] : -Infinity, lag < maxScoredLag ? scores[lag + 1] : -Infinity);
  let bestLag = lagMax;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    if (scores[lag] >= 0.8 * maxScore && scores[lag] >= peakAt(lag)) {
      bestLag = lag;
      break;
    }
  }
  const lagToBpm = (lag: number) => (60 * fps) / lag;

  // Octave preference: fold a winner outside 90..180 BPM to its half/double lag when the folded
  // candidate scores at least half as well. Integer halving can miss a narrow peak by a frame,
  // so probe both floor and ceil.
  let chosenLag = bestLag;
  const rawBpm = lagToBpm(bestLag);
  if (rawBpm < PREF_MIN) {
    const lo = Math.floor(bestLag / 2);
    const hi = Math.ceil(bestLag / 2);
    const half = peakAt(Math.max(lagMin, lo)) >= peakAt(Math.min(lagMax, hi)) ? lo : hi;
    if (half >= lagMin && lagToBpm(half) <= BPM_MAX && peakAt(half) >= 0.5 * scores[bestLag]) {
      chosenLag = half;
    }
  } else if (rawBpm > PREF_MAX) {
    const dbl = bestLag * 2;
    if (dbl <= lagMax && peakAt(dbl) >= 0.5 * scores[bestLag]) {
      // Recenter on the actual neighboring peak sample, not blindly on 2x.
      chosenLag = scores[dbl] >= peakAt(dbl) ? dbl : scores[dbl - 1] > scores[dbl + 1] ? dbl - 1 : dbl + 1;
    }
  }

  // Confidence: z-score of the winning peak against the in-range score distribution, squashed
  // to 0..1 (a z of 4+ reads as fully confident).
  let meanScore = 0;
  let count = 0;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    meanScore += scores[lag];
    count++;
  }
  meanScore /= count;
  let variance = 0;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const d = scores[lag] - meanScore;
    variance += d * d;
  }
  const std = Math.sqrt(variance / count);
  const confidence = std > 0 ? Math.max(0, Math.min(1, (scores[chosenLag] - meanScore) / (4 * std))) : 0;

  // Phase 4 — refine the fractional period by peak centroid. A period of e.g. 34.45 frames
  // splits its autocorrelation peak between lags 34 and 35 in proportion to the fraction, so
  // the baseline-subtracted centroid of the peak cluster recovers the fractional period.
  // Measuring the same centroid at the m-th harmonic (lag ≈ m·period) divides the residual
  // error by m — real tempo jitter keeps those peaks only a few frames wide.
  await yieldToUi();
  const acAt = (lag: number): number => {
    if (lag <= maxScoredLag) return scores[lag];
    return ac(lag);
  };
  const centroidAround = (center: number): number => {
    const lo = Math.max(1, center - 3);
    const hi = Math.min(frames - 2, center + 3);
    let base = Infinity;
    for (let l = lo; l <= hi; l++) base = Math.min(base, acAt(l));
    let weightSum = 0;
    let weightedLag = 0;
    for (let l = lo; l <= hi; l++) {
      const w = Math.max(0, acAt(l) - base);
      weightSum += w;
      weightedLag += w * l;
    }
    return weightSum > 0 ? weightedLag / weightSum : center;
  };
  let period = centroidAround(chosenLag);
  const harmonicCap = Math.min(frames - 8, 1200);
  const m = Math.max(1, Math.min(12, Math.floor(harmonicCap / period)));
  if (m > 1) {
    // Locate the actual local max near m·period before taking the centroid — the estimate from
    // the fundamental can be off by a fraction of a frame, which scales by m out here.
    const target = Math.round(period * m);
    const win = Math.ceil(m / 2) + 3;
    let peak = target;
    for (let l = Math.max(1, target - win); l <= Math.min(frames - 2, target + win); l++) {
      if (acAt(l) > acAt(peak)) peak = l;
    }
    const refined = centroidAround(peak) / m;
    // Sanity: a harmonic centroid that disagrees wildly means the far peak was noise — keep
    // the fundamental estimate instead.
    if (Math.abs(refined - period) < 1) period = refined;
  }
  const bestBpm = lagToBpm(period);
  if (!Number.isFinite(bestBpm) || bestBpm <= 0) return null;
  const nearestInt = Math.round(bestBpm);
  const bpm = Math.abs(bestBpm - nearestInt) <= 0.03 ? nearestInt : Math.round(bestBpm * 100) / 100;
  return { bpm, confidence };
}
