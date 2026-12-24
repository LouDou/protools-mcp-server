import { AudioInfo, readBlocks } from './wav.js';

/**
 * Level, stereo, silence, tempo and key analysis of audio files.
 */

export const toDb = (level: number): number => (level > 0 ? 20 * Math.log10(level) : -Infinity);
export const formatDb = (level: number): string => (level > 0 ? `${toDb(level).toFixed(1)} dB` : 'silent');

export interface Levels {
  peak: number;
  rms: number;
  silent: boolean;
  /** What a two-channel file really holds. */
  stereo: 'dual_mono' | 'left_only' | 'right_only' | 'stereo' | null;
}

export async function measureLevels(info: AudioInfo): Promise<Levels> {
  const peaks = new Array<number>(info.channels).fill(0);
  let squares = 0;
  let identical = info.channels === 2;
  for await (const block of readBlocks(info)) {
    block.forEach((samples, channel) => {
      let peak = peaks[channel];
      for (let i = 0; i < samples.length; i++) {
        const level = Math.abs(samples[i]);
        if (level > peak) peak = level;
        squares += level * level;
      }
      peaks[channel] = peak;
    });
    if (identical) {
      const [left, right] = block;
      for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
          identical = false;
          break;
        }
      }
    }
  }
  const peak = Math.max(0, ...peaks);
  const silent = peak === 0;
  let stereo: Levels['stereo'] = null;
  if (info.channels === 2 && !silent) {
    stereo = identical ? 'dual_mono' : peaks[1] === 0 ? 'left_only' : peaks[0] === 0 ? 'right_only' : 'stereo';
  }
  return { peak, rms: Math.sqrt(squares / Math.max(1, info.frames * info.channels)), silent, stereo };
}

export interface SilenceOptions {
  thresholdDb: number;
  minSilence: number;
  /** Seconds kept before a sound starts. */
  startPad: number;
  /** Seconds kept after a sound ends. */
  endPad: number;
}

/**
 * Ranges of [start, end) to remove, in frames of the file. A gap counts once it
 * lasts `minSilence`; the pads are then kept at whichever of its sides has sound.
 */
export async function findSilence(info: AudioInfo, start: number, end: number, options: SilenceOptions): Promise<[number, number][]> {
  const threshold = 10 ** (options.thresholdDb / 20);
  const frames = (seconds: number) => Math.round(seconds * info.sampleRate);
  const minimum = Math.max(1, frames(options.minSilence));
  const ranges: [number, number][] = [];

  const close = (from: number, to: number) => {
    if (to - from < minimum) return;
    const first = from === start ? from : from + frames(options.endPad);
    const last = to === end ? to : to - frames(options.startPad);
    if (last > first) ranges.push([first, last]);
  };

  let silentFrom = start;
  let position = start;
  for await (const block of readBlocks(info, start, end)) {
    const length = block[0].length;
    for (let i = 0; i < length; i++) {
      let loud = false;
      for (let c = 0; c < block.length; c++) {
        if (Math.abs(block[c][i]) >= threshold) {
          loud = true;
          break;
        }
      }
      if (loud) {
        if (position + i > silentFrom) close(silentFrom, position + i);
        silentFrom = position + i + 1;
      }
    }
    position += length;
  }
  if (position > silentFrom) close(silentFrom, position);
  return ranges;
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const stepRe = Math.cos((-2 * Math.PI) / size);
    const stepIm = Math.sin((-2 * Math.PI) / size);
    for (let base = 0; base < n; base += size) {
      let wr = 1;
      let wi = 0;
      for (let k = base; k < base + half; k++) {
        const xr = re[k + half] * wr - im[k + half] * wi;
        const xi = re[k + half] * wi + im[k + half] * wr;
        re[k + half] = re[k] - xr;
        im[k + half] = im[k] - xi;
        re[k] += xr;
        im[k] += xi;
        const next = wr * stepRe - wi * stepIm;
        wi = wr * stepIm + wi * stepRe;
        wr = next;
      }
    }
  }
}

