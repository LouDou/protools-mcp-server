import { home } from './home.js';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { test } from 'node:test';
import { PTSLClient } from '../src/grpc/client.js';
import { CommandId } from '../src/grpc/commands.js';
import { loadRules, matchRule } from '../src/rules.js';
import { cleanName, planCleanNames } from '../src/tools/organize.js';
import { handleToolCall } from '../src/tools/index.js';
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

/** Main output, two unused stereo buses, a mono bus, and a folder's bus further on whose pair comes last. */
function withPaths(): FakeProTools {
  const pt = new FakeProTools();
  pt.buses = [];
  const stereo = (first: number, names: string[], pair: number) => {
    for (let i = 0; i < 3; i++) pt.paths.set(`0x${(first + i).toString(16)}`, { names, master: i === pair ? 'TFormat_Stereo' : 'TFormat_Mono' });
  };
  pt.paths.set('0x301', { names: [], master: 'TFormat_Stereo' });
  stereo(0x304, ['Bus 1-2', 'Bus 1', 'Bus 2'], 0);
  stereo(0x307, ['Bus 3-4', 'Bus 3', 'Bus 4'], 0);
  pt.paths.set('0x30a', { names: ['Talk'], master: 'TFormat_Mono' });
  stereo(0x350, ['Spare Folder'], 2);
  stereo(0x353, ['Used'], 2);
  pt.add('A', { output: ['0x301'] });
  pt.add('B', { output: ['0x355'] });
  pt.selected = ['B'];
  return pt;
}

test('find_buses finds the whole of each unused bus, and leaves the session as it was', async () => {
  const pt = withPaths();
  const before = pt.state();
  const r = await pt.call('find_buses');
  assert.equal(r.isError, false, r.text);
  for (const line of ['Bus 1-2 (stereo, id 0x304)', 'Bus 3-4 (stereo, id 0x307)', 'Talk (mono, id 0x30a)', 'Spare Folder (stereo, id 0x352)']) assert.ok(r.text.includes(line), r.text);
  assert.match(r.text, /could not be told: Used\./);
  assert.deepEqual([pt.state(), pt.selected], [before, ['B']]);
  assert.equal((await pt.call('route_track_output', { action: 'assign', track_names: ['A'], bus_name: 'Spare Folder' })).isError, false);
  assert.deepEqual(pt.tracks[0].output, ['0x352']);
  assert.match((await pt.call('find_buses', { names: ['Spare Folder'] })).text, /id 0x352/, 'a bus found before is known when it is in use');
});

test('find_buses does not take one side of a bus for the whole when it starts there', async () => {
  const pt = withPaths();
  const create = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => {
    const response = await create(id, body);
    // New tracks go to the folder's bus, so that no output leads to the start.
    for (const t of pt.tracks.filter((x) => x.name === 'MCP bus search' && x.output[0] === '0x301' && !body?.signalpath_ids)) t.output = ['0x355'];
    return response;
  };
  pt.tracks[0].output = ['0x352'];
  const r = await pt.call('find_buses', { names: ['Bus 3-4', 'Bus 1'] });
  assert.ok(r.text.includes('Bus 3-4 (stereo, id 0x307)') && r.text.includes('Bus 1-2 (stereo, id 0x304)'), r.text);
  assert.match(r.text, /"Bus 1" is one side of "Bus 1-2"/);
});

test('find_buses leaves out a bus that something else starts using', async () => {
  const pt = withPaths();
  const send = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => {
    // Just before the ids of Bus 3-4 are tried, the user routes A to Bus 1-2.
    if (body?.signalpath_ids?.[0] === '0x307') pt.tracks[0].output = ['0x304'];
    return send(id, body);
  };
  const r = await pt.call('find_buses');
  assert.ok(r.text.includes('Bus 3-4 (stereo, id 0x307)') && !r.text.includes('Bus 1-2 (stereo'), r.text);
  assert.match(r.text, /could not be told: .*Bus 1-2/);
});

