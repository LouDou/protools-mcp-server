import { PTSLClient } from '../grpc/client.js';
import { sessionTools, handleSessionTool } from './session.js';
import { trackTools, handleTrackTool } from './tracks.js';
import { transportTools, handleTransportTool } from './transport.js';
import { clipTools, handleClipTool } from './clips.js';
import { midiTools, handleMidiTool } from './midi.js';
import { editingTools, handleEditingTool } from './editing.js';
import { markerTools, handleMarkerTool } from './markers.js';
import { timelineTools, handleTimelineTool } from './timeline.js';
import { analyzeTools, handleAnalyzeTool } from './analyze.js';
import { bounceTools, handleBounceTool, isBouncing } from './bounce.js';
import { snapshotTools, handleSnapshotTool } from './snapshot.js';
import { stemTools, handleStemTool } from './stems.js';
import { organizeTools, handleOrganizeTool } from './organize.js';
import { stripTools, handleStripTool } from './strip.js';
import { boxedGroupTools, handleBoxedGroupTool } from './boxedGroups.js';
import { routingTools, handleRoutingTool } from './routing.js';
import { audioFileTools, handleAudioFileTool } from './audiofiles.js';
import { rawTools, handleRawTool } from './raw.js';
import { diagnosticTools, handleDiagnosticTool } from './diagnostic.js';

/**
 * All available MCP tools
 */
export const allTools = [
  ...sessionTools,
  ...trackTools,
  ...transportTools,
  ...clipTools,
  ...midiTools,
  ...editingTools,
  ...markerTools,
  ...timelineTools,
  ...analyzeTools,
  ...bounceTools,
  ...snapshotTools,
  ...stemTools,
  ...organizeTools,
  ...stripTools,
  ...routingTools,
  ...boxedGroupTools,
  ...audioFileTools,
  ...rawTools,
  ...diagnosticTools,
];

/** Tools that may run at any time: they follow a bounce, or do not involve Pro Tools. */
const UNQUEUED = new Set([...audioFileTools.map((t) => t.name), 'get_bounce_status', 'cancel_bounce']);

/** Calls that are needed when another one is stuck, and cannot upset it. */
const isUrgent = (toolName: string, args: any) =>
  toolName === 'stop' || (toolName === 'ptsl_command' && /^(CId_)?CancelBatchJob$/.test(String(args?.command)));

let queue: Promise<unknown> = Promise.resolve();
let running = '';

function refuseWhileBouncing(): void {
  // Anything else sent to Pro Tools during a bounce could end up in the file.
  if (isBouncing()) {
    throw new Error('A bounce is running, so Pro Tools is left alone. Follow it with get_bounce_status or stop it with cancel_bounce.');
  }
}

/**
 * Run a tool. Tools take turns: many are a sequence of commands that relies on
 * the selection, mutes or edit mode it has just set, which another would change.
 * A call that waits too long is given up without being run, so that a dialog in
 * Pro Tools does not leave every later call hanging.
 */
export async function handleToolCall(toolName: string, args: any, client: PTSLClient, patience = 30_000): Promise<any> {
  if (UNQUEUED.has(toolName)) return routeToolCall(toolName, args, client);
  refuseWhileBouncing();
  if (isUrgent(toolName, args)) return routeToolCall(toolName, args, client);

  let givenUp = false;
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      givenUp = true;
      reject(new Error(
        `${toolName} was not run: ${running} has not finished. If it should have by now, Pro Tools may be showing a dialog that has to be answered.`
      ));
    }, patience);
  });
  const turn = queue.then(async () => {
    if (givenUp) return;
    clearTimeout(timer);
    refuseWhileBouncing();
    running = toolName;
    return routeToolCall(toolName, args, client);
  });
  queue = turn.catch(() => undefined);
  return Promise.race([turn, tooLong]);
}

/**
 * Route tool calls to appropriate handlers
 */
async function routeToolCall(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  // Check session tools
  if (sessionTools.find((t) => t.name === toolName)) {
    return await handleSessionTool(toolName, args, client);
  }

  // Check track tools
  if (trackTools.find((t) => t.name === toolName)) {
    return await handleTrackTool(toolName, args, client);
  }

  // Check transport tools
  if (transportTools.find((t) => t.name === toolName)) {
    return await handleTransportTool(toolName, args, client);
  }

  // Check clip tools
  if (clipTools.find((t) => t.name === toolName)) {
    return await handleClipTool(toolName, args, client);
  }

  // Check MIDI tools
  if (midiTools.find((t) => t.name === toolName)) {
    return await handleMidiTool(toolName, args, client);
  }

  // Check editing tools
  if (editingTools.find((t) => t.name === toolName)) {
    return await handleEditingTool(toolName, args, client);
  }

  // Check marker tools
  if (markerTools.find((t) => t.name === toolName)) {
    return await handleMarkerTool(toolName, args, client);
  }

  // Check timeline tools
  if (timelineTools.find((t) => t.name === toolName)) {
    return await handleTimelineTool(toolName, args, client);
  }

  // Check analyze tools
  if (analyzeTools.find((t) => t.name === toolName)) {
    return await handleAnalyzeTool(toolName, args, client);
  }

  if (bounceTools.some((t) => t.name === toolName)) {
    return await handleBounceTool(toolName, args, client);
  }

  if (snapshotTools.some((t) => t.name === toolName)) {
    return await handleSnapshotTool(toolName, args, client);
  }

  if (stemTools.some((t) => t.name === toolName)) {
    return await handleStemTool(toolName, args, client);
  }

  if (organizeTools.some((t) => t.name === toolName)) {
    return await handleOrganizeTool(toolName, args, client);
  }

  if (stripTools.some((t) => t.name === toolName)) {
    return await handleStripTool(toolName, args, client);
  }

  if (routingTools.some((t) => t.name === toolName)) {
    return await handleRoutingTool(toolName, args, client);
  }

  if (boxedGroupTools.some((t) => t.name === toolName)) {
    return await handleBoxedGroupTool(toolName, args, client);
  }

  if (audioFileTools.some((t) => t.name === toolName)) {
    return await handleAudioFileTool(toolName, args);
  }

  // Check raw tools
  if (rawTools.find((t) => t.name === toolName)) {
    return await handleRawTool(toolName, args, client);
  }

  // Check diagnostic tools
  if (diagnosticTools.find((t) => t.name === toolName)) {
    return await handleDiagnosticTool(toolName, args, client);
  }

  throw new Error(`Unknown tool: ${toolName}`);
}
