import { home } from './home.js';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { test } from 'node:test';
import { loadRules, matchRule } from '../src/rules.js';
import { cleanName, planCleanNames } from '../src/tools/organize.js';
import { FakeProTools, RATE, writeWav } from './fake.js';

const tone = (t: number) => 0.3 * Math.sin(2 * Math.PI * 440 * t);
let n = 0;
const folder = () => path.join(home, `files${n++}`);

test('import_stems plans, then builds folders, buses, tracks and clips', async () => {
  const pt = new FakeProTools();
  pt.add('Bass');
  const dir = folder();
  writeWav(path.join(dir, 'Kick In.wav'), 1, [tone, tone]);
  writeWav(path.join(dir, 'Bass.wav'), 1, [tone, (t) => tone(t) / 2]);
  writeWav(path.join(dir, 'LEADVOX.wav'), 1, [tone], 44100);
  fs.mkdirSync(path.join(home, '.protools-mcp'), { recursive: true });
  fs.writeFileSync(path.join(home, '.protools-mcp', 'rules.json'), JSON.stringify({
    instruments: [
      { name: 'Kick', keywords: ['kick'], folder: 'Drums', color: 'red', output_bus: 'Drum Bus' },
      { name: 'Lead Vocal', folder: 'Vocals', height: 'THeight_Large' },
    ],
  }));
  const args = { files: [dir], position: '2|1|000' };
  const plan = await pt.call('import_stems', args);
  assert.match(plan.text, /Kick In\.wav → "Kick In" \(mono\) in "Drums".*fake stereo/, plan.text);
  assert.match(plan.text, /"Bass 1" \(stereo\)/);
  assert.equal(pt.tracks.length, 1);

  const r = await pt.call('import_stems', { ...args, dry_run: false });
  assert.equal(r.isError, false, r.text);
  const track = (name: string) => pt.tracks.find((t) => t.name === name)!;
  assert.deepEqual([track('Kick In').parent, track('Kick In').format, track('Kick In').color], ['Drums', 'TFormat_Mono', pt.palette[7]]);
  assert.deepEqual(track('Kick In').output, [pt.buses.find((b) => b.name === 'Drum Bus')!.id]);
  assert.deepEqual([track('LEADVOX').parent, track('LEADVOX').height], ['Vocals', 'THeight_Large']);
  assert.deepEqual(track('LEADVOX').clips.map((c) => [c.start, c.end]), [[2 * RATE, 3 * RATE]]);
  assert.equal(JSON.parse(r.text.match(/track_ids: (\[.*\])/)![1]).length, 5);
  assert.equal(fs.readdirSync(dir).length, 3, 'originals are untouched');
});

test('import_stems reports a clip that did not land, and refuses MIDI', async () => {
  const pt = new FakeProTools();
  const dir = folder();
  writeWav(path.join(dir, 'x.wav'), 1, [tone]);
  pt.failing.set('SpotClipsByID', 'no');
  const r = await pt.call('import_stems', { files: [dir], dry_run: false });
  assert.ok(r.isError);
  assert.match(r.text, /Imported 0 of 1[\s\S]*Placing x\.wav failed: no/);
  fs.writeFileSync(path.join(dir, 'x.mid'), '');
  assert.match((await pt.call('import_stems', { files: [path.join(dir, 'x.mid')] })).text, /import_midi/);
});

function stripSetup() {
  const pt = new FakeProTools();
  const file = writeWav(path.join(folder(), 'gappy.wav'), 6, [(t) => ((t >= 1 && t < 2) || (t >= 4 && t < 5) ? tone(t) + 0.2 : 0)]);
  const vox = pt.add('Vox', { format: 'TFormat_Mono' });
  // The clip plays the file from 0.5 s, and sits at 10 s.
  pt.addClip(vox, file, 10 * RATE, 5 * RATE, 0.5 * RATE);
  const other = pt.add('Other', { format: 'TFormat_Mono' });
  pt.addClip(other, file, 0, 6 * RATE, 0, 'other');
  return { pt, vox, other };
}
const strip = { track_names: ['Vox'], start_pad: 0, end_pad: 0 };

test('strip_silence cuts only the silence, in Slip, and restores the editing setup', async () => {
  const { pt, vox, other } = stripSetup();
  const options = { ...pt.editOptions };
  assert.match((await pt.call('strip_silence', strip)).text, /3 ranges/);
  assert.equal(vox.clips.length, 1);
  const r = await pt.call('strip_silence', { ...strip, dry_run: false });
  assert.equal(r.isError, false, r.text);
  const seconds = vox.clips.map((c) => [c.start / RATE, c.end / RATE].map((s) => Math.round(s * 100) / 100));
  assert.deepEqual(seconds, [[10.5, 11.5], [13.5, 14.5]]);
  assert.equal(other.clips.length, 1);
  assert.equal(pt.editMode, 'EMode_Shuffle');
  assert.deepEqual(pt.editOptions, options);
});