test('find_buses goes past an id it cannot try, and is not misled by a bus used for a moment', async () => {
  const pt = withPaths();
  const send = pt.sendRequest.bind(pt);
  let moment = true;
  pt.sendRequest = async (id: number, body: any) => {
    const path = body?.signalpath_ids?.[0];
    if (path === '0x302') return { header: { status: 'Failed' }, response_error_json: JSON.stringify({ errors: [{ command_error_message: 'wrong width' }] }) };
    // While the ids of Bus 1-2 are tried, A is routed to Talk, whose name comes first in the list.
    if (moment && path === '0x304') pt.tracks[0].output = ['0x30a'];
    if (moment && path === '0x307') { pt.tracks[0].output = ['0x301']; moment = false; }
    return send(id, body);
  };
  const r = await pt.call('find_buses', { names: ['Talk'] });
  assert.ok(!r.text.includes('Talk (stereo'), r.text);
  assert.match(r.text, /Could not be tried: .*0x302.*wrong width/);
});

/** Rename buses, as in I/O Setup: every id with names in the map gets the new ones. */
function renamePaths(pt: FakeProTools, to: Record<string, string[]>): void {
  for (const path of pt.paths.values()) path.names = to[path.names[0]] ?? path.names;
}

test('a bus renamed in Pro Tools is routed to by its new name only, without being told', async () => {
  const pt = withPaths();
  await pt.call('find_buses');
  renamePaths(pt, { 'Bus 1-2': ['Drum Bus', 'Drum L', 'Drum R'], 'Bus 3-4': ['Bus 1-2', 'Bus 1', 'Bus 2'] });
  const route = (bus_name: string) => pt.call('route_track_output', { action: 'assign', track_names: ['A'], bus_name });
  const before = pt.state();
  assert.match((await route('Bus 3-4')).text, /No bus named "Bus 3-4"/);
  assert.equal(pt.state(), before);
  assert.equal((await route('Drum Bus')).isError, false);
  assert.deepEqual(pt.tracks[0].output, ['0x304']);
  assert.equal((await route('Bus 1-2')).isError, false);
  assert.deepEqual(pt.tracks[0].output, ['0x307']);
});

test('buses are looked up when needed, once for all tracks', async () => {
  const pt = withPaths();
  const r = await pt.call('organize_tracks', { tracks: [{ track: 'A', output_bus: 'Bus 3-4' }, { track: 'B', output_bus: 'Gone', color: 'red' }], dry_run: false });
  assert.match(r.text, /Tracks meant for bus "Gone" keep their output/);
  assert.deepEqual(pt.tracks.map((t) => t.output), [['0x307'], ['0x355']]);
  assert.equal(pt.tracks[1].color, pt.palette[7]);
  assert.equal(pt.log.filter((c) => c === 'DeleteTracks').length, 1);
});

test('two buses in use that traded names are noticed when another bus comes up', async () => {
  const pt = withPaths();
  await pt.call('find_buses');
  pt.tracks[0].output = ['0x307'];
  renamePaths(pt, { 'Bus 1-2': ['Bus 3-4', 'Bus 3', 'Bus 4'], 'Bus 3-4': ['New', 'New L', 'New R'] });
  pt.tracks[0].output = ['0x304'];
  const r = await pt.call('route_track_output', { action: 'assign', track_names: ['B'], bus_name: 'Bus 3-4' });
  assert.match(r.text, /has changed\. The outputs were put back/);
  assert.deepEqual(pt.tracks[1].output, ['0x355']);
});

/** Rename Bus 3-4 just after it has been looked up. */
function renameLate(pt: FakeProTools): void {
  const send = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => {
    if (body?.track_names?.[0] === 'A' && body.signalpath_ids?.[0] === '0x307') renamePaths(pt, { 'Bus 3-4': ['Other'] });
    return send(id, body);
  };
}

test('an id that leads elsewhere is noticed, and the output put back', async () => {
  const pt = withPaths();
  renameLate(pt);
  const before = pt.state();
  const r = await pt.call('route_track_output', { action: 'assign', track_names: ['A', 'B'], bus_name: 'Bus 3-4' });
  assert.match(r.text, /has changed\. The outputs were put back/);
  assert.equal(pt.state(), before);
});