/** Magnitude spectra of a signal, one per hop. */
function* spectra(signal: Float64Array, size: number, hop: number): Generator<Float64Array> {
  const window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let start = 0; start + size <= signal.length; start += hop) {
    for (let i = 0; i < size; i++) re[i] = signal[start + i] * window[i];
    im.fill(0);
    fft(re, im);
    const magnitude = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) magnitude[i] = Math.hypot(re[i], im[i]);
    yield magnitude;
  }
}

/** Longest stretch analysed for tempo and key. */
const MAX_SECONDS = 150;

/** Mix files to one mono signal at roughly `targetRate`, from the start of the timeline they share. */
async function mixDown(files: AudioInfo[], targetRate: number): Promise<{ signal: Float64Array; rate: number }> {
  const sampleRate = files[0].sampleRate;
  if (files.some((f) => f.sampleRate !== sampleRate)) {
    throw new Error('files analysed together must share a sample rate');
  }
  const factor = Math.max(1, Math.round(sampleRate / targetRate));
  const rate = sampleRate / factor;
  const signal = new Float64Array(Math.ceil(Math.max(...files.map((f) => f.frames)) / factor));
  for (const file of files) {
    let frame = 0;
    for await (const block of readBlocks(file)) {
      for (let i = 0; i < block[0].length; i++, frame++) {
        let sum = 0;
        for (let c = 0; c < block.length; c++) sum += block[c][i];
        // Averaging each group of samples is the low-pass filter for the decimation.
        signal[Math.floor(frame / factor)] += sum / block.length / factor;
      }
    }
  }
  const first = Math.max(0, signal.findIndex((v) => Math.abs(v) > 0.001));
  return { signal: signal.subarray(first, first + Math.round(MAX_SECONDS * rate)), rate };
}

export interface TempoEstimate {
  bpm: number;
  /** 0-1: how strongly the onsets repeat at this tempo. */
  confidence: number;
  alternatives: number[];
}

/** Estimate tempo from the spacing of onsets, or null if there is no steady pulse. */
export async function estimateTempo(files: AudioInfo[]): Promise<TempoEstimate | null> {
  const { signal, rate } = await mixDown(files, 22050);
  const hop = 256;
  const frameRate = rate / hop;

  // Onset strength: how much each spectrum rises over the one before.
  const onsets: number[] = [];
  let previous: Float64Array | null = null;
  let total = 0;
  let risen = 0;
  for (const magnitude of spectra(signal, 1024, hop)) {
    const compressed = magnitude.map((m) => Math.log1p(10 * m));
    let rise = 0;
    if (previous) for (let i = 0; i < compressed.length; i++) rise += Math.max(0, compressed[i] - previous[i]);
    onsets.push(rise);
    risen += rise;
    for (const level of compressed) total += level;
    previous = compressed;
  }
  // Drones measure about 0.022 here, from the window sliding over the wave, and quiet clicks under a loud tone 0.05.
  if (onsets.length < frameRate * 4 || risen < total * 0.035) return null;

  // Remove the local average, so sustained level does not count.
  const reach = Math.round(frameRate / 2);
  const sums = [0];
  for (const v of onsets) sums.push(sums[sums.length - 1] + v);
  const envelope = onsets.map((v, i) => {
    const from = Math.max(0, i - reach);
    const to = Math.min(onsets.length, i + reach + 1);
    return Math.max(0, v - (sums[to] - sums[from]) / (to - from));
  });
  const mean = envelope.reduce((a, b) => a + b, 0) / envelope.length;
  const centred = envelope.map((v) => v - mean);
  const energy = centred.reduce((a, b) => a + b * b, 0);
  if (energy <= 1e-9) return null;

  const correlation = (lag: number): number => {
    const at = (l: number) => {
      let sum = 0;
      for (let i = l; i < centred.length; i++) sum += centred[i] * centred[i - l];
      return (sum / energy) * (centred.length / (centred.length - l));
    };
    const whole = Math.floor(lag);
    if (whole + 1 >= centred.length) return 0;
    const fraction = lag - whole;
    return at(whole) * (1 - fraction) + at(whole + 1) * fraction;
  };

  let best = { bpm: 0, score: -Infinity };
  for (let bpm = 50; bpm <= 210; bpm += 0.5) {
    const lag = (60 * frameRate) / bpm;
    const repeat = (correlation(lag) + correlation(lag * 2) + correlation(lag * 4)) / 3;
    // Listeners hear the pulse nearest about 120 bpm among its multiples.
    const score = repeat * Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    if (score > best.score) best = { bpm, score };
  }
  if (best.score <= 0.05) return null;

  // Refine by phase: at the exact tempo the onsets stay in step for the whole length.
  const inStep = (bpm: number): number => {
    let total = 0;
    for (const harmonic of [1, 2, 4]) {
      const step = (2 * Math.PI * harmonic * bpm) / 60 / frameRate;
      let re = 0;
      let im = 0;
      for (let i = 0; i < centred.length; i++) {
        re += centred[i] * Math.cos(step * i);
        im += centred[i] * Math.sin(step * i);
      }
      total += Math.hypot(re, im);
    }
    return total;
  };
  let bpm = best.bpm;
  for (const [range, step] of [[1.5, 0.05], [0.05, 0.005]]) {
    const centre = bpm;
    let strongest = -Infinity;
    for (let candidate = centre - range; candidate <= centre + range; candidate += step) {
      const strength = inStep(candidate);
      if (strength > strongest) {
        strongest = strength;
        bpm = candidate;
      }
    }
  }
  if (Math.abs(bpm - Math.round(bpm)) < 0.06) bpm = Math.round(bpm);
  bpm = Math.round(bpm * 100) / 100;

  const confidence = Math.max(0, Math.min(1, correlation((60 * frameRate) / bpm)));
  if (confidence < 0.1) return null;
  const alternatives = [bpm / 2, bpm * 2].filter((b) => b >= 40 && b <= 240).map((b) => Math.round(b * 100) / 100);
  return { bpm, confidence, alternatives };
}

