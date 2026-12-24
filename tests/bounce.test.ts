import { home } from './home.js';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { test } from 'node:test';
import { FakeProTools, RATE, levelOf } from './fake.js';

let n = 0;
function setup(allow?: string) {
  const pt = new FakeProTools(allow);
  pt.add('Drums', { type: 'TType_BasicFolder', level: 0 });
  pt.add('Kick', { level: 0.1, parent: 'Drums' });
  pt.add('Snare', { level: 0.05, parent: 'Drums' });
  pt.add('Vox', { level: 0.2 });
  pt.add('BV', { level: 0.02, mute: true });
  pt.add('Verb', { type: 'TT_Aux', level: 0.4 });
  const directory = path.join(home, `out${n++}`);
  fs.mkdirSync(directory);
  return { pt, directory, out: (f: string) => path.join(directory, f) };
}

const versions = [
  { name: 'Mix', mode: 'mix' },
  { name: 'Instrumental', mode: 'mute', tracks: ['Vox'] },
  { name: 'Acappella', mode: 'solo', tracks: ['Vox'] },
  { name: 'Stem ', mode: 'each', tracks: ['Drums', 'Vox'] },
];

test('the plan changes nothing', async () => {
  const { pt, directory } = setup();
  const before = pt.state();
  const r = await pt.call('bounce_versions', { versions, directory });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /Files \(5\)/);
  assert.match(r.text, /not solo safe.*Verb/);
  assert.equal(pt.state(), before);
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.ok(!pt.log.some((c) => /^Set|Export/.test(c)), pt.log.join());
});

test('each version holds the right tracks, and the state comes back', async () => {
  const { pt, directory, out } = setup();
  const before = pt.state();
  pt.selection = { start: 5, end: 10 };
  const r = await pt.call('bounce_versions', { versions, directory, start: '1|1|000', end: '2|1|000', solo_safe_tracks: ['Verb'], dry_run: false });
  assert.equal(r.isError, false, r.text);
  assert.equal(levelOf(out('Mix.wav')), 0.75);
  assert.equal(levelOf(out('Instrumental.wav')), 0.55);
  assert.equal(levelOf(out('Acappella.wav')), 0.6);
  assert.equal(levelOf(out('Stem Drums.wav')), 0.55);
  assert.equal(levelOf(out('Stem Vox.wav')), 0.6);
  assert.equal(fs.statSync(out('Mix.wav')).size, 44 + 2 * RATE * 4);
  assert.equal(pt.state(), before);
  assert.deepEqual(pt.selection, { start: 5, end: 10 });
  const snapshots = path.join(home, '.protools-mcp', 'snapshots');
  assert.deepEqual(fs.readdirSync(snapshots), [], 'a snapshot is only kept if the restore fails');
});

test('a silent file and a failed bounce are reported, and the state comes back', async () => {
  const { pt, directory } = setup();
  const before = pt.state();
  const silent = await pt.call('bounce_versions', { versions: [{ name: 'BV only', mode: 'solo', tracks: ['BV'] }], directory, dry_run: false });
  assert.ok(silent.isError);
  assert.match(silent.text, /SILENT/);
  pt.failing.set('ExportMix', 'disk full');
  const failed = await pt.call('bounce_versions', { versions, directory, dry_run: false });
  assert.match(failed.text, /FAILED: Mix\.wav: Bounce failed: disk full/);
  assert.match(failed.text, /5 problems/);
  assert.equal(pt.state(), before);
});

test('a failed restore keeps the snapshot, which restore_tracks applies', async () => {
  const { pt, directory } = setup();
  const before = pt.state();
  pt.exportDelay = 100;
  const running = pt.call('bounce_versions', { versions: [versions[2]], directory, dry_run: false });
  await new Promise((r) => setTimeout(r, 50));
  pt.failing.set('SetTrackSoloState', 'busy');
  const r = await running;
  assert.match(r.text, /RESTORE FAILED/);
  assert.notEqual(pt.state(), before);
  pt.failing.clear();
  const [, label, fields] = r.text.match(/label "([^"]+)" and fields (\[.*?\])/)!;
  assert.equal((await pt.call('restore_tracks', { label, fields: JSON.parse(fields) })).isError, false);
  assert.equal(pt.state(), before);
});

test('existing files, unknown names and bad sources stop the plan', async () => {
  const { pt, directory, out } = setup();
  fs.writeFileSync(out('mix.wav'), '');
  assert.match((await pt.call('bounce_versions', { versions, directory })).text, /already exists/);
  assert.match((await pt.call('bounce_versions', { versions: [{ name: 'a', mode: 'solo', tracks: ['Nope'] }], directory })).text, /No track named "Nope"/);
  assert.match((await pt.call('bounce_versions', { versions: [{ name: 'a', mode: 'mix', mix_source: 'Nope' }], directory })).text, /not a bounce source. Available: Main Out, Old Bus/);
  assert.match((await pt.call('bounce_versions', { versions: [{ name: '../a', mode: 'mix' }], directory })).text, /cannot be used as a file name/);
});