test('tracks that cannot be put back are named', async () => {
  const pt = withPaths();
  await pt.call('find_buses', { names: ['Bus 3-4'] });
  renameLate(pt);
  const send = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => {
    if (body?.track_names?.[0] === 'A') pt.paths.delete('0x301');
    return send(id, body);
  };
  const r = await pt.call('route_track_output', { action: 'assign', track_names: ['A', 'B'], bus_name: 'Bus 3-4' });
  assert.match(r.text, /wrong output: "A"/);
  assert.deepEqual(pt.tracks[1].output, ['0x355']);
});

test('find_buses passes on a refusal that is not about the id, and checks its names', async () => {
  const pt = withPaths();
  const before = pt.state();
  pt.failing.set('SetTrackMainOutputAssignments', 'busy');
  assert.match((await pt.call('find_buses')).text, /busy/);
  assert.equal(pt.state(), before);
  assert.match((await pt.call('find_buses', { names: 'Bus 3-4' })).text, /must be a list/);
});

test('find_buses stops at the names asked for, and says what it did not find', async () => {
  const pt = withPaths();
  const r = await pt.call('find_buses', { names: ['Bus 1-2'] });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.includes('0x304') && !r.text.includes('Bus 3-4'), r.text);
  const used = pt.log.length;
  assert.match((await pt.call('find_buses', { names: ['Used'] })).text, /like_track/);
  assert.ok(!pt.log.slice(used).includes('CreateNewTracks'), 'nothing to search for');
  const missing = await pt.call('find_buses', { names: ['Nope'] });
  assert.ok(missing.isError);
  assert.match(missing.text, /Not found: Nope/);
});

