import { home } from './home.js';
import assert from 'node:assert/strict';
import * as path from 'path';
import { test } from 'node:test';
import { FakeProTools } from './fake.js';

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
