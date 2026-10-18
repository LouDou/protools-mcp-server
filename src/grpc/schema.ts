/**
 * Request-body validation against the loaded PTSL.proto.
 *
 * Pro Tools is unforgiving in two directions: a mis-spelled or wrong-family enum
 * name fails with a bare "is invalid" (or a misleading "Unknown track type: 0"),
 * while an unknown field is silently ignored and the command still reports
 * `Completed`. Checking the request against the proto before sending turns both
 * into actionable messages.
 */

const PACKAGE = 'ptsl';

interface EnumValue {
  name: string;
  number: number;
}

interface FieldDescriptor {
  name: string;
  jsonName?: string;
  label: string;
  type: string;
  typeName: string;
}

export interface ValidationResult {
  /** The request body with known enum mistakes rewritten. */
  body: any;
  /** Rewrites that were applied, for reporting back to the caller. */
  notes: string[];
  /** Problems that do not stop the request (e.g. ignored fields). */
  warnings: string[];
  /** Problems that would make Pro Tools reject or misbehave; do not send. */
  errors: string[];
}

/**
 * Cross-family or otherwise non-mechanical mistakes, keyed by enum type then by
 * wrong value. Pure spelling slips (case, stray underscores) are handled by the
 * normalized match in checkEnum and do not need entries here.
 */
const ENUM_ALIASES: Record<string, Record<string, string>> = {
  TrackType: {
    TType_Routing: 'TType_RoutingFolder',
  },
  // `audio_operations` takes AudioOperations, but the similarly named
  // AudioMediaOptions (used by session import) is the usual guess.
  AudioOperations: {
    AMOptions_LinkToSourceAudio: 'AOperations_AddAudio',
    AMOptions_CopyFromSourceAudio: 'AOperations_CopyAudio',
    AMOptions_ForceToTargetSessionFormat: 'AOperations_ConvertAudio',
  },
};

/** Extra guidance shown when a value is rejected for a given enum type. */
const ENUM_HINTS: Record<string, string> = {
  SpotLocationType:
    'This field says which point of the clip is placed (its start, sync point or end). ' +
    'The time format (TLType_Samples, TLType_TimeCode, ...) belongs one level down, in `location.time_type`.',
  AudioOperations:
    'AudioOperations (add / copy / convert) is not AudioMediaOptions (AMOptions_*), which is used by session import.',
};

/** Conductor and ruler track types: declared in TrackType to describe tracks, but CreateNewTracks rejects them. */
const NON_CREATABLE_TRACK_TYPES = new Set(['TType_Tempo', 'TType_Meter', 'TType_KeySignature', 'TType_Markers']);

const MIDI_FILE = /\.midi?$/i;

/** Inactivity timeout given to a batch job created without one. */
const DEFAULT_BATCH_JOB_TIMEOUT_MS = 30000;

/**
 * Clip names CreateAudioClips refuses ("Invalid clip name 'Piano Front R',
 * consider using 'Piano Front'"): a space, `.` or `-` followed by a speaker
 * channel label at the end, in any case. Pro Tools reserves the pattern for
 * naming a multichannel clip's channels (`Name.L`). The same labels after `_`
 * or with no separator are accepted, as are Lt, Rt, Left, Right, Sl, Sr, X, Y,
 * Z, W, A, B, digits and `(R)`. Measured on Pro Tools 2026.4.
 */
const RESERVED_CLIP_NAME_SUFFIX = new RegExp(
  `[ .-](${[
    'L', 'R', 'C', 'S', 'M', 'Ls', 'Rs', 'LFE', 'Lc', 'Rc', 'Cs', 'Lss', 'Rss', 'Lsr', 'Rsr',
    'Lw', 'Rw', 'Lf', 'Ltf', 'Rtf', 'Ltm', 'Rtm', 'Ltr', 'Rtr', 'Lts', 'Rts',
  ].join('|')})$`,
  'i'
);

function normalize(name: string): string {
  return name.replace(/_/g, '').toLowerCase();
}

function lowerCamel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

export class ProtoSchema {
  private enumOwnersByValue: Map<string, string[]> | null = null;

  constructor(private packageDefinition: Record<string, any>) {}

  enumValues(enumName: string): EnumValue[] | undefined {
    const entry = this.packageDefinition[`${PACKAGE}.${enumName}`];
    return entry?.format?.includes('EnumDescriptorProto') ? entry.type.value : undefined;
  }

  messageFields(messageName: string): FieldDescriptor[] | undefined {
    const entry = this.packageDefinition[`${PACKAGE}.${messageName}`];
    return entry?.format?.includes('DescriptorProto') && !entry.format.includes('Enum')
      ? entry.type.field
      : undefined;
  }