test('find_buses reports a temporary track it could not delete, and deletes it when the search fails', async () => {
  const pt = withPaths();
  pt.failing.set('DeleteTracks', 'busy');
  const r = await pt.call('find_buses', { names: ['Bus 1-2'] });
  assert.ok(r.isError);
  assert.match(r.text, /"MCP bus search" may be left in the session; delete them: .*busy/);
  const other = withPaths();
  other.failing.set('GetTrackMainOutputAssignments', 'no');
  const before = other.state();
  assert.ok((await other.call('find_buses')).isError);
  assert.equal(other.state(), before);
  const locked = new FakeProTools('none');
  assert.match((await locked.call('find_buses')).text, /track_structure/);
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

test('import_session_tracks brings in the tracks of another session', async () => {
  const pt = new FakeProTools();
  const source = path.join(home, 'Tpl', 'tpl.ptx');
  const open = pt.open!;
  pt.openFake(source);
  pt.add('Vox', { mute: true });
  pt.openFake(open);
  const r = await pt.call('import_session_tracks', { session_path: source });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /1 new tracks[\s\S]*"Vox"/);
  assert.ok(pt.tracks[0].mute);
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
  assert.match(r.text, /No audio was cleared.*nothing was undone/);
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

test('a chain of renames that ends at a name held elsewhere stops', async () => {
  const pt = new FakeProTools();
  pt.add('Kick');
  pt.add('Snare');
  await pt.call('snapshot_tracks', { label: 'chain' });
  pt.tracks[1].name = 'Kick';
  pt.tracks[0].name = 'Drum';
  pt.add('Snare');
  const r = await pt.call('restore_tracks', { label: 'chain', fields: ['name'] });
  assert.match(r.text, /"Drum" was not renamed: "Kick" is taken/);
  assert.deepEqual(pt.tracks.map((t) => t.name), ['Drum', 'Kick', 'Snare']);

  // The last link is refused by Pro Tools, as when an orphan playlist holds the name.
  const send = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => (body?.new_name === 'D' ? { header: { status: 'Failed' } } : send(id, body));
  const tracks = [{ track: 'Drum', new_name: 'Kick' }, { track: 'Kick', new_name: 'Snare' }, { track: 'Snare', new_name: 'D' }];
  assert.ok((await pt.call('organize_tracks', { tracks, dry_run: false })).isError);
  assert.deepEqual(pt.tracks.map((t) => t.name), ['Drum', 'Kick', 'Snare']);
});

/** Five gaps, on a track with an earlier edit to undo. */
function fiveGaps() {
  const pt = new FakeProTools();
  const file = writeWav(path.join(folder(), 'five.wav'), 11, [(t) => (Math.floor(t) % 2 ? 0 : 0.5)]);
  const vox = pt.add('Vox', { format: 'TFormat_Mono' });
  pt.addClip(vox, file, 0, 11 * RATE);
  pt.undoStack = [JSON.stringify([[]])];
  const send = pt.sendRequest.bind(pt);
  let clears = 0;
  /** Act on the nth Clear. */
  const onClear = (act: (n: number) => 'fail' | 'ignore' | 'lost' | void) => {
    const id = pt.getCommandRegistry().resolve('Clear');
    pt.sendRequest = async (command: number, body: any) => {
      const what = command === id ? act(++clears) : undefined;
      if (what === 'ignore') return { header: { status: 'Completed' } };
      if (what === 'lost') await send(command, body);
      if (what) throw new Error('connection lost');
      return send(command, body);
    };
  };
  return { pt, vox, onClear };
}

test('strip_silence counts only cuts it has seen when a step fails between checks', async () => {
  // The third does nothing and the fourth fails: back to the first check.
  const a = fiveGaps();
  a.onClear((n) => (n === 3 ? 'ignore' : n === 4 ? 'fail' : undefined));
  const mixed = await a.pt.call('strip_silence', { ...strip, dry_run: false });
  assert.match(mixed.text, /Stopped after 1 of 5 cuts: connection lost\. The cuts since .* were undone[\s\S]*undo 1 time\./);
  assert.equal(a.vox.clips.length, 2);
  assert.equal(a.pt.undoStack.length, 2);

  // The fourth fails with three good cuts made, and with the reply lost after it was made.
  for (const [what, cuts] of [['fail', 3], ['lost', 4]] as const) {
    const b = fiveGaps();
    b.onClear((n) => (n === 4 ? what : undefined));
    const r = await b.pt.call('strip_silence', { ...strip, dry_run: false });
    assert.match(r.text, new RegExp(`Stopped after ${cuts} of 5 cuts[\\s\\S]*undo ${cuts} times`));
    assert.equal(b.pt.undoStack.length, cuts + 1);
  }

  // Only the last reports success and does nothing: it may have removed automation, so no undo count is given.
  const d = fiveGaps();
  d.onClear((n) => (n === 5 ? 'ignore' : undefined));
  const last = await d.pt.call('strip_silence', { ...strip, dry_run: false });
  assert.match(last.text, /Stopped after 4 of 5 cuts.*cleared no audio.*automation[\s\S]*number of steps is not known/);
  assert.equal(d.vox.clips.length, 5);

  // Nothing can be read any more: no undo count is given.
  const c = fiveGaps();
  c.onClear((n) => { if (n === 3) c.pt.failing.set('ExportSessionInfoAsText', 'gone'); return n === 3 ? 'fail' : undefined; });
  const blind = await c.pt.call('strip_silence', { ...strip, dry_run: false });
  assert.match(blind.text, /up to 2 more cuts may have been made[\s\S]*number of steps is not known/);
  assert.doesNotMatch(blind.text, /To undo, undo/);
});

test('strip_silence leaves no track selected if none was', async () => {
  const { pt } = stripSetup();
  await pt.call('strip_silence', { ...strip, dry_run: false });
  assert.deepEqual(pt.selected, []);
});

test('snapshots taken in the same moment are kept apart', async () => {
  const pt = new FakeProTools();
  pt.add('A.01');
  pt.add('B.01');
  const results = await Promise.all(['A.01', 'B.01'].map((t) => pt.call('clean_up_names', { track_names: [t], dry_run: false })));
  const labels = results.map((r) => r.text.match(/label "([^"]+)"/)![1]);
  assert.notEqual(labels[0], labels[1]);
  await pt.call('restore_tracks', { label: labels[0], fields: ['name'] });
  assert.deepEqual(pt.tracks.map((t) => t.name), ['A.01', 'B.01']);
});

test('an output that cannot be read is reported when saving and restoring', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  pt.add('M', { type: 'TT_Midi' });
  pt.failing.set('GetTrackMainOutputAssignments', 'busy');
  const saved = await pt.call('snapshot_tracks', { label: 'outputs' });
  assert.match(saved.text, /output of "A" could not be read/);
  assert.doesNotMatch(saved.text, /"M"/);
  pt.failing.clear();
  assert.match((await pt.call('restore_tracks', { label: 'outputs' })).text, /A: its output is not in the snapshot/);
});

test('a call that waits too long is given up and never run; stop does not wait', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  const send = pt.sendRequest.bind(pt);
  let answer = () => {};
  const dialog = new Promise<void>((resolve) => (answer = resolve));
  let stuck = true;
  pt.sendRequest = async (id: number, body: any) => {
    if (stuck) { stuck = false; await dialog; }
    return send(id, body);
  };
  const first = pt.call('snapshot_tracks', { label: 'slow' });
  await assert.rejects(handleToolCall('organize_tracks', { tracks: [{ track: 'A', new_name: 'B' }], dry_run: false }, pt, 50), /snapshot_tracks has not finished/);
  await handleToolCall('stop', {}, pt, 50);
  await handleToolCall('ptsl_command', { command: 'CancelBatchJob', params: { id: 'x' } }, pt, 50);
  answer();
  assert.equal((await first).isError, false);
  await pt.call('snapshot_tracks', { label: 'after' });
  assert.equal(pt.tracks[0].name, 'A');
});

test('import_stems lists a track that landed in the wrong place, and keeps mono copies after a failed import', async () => {
  const pt = new FakeProTools();
  const dir = folder();
  writeWav(path.join(dir, 'x.wav'), 1, [tone, tone]);
  const send = pt.sendRequest.bind(pt);
  pt.sendRequest = async (id: number, body: any) => {
    const r = await send(id, body);
    pt.tracks.forEach((t) => (t.parent = ''));
    return r;
  };
  const args = { files: [dir], tracks: [{ file: 'x.wav', folder: 'F' }], use_rules: false, dry_run: false };
  const r = await pt.call('import_stems', args);
  assert.match(r.text, /not inside "F"/);
  assert.equal(JSON.parse(r.text.match(/track_ids: (\[.*\])/)![1]).length, 2);

  pt.failing.set('ImportAudioToClipList', 'half done');
  const kept = (await pt.call('import_stems', { ...args, tracks: [] })).text.match(/mono copies in (.*?), which has been kept/)![1];
  assert.ok(fs.existsSync(kept));
  fs.rmSync(kept, { recursive: true });
});

test('stop never starts playback', async () => {
  const pt = new FakeProTools();
  assert.match((await pt.call('stop')).text, /already stopped/);
  assert.ok(!pt.log.includes('TogglePlayState'));
  pt.transport = 'TState_TransportRecording';
  assert.equal((await pt.call('stop')).isError, false);
  assert.equal(pt.transport, 'TState_TransportStopped');
  pt.transport = '';
  assert.ok((await pt.call('stop')).isError);
  assert.equal(pt.transport, '');
});

test('outputs and bus ids are not used after the session is reopened', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  await pt.call('create_bus', { name: 'Mine' });
  await pt.call('snapshot_tracks', { label: 'opening' });
  const open = pt.open!;
  await pt.call('ptsl_command', { command: 'CloseSession', params: { save_on_close: false } });
  await pt.call('ptsl_command', { command: 'OpenSession', params: { session_path: open, behavior_options: {} } });
  pt.tracks[0].output = ['0xnew'];
  pt.tracks[0].height = 'THeight_Large';
  const r = await pt.call('restore_tracks', { label: 'opening' });
  assert.match(r.text, /Main outputs were left alone/);
  assert.deepEqual([pt.tracks[0].output, pt.tracks[0].height], [['0xnew'], 'THeight_Medium']);
  assert.ok((await pt.call('route_track_output', { action: 'assign', track_names: ['A'], bus_name: 'Mine' })).isError);
  assert.deepEqual(pt.tracks[0].output, ['0xnew']);
});