test('strip_silence undoes back to the last good check when a group is cut too', async () => {
  const { pt, vox, other } = stripSetup();
  pt.editGroup = ['Vox', 'Other'];
  other.clips = [{ name: 'other', start: 9 * RATE, end: 12 * RATE }];
  const r = await pt.call('strip_silence', { ...strip, dry_run: false });
  assert.ok(r.isError);
  assert.match(r.text, /Stopped after 0 of 3 cuts.*were undone/);
  assert.deepEqual([vox.clips.length, other.clips.length], [1, 1]);
  assert.equal(pt.log.filter((c) => c === 'Clear').length, 1);

  // The group's other track is out of reach of the first cut, so only a later check can see it.
  other.clips = [{ name: 'other', start: 14.6 * RATE, end: 14.9 * RATE }];
  const later = await pt.call('strip_silence', { ...strip, dry_run: false });
  assert.match(later.text, /Stopped after 1 of 3 cuts.*were undone/);
  assert.equal(other.clips.length, 1);
  assert.equal(vox.clips.length, 1);
});

test('strip_silence skips a clip whose length differs from its source', async () => {
  const { pt, vox } = stripSetup();
  vox.clips[0].end += 100;
  assert.match((await pt.call('strip_silence', strip)).text, /No silence to remove[\s\S]*length differs/);
});

test('names are cleaned and numbered', () => {
  assert.equal(cleanName('Vox.dup1.03'), 'Vox');
  assert.equal(cleanName('Gtr copy 2.wav'), 'Gtr');
  assert.equal(cleanName('.dup1'), '.dup1');
  assert.deepEqual(planCleanNames(['Vox', 'Vox.dup1', 'Vox.dup1.03', 'Bass.01', 'Kick'], []), [
    { from: 'Bass.01', to: 'Bass' }, { from: 'Vox', to: 'Vox 1' }, { from: 'Vox.dup1', to: 'Vox 2' }, { from: 'Vox.dup1.03', to: 'Vox 3' },
  ]);
  assert.deepEqual(planCleanNames(['Vox.01'], ['Vox', 'Vox 1']), [{ from: 'Vox.01', to: 'Vox 2' }]);
});

test('clean_up_names renames past names still in use, and is reversible', async () => {
  const pt = new FakeProTools();
  for (const name of ['A', 'A.01', 'B.wav']) pt.add(name);
  const r = await pt.call('clean_up_names', { dry_run: false });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(pt.tracks.map((t) => t.name), ['A 1', 'A 2', 'B']);
  const label = r.text.match(/label "([^"]+)"/)![1];
  await pt.call('restore_tracks', { label, fields: ['name'] });
  assert.deepEqual(pt.tracks.map((t) => t.name), ['A', 'A.01', 'B.wav']);
});

test('organize_tracks swaps names, sets colour and output, and is reversible', async () => {
  const pt = new FakeProTools();
  pt.palette[3] = '#ff000000';
  pt.add('A');
  pt.add('B', { output: ['0xother'] });
  const before = pt.state();
  const r = await pt.call('organize_tracks', { dry_run: false, tracks: [{ track: 'A', new_name: 'B', color: 'red', like_track: 'B' }, { track: 'B', new_name: 'A' }] });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(pt.tracks.map((t) => [t.name, t.output[0]]), [['B', '0xother'], ['A', '0xother']]);
  const label = r.text.match(/label "([^"]+)"/)![1];
  const back = await pt.call('restore_tracks', { label, fields: ['name', 'color', 'output'] });
  assert.equal(back.isError, false, back.text);
  assert.equal(pt.state(), before);
});

test('buses are routed to by name only when their id is known', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  await pt.call('create_bus', { name: 'New Bus' });
  assert.equal((await pt.call('route_track_output', { action: 'assign', track_names: ['A'], bus_name: 'New Bus' })).isError, false);
  assert.deepEqual(pt.tracks[0].output, [pt.buses[1].id]);
  assert.match((await pt.call('route_track_output', { action: 'assign', track_names: ['A'], bus_name: 'Old Bus' })).text, /like_track/);
  assert.match((await pt.call('create_bus', { name: 'Old Bus' })).text, /already exists/);
});

test('a snapshot is refused for another session', async () => {
  const pt = new FakeProTools();
  await pt.call('snapshot_tracks', { label: 'x' });
  pt.openFake(path.join(home, 'Else', 'Else.ptx'));
  assert.match((await pt.call('restore_tracks', { label: 'x' })).text, /belongs to/);
});

test('create_session saves and closes the open one only when allowed', async () => {
  const pt = new FakeProTools();
  const args = { name: 'New', location: home, template_group: 'Mine', template_name: 'Mix' };
  assert.match((await pt.call('create_session', args)).text, /save_open_session/);
  assert.match((await pt.call('create_session', { ...args, save_open_session: true })).text, /Created and opened "New"/);
  assert.ok(pt.log.includes('SaveSession'));
  const open = pt.open;
  pt.failing.set('CreateSession', 'no such template');
  const failed = await pt.call('create_session', { ...args, name: 'Other', save_open_session: true });
  assert.match(failed.text, /no such template.*is open again/);
  assert.equal(pt.open, open);
});

