import { home } from './home.js';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { test } from 'node:test';
import { estimateKey, estimateTempo, findSilence, measureLevels } from '../src/audio/analysis.js';
import { readAudioInfo, readBlocks, writeFirstChannel } from '../src/audio/wav.js';
import { writeWav } from './fake.js';

const file = (name: string) => path.join(home, 'audio', name);
const tone = (f: number, a = 0.3) => (t: number) => a * Math.sin(2 * Math.PI * f * t);

test('levels and fake stereo', async () => {
  const a = tone(440);
  const kinds = {
    dual_mono: [a, a], left_only: [a, () => 0], right_only: [() => 0, a], stereo: [a, tone(441)],
  };
  for (const [kind, channels] of Object.entries(kinds)) {
    const levels = await measureLevels(await readAudioInfo(writeWav(file(`${kind}.wav`), 0.5, channels, 48000, 24)));
    assert.equal(levels.stereo, kind);
    assert.ok(Math.abs(levels.peak - 0.3) < 0.001);
  }
  assert.ok((await measureLevels(await readAudioInfo(writeWav(file('none.wav'), 0.1, [() => 0])))).silent);
});

test('the mono copy holds the same samples', async () => {
  const info = await readAudioInfo(writeWav(file('st.wav'), 2, [tone(300), tone(300)], 48000, 24));
  await writeFirstChannel(info, file('mono.wav'));
  const mono = await readAudioInfo(file('mono.wav'));
  assert.deepEqual([mono.channels, mono.frames, mono.bitsPerSample], [1, info.frames, 24]);
  const a = readBlocks(info);
  for await (const [block] of readBlocks(mono)) assert.deepEqual(block, (await a.next()).value![0]);
  await a.return(undefined);
});

test('AIFF is read', async () => {
  const frames = 1000;
  const b = Buffer.alloc(54 + frames * 2);
  b.write('FORM', 0); b.writeUInt32BE(b.length - 8, 4); b.write('AIFFCOMM', 8); b.writeUInt32BE(18, 16);
  b.writeUInt16BE(1, 20); b.writeUInt32BE(frames, 22); b.writeUInt16BE(16, 26);
  b.writeUInt16BE(16398, 28); b.writeUInt32BE(44100 * 65536, 30);
  b.write('SSND', 38); b.writeUInt32BE(8 + frames * 2, 42);
  for (let i = 0; i < frames; i++) b.writeInt16BE(i === 500 ? -16384 : 0, 54 + i * 2);
  fs.writeFileSync(file('a.aif'), b);
  const info = await readAudioInfo(file('a.aif'));
  assert.deepEqual([info.sampleRate, info.frames, info.channels], [44100, frames, 1]);
  assert.equal((await measureLevels(info)).peak, 0.5);
});

test('silence is found to the sample, with pads only beside sound', async () => {
  const info = await readAudioInfo(writeWav(file('gaps.wav'), 4, [(_t, i) => (i >= 48000 && i < 96000 ? 0.5 : i >= 100000 && i < 144000 ? 0.5 : 0)]));
  const found = await findSilence(info, 0, info.frames, { thresholdDb: -40, minSilence: 0.5, startPad: 0.01, endPad: 0.1 });
  assert.deepEqual(found, [[0, 48000 - 480], [144000 + 4800, 192000]]);
});

test('tempo', async () => {
  for (const bpm of [84, 97.5, 120, 143]) {
    const beat = 60 / bpm;
    const click = (t: number) => {
      const since = t % beat;
      return (Math.floor(t / beat) % 4 === 0 ? 0.8 : 0.5) * Math.exp(-since * 60) * Math.sin(2 * Math.PI * 180 * since);
    };
    const info = await readAudioInfo(writeWav(file(`t${bpm}.wav`), 25, [click], 22050));
    const tempo = await estimateTempo([info]);
    assert.ok(tempo && Math.abs(tempo.bpm - bpm) < 0.1, `${bpm}: ${JSON.stringify(tempo)}`);
  }
  assert.equal(await estimateTempo([await readAudioInfo(writeWav(file('drone.wav'), 10, [tone(100)], 22050))]), null);
});

test('key', async () => {
  const chord = (notes: number[]) => (t: number) => notes.reduce((s, m) => s + 0.1 * Math.sin(2 * Math.PI * 440 * 2 ** ((m - 69) / 12) * t), 0);
  const song = (chords: number[][]) => (t: number) => chord(chords[Math.floor(t / 2) % chords.length])(t);
  const gMajor = song([[55, 59, 62], [60, 64, 67], [62, 66, 69], [55, 59, 62]]);
  const aMinor = song([[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]]);
  for (const [key, signal] of [['G major', gMajor], ['A minor', aMinor]] as const) {
    const estimate = await estimateKey([await readAudioInfo(writeWav(file(`${key}.wav`), 16, [signal], 22050))]);
    assert.equal(estimate?.key, key, JSON.stringify(estimate));
  }
});
