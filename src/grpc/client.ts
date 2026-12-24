import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { randomUUID } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import {
  CommandId,
  CommandRegistry,
  PermissionGroup,
  getCommandPermissionGroup,
  isReadOnlyCommand,
  isExportCommand
} from './commands.js';
import { ProtoSchema } from './schema.js';

/**
 * Session path fields that Pro Tools adopts as the session's own path. It keeps
 * whatever separators it was given, and a Windows path opened with forward
 * slashes later breaks SaveSessionAs (Cmn_CancelException) and Auto Backup.
 */
const SESSION_PATH_FIELDS: Record<string, string[]> = {
  OpenSession: ['session_path'],
  SaveSessionAs: ['session_location'],
  CreateSession: ['session_location', 'path_to_aaf'],
};

/** A drive-letter (`E:/`) or UNC (`//server`) path, i.e. one Pro Tools on Windows will read. */
const WINDOWS_PATH = /^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/;

export function normalizeSessionPaths(commandName: string, requestBody: any): any {
  const fields = SESSION_PATH_FIELDS[commandName];
  if (!fields || !requestBody || typeof requestBody !== 'object') {
    return requestBody;
  }
  let body = requestBody;
  for (const field of fields) {
    const value = body[field];
    if (typeof value === 'string' && WINDOWS_PATH.test(value) && value.includes('/')) {
      body = { ...body, [field]: value.replace(/\//g, '\\') };
    }
  }
  return body;
}

/**
 * Messages Pro Tools produces once it has degraded internally, typically after
 * thousands of calls. Commands may have partly taken effect despite the error,
 * and everything after is unreliable until Pro Tools is restarted.
 */
const DEGRADED_PATTERN = /access violation|Assertion in .{0,300}?Cmn_Handle\.h/i;

export function degradedProToolsError(errorText: unknown): Error | null {
  const text = typeof errorText === 'string' ? errorText : '';
  if (!DEGRADED_PATTERN.test(text)) {
    return null;
  }
  return new Error(
    'Pro Tools has failed internally and needs to be restarted. Do not retry this command, and do not send '
    + 'further commands until Pro Tools has been restarted: they are unreliable in this state. The command may have '
    + 'partly or fully taken effect despite the error, so the session may not match what was reported — check it '
    + 'after restarting. (This happens after long, heavy PTSL runs; a fresh Pro Tools runs the same work cleanly.) '
    + `Pro Tools said: ${text}`
  );
}

/**
 * Once a batch job could not be cancelled, CreateBatchJob refuses every new job
 * with this message although no dialog is open, until Pro Tools is restarted.
 */
const WEDGED_BATCH_JOB_PATTERN = /another modal dialog open/i;

export function wedgedBatchJobError(commandName: string, errorText: unknown): Error | null {
  const text = typeof errorText === 'string' ? errorText : '';
  if (commandName !== 'CreateBatchJob' || !WEDGED_BATCH_JOB_PATTERN.test(text)) {
    return null;
  }
  return new Error(
    'Pro Tools refused to start a batch job because "another modal dialog" is open. If no dialog is actually open '
    + 'in Pro Tools, batch jobs are wedged — this happens after a batch job fails to cancel — and only restarting '
    + 'Pro Tools clears it. Nothing else is affected, so other commands can still be sent without a batch job. '
    + `Pro Tools said: ${text}`
  );
}

/** Batch-job control commands, which are sent without the job header. */
const BATCH_CONTROL_COMMANDS = new Set(['CreateBatchJob', 'GetBatchJobStatus', 'CompleteBatchJob', 'CancelBatchJob']);

export interface BatchJobState {
  id: string;
  progress: number;
  /** Inactivity timeout in ms (0 = none): Pro Tools cancels the job after this long without a request carrying its id. */
  timeoutMs: number;
  lastUsed: number;
}

/**
 * PTSL gRPC client wrapper
 *
 * Handles connection to Pro Tools PTSL server and manages request/response communication.
 */
export class PTSLClient {
  private protoPath: string;
  private serverAddress: string;
  private client: any;
  private sessionId: string = '';
  private connected: boolean = false;
  private allowedPermissionGroups: Set<PermissionGroup>;
  private lastConnectivityState: grpc.connectivityState | null = null;
  // Set true when an established connection drops and we silently re-register.
  // The newly-open Pro Tools session may be a different document, so writes are
  // blocked until the caller re-verifies the session identity (see sendRequest).
  private sessionUnverified: boolean = false;
  private lastKnownSessionName: string = '';
  private opening: string = randomUUID();
  // A batch job created through this client. While it runs, Pro Tools postpones
  // every command that does not carry its id, which looks exactly like a hang.
  private batchJob: BatchJobState | null = null;
  private packageDefinition: protoLoader.PackageDefinition | null = null;
  private registry: CommandRegistry | null = null;
  private schema: ProtoSchema | null = null;

  constructor(protoPath: string, serverAddress: string = 'localhost:31416') {
    this.protoPath = protoPath;
    this.serverAddress = serverAddress;

    // Parse ALLOW_WRITES environment variable
    this.allowedPermissionGroups = this.parseAllowedPermissions();

    // Display permission level
    this.displayPermissionStatus();
  }

  /**
   * Parse ALLOW_WRITES environment variable into permission groups
   */
  private parseAllowedPermissions(): Set<PermissionGroup> {
    const allowed = new Set<PermissionGroup>();

    const allowWrites = process.env.ALLOW_WRITES || '';

    if (allowWrites === 'all') {
      // Allow all permission groups
      return new Set(Object.values(PermissionGroup));
    }

    if (allowWrites === '') {
      // Default: no permission groups enabled (read-only mode)
      // Exports to temp directories are allowed as a special case in checkCommandPermission
      return allowed;
    }

    // Parse comma-separated list of permission groups
    const groups = allowWrites.split(',').map(g => g.trim());
    for (const group of groups) {
      if (Object.values(PermissionGroup).includes(group as PermissionGroup)) {
        allowed.add(group as PermissionGroup);
      } else {
        console.error(`⚠️  Warning: Unknown permission group '${group}' in ALLOW_WRITES`);
      }
    }

    return allowed;
  }

  /**
   * Display current permission status
   */
  private displayPermissionStatus(): void {
    const groupNames = Array.from(this.allowedPermissionGroups).sort();

    if (groupNames.length === Object.values(PermissionGroup).length) {
      console.error('⚠️  ALL OPERATIONS ENABLED - All permission groups allowed');
    } else if (groupNames.length === 0) {
      console.error('🔒 READ-ONLY MODE - Only queries and playback allowed');
    } else {
      console.error(`🔓 GRANULAR PERMISSIONS - Allowed: ${groupNames.join(', ')}`);
    }
  }

  /**
   * Parse PTSL.proto (once). This needs only the file, not a running Pro Tools,
   * so the command inventory and request schema are available before connecting.
   */
  private loadProto(): protoLoader.PackageDefinition {
    if (!this.packageDefinition) {
      const packageDefinition = protoLoader.loadSync(this.protoPath, {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true,
      });
      const commandEnum = (packageDefinition['ptsl.CommandId'] as any)?.type?.value;
      if (!Array.isArray(commandEnum)) {
        throw new Error(`${this.protoPath} does not define ptsl.CommandId`);
      }

      this.registry = new CommandRegistry(commandEnum);
      this.schema = new ProtoSchema(packageDefinition as Record<string, any>);
      this.packageDefinition = packageDefinition;

      const unclassified = this.registry.unclassified();
      if (unclassified.length > 0) {
        console.error(
          `⚠️  ${unclassified.length} command(s) in PTSL.proto have no permission classification and will be blocked: `
          + unclassified.join(', ')
        );
      }
    }
    return this.packageDefinition;
  }

  /**
   * Every command defined by the loaded PTSL.proto.
   */
  getCommandRegistry(): CommandRegistry {
    this.loadProto();
    return this.registry!;
  }

  /**
   * Request-body schema derived from the loaded PTSL.proto.
   */
  getSchema(): ProtoSchema {
    this.loadProto();
    return this.schema!;
  }

  /**
   * Load the proto file and create the gRPC client
   */
  async connect(): Promise<void> {
    try {
      const packageDefinition = this.loadProto();

      const protoDescriptor = grpc.loadPackageDefinition(packageDefinition) as any;
      const ptslService = protoDescriptor.ptsl.PTSL;

      // Create client. Keepalive lets gRPC notice a dead peer (e.g. Pro Tools
      // was quit) even while the connection is otherwise idle, so the
      // connectivity watcher below can promptly invalidate a stale session.
      this.client = new ptslService(
        this.serverAddress,
        grpc.credentials.createInsecure(),
        {
          'grpc.keepalive_time_ms': 10000,
          'grpc.keepalive_timeout_ms': 5000,
          'grpc.keepalive_permit_without_calls': 1,
        }
      );

      this.connected = true;
      this.watchConnectivity();
      console.error(`✓ Connected to PTSL server at ${this.serverAddress}`);
    } catch (error) {
      throw new Error(`Failed to connect to PTSL server: ${error}`);
    }
  }

  /**
   * Watch the gRPC channel connectivity. If an established connection drops
   * (READY -> not READY), the Pro Tools process may have been quit/restarted,
   * which leaves our session id pointing at a dead instance. Pro Tools does not
   * reject a stale id with an error — it silently returns empty data — so we
   * proactively clear the session here and let the next request re-register.
   */
  private watchConnectivity(): void {
    if (!this.client || typeof this.client.getChannel !== 'function') {
      return;
    }
    const channel = this.client.getChannel();

    const arm = () => {
      let state: grpc.connectivityState;
      try {
        state = channel.getConnectivityState(false);
      } catch {
        return; // channel closed
      }

      if (
        this.lastConnectivityState === grpc.connectivityState.READY &&
        state !== grpc.connectivityState.READY
      ) {
        // The connection we had has dropped (Pro Tools quit/restarted). Clear
        // the session so the next request re-registers, and require the caller
        // to re-verify the session before any write — the re-registered
        // connection may be pointing at a different open document.
        console.error('⚠️  Connection to Pro Tools dropped — session cleared; writes require re-verification.');
        this.sessionId = '';
        this.distrustSession();
        this.batchJob = null;
      }
      this.lastConnectivityState = state;

      try {
        channel.watchConnectivityState(state, Infinity, () => arm());
      } catch {
        // channel closed; stop watching
      }
    };

    arm();
  }

  /**
   * Ensure the client is ready to talk to Pro Tools.
   *
   * Loads the proto/creates the gRPC client (if not already done) and registers
   * a session (if not already registered). This is safe to call before every
   * request: it is a no-op once connected and registered, and it allows the MCP
   * server to start even when Pro Tools isn't running yet — the connection is
   * established lazily on the first tool use that needs it.
   */
  async ensureReady(appName: string = 'Pro Tools MCP Server'): Promise<void> {
    if (!this.connected) {
      await this.connect();
    }
    if (!this.sessionId) {
      await this.registerConnection(appName);
    }
  }

  /**
   * Register connection with Pro Tools
   * This must be called before any other commands
   */
  async registerConnection(appName: string, companyName: string = 'MCP'): Promise<string> {
    const requestBody = {
      company_name: companyName,
      application_name: appName,
    };

    // RegisterConnection must be sent without a session_id
    const response = await this.sendRequest(CommandId.RegisterConnection, requestBody, true);

    if (response.response_body && response.response_body.session_id) {
      this.sessionId = response.response_body.session_id;
      console.error(`✓ Registered connection with session ID: ${this.sessionId}`);
      return this.sessionId;
    }

    throw new Error('Failed to register connection - no session ID returned');
  }

  /**
   * Send a request to Pro Tools
   */
  async sendRequest(commandId: number, requestBody: any = {}, skipSessionId: boolean = false): Promise<any> {
    // Lazily connect/register on first use. skipSessionId is only set by
    // registerConnection itself, so guarding on it avoids infinite recursion.
    if (!skipSessionId) {
      await this.ensureReady();
    } else if (!this.connected) {
      await this.connect();
    }

    // Check permissions for this command
    this.checkCommandPermission(commandId, requestBody);

    // After an auto-reconnect the open document may have changed underneath us,
    // so block destructive operations until the caller re-verifies the session.
    // Read-only commands (including the session queries used to verify) proceed.
    if (!skipSessionId && this.sessionUnverified && !this.isReading(this.commandName(commandId), requestBody)) {
      const current = await this.peekSessionName();
      throw new Error(
        'Write blocked: the connection to Pro Tools was reset (it may have been restarted, '
        + 'or a different session may now be open). '
        + `Currently open session: ${current ? `'${current}'` : 'unknown'}`
        + (this.lastKnownSessionName ? ` (previously '${this.lastKnownSessionName}')` : '')
        + '. Verify this is the intended session by calling get_session_info, then retry.'
      );
    }

    requestBody = normalizeSessionPaths(this.commandName(commandId), requestBody);

    try {
      const response = await this.rawSend(commandId, requestBody, skipSessionId);
      if (['CloseSession', 'OpenSession', 'CreateSession'].includes(this.commandName(commandId))) this.opening = randomUUID();
      this.recordSessionIdentity(commandId, response);
      return response;
    } catch (error) {
      // Never try to recover the registration request itself (avoids recursion).
      if (skipSessionId) {
        throw error;
      }

      if (this.isConnectionError(error)) {
        // Pro Tools is unreachable (closed, or not started yet). Drop the
        // session id so the next call re-registers against a fresh instance
        // instead of reusing a now-dead session, and require re-verification
        // before writes once it comes back.
        this.sessionId = '';
        this.distrustSession();
        this.batchJob = null;
        throw error;
      }

      if (this.isStaleSessionError(error)) {
        // Pro Tools is reachable but rejected our session id — typically because
        // it was restarted and our id belongs to the previous instance.
        this.sessionId = '';
        this.distrustSession();
        this.batchJob = null;
        if (isReadOnlyCommand(this.commandName(commandId))) {
          await this.ensureReady();
          const response = await this.rawSend(commandId, requestBody, skipSessionId);
          this.recordSessionIdentity(commandId, response);
          return response;
        }
        // Writes must pass back through the verification gate on a later call.
        throw error;
      }

      throw error;
    }
  }

  /**
   * Fetch the currently-open session name without going through the verification
   * gate or recording it as a verification (used only to enrich error messages).
   */
  private async peekSessionName(): Promise<string> {
    try {
      const response = await this.rawSend(CommandId.GetSessionName, {});
      return response?.response_body?.session_name ?? '';
    } catch {
      return '';
    }
  }

  /**
   * Record the open session's identity from a successful session query and treat
   * it as the caller having re-verified the session, clearing the write block.
   */
  private recordSessionIdentity(commandId: number, response: any): void {
    if (commandId === CommandId.GetSessionName) {
      const name = response?.response_body?.session_name;
      if (typeof name === 'string') {
        // Another session than before is only accepted by confirmSession: tools
        // ask for the name as part of their work, without anyone looking at it.
        if (this.sessionUnverified && this.lastKnownSessionName && name !== this.lastKnownSessionName) return;
        this.lastKnownSessionName = name;
        this.sessionUnverified = false;
      }
    }
  }

  /**
   * Accept the open session as the intended one, whatever was open before.
   * `opening` is getOpening() from before the session was looked at: false, and
   * nothing is accepted, if it may have been closed since.
   */
  confirmSession(name: string, opening: string): boolean {
    if (opening !== this.getOpening()) return false;
    this.lastKnownSessionName = name;
    this.sessionUnverified = false;
    return true;
  }

  /** The session may have been closed or changed: block writes until it is verified. */
  private distrustSession(): void {
    this.sessionUnverified = true;
    this.opening = randomUUID();
  }

  /**
   * Identifies one opening of the session. Pro Tools gives signal paths new ids
   * each time a session is opened, so an id is only good within one opening.
   */
  getOpening(): string {
    return this.opening;
  }

  /**
   * Follow the batch job lifecycle so later requests carry the job header.
   */
  private trackBatchJob(commandName: string, requestBody: any, response: any): void {
    if (commandName === 'CreateBatchJob') {
      const id = response?.response_body?.id;
      if (typeof id === 'string' && id) {
        this.batchJob = {
          id,
          progress: 0,
          timeoutMs: Number(requestBody?.job?.timeout) || 0,
          lastUsed: Date.now(),
        };
      }
    } else if (
      (commandName === 'CompleteBatchJob' || commandName === 'CancelBatchJob')
      && this.batchJob && requestBody?.id === this.batchJob.id
    ) {
      this.batchJob = null;
    }
  }

  /** The active batch job, forgetting it once Pro Tools will have timed it out. */
  private currentBatchJob(): BatchJobState | null {
    const job = this.batchJob;
    if (job && job.timeoutMs > 0 && Date.now() - job.lastUsed > job.timeoutMs) {
      this.batchJob = null;
    }
    return this.batchJob;
  }

  /** The batch job whose id is being attached to requests, if any. */
  getBatchJob(): Readonly<BatchJobState> | null {
    return this.currentBatchJob();
  }

  /** Update the progress (0-100) reported to Pro Tools with the active batch job's requests. */
  setBatchJobProgress(progress: number): void {
    const job = this.currentBatchJob();
    if (job) {
      job.progress = Math.max(0, Math.min(100, Math.round(progress)));
    }
  }

  /**
   * Perform a single gRPC request without any connect/permission/recovery logic.
   * Callers are expected to have already ensured readiness and checked permissions.
   */
  private rawSend(commandId: number, requestBody: any = {}, skipSessionId: boolean = false): Promise<any> {
    return new Promise((resolve, reject) => {
      const header: any = {
        command: commandId,  // Note: field is called 'command', not 'command_id'
        version: 2025,       // PTSL API version (year)
        version_minor: 10,   // PTSL API version (month)
        version_revision: 0, // PTSL API revision
      };

      // Only include session_id if we have one and not explicitly skipping it
      if (this.sessionId && !skipSessionId) {
        header.session_id = this.sessionId;
      }

      const commandName = this.commandName(commandId);
      const batchJob = this.currentBatchJob();
      if (batchJob && !skipSessionId && !BATCH_CONTROL_COMMANDS.has(commandName)) {
        header.versioned_request_header_json = JSON.stringify({
          batch_job_header: { id: batchJob.id, progress: batchJob.progress },
        });
        batchJob.lastUsed = Date.now();
      }

      const request = {
        header,
        request_body_json: JSON.stringify(requestBody),
      };

      this.client.SendGrpcRequest(request, (error: any, response: any) => {
        if (error) {
          reject(degradedProToolsError(error.message)
            ?? wedgedBatchJobError(commandName, error.message)
            ?? new Error(`gRPC error: ${error.message}`));
          return;
        }

        // Pro Tools itself has faulted: not an ordinary request error, whatever the status says
        const degraded = degradedProToolsError(response.response_error_json)
          ?? wedgedBatchJobError(commandName, response.response_error_json);
        if (degraded) {
          reject(degraded);
          return;
        }

        // Check for command errors
        if (response.command_error_type && response.command_error_type !== 'CmdErr_NoError') {
          const errorMessage = response.response_error_json
            ? JSON.parse(response.response_error_json)
            : { error_type: response.command_error_type };
          reject(new Error(`Command error: ${JSON.stringify(errorMessage, null, 2)}`));
          return;
        }

        // Parse response body
        let parsedResponse = response;
        if (response.response_body_json) {
          try {
            parsedResponse.response_body = JSON.parse(response.response_body_json);
          } catch (e) {
            // If parsing fails, keep the raw JSON string
          }
        }

        if (parsedResponse.header?.status !== 'Failed') {
          this.trackBatchJob(commandName, requestBody, parsedResponse);
        }
        resolve(parsedResponse);
      });
    });
  }

  /**
   * Whether an error means Pro Tools is unreachable at the transport level
   * (process closed or PTSL server not listening yet).
   */
  private isConnectionError(error: any): boolean {
    const message = String(error?.message ?? error);
    return /UNAVAILABLE|ECONNREFUSED|No connection established/i.test(message);
  }

  /**
   * Whether an error means Pro Tools is reachable but rejected our session id
   * (e.g. it was restarted and the id belongs to the previous instance), so
   * re-registering and retrying once is worthwhile.
   */
  private isStaleSessionError(error: any): boolean {
    const message = String(error?.message ?? error);
    return /SessionIdParseError/i.test(message);
  }

  /**
   * Send a streaming request to Pro Tools
   */
  async *sendStreamingRequest(commandId: number, requestBody: any = {}): AsyncIterableIterator<any> {
    // Lazily connect/register on first use so streaming tools work even if the
    // MCP server started before Pro Tools was running.
    await this.ensureReady();

    // Check permissions for this command
    this.checkCommandPermission(commandId, requestBody);

    const request = {
      header: {
        session_id: this.sessionId,
        command_id: commandId,
      },
      request_body_json: JSON.stringify(requestBody),
    };

    const stream = this.client.SendGrpcStreamingRequest(request);

    for await (const response of stream) {
      // Parse response body
      if (response.response_body_json) {
        try {
          response.response_body = JSON.parse(response.response_body_json);
        } catch (e) {
          // Keep raw JSON string if parsing fails
        }
      }

      yield response;
    }
  }

  /**
   * Get the current session ID
   */
  getSessionId(): string {
    return this.sessionId;
  }

  /**
   * Check if connected to Pro Tools
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Check if a permission group is allowed
   */
  isPermissionGroupAllowed(group: PermissionGroup): boolean {
    return this.allowedPermissionGroups.has(group);
  }

  /**
   * Get list of allowed permission groups
   */
  getAllowedPermissionGroups(): string[] {
    return Array.from(this.allowedPermissionGroups).sort();
  }


  /** Whether a request changes nothing. Session info returned as a string is not written to disk. */
  private isReading(commandName: string, requestBody: any): boolean {
    return isReadOnlyCommand(commandName)
      || (commandName === 'ExportSessionInfoAsText' && /String$/.test(String(requestBody?.output_type ?? '')));
  }

  /**
   * Check if a command is allowed based on permission groups
   */
  private checkCommandPermission(commandId: number, requestBody: any = {}): void {
    const commandName = this.commandName(commandId);

    // Reading is always allowed
    if (this.isReading(commandName, requestBody)) {
      return;
    }

    // Get the permission group for this command
    const group = getCommandPermissionGroup(commandName);

    if (!group) {
      // Unclassified command - be conservative and block it
      throw new Error(
        `Command ${commandName} (${commandId}) is not in any known permission group, so it is blocked. ` +
        'Add it to the permission policy in src/grpc/commands.ts to enable it.'
      );
    }

    // Special handling for export commands
    if (isExportCommand(commandName)) {
      const exportPath = this.getExportPath(requestBody);
      const isSafePath = this.isPathInTempDirectory(exportPath);

      if (isSafePath) {
        // Exports to temp directories are always allowed (for analysis)
        return;
      }

      // Non-temp exports require the export permission group
      if (!this.allowedPermissionGroups.has(PermissionGroup.EXPORT)) {
        throw new Error(
          `Export to arbitrary path blocked: Exports are only allowed to temporary directories (${os.tmpdir()}) by default. ` +
          `Attempted path: ${exportPath}. ` +
          'To enable exports to any location, set ALLOW_WRITES=export or ALLOW_WRITES=all'
        );
      }

      // Export permission granted, allow export to any path
      return;
    }

    // Check if this permission group is allowed
    if (!this.allowedPermissionGroups.has(group)) {
      const groupName = group;
      const allowedGroups = this.getAllowedPermissionGroups();

      throw new Error(
        `Permission denied: This command requires the '${groupName}' permission group. ` +
        `Currently allowed groups: ${allowedGroups.length > 0 ? allowedGroups.join(', ') : 'none (read-only mode)'}. ` +
        `To enable this operation, set ALLOW_WRITES=${groupName} or ALLOW_WRITES=all`
      );
    }
  }

  /**
   * Canonical command name for permission lookups. The proto is loaded before
   * any request is sent, so the registry is normally available here.
   */
  private commandName(commandId: number): string {
    return this.registry?.canonicalName(commandId) ?? (CommandId as any)[commandId] ?? String(commandId);
  }

  /**
   * Extract export path from request body
   */
  private getExportPath(requestBody: any): string {
    // Check common export path fields (top-level)
    if (requestBody.file_location) return requestBody.file_location;
    if (requestBody.file_path) return requestBody.file_path;
    if (requestBody.export_file_path) return requestBody.export_file_path;
    if (requestBody.destination_path) return requestBody.destination_path;
    if (requestBody.output_path) return requestBody.output_path;
    if (requestBody.container_file_location) return requestBody.container_file_location;

    // Check nested location_info structure (used by ExportMix)
    if (requestBody.location_info?.directory) return requestBody.location_info.directory;

    return '';
  }

  /**
   * Check if a path is within the system temp directory
   */
  private isPathInTempDirectory(filePath: string): boolean {
    if (!filePath) return false;

    const tmpDir = os.tmpdir();
    const resolvedPath = path.resolve(filePath);
    const resolvedTmpDir = path.resolve(tmpDir);

    return resolvedPath.startsWith(resolvedTmpDir);
  }
}
