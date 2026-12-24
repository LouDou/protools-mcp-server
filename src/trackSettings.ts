import { PTSLClient } from './grpc/client.js';
import { CommandId } from './grpc/commands.js';
import { errorText, sendStep } from './tools/support.js';
import { resolveColor, resolveOutput } from './tools/tracks.js';

/** Appearance and routing that import_stems and organize_tracks give a track. */
export interface TrackSettings {
  color?: string;
  height?: string;
  output_bus?: string;
  like_track?: string;
}

export const TRACK_SETTINGS_SCHEMA = {
  color: { type: 'string', description: 'Curated name (red, blue, ...) or hex' },
  height: { type: 'string', description: 'THeight_Micro, _Mini, _Small, _Medium, _Large, _Jumbo or _Extreme' },
  output_bus: { type: 'string', description: 'Send the main output to this bus (one made with create_bus)' },
  like_track: { type: 'string', description: 'Use the same main output as this track' },
};

/** Reject settings that could only fail part way through. */
export function checkSettings(client: PTSLClient, name: string, settings: TrackSettings): void {
  if (settings.height && client.getSchema().enumNumber('TrackHeight', settings.height) === undefined) {
    throw new Error(`"${name}": "${settings.height}" is not a height. Use ${client.getSchema().canonicalEnumNames('TrackHeight').join(', ')}.`);
  }
  if (settings.output_bus && settings.like_track) throw new Error(`"${name}": give output_bus or like_track, not both.`);
}

/** Apply settings to one track, returning a message for each that failed. */
export async function applySettings(client: PTSLClient, name: string, settings: TrackSettings): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (what: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      problems.push(`${name}: ${what} not set: ${errorText(error)}`);
    }
  };
  if (settings.color) {
    await attempt('colour', async () => sendStep(client, 'SetTrackColor', CommandId.SetTrackColor, {
      track_names: [name], color_index: (await resolveColor(client, settings.color!)).index,
    }));
  }
  if (settings.height) {
    await attempt('height', () => sendStep(client, 'SetTrackHeight', CommandId.SetTrackHeight, { track_names: [name], height: settings.height }));
  }
  if (settings.output_bus || settings.like_track) {
    await attempt('output', async () => sendStep(client, 'SetTrackMainOutputAssignments', CommandId.SetTrackMainOutputAssignments, {
      track_names: [name],
      signalpath_ids: await resolveOutput(client, { bus_name: settings.output_bus, like_track: settings.like_track }),
    }));
  }
  return problems;
}

export function describeSettings(settings: TrackSettings): string {
  return [
    settings.color && `colour ${settings.color}`,
    settings.height && `height ${settings.height}`,
    settings.output_bus && `output to bus "${settings.output_bus}"`,
    settings.like_track && `output like "${settings.like_track}"`,
  ].filter(Boolean).join(', ');
}
