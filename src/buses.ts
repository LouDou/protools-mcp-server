import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config.js';
import { PTSLClient } from './grpc/client.js';
import { CommandId } from './grpc/commands.js';
import { errorText, requireSession, sendStep } from './tools/support.js';

/**
 * Buses created through this server. PTSL gives a bus's id only in the response
 * that creates it, so the ids are kept here, by session.
 */

export interface Bus {
  id: string;
  name: string;
  format: string;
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

/** The bus of this name that this server created in the open session. */
export async function findRememberedBus(client: PTSLClient, name: string): Promise<Bus | undefined> {
  const session = await requireSession(client);
  // Not checked against the source list: a new bus is inactive, and may not be listed until it is used.
  return load()[sessionKey(session.path)]?.find((b) => b.name === name);
}

export async function rememberedBus(client: PTSLClient, name: string): Promise<Bus> {
  const bus = await findRememberedBus(client, name);
  if (bus) return bus;
  const exists = (await sourceNames(client, 'EMSType_Bus')).includes(name);
  throw new Error(exists
    ? `Bus "${name}" exists, but PTSL gives no id for a bus this server did not create. Use like_track with a track that is already routed to it.`
    : `There is no bus named "${name}". Create it with create_bus.`);
}

export async function createBus(client: PTSLClient, name: string, format: string): Promise<Bus> {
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
      `This version of Pro Tools cannot create buses over PTSL (2025.10 is known to refuse). Make "${name}" in I/O Setup, ` +
      'route one track to it and use like_track, or use a routing folder, which makes its own bus.'
    );
  }
  const info = response.response_body?.signalpath_info;
  if (!info?.id) throw new Error(`Pro Tools did not return an id for bus "${name}".`);
  const bus: Bus = { id: info.id, name: info.name || name, format };

  const buses = load();
  const key = sessionKey(session.path);
  buses[key] = [...(buses[key] ?? []).filter((b) => b.name !== bus.name), bus];
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(busFile(), JSON.stringify(buses, null, 2));
  return bus;
}