  /**
   * The values worth showing a caller: one name per number (the last declared,
   * which is the current prefixed spelling), without the `_Unknown` placeholder.
   */
  canonicalEnumNames(enumName: string): string[] {
    const byNumber = new Map<number, string>();
    for (const v of this.enumValues(enumName) ?? []) {
      byNumber.set(v.number, v.name);
    }
    return Array.from(byNumber.entries())
      .filter(([number, name]) => !(number === 0 && /Unknown$/.test(name)))
      .map(([, name]) => name);
  }

  enumNumber(enumName: string, value: string | number): number | undefined {
    const values = this.enumValues(enumName) ?? [];
    return typeof value === 'number'
      ? values.find((v) => v.number === value)?.number
      : values.find((v) => v.name === value)?.number;
  }

  /** Enum types (other than `exclude`) that declare a value with this name. */
  private enumsDeclaring(valueName: string, exclude: string): string[] {
    if (!this.enumOwnersByValue) {
      this.enumOwnersByValue = new Map();
      for (const [key, entry] of Object.entries(this.packageDefinition)) {
        if (!key.startsWith(`${PACKAGE}.`) || !entry?.format?.includes('EnumDescriptorProto')) continue;
        const enumName = key.slice(PACKAGE.length + 1);
        for (const v of entry.type.value as EnumValue[]) {
          const owners = this.enumOwnersByValue.get(v.name) ?? [];
          owners.push(enumName);
          this.enumOwnersByValue.set(v.name, owners);
        }
      }
    }
    return (this.enumOwnersByValue.get(valueName) ?? []).filter((e) => e !== exclude);
  }

  /**
   * Validate (and where unambiguous, repair) a request body for a command,
   * identified by its canonical name.
   */
  validateRequest(commandName: string, body: any): ValidationResult {
    const result: ValidationResult = { body, notes: [], warnings: [], errors: [] };
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return result;
    }