test('after a reset, a different session is only written to once someone has looked', async () => {
  const client: any = new PTSLClient(process.env.PTSL_PROTO_PATH!);
  let open = 'Song';
  client.ensureReady = async () => {};
  client.rawSend = async (id: number) => ({ header: { status: 'Completed' }, response_body: id === CommandId.GetSessionName ? { session_name: open } : {} });
  await client.sendRequest(CommandId.GetSessionName);
  await client.sendRequest(CommandId.Clear);

  const opening = client.getOpening();
  client.distrustSession();
  assert.notEqual(client.getOpening(), opening);
  await assert.rejects(client.sendRequest(CommandId.Clear), /Write blocked/);
  await client.sendRequest(CommandId.ExportSessionInfoAsText, { output_type: 'ESIOType_String' });
  await client.sendRequest(CommandId.GetSessionName);
  await client.sendRequest(CommandId.Clear);

  client.distrustSession();
  open = 'Other';
  await client.sendRequest(CommandId.GetSessionName);
  await assert.rejects(client.sendRequest(CommandId.Clear), /'Other' \(previously 'Song'\)/);
  await handleToolCall('get_session_info', {}, client);
  await client.sendRequest(CommandId.Clear);
});

test('a session closed while it is being looked at is neither saved nor accepted', async () => {
  const pt = new FakeProTools();
  pt.add('A');
  const send = pt.sendRequest.bind(pt);
  let opening = 'first';
  pt.getOpening = () => opening;
  pt.sendRequest = async (id: number, body: any) => {
    if (id === CommandId.GetTrackMainOutputAssignments) opening = 'second';
    return send(id, body);
  };
  assert.match((await pt.call('snapshot_tracks', { label: 'midway' })).text, /none was saved/);
  assert.match((await pt.call('restore_tracks', { label: 'midway' })).text, /No snapshot/);
  assert.equal(pt.confirmSession('Song', 'first'), false);
  assert.equal(pt.confirmSession('Song', 'second'), true);
});