test('import_session_tracks sends a request the proto accepts', async () => {
  const pt = new FakeProTools();
  const file = path.join(home, 'tpl.ptx');
  fs.writeFileSync(file, '');
  assert.match((await pt.call('import_session_tracks', { session_path: file })).text, /does not know Import/);
});

test('instruments are recognised', () => {
  const expected: Record<string, string> = {
    'Kick In': 'Kick', SNRTOP: 'Snare', LEADVOX: 'Lead Vocal', 'Bass Drum 2': 'Kick', BassDI: 'Bass', 'BV Hi L': 'Backing Vocal',
    GTRAMP: 'Guitar', OH: 'Overheads', 'backing_vox_01': 'Backing Vocal', Bassoon: 'Woodwind', '808': 'Bass',
  };
  for (const [name, instrument] of Object.entries(expected)) assert.equal(matchRule(name, [])?.name, instrument, name);
  assert.equal(matchRule('Audio 1_03', []), null);
});

test('strip_silence sends no undo for a clear that did nothing', async () => {
  const { pt, vox } = stripSetup();
  pt.undoStack = ['an earlier edit'];
  pt.locked = ['Vox'];
  const r = await pt.call('strip_silence', { ...strip, dry_run: false });
  assert.match(r.text, /cleared no audio, so nothing was undone/);
  assert.deepEqual(pt.undoStack, ['an earlier edit']);
  assert.equal(vox.clips.length, 1);
});

test('strip_silence listens to both channels of a stereo clip', async () => {
  const pt = new FakeProTools();
  const dir = folder();
  const track = pt.add('V');
  pt.addClip(track, writeWav(path.join(dir, 'V.L.wav'), 4, [(t) => (t < 1 ? 0.5 : 0)]), 0, 4 * RATE, 0, 'V.L');
  assert.match((await pt.call('strip_silence', { ...strip, track_names: ['V'] })).text, /only one of its channels/);
  pt.addClip(track, writeWav(path.join(dir, 'V.R.wav'), 4, [(t) => (t < 3 ? 0.5 : 0)]), 0, 4 * RATE, 0, 'V.R');
  track.clips.pop();
  assert.match((await pt.call('strip_silence', { ...strip, track_names: ['V'] })).text, /1 ranges[\s\S]*samples 144000–192000/);
});

test('import_stems goes on without a bus it cannot create, and keeps files Pro Tools did not copy', async () => {
  const pt = new FakeProTools();
  const dir = folder();
  writeWav(path.join(dir, 'x.wav'), 1, [tone, tone]);
  pt.failing.set('CreateSignalPath', "Creating signal paths of type 'SPType_Bus' is not yet implemented.");
  pt.linkImports = true;
  const r = await pt.call('import_stems', { files: [dir], tracks: [{ file: 'x.wav', output_bus: 'New' }], dry_run: false });
  assert.match(r.text, /Imported 1 of 1[\s\S]*keep their default output[\s\S]*has been kept/);
  assert.ok(pt.files.every((f) => fs.existsSync(f.path)));
  fs.rmSync(path.dirname(path.dirname(pt.files[0].path)), { recursive: true });
});

test('a rename that fails half way does not leave a temporary name', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  pt.add('B');
  const send = pt.sendRequest.bind(pt);
  // "A" is refused the first time, as if another playlist held it.
  let first = true;
  pt.sendRequest = async (id: number, body: any) => {
    if (body?.new_name === 'A' && first) {
      first = false;
      return { header: { status: 'Failed' }, response_error_json: '{"errors":[{"command_error_message":"held"}]}' };
    }
    return send(id, body);
  };
  const r = await pt.call('organize_tracks', { dry_run: false, tracks: [{ track: 'A', new_name: 'B' }, { track: 'B', new_name: 'A' }] });
  assert.ok(r.isError);
  assert.deepEqual(pt.tracks.map((t) => t.name), ['A', 'B'], r.text);
});

test('restore_tracks does not give one track the state of another that took its name', async () => {
  const pt = new FakeProTools();
  pt.add('A', { height: 'THeight_Large' });
  pt.add('B', { height: 'THeight_Small' });
  await pt.call('snapshot_tracks', { label: 'names' });
  pt.tracks.shift();
  pt.tracks[0].name = 'A';
  await pt.call('restore_tracks', { label: 'names' });
  assert.equal(pt.tracks[0].height, 'THeight_Small');
});

test('a file that is not a rules file is refused without quoting it', () => {
  const file = path.join(home, 'secret.json');
  fs.writeFileSync(file, 'password=hunter2');
  assert.throws(() => loadRules(file), (e: Error) => /could not be read as JSON/.test(e.message) && !/password|hunter/.test(e.message));
  assert.throws(() => loadRules(path.join(home, 'secret.txt')), /must be a \.json file/);
});
