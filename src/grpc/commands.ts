/**
 * PTSL command inventory and permission policy.
 *
 * The full command inventory (name <-> id) is derived at runtime from the loaded
 * PTSL.proto by CommandRegistry, so `ptsl_command` can reach every command the
 * installed Pro Tools version defines and can never drift from it.
 *
 * What stays hand-maintained here is policy: which commands are always allowed
 * and which permission group gates the rest. Both tables are keyed by canonical
 * command name (the proto name without its `CId_` prefix). A command the proto
 * defines but this policy does not mention is blocked.
 */

/**
 * IDs of the commands this server's own tools call. PTSL never renumbers a
 * command, so these constants are stable; they are not the inventory.
 */
export enum CommandId {
  // Connection
  RegisterConnection = 70,
  GetPTSLVersion = 55,

  // Session Management
  CreateSession = 0,
  OpenSession = 1,
  CloseSession = 17,
  SaveSession = 18,
  SaveSessionAs = 19,

  // Session Properties
  GetSessionName = 42,
  GetSessionPath = 43,
  GetSessionSampleRate = 35,
  GetSessionBitDepth = 36,
  GetSessionTimeCodeRate = 38,
  GetSessionStartTime = 44,
  GetSessionLength = 45,
  GetMainCounterFormat = 102,

  // Track Operations
  GetTrackList = 3,
  CreateNewTracks = 72,
  SelectTracksByName = 73,
  DeleteTracks = 157,
  RenameTargetTrack = 8,

  // Routing / Signal Paths
  CreateSignalPath = 146,
  DeleteSignalPaths = 164,
  SetTrackMainOutputAssignments = 147,
  ClearTrackMainOutputAssignments = 161,
  GetTrackMainOutputAssignments = 165,

  // Track Properties
  SetTrackMuteState = 85,
  SetTrackSoloState = 86,
  SetTrackSoloSafeState = 87,
  SetTrackRecordEnableState = 88,
  SetTrackColor = 153,
  SetTrackHeight = 160,
  GetColorPalette = 156,

  // Transport
  SetPlaybackMode = 32,
  SetRecordMode = 33,
  GetPlaybackMode = 56,
  GetRecordMode = 57,
  GetTransportState = 59,
  TogglePlayState = 64,
  ToggleRecordEnable = 65,
  PlayHalfSpeed = 66,
  RecordHalfSpeed = 67,

  // Editing
  Cut = 20,
  Copy = 21,
  Paste = 22,
  Clear = 23,

  // Edit Tools
  GetEditMode = 74,
  SetEditMode = 75,
  GetEditTool = 76,
  SetEditTool = 77,
  GetEditModeOptions = 79,
  SetEditModeOptions = 80,
  CreateFadesBasedOnPreset = 7,

  // Timeline
  SetTimelineSelection = 81,
  GetTimelineSelection = 82,

  // Undo/Redo
  Undo = 104,
  Redo = 105,

  // Memory Locations / Markers
  ClearMemoryLocation = 61,
  EditMemoryLocation = 68,
  GetMemoryLocations = 69,
  CreateMemoryLocation = 71,
  SelectMemoryLocation = 84,
  ClearAllMemoryLocations = 117,

  // Clips
  GetClipList = 125,
  GetMediaFileInfo = 126,
  GroupClips = 111,
  GetTrackPlaylists = 154,

  // Import
  Import = 2,
  ImportAudioToClipList = 123,
  SpotClipsByID = 124,
  GetTimeAsType = 118,

  // Export
  ExportClipsAsFiles = 10,
  ExportMix = 28,
  GetExportMixSourceList = 128,
  ExportSessionInfoAsText = 30,

  // File Operations
  GetFileLocation = 16,
}

/**
 * Permission groups for fine-grained access control
 */