test('timeline tools show edits made in Pro Tools since the last call', async () => {
  const pt = new FakeProTools();
  pt.add('Vox', { clips: [{ name: 'take', start: 0, end: RATE }] });
  assert.match((await pt.call('get_timeline_clips')).text, /take/);
  pt.tracks[0].name = 'Lead';
  pt.tracks[0].clips = [{ name: 'comp', start: RATE, end: 2 * RATE }];
  const clips = (await pt.call('get_timeline_clips')).text;
  assert.ok(/comp/.test(clips) && /Lead/.test(clips) && !/take/.test(clips), clips);
  assert.match((await pt.call('search_timeline', { query: 'take' })).text, /No results/);
  assert.match((await pt.call('get_timeline_tracks')).text, /Lead/);
  pt.failing.set('ExportSessionInfoAsText', 'busy');
  const failed = await pt.call('get_timeline_clips');
  assert.ok(failed.isError && !/comp/.test(failed.text), 'nothing old is shown when Pro Tools cannot be read');
});

/** A tracking session with the main output and enough default buses for two groups. */
function trackingSession(buses = 6): FakeProTools {
  const pt = new FakeProTools();
  pt.openFake(path.join(home, `Tracking ${Math.random()}`, 'Tracking.ptx'));
  pt.buses = [];
  pt.paths.set('0x301', { names: [], master: 'TFormat_Stereo' });
  for (let b = 0; b < buses; b++) {
    const names = [`Bus ${b * 2 + 1}-${b * 2 + 2}`, `Bus ${b * 2 + 1}`, `Bus ${b * 2 + 2}`];
    for (let i = 0; i < 3; i++) pt.paths.set(`0x${(0x304 + b * 3 + i).toString(16)}`, { names, master: i ? 'TFormat_Mono' : 'TFormat_Stereo' });
  }
  for (const name of ['Kick', 'Snare', 'Vox']) pt.add(name, { format: 'TFormat_Mono', output: ['0x301'] });
  return pt;
}