test('permissions are checked before anything changes', async () => {
  const { pt } = setup('memory');
  const r = await pt.call('bounce_versions', { versions: [versions[0]], dry_run: false });
  assert.match(r.text, /requires the 'export'/);
});

test('a long bounce runs as a job: others wait, and it can be cancelled', async () => {
  const { pt, directory } = setup();
  const before = pt.state();
  pt.exportDelay = 200;
  const r = await pt.call('bounce_versions', { versions, directory, dry_run: false, wait_seconds: 0 });
  assert.match(r.text, /\*\*Bouncing\*\*/);
  await assert.rejects(pt.call('get_track_list'), /A bounce is running/);
  await pt.call('cancel_bounce');
  const end = await pt.call('get_bounce_status', { wait_seconds: 10 });
  assert.match(end.text, /cancelled/);
  assert.equal(fs.readdirSync(directory).length, 1);
  assert.equal(pt.state(), before);
});

test('a queue bounces each session, goes on after a failure and reopens the first', async () => {
  const { pt, directory } = setup();
  const first = pt.open!;
  const paths = ['A', 'B', 'C'].map((s) => path.join(home, `queue${n}`, s, `${s}.ptx`));
  const firstTracks = pt.tracks;
  for (const p of paths) {
    pt.openFake(p);
    if (!p.endsWith('B.ptx')) pt.add('Vox', { level: 0.3 });
  }
  pt.open = first;
  pt.tracks = firstTracks;
  const sessions = paths.map((session_path) => ({ session_path, versions: [{ name: path.basename(session_path, '.ptx'), mode: 'solo', tracks: ['Vox'] }] }));
  const args = { versions, sessions, directory, dry_run: false };
  assert.match((await pt.call('bounce_versions', args)).text, /save_open_session/);
  const r = await pt.call('bounce_versions', { ...args, save_open_session: true });
  assert.deepEqual(['A', 'C'].map((s) => fs.readdirSync(path.join(directory, s))), [['A.wav'], ['C.wav']], r.text);
  assert.ok(!fs.existsSync(path.join(directory, 'B')));
  assert.match(r.text, /FAILED: No track named "Vox"/);
  assert.equal(pt.open, first);
});

test('by default files go to the Bounced Files folder, where a taken name is noticed', async () => {
  const { pt } = setup();
  const args = { versions: [versions[0]], dry_run: false };
  assert.equal((await pt.call('bounce_versions', args)).isError, false);
  assert.ok(fs.existsSync(path.join(path.dirname(pt.open!), 'Bounced Files', 'Mix.wav')));
  assert.match((await pt.call('bounce_versions', args)).text, /already exists/);
});

test('a file of the wrong length is a problem', async () => {
  const { pt, directory } = setup();
  pt.extraSeconds = 1;
  const r = await pt.call('bounce_versions', { versions: [versions[0]], directory, dry_run: false });
  assert.ok(r.isError);
  assert.match(r.text, /WRONG LENGTH/);
});

test('bounces asked for at the same time take turns', async () => {
  const { pt, directory, out } = setup();
  const before = pt.state();
  pt.exportDelay = 50;
  const solo = (track: string) => pt.call('bounce_versions', { versions: [{ name: track, mode: 'solo', tracks: [track] }], directory, dry_run: false });
  const results = await Promise.all([solo('Vox'), solo('Kick')]);
  assert.deepEqual(results.map((r) => r.isError), [false, false], results.map((r) => r.text).join());
  assert.deepEqual([levelOf(out('Vox.wav')), levelOf(out('Kick.wav'))], [0.2, 0.1]);
  assert.equal(pt.state(), before);
});

test('similar names are not mistaken for each other, and formats are checked in the plan', async () => {
  const { pt, directory, out } = setup();
  fs.writeFileSync(out('Mix.01.wav'), '');
  assert.equal((await pt.call('bounce_versions', { versions: [versions[0]], directory })).isError, false);
  fs.writeFileSync(out('Mix.L.wav'), '');
  assert.match((await pt.call('bounce_versions', { versions: [versions[0]], directory })).text, /already exists/);
  assert.match((await pt.call('bounce_versions', { versions: [versions[1]], directory, sample_rate: 47000 })).text, /not a sample rate/);
  assert.match((await pt.call('bounce_versions', { versions: [versions[1]], directory, file_type: 'MP3', sample_rate: 96000 })).text, /MP3 can only/);
});

test('only the bounce itself talks to Pro Tools while it runs', async () => {
  const { pt, directory } = setup();
  pt.exportDelay = 100;
  await pt.call('bounce_versions', { versions: [versions[0]], directory, dry_run: false, wait_seconds: 0 });
  for (const tool of ['search_timeline', 'get_timeline_tracks', 'get_timeline_clips', 'stop']) {
    await assert.rejects(pt.call(tool, { query: 'x' }), /A bounce is running/, tool);
  }
  await pt.call('get_bounce_status', { wait_seconds: 5 });
});