const PITCHES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Krumhansl-Kessler key profiles: how well each pitch class fits a key, from its tonic. */
const PROFILES = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};

function pearson(a: number[], b: number[]): number {
  const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

export interface KeyEstimate {
  key: string;
  /** Correlation with the key's profile, up to 1. */
  confidence: number;
  runnerUp: string;
  runnerUpConfidence: number;
}

/** Estimate the key from the balance of pitch classes, or null if nothing is pitched. */
export async function estimateKey(files: AudioInfo[]): Promise<KeyEstimate | null> {
  const { signal, rate } = await mixDown(files, 11025);
  const size = 8192;
  const chroma = new Array<number>(12).fill(0);
  for (const magnitude of spectra(signal, size, size / 2)) {
    const frame = new Array<number>(12).fill(0);
    // Peaks only: a drum's spread spectrum has few that stand clear of their neighbours.
    for (let i = 2; i < magnitude.length - 2; i++) {
      const frequency = (i * rate) / size;
      if (frequency < 60) continue;
      if (frequency > 2000) break;
      const m = magnitude[i];
      if (m <= magnitude[i - 1] || m < magnitude[i + 1] || m < 2 * magnitude[i - 2] || m < 2 * magnitude[i + 2]) continue;
      const offset = (0.5 * (magnitude[i - 1] - magnitude[i + 1])) / (magnitude[i - 1] - 2 * m + magnitude[i + 1] || 1);
      const pitch = 69 + 12 * Math.log2(((i + offset) * rate) / size / 440);
      frame[((Math.round(pitch) % 12) + 12) % 12] += Math.sqrt(m);
    }
    const loudest = Math.max(...frame);
    if (loudest > 0.1) frame.forEach((v, i) => (chroma[i] += v));
  }
  if (Math.max(...chroma) === 0) return null;

  const keys = PITCHES.flatMap((name, tonic) =>
    (['major', 'minor'] as const).map((mode) => ({
      key: `${name} ${mode}`,
      fit: pearson(chroma, chroma.map((_, i) => PROFILES[mode][(i - tonic + 12) % 12])),
    }))
  ).sort((a, b) => b.fit - a.fit);
  if (keys[0].fit < 0.3) return null;
  return { key: keys[0].key, confidence: keys[0].fit, runnerUp: keys[1].key, runnerUpConfidence: Math.max(0, keys[1].fit) };
}
