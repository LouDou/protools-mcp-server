import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config.js';
import { PTSLClient } from './grpc/client.js';
import { CommandId } from './grpc/commands.js';
import { errorText, listTracks, requireSession, sendStep } from './tools/support.js';

/**
 * Buses this server created or found. PTSL never gives the id of a bus along with
 * its name except when creating it, so the ids are kept here, by session.
 *
 * Buses get renamed, deleted and made in Pro Tools at any time, and nothing tells
 * this server. A remembered name is a guess until the bus has been seen under it.
 */

export interface Bus {
  id: string;
  name: string;
  format: string;
  /** Every id and name of the bus, with those of its left and right, when it was found by a search. */
  ids?: string[];
  names?: string[];
  /** The opening of the session in which the id holds; see PTSLClient.getOpening. */
  opening: string;
}

type BusFile = Record<string, Bus[]>;

const busFile = () => path.join(getConfigDir(), 'buses.json');
const sessionKey = (sessionPath: string) => sessionPath.replace(/[\\/]+/g, '/').toLowerCase();

function load(): BusFile {
  return fs.existsSync(busFile()) ? JSON.parse(fs.readFileSync(busFile(), 'utf8')) : {};
}

/** Names of the session's sources of one kind, as the Bounce Mix dialog lists them. */
export async function sourceNames(client: PTSLClient, type: string): Promise<string[]> {
  const response = await sendStep(client, 'GetExportMixSourceList', CommandId.GetExportMixSourceList, { type });
  return response.response_body?.source_list ?? [];
}

/** The bus of this name, if this server created or found it since the session was opened. */
export async function findRememberedBus(client: PTSLClient, name: string): Promise<Bus | undefined> {
  const session = await requireSession(client);
  // Not checked against the source list: a new bus is inactive, and may not be listed until it is used.
  return load()[sessionKey(session.path)]?.find((b) => b.name === name && b.opening === client.getOpening());
}

export async function rememberedBus(client: PTSLClient, name: string): Promise<Bus> {
  const bus = await findRememberedBus(client, name);
  if (bus) return bus;
  const exists = (await sourceNames(client, 'EMSType_Bus')).includes(name);
  throw new Error(exists
    ? `Bus "${name}" is in use, but its id is not known. Use like_track with a track that is already routed to it; if there is none, route one there in Pro Tools.`
    : `The id of a bus named "${name}" is not known.`);
}

export async function createBus(client: PTSLClient, name: string, format: string): Promise<Bus> {
  const opening = client.getOpening();
  const session = await requireSession(client);
  if ((await sourceNames(client, 'EMSType_Bus')).includes(name)) {
    throw new Error(`A bus named "${name}" already exists.`);
  }
  let response: any;
  try {
    response = await sendStep(client, `Creating bus "${name}"`, CommandId.CreateSignalPath, {
      signalpath_name: name,
      signalpath_type: 'SPType_Bus',
      signalpath_format: format,
    });
  } catch (error) {
    if (!/not yet implemented/i.test(errorText(error))) throw error;
    throw new Error(
      `This version of Pro Tools cannot create buses over PTSL (2025.10 and 2026.4 refuse). Make "${name}" in I/O Setup, ` +
      'or use one that is there: find_buses looks up its id.'
    );
  }
  const info = response.response_body?.signalpath_info;
  if (!info?.id) throw new Error(`Pro Tools did not return an id for bus "${name}".`);
  const bus: Bus = { id: info.id, name: info.name || name, format, opening };

  remember(session.path, [bus]);
  return bus;
}

/**
 * Make sure of the ids of these buses, searching for those that are not known or
 * go by another name. Returns why each of the others cannot be used.
 */