export enum PermissionGroup {
  CLIPBOARD = 'clipboard',          // Cut, Paste, Clear (and their Special variants)
  EDITING = 'editing',              // Clip edits: trim, fades, consolidate, spot, group, rename
  MEMORY = 'memory',                // Markers/memory locations
  TRACK_STATE = 'track_state',      // Record enable, safe states, inactive/frozen/hidden
  TRACK_STRUCTURE = 'track_structure', // Create/delete/rename tracks, routing
  SESSION = 'session',              // Save, Open, Close, Create, Import, session settings
  EXPORT = 'export',                // Export operations
  RECORDING = 'recording',          // Record mode/enable
}

/**
 * Map commands (by canonical name) to their permission groups
 */
export const COMMAND_PERMISSION_GROUPS = new Map<string, PermissionGroup>([
  // Clipboard operations
  ['Cut', PermissionGroup.CLIPBOARD],
  ['Paste', PermissionGroup.CLIPBOARD],
  ['Clear', PermissionGroup.CLIPBOARD],
  ['CutSpecial', PermissionGroup.CLIPBOARD],
  ['PasteSpecial', PermissionGroup.CLIPBOARD],
  ['ClearSpecial', PermissionGroup.CLIPBOARD],

  // Clip editing
  ['TrimToSelection', PermissionGroup.EDITING],
  ['CreateFadesBasedOnPreset', PermissionGroup.EDITING],
  ['ConsolidateClip', PermissionGroup.EDITING],
  ['Spot', PermissionGroup.EDITING],
  ['SpotClipsByID', PermissionGroup.EDITING],
  ['CreateAudioClips', PermissionGroup.EDITING],
  ['RenameSelectedClip', PermissionGroup.EDITING],
  ['RenameTargetClip', PermissionGroup.EDITING],
  ['GroupClips', PermissionGroup.EDITING],
  ['UngroupClips', PermissionGroup.EDITING],
  ['UngroupAllClips', PermissionGroup.EDITING],
  ['RegroupClips', PermissionGroup.EDITING],
  ['RepeatSelection', PermissionGroup.EDITING],
  ['DuplicateSelection', PermissionGroup.EDITING],
  ['UndoAll', PermissionGroup.EDITING],
  ['RedoAll', PermissionGroup.EDITING],
  ['ClearUndoQueue', PermissionGroup.EDITING],

  // Memory locations/markers
  ['ClearMemoryLocation', PermissionGroup.MEMORY],
  ['EditMemoryLocation', PermissionGroup.MEMORY],
  ['CreateMemoryLocation', PermissionGroup.MEMORY],
  ['ClearAllMemoryLocations', PermissionGroup.MEMORY],
  ['SetMemoryLocationsManageMode', PermissionGroup.MEMORY],

  // Track state
  ['SetTrackRecordEnableState', PermissionGroup.TRACK_STATE],
  ['SetTrackRecordSafeEnableState', PermissionGroup.TRACK_STATE],
  ['SetTrackSoloSafeState', PermissionGroup.TRACK_STATE],
  ['SetTrackInputMonitorState', PermissionGroup.TRACK_STATE],
  ['SetTrackSmartDspState', PermissionGroup.TRACK_STATE],
  ['SetTrackDSPModeSafeState', PermissionGroup.TRACK_STATE],
  ['SetTrackHiddenState', PermissionGroup.TRACK_STATE],
  ['SetTrackInactiveState', PermissionGroup.TRACK_STATE],
  ['SetTrackFrozenState', PermissionGroup.TRACK_STATE],
  ['SetTrackOnlineState', PermissionGroup.TRACK_STATE],

  // Track structure
  ['CreateNewTracks', PermissionGroup.TRACK_STRUCTURE],
  ['DeleteTracks', PermissionGroup.TRACK_STRUCTURE],
  ['RenameTargetTrack', PermissionGroup.TRACK_STRUCTURE],
  ['SetTrackTimebase', PermissionGroup.TRACK_STRUCTURE],
  ['CreateSignalPath', PermissionGroup.TRACK_STRUCTURE],
  ['DeleteSignalPaths', PermissionGroup.TRACK_STRUCTURE],
  ['SetTrackMainOutputAssignments', PermissionGroup.TRACK_STRUCTURE],
  ['ClearTrackMainOutputAssignments', PermissionGroup.TRACK_STRUCTURE],

  // Session operations
  ['CreateSession', PermissionGroup.SESSION],
  ['OpenSession', PermissionGroup.SESSION],
  ['CloseSession', PermissionGroup.SESSION],
  ['SaveSession', PermissionGroup.SESSION],
  ['SaveSessionAs', PermissionGroup.SESSION],
  ['Import', PermissionGroup.SESSION],
  ['ImportAudioToClipList', PermissionGroup.SESSION],
  ['ImportVideo', PermissionGroup.SESSION],
  ['UpdateVideo', PermissionGroup.SESSION],
  ['RefreshTargetAudioFiles', PermissionGroup.SESSION],
  ['RefreshAllModifiedAudioFiles', PermissionGroup.SESSION],
  ['SetSessionAudioFormat', PermissionGroup.SESSION],
  ['SetSessionBitDepth', PermissionGroup.SESSION],
  ['SetSessionInterleavedState', PermissionGroup.SESSION],
  ['SetSessionTimeCodeRate', PermissionGroup.SESSION],
  ['SetSessionFeetFramesRate', PermissionGroup.SESSION],
  ['SetSessionAudioRatePullSettings', PermissionGroup.SESSION],
  ['SetSessionVideoRatePullSettings', PermissionGroup.SESSION],
  ['SetSessionStartTime', PermissionGroup.SESSION],
  ['SetSessionLength', PermissionGroup.SESSION],

  // Export operations
  ['ExportClipsAsFiles', PermissionGroup.EXPORT],
  ['ExportMix', PermissionGroup.EXPORT],
  ['ExportSessionInfoAsText', PermissionGroup.EXPORT],
  ['ExportSelectedTracksAsAAFOMF', PermissionGroup.EXPORT],
  ['BounceTrack', PermissionGroup.EXPORT],
  ['WriteSelectedTranscriptionToJSONFile', PermissionGroup.EXPORT],

  // Recording
  ['SetRecordMode', PermissionGroup.RECORDING],
  ['ToggleRecordEnable', PermissionGroup.RECORDING],
  ['RecordHalfSpeed', PermissionGroup.RECORDING],
]);