test('boxed groups are planned, built on free buses, and checked', async () => {
  const pt = trackingSession();
  const groups = [{ name: 'Drums', tracks: ['Kick', 'Snare'], color: 'red' }, { name: 'Vocals', tracks: ['Vox'], parallel: false }];
  const before = pt.state();
  const plan = await pt.call('set_up_boxed_groups', { groups });
  assert.match(plan.text, /Uses 5 stereo buses/);
  assert.equal(pt.state(), before);

  const r = await pt.call('set_up_boxed_groups', { groups, dry_run: false });
  assert.equal(r.isError, false, r.text);
  const track = (name: string) => pt.tracks.find((t) => t.name === name)!;
  assert.deepEqual(['ΣDrums', 'Para_Drums', 'ΣVocals'].map((n) => track(n).parent), ['[]Drums', '[]Drums', '[]Vocals']);
  const out = (...names: string[]) => names.map((n) => track(n).output[0]);
  assert.deepEqual(out('[]Drums', 'ΣDrums', 'Para_Drums', 'Kick', 'Snare'), ['0x301', '0x304', '0x304', '0x307', '0x307']);
  assert.deepEqual(out('[]Vocals', 'ΣVocals', 'Vox'), ['0x301', '0x30d', '0x310']);
  assert.equal(track('ΣDrums').color, track('Kick').color);
  assert.match(r.text, /"\[\]Drums" → Bus 1-2; "ΣDrums" → Bus 3-4; "Para_Drums" → Bus 5-6/);
  assert.match(r.text, /Bus 5-6 → Para_Drums/);
  assert.deepEqual(pt.selected, ['Kick', 'Snare']);

  assert.match((await pt.call('check_boxed_groups', { name: 'Drums' })).text, /Not in "\[\]Drums" yet: "Kick", "Snare"/);
  // The user drags the tracks in, renames one of them, and renames the buses.
  for (const name of ['Kick', 'Snare']) track(name).parent = '[]Drums';
  track('Kick').name = 'BD In';
  renamePaths(pt, { 'Bus 1-2': ['[]Drums'], 'Bus 3-4': ['ΣDrums'] });
  const checked = (await pt.call('check_boxed_groups', { name: 'Drums' })).text;
  assert.match(checked, /All tracks are in[\s\S]*outputs agree/);
  assert.match(checked, /"ΣDrums" → bus "ΣDrums"; "Para_Drums" → Bus 5-6/);
  assert.ok(!/Drag|Bus 1-2 →|Bus 3-4 →/.test(checked) && /Bus 5-6 → Para_Drums/.test(checked), checked);
});

test('a later boxed group does not take a bus that only a send uses, and too few buses change nothing', async () => {
  const pt = trackingSession(5);
  assert.equal((await pt.call('set_up_boxed_groups', { groups: [{ name: 'Drums', tracks: ['Kick', 'Snare'] }], dry_run: false })).isError, false);
  const before = pt.state();
  const r = await pt.call('set_up_boxed_groups', { groups: [{ name: 'Vocals', tracks: ['Vox'] }], dry_run: false });
  assert.match(r.text, /3 free stereo buses are needed, and 2 were found/);
  assert.equal(pt.state(), before);
  assert.match((await pt.call('set_up_boxed_groups', { groups: [{ name: 'Drums', tracks: ['Vox'] }] })).text, /already exists/);
});

test('an unused folder bus with a single id is found as stereo', async () => {
  const pt = trackingSession(1);
  pt.paths.set('0x320', { names: ['Old Folder'], master: 'TFormat_Stereo' });
  assert.match((await pt.call('find_buses')).text, /Old Folder \(stereo, id 0x320\)/);
});