export async function prepareBuses(client: PTSLClient, names: string[]): Promise<{ missing: Map<string, string>; problems: string[] }> {
  const missing = new Map<string, string>();
  if (!names.length) return { missing, problems: [] };
  let search: BusSearch;
  try {
    search = await findBuses(client, names);
  } catch (error) {
    for (const name of names) missing.set(name, `Bus "${name}" could not be looked up: ${errorText(error)}`);
    return { missing, problems: [] };
  }
  for (const name of names) {
    if (search.found.some((b) => b.name === name)) continue;
    const whole = search.found.find((b) => b.names?.includes(name));
    missing.set(name, whole ? `"${name}" is one side of bus "${whole.name}", and cannot be routed to by name.`
      : search.unresolved.includes(name) ? `Bus "${name}" exists, but its id could not be told. Use like_track with a track that is already routed to it; if there is none, route one there in Pro Tools.`
        : `No bus named "${name}" was found.${search.stopped ? ` ${search.stopped}` : ''}`);
  }
  return { missing, problems: search.problems };
}

function remember(sessionPath: string, found: Bus[], gone: string[] = []): void {
  const buses = load();
  const key = sessionKey(sessionPath);
  buses[key] = [...(buses[key] ?? []).filter((b) => !found.some((f) => f.name === b.name || f.id === b.id) && !gone.includes(b.id)), ...found];
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(busFile(), JSON.stringify(buses, null, 2));
}

/** Drop a bus whose id turned out to be wrong. */
export async function forgetBus(client: PTSLClient, name: string): Promise<void> {
  const session = await requireSession(client);
  const buses = load();
  const key = sessionKey(session.path);
  buses[key] = (buses[key] ?? []).filter((b) => b.name !== name);
  fs.writeFileSync(busFile(), JSON.stringify(buses, null, 2));
}

export interface BusSearch {
  found: Bus[];
  /** Names in use when the search began: by an output, a send or an input. */
  inUse: string[];
  /** Names whose ids could not be told: in use before the search, or neither mono nor stereo. */
  unresolved: string[];
  /** Ids that exist, or may, but could not be tried, with the reason. */
  refused: string[];
  /** Why the search ended before the last id, if it did. */
  stopped: string;
  problems: string[];
}

/** Ids tried past the last valid one, in both directions. Paths made since the session was opened can be 40 further on. */
const GAP = 96;
const SEARCH_MS = 40_000;
/** Time for reading where the search starts, which takes a request per track. */
const SEED_MS = 10_000;
const TEMPORARY = 'MCP bus search';

/**
 * Find the ids of existing buses. Pro Tools numbers its signal paths afresh each
 * time a session is opened, in runs with gaps between them. It refuses an id that
 * does not exist, and lists a bus by name while something uses it. So an empty
 * track is routed to each id in turn, and the name that appears is that id's bus.
 *
 * A stereo bus has three ids in a row (the pair, left and right) that show the same
 * names. Only the pair can be assigned to a stereo master fader. The order varies,
 * and so does the number of names, so neither tells which id is the pair.
 *
 * A bus that is in use from the start shows no new name, so it cannot be found this way.
 *
 * Buses known from before are tried first, so one that has been renamed gets its new name.
 */