/**
 * Commands that are always allowed: queries, playback control, and view or
 * selection state that does not change session content.
 */
export const READ_ONLY_COMMANDS = new Set<string>([
  // Connection / general
  'RegisterConnection',
  'GetPTSLVersion',
  'HostReadyCheck',
  'GetTaskStatus',
  'GetDynamicProperties',
  'ShowRendererWindow',

  // Session queries
  'GetSessionName',
  'GetSessionPath',
  'GetSessionIDs',
  'GetSessionAudioFormat',
  'GetSessionSampleRate',
  'GetSessionBitDepth',
  'GetSessionInterleavedState',
  'GetSessionTimeCodeRate',
  'GetSessionFeetFramesRate',
  'GetSessionAudioRatePullSettings',
  'GetSessionVideoRatePullSettings',
  'GetSessionStartTime',
  'GetSessionLength',
  'GetSessionSystemDelayInfo',
  'GetMainCounterFormat',
  'GetSubCounterFormat',
  'GetFileLocation',
  'GetMediaFileInfo',
  'GetExportMixSourceList',
  'GetMonitorOutputPath',
  'GetRendererOutSignalPath',

  // Tracks
  'GetTrackList',
  'GetTrackPlaylists',
  'GetTrackMainOutputAssignments',
  'GetColorPalette',
  'SelectTracksByName',
  'SetTrackMuteState',
  'SetTrackSoloState',
  'SetTrackColor',
  'SetTrackHeight',
  'SetTrackOpenState',

  // Transport
  'GetPlaybackMode',
  'GetRecordMode',
  'GetTransportState',
  'GetTransportArmed',
  'TogglePlayState',
  'PlayHalfSpeed',
  'SetPlaybackMode',

  // Edit tools, modes, counters, zoom
  'GetEditMode',
  'GetEditTool',
  'GetEditModeOptions',
  'SetEditMode',
  'SetEditTool',
  'SetEditModeOptions',
  'SetMainCounterFormat',
  'SetSubCounterFormat',
  'RecallZoomPreset',

  // Selection
  'GetTimelineSelection',
  'SetTimelineSelection',
  'GetEditSelection',
  'SelectAllClipsOnTrack',
  'ExtendSelectionToTargetTracks',
  'Copy',
  'CopySpecial',
  'Undo',
  'Redo',

  // Memory locations (read / navigate)
  'GetMemoryLocations',
  'GetMemoryLocationsManageMode',
  'SelectMemoryLocation',

  // Clips
  'GetClipList',

  // Time arithmetic
  'GetTimeAsType',
  'SubtractLocations',
  'AddLengthToLocation',
  'SubtractPositions',
  'AddLengthToPosition',

  // Batch jobs and events (the commands inside a batch are still checked individually)
  'CreateBatchJob',
  'GetBatchJobStatus',
  'CompleteBatchJob',
  'CancelBatchJob',
  'SubscribeToEvents',
  'PollEvents',
  'UnsubscribeFromEvents',
]);