    const bodyType = `${commandName}RequestBody`;
    if (!this.messageFields(bodyType)) {
      const keys = Object.keys(body);
      if (keys.length > 0) {
        result.warnings.push(
          `PTSL.proto defines no request body for ${commandName}, so ${keys.map((k) => `\`${k}\``).join(', ')} ` +
          'will most likely be ignored by Pro Tools.'
        );
      }
      return result;
    }

    result.body = this.walkMessage(bodyType, body, '', result);
    this.applyCommandRules(commandName, result);
    return result;
  }

  private walkMessage(messageName: string, value: any, path: string, result: ValidationResult): any {
    const fields = this.messageFields(messageName);
    if (!fields || !value || typeof value !== 'object' || Array.isArray(value)) {
      return value;
    }

    const byKey = new Map<string, FieldDescriptor>();
    for (const f of fields) {
      byKey.set(f.name, f);
      byKey.set(f.jsonName || lowerCamel(f.name), f);
    }

    const out: any = { ...value };
    for (const [key, fieldValue] of Object.entries(value)) {
      const fieldPath = `${path}${key}`;
      const field = byKey.get(key);
      if (!field) {
        result.warnings.push(
          `\`${fieldPath}\` is not a field of ${messageName}. Pro Tools ignores unknown fields, so it has no effect ` +
          `(a \`Completed\` status does not mean it was understood). Fields: ${fields.map((f) => f.name).join(', ')}.`
        );
        continue;
      }

      const repeated = field.label === 'LABEL_REPEATED' && Array.isArray(fieldValue);
      const visit = (item: any, itemPath: string) => {
        if (field.type === 'TYPE_ENUM') return this.checkEnum(field.typeName, item, itemPath, result);
        if (field.type === 'TYPE_MESSAGE') return this.walkMessage(field.typeName, item, `${itemPath}.`, result);
        return item;
      };
      out[key] = repeated
        ? (fieldValue as any[]).map((item, i) => visit(item, `${fieldPath}[${i}]`))
        : visit(fieldValue, fieldPath);
    }
    return out;
  }

  private checkEnum(enumName: string, value: any, path: string, result: ValidationResult): any {
    const values = this.enumValues(enumName);
    if (!values || (typeof value !== 'string' && typeof value !== 'number')) {
      return value;
    }
    if (this.enumNumber(enumName, value) !== undefined) {
      return value;
    }

    if (typeof value === 'string') {
      const alias = ENUM_ALIASES[enumName]?.[value];
      if (alias) {
        result.notes.push(`\`${path}\`: rewrote "${value}" to "${alias}" (${enumName}).`);
        return alias;
      }

      // Case and underscore slips: accept when they identify exactly one value.
      const matches = values.filter((v) => normalize(v.name) === normalize(value));
      if (matches.length > 0 && matches.every((m) => m.number === matches[0].number)) {
        const canonical = [...values].reverse().find((v) => v.number === matches[0].number)!.name;
        result.notes.push(`\`${path}\`: rewrote "${value}" to "${canonical}" (${enumName}).`);
        return canonical;
      }
    }

    let message = `\`${path}\` expects a ${enumName} value, and ${JSON.stringify(value)} is not one.`;
    if (typeof value === 'string') {
      const owners = this.enumsDeclaring(value, enumName);
      if (owners.length > 0) {
        message += ` "${value}" is a ${owners.join(' / ')} value — a different enum.`;
      }
    }
    if (ENUM_HINTS[enumName]) {
      message += ` ${ENUM_HINTS[enumName]}`;
    }
    message += ` Valid values: ${this.canonicalEnumNames(enumName).join(', ')}.`;
    result.errors.push(message);
    return value;
  }

  /** Command-specific checks for requests that are well-formed but known to fail badly. */
  private applyCommandRules(commandName: string, result: ValidationResult): void {
    const body = result.body;

    if (commandName === 'CreateNewTracks' && body.track_type !== undefined) {
      const number = this.enumNumber('TrackType', body.track_type);
      const ruler = Array.from(NON_CREATABLE_TRACK_TYPES).find(
        (name) => this.enumNumber('TrackType', name) === number
      );
      if (number !== undefined && ruler) {
        result.errors.push(
          `${ruler} cannot be created: conductor and ruler track types exist in TrackType to describe tracks in ` +
          'GetTrackList, and CreateNewTracks rejects them ("Unknown track type").' +
          (ruler === 'TType_Markers' ? ' PTSL has no way to create a marker ruler; markers can only go on rulers that already exist.' : '')
        );
      }
    }

    if (commandName === 'CreateAudioClips' && Array.isArray(body.clip_list)) {
      body.clip_list = body.clip_list.map((entry: any, i: number) => {
        const name = entry?.name;
        if (typeof name !== 'string' || !RESERVED_CLIP_NAME_SUFFIX.test(name)) {
          return entry;
        }
        const renamed = name.replace(RESERVED_CLIP_NAME_SUFFIX, (match) => `_${match.slice(1)}`);
        result.notes.push(
          `\`clip_list[${i}].name\`: renamed "${name}" to "${renamed}". Pro Tools refuses clip names ending in a space, ` +
          '"." or "-" followed by a channel label (it reserves that pattern for multichannel channel names); the same label after "_" is accepted.'
        );
        return { ...entry, name: renamed };
      });
    }

    if (commandName === 'CreateBatchJob' && body.job && typeof body.job === 'object') {
      const timeout = Number(body.job.timeout);
      if (!Number.isFinite(timeout) || timeout <= 0) {
        body.job = { ...body.job, timeout: DEFAULT_BATCH_JOB_TIMEOUT_MS };
        result.notes.push(
          `\`job.timeout\`: set to ${DEFAULT_BATCH_JOB_TIMEOUT_MS} ms. A job that cannot be cancelled wedges batch jobs until ` +
          'Pro Tools is restarted, so a timeout is the safe way out. It is an inactivity timeout: the job only ends ' +
          'after that long with no request carrying its id.'
        );
      }
    }

    if (commandName === 'SpotClipsByID' && body.clip_instance_attributes?.color_index !== undefined) {
      const colorIndex = Number(body.clip_instance_attributes.color_index);
      if (!Number.isInteger(colorIndex) || colorIndex < 1) {
        result.errors.push(
          '`clip_instance_attributes.color_index` is 1-based (color_list[i] is color_index i+1, from the ' +
          'CPTarget_ClipInstances palette) and Pro Tools rejects 0. Omit the field rather than sending 0.'
        );
      }
    }

    if (commandName === 'Import' || commandName === 'ImportAudioToClipList') {
      const paths = [
        body.session_path,
        body.session_data?.session_path,
        ...(Array.isArray(body.file_list) ? body.file_list : []),
        ...(Array.isArray(body.audio_data?.file_list) ? body.audio_data.file_list : []),
      ].filter((p): p is string => typeof p === 'string');
      const midi = paths.filter((p) => MIDI_FILE.test(p));
      if (midi.length > 0) {
        result.errors.push(
          `A MIDI file as IType_Session makes Pro Tools assert; as IType_Audio it opens "MIDI Import Options" and the ` +
          `call blocks until the dialog is answered. Use the import_midi tool, which answers it. Refusing to send: ${midi.join(', ')}.`
        );
      }
    }
  }
}