export async function findBuses(client: PTSLClient, wanted: string[]): Promise<BusSearch> {
  const deadline = Date.now() + SEARCH_MS;
  const opening = client.getOpening();
  const session = await requireSession(client);
  const tracks = await listTracks(client);
  const selected = tracks.filter((t) => !/None$/.test(String(t.track_attributes?.is_selected ?? 'None'))).map((t) => t.name);
  const inUse = await sourceNames(client, 'EMSType_Bus');
  const remembered = (load()[sessionKey(session.path)] ?? []).filter((b) => b.opening === opening);
  /** Those whose name is in use; the others have to be tried. */
  const known = remembered.filter((b) => inUse.includes(b.name));
  const gone: string[] = [];
  const namesOf = (b: Bus) => b.names ?? [b.name];
  const isKnown = (name: string) => known.some((b) => namesOf(b).includes(name));
  const asked = (names: string[]) => !wanted.length || names.some((n) => wanted.includes(n));
  const result: BusSearch = {
    found: known.filter((b) => asked(namesOf(b))),
    unresolved: inUse.filter((n) => !isKnown(n) && asked([n])),
    inUse, refused: [], stopped: '', problems: [],
  };
  if (wanted.length && wanted.every((w) => inUse.includes(w))) return result;

  const create = async (type: string, format: string): Promise<string> => {
    const response = await sendStep(client, 'Creating a temporary track', CommandId.CreateNewTracks, {
      number_of_tracks: 1, track_name: TEMPORARY, track_type: type, track_format: format, track_timebase: 'TTimebase_Samples',
    });
    const id = response.response_body?.created_track_ids?.[0];
    if (!id) throw new Error('Pro Tools did not return the id of the temporary track.');
    return id;
  };
  const assign = (track: string, id: string) =>
    sendStep(client, `Trying signal path ${id}`, CommandId.SetTrackMainOutputAssignments, { track_ids: [track], signalpath_ids: [id] });
  const outputOf = async (track: string): Promise<string[]> =>
    (await sendStep(client, 'GetTrackMainOutputAssignments', CommandId.GetTrackMainOutputAssignments, { track_ids: [track] }))
      .response_body?.signalpath_ids ?? [];
  const newNames = async () => (await sourceNames(client, 'EMSType_Bus')).filter((n) => !inUse.includes(n));
  const hex = (n: number) => `0x${n.toString(16)}`;

  /** The names each id brought up: none if it does not exist, is no bus, or was in use. */
  const tried = new Map<number, string[]>();
  const skip = (b: Bus) => (b.ids ?? []).forEach((id) => tried.set(parseInt(id, 16), []));
  known.forEach(skip);
  const sought = () => wanted.filter((w) => !inUse.includes(w) && !isKnown(w));
  /** Ids in a row with the same names, apart from `ignored` ones. Those whose ends were not both seen are left out. */
  const groups = (ignored: string[] = []) => {
    const all: { names: string[]; ids: number[] }[] = [];
    for (const n of [...tried.keys()].sort((a, b) => a - b)) {
      const names = tried.get(n)!.filter((x) => !ignored.includes(x));
      if (!names.length) continue;
      const last = all[all.length - 1];
      if (last && last.ids[last.ids.length - 1] === n - 1 && last.names.join('\n') === names.join('\n')) last.ids.push(n);
      else all.push({ names, ids: [n] });
    }
    return all.filter((g) => tried.has(g.ids[0] - 1) && tried.has(g.ids[g.ids.length - 1] + 1));
  };

  let failed = '';
  try {
    const probe = await create('TType_Audio', 'TFormat_Stereo');
    const seeds = await outputOf(probe);
    const doubtful = remembered.filter((b) => !known.includes(b));
    doubtful.sort((a, b) => Number(asked(namesOf(b))) - Number(asked(namesOf(a))));
    for (const bus of doubtful) {
      if (wanted.length && !sought().length) break;
      let names: string[] = [];
      try {
        await assign(probe, bus.id);
        names = await newNames();
      } catch {
        // The id does not exist.
      }
      if (!names.length) {
        gone.push(bus.id);
        continue;
      }
      const current = { ...bus, name: names.includes(bus.name) ? bus.name : names[0], names };
      known.push(current);
      skip(current);
      result.found.push(...(asked(names) ? [current] : []));
    }
    const missing = sought();
    for (const track of wanted.length && !missing.length ? [] : tracks) {
      if (Date.now() > deadline - SEARCH_MS + SEED_MS) break;
      try {
        seeds.push(...(await outputOf(track.id)));
      } catch {
        // Track types without a main output are refused.
      }
    }
    const numbers = seeds.map((s) => parseInt(s, 16)).filter((n) => n > 0);
    if (numbers.length === 0) throw new Error('No track has an output to start the search from.');
    const [lowest, highest] = [Math.min(...numbers), Math.max(...numbers)];

    let refusals = 0;
    /** Try ids in one direction until GAP in a row do not exist. True when there is no need to go on. */
    const scan = async (from: number, step: 1 | -1, atLeast: number): Promise<boolean> => {
      let last = atLeast;
      const reached = (n: number) => { if ((n - last) * step > 0) last = n; };
      for (let n = from; n > 0 && (last - n) * step >= -GAP; n += step) {
        if (Date.now() > deadline) {
          result.stopped = `The search was stopped after ${SEARCH_MS / 1000} seconds, so some buses may be missing. Another run skips the buses found so far, and may get further.`;
          return true;
        }
        if (tried.has(n)) {
          reached(n);
          continue;
        }
        let exists = true;
        try {
          await assign(probe, hex(n));
        } catch (error) {
          exists = false;
          if (/signal path with id/i.test(errorText(error))) refusals = 0;
          else {
            // One id may be of a kind the track cannot use; several in a row mean something else is wrong.
            if (++refusals === 3) throw error;
            result.refused.push(errorText(error));
          }
        }
        if (exists) refusals = 0;
        if (exists) reached(n);
        tried.set(n, exists ? await newNames() : []);
        if (missing.length && missing.every((w) => groups().some((g) => g.names.includes(w)))) return true;
      }
      return false;
    };
    if ((!wanted.length || missing.length) && !(await scan(lowest, 1, highest))) await scan(lowest - 1, -1, lowest);

    // Something else that came into use during the search shows up beside every later id.
    await sendStep(client, 'ClearTrackMainOutputAssignments', CommandId.ClearTrackMainOutputAssignments, { track_ids: [probe] });
    const disturbed = await newNames();
    result.unresolved.push(...disturbed.filter((n) => asked([n])));
    const complete = groups(disturbed);
    // A bus that was in use for a moment only may have given its name to another's ids.
    const confirmed = new Set<string>();
    for (const { names, ids } of complete.filter((g) => asked(g.names))) {
      await assign(probe, hex(ids[0]));
      const seen = (await newNames()).filter((n) => !disturbed.includes(n));
      if (seen.join('\n') === names.join('\n')) confirmed.add(hex(ids[0]));
    }

    const masters: Record<string, string> = {};
    for (const { names, ids } of complete) {
      if (!asked(names)) continue;
      // The bus of a routing folder can have one id with a name, and be stereo.
      const formats = { 1: ['Mono', 'Stereo'], 3: ['Stereo'] }[ids.length] ?? [];
      let format = '';
      const ambiguous = complete.some((g) => g.ids !== ids && g.names.some((n) => names.includes(n)));
      let whole = 0;
      for (const width of !ambiguous && confirmed.has(hex(ids[0])) ? formats : []) {
        masters[width] ??= await create('TType_Master', `TFormat_${width}`);
        for (const id of whole ? [] : ids) {
          try {
            await assign(masters[width], hex(id));
            [whole, format] = [id, width];
            break;
          } catch {
            // A master fader refuses a path of another width.
          }
        }
      }
      // Pro Tools lists the whole bus first, then its left and right.
      if (whole) result.found.push({ id: hex(whole), name: names[0], format: `SFormat_${format}`, opening, ids: ids.map(hex), names });
      else result.unresolved.push(names[0]);
    }
  } catch (error) {
    failed = errorText(error);
  } finally {
    const cleanUp = async (what: string, action: () => Promise<unknown>) => {
      try {
        await action();
      } catch (error) {
        result.problems.push(`${what}: ${errorText(error)}`);
      }
    };
    await cleanUp(`Temporary tracks named "${TEMPORARY}" may be left in the session; delete them`, async () => {
      // By comparison with the tracks from before: a create whose answer was lost may have worked.
      const left = async () => (await listTracks(client)).filter((t) => t.name.startsWith(TEMPORARY) && !tracks.some((b) => b.id === t.id)).map((t) => t.id);
      const temporary = await left();
      if (!temporary.length) return;
      await sendStep(client, 'DeleteTracks', CommandId.DeleteTracks, {
        track_ids: temporary,
        delete_track_behavior_options: { keep_folder_members: true, keep_alternate_playlists: false, coalesce_automation: false },
      });
      if ((await left()).length) throw new Error('Pro Tools reported success, but they are there');
    });
    if (selected.length) {
      await cleanUp('The track selection was not restored', () =>
        sendStep(client, 'SelectTracksByName', CommandId.SelectTracksByName, { track_names: selected, selection_mode: 'SMode_Replace' }));
    }
  }
  if (failed) throw new Error([failed, ...result.problems].join(' '));
  if ((await requireSession(client)).path !== session.path || client.getOpening() !== opening) {
    throw new Error('The session or its connection was closed during the search, so nothing was remembered.');
  }
  result.unresolved = [...new Set(result.unresolved)];
  remember(session.path, [...known, ...result.found.filter((b) => !known.includes(b))], gone);
  return result;
}