/**
 * Get the permission group for a command (if any)
 */
export function getCommandPermissionGroup(commandName: string): PermissionGroup | null {
  return COMMAND_PERMISSION_GROUPS.get(commandName) || null;
}

/**
 * Check if a command is read-only (always allowed)
 */
export function isReadOnlyCommand(commandName: string): boolean {
  return READ_ONLY_COMMANDS.has(commandName);
}

/**
 * Check if a command is an export command
 */
export function isExportCommand(commandName: string): boolean {
  return COMMAND_PERMISSION_GROUPS.get(commandName) === PermissionGroup.EXPORT;
}

const CID_PREFIX = 'CId_';

/**
 * Name <-> id map for every command in the loaded PTSL.proto.
 *
 * PTSL renamed every command in 2025.06 (`GetTrackList` -> `CId_GetTrackList`)
 * and kept the old names as aliases, but commands added since then exist only
 * with the prefix. Lookups therefore accept the prefixed name, the legacy alias,
 * and the bare name.
 */
export class CommandRegistry {
  private idsByName = new Map<string, number>();
  private canonicalById = new Map<number, string>();

  constructor(enumValues: ReadonlyArray<{ name: string; number: number }>) {
    // Names declared in the proto win over derived bare names.
    for (const { name, number } of enumValues) {
      this.idsByName.set(name, number);
    }
    for (const { name, number } of enumValues) {
      const isPrefixed = name.startsWith(CID_PREFIX);
      const bare = isPrefixed ? name.slice(CID_PREFIX.length) : name;
      if (!this.idsByName.has(bare)) {
        this.idsByName.set(bare, number);
      }
      if (isPrefixed || !this.canonicalById.has(number)) {
        this.canonicalById.set(number, bare);
      }
    }
  }

  /** Resolve any accepted spelling of a command name to its id. */
  resolve(name: string): number | undefined {
    return this.idsByName.get(name.trim());
  }

  /** The canonical (unprefixed) name for a command id. */
  canonicalName(commandId: number): string | undefined {
    return this.canonicalById.get(commandId) ?? (CommandId as any)[commandId];
  }

  /** All canonical command names, sorted. */
  names(): string[] {
    return Array.from(new Set(this.canonicalById.values())).sort();
  }

  /** Close matches for a mistyped command name. */
  suggest(name: string, limit: number = 5): string[] {
    const needle = name.trim().replace(new RegExp(`^${CID_PREFIX}`), '').toLowerCase();
    if (!needle) return [];
    return this.names()
      .filter((n) => n.toLowerCase().includes(needle) || needle.includes(n.toLowerCase()))
      .slice(0, limit);
  }

  /** Commands the proto defines that the permission policy does not classify. */
  unclassified(): string[] {
    return this.names().filter((n) => !READ_ONLY_COMMANDS.has(n) && !COMMAND_PERMISSION_GROUPS.has(n));
  }
}
