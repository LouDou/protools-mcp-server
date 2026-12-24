import { home } from './home.js';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { PTSLClient } from '../src/grpc/client.js';
import { handleToolCall } from '../src/tools/index.js';

export const RATE = 48000;

/** Write a WAV from one sample function per channel. */
export function writeWav(file: string, seconds: number, channels: ((t: number, i: number) => number)[], rate = RATE, bits: 16 | 24 = 16): string {
  const frames = Math.round(seconds * rate);
  const width = bits / 8;
  const data = Buffer.alloc(frames * channels.length * width);
  for (let i = 0, o = 0; i < frames; i++) {
    for (const channel of channels) {
      data.writeIntLE(Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(channel(i / rate, i) * 2 ** (bits - 1)))), o, width);
      o += width;
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(channels.length, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * width * channels.length, 28); h.writeUInt16LE(width * channels.length, 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([h, data]));
  return file;
}

export interface FakeClip { name: string; start: number; end: number }
export interface FakeTrack {
  id: string; name: string; type: string; format: string; parent: string;
  mute: boolean; solo: boolean; safe: boolean; color: string; height: string; output: string[];
  /** Level this track adds to a bounce. */
  level: number;
  clips: FakeClip[];
}

const bare = (command: string) => command.replace(/^CId_/, '');

/**
 * Enough of Pro Tools to run the tools against. Every request goes through the
 * real permission check and is validated against the real PTSL.proto, so a
 * mis-spelled field or enum fails the test instead of being ignored.
 */
export class FakeProTools extends PTSLClient {
  tracks: FakeTrack[] = [];
  open: string | null = null;
  sessions = new Map<string, FakeTrack[]>();
  selection = { start: 0, end: RATE };
  editMode = 'EMode_Shuffle';
  editOptions: any = {
    tab_to_transients: true, link_timeline_and_edit_selection: true, link_track_and_edit_selection: false,
    insertion_follows_playback: false, automation_follows_edit: true, markers_follow_edit: false, mirrored_midi_editing: false, layered_editing: false,
  };
  selected: string[] = [];
  clipList: any[] = [];
  files: { file_id: string; path: string }[] = [];
  buses: { id: string; name: string }[] = [{ id: '0xold', name: 'Old Bus' }];
  /** Numbered signal paths. When there are any, no other id can be assigned. A bus is listed only while a track is routed to it. */
  paths = new Map<string, { names: string[]; master?: string }>();
  markers: any[] = [];
  log: string[] = [];
  /** Commands that fail, with their message. */
  failing = new Map<string, string>();
  /** Track names whose clips an edit on any one of them also changes. */
  editGroup: string[] = [];
  exportDelay = 0;
  extraSeconds = 0;
  /** Clears on these tracks report success and do nothing. */
  locked: string[] = [];
  /** Imports refer to the files given instead of copying them. */
  linkImports = false;
  undoStack: string[] = [];
  transport = 'TState_TransportStopped';
  private nextId = 1;

  constructor(allow = 'all') {
    process.env.ALLOW_WRITES = allow;
    const proto = process.env.PTSL_PROTO_PATH;
    assert.ok(proto, 'Set PTSL_PROTO_PATH to the PTSL.proto from the SDK to run the tests');
    super(proto);
    this.openFake(path.join(home, 'Song', 'Song.ptx'));
  }

  openFake(file: string, tracks: FakeTrack[] = []): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    this.sessions.set(file, tracks);
    this.open = file;
    this.tracks = tracks;
  }

  add(name: string, more: Partial<FakeTrack> = {}): FakeTrack {
    const track: FakeTrack = {
      id: `{t${this.nextId++}}`, name, type: 'TT_Audio', format: 'TFormat_Stereo', parent: '', mute: false, solo: false, safe: false,
      color: '#ff000000', height: 'THeight_Medium', output: ['0xmain'], level: 0.1, clips: [], ...more,
    };
    this.tracks.push(track);
    return track;
  }

  /** Put a file on a track as one clip. */
  addClip(track: FakeTrack, file: string, start: number, length: number, offset = 0, name = path.basename(file, '.wav')): void {
    const id = `f${this.nextId++}`;
    this.files.push({ file_id: id, path: file });
    this.clipList.push(this.clipEntry(id, name, offset, length));
    track.clips.push({ name, start, end: start + length });
  }

  private clipEntry(fileId: string, name: string, offset: number, length: number): any {
    return {
      clip_id: `c${this.nextId++}`, file_id: fileId, clip_full_name: name, clip_type: 'ClipType_Audio', path_length: length,
      src_start_point: { position: offset, time_type: 'BTType_Samples' }, src_end_point: { position: offset + length, time_type: 'BTType_Samples' },
    };
  }

  private audible(): FakeTrack[] {
    const parentOf = (t: FakeTrack) => this.tracks.find((p) => p.name === t.parent);
    const lineage = (t: FakeTrack): FakeTrack[] => { const p = parentOf(t); return p ? [t, ...lineage(p)] : [t]; };
    const soloing = this.tracks.some((t) => t.solo);
    return this.tracks.filter((t) => !lineage(t).some((x) => x.mute) && (!soloing || t.safe || lineage(t).some((x) => x.solo)));
  }

  private find(body: any): FakeTrack[] {
    const names: string[] = body.track_names ?? [];
    const ids: string[] = body.track_ids ?? [];
    for (const n of names) if (!this.tracks.some((t) => t.name === n)) throw new Error(`no track ${n}`);
    return this.tracks.filter((t) => names.includes(t.name) || ids.includes(t.id));
  }

  state() {
    return JSON.stringify(this.tracks.map((t) => [t.name, t.mute, t.solo, t.safe, t.color, t.height, t.output]));
  }

  async sendRequest(commandId: number, body: any = {}): Promise<any> {
    const command = bare(this.getCommandRegistry().canonicalName(commandId)!);
    (this as any).checkCommandPermission(commandId, body);
    const { warnings, errors } = this.getSchema().validateRequest(command, body);
    assert.deepEqual([...warnings, ...errors], [], `${command} request does not match PTSL.proto`);
    this.log.push(command);
    const fail = (message: string) => ({
      header: { status: 'Failed' }, response_error_json: JSON.stringify({ errors: [{ command_error_message: message }] }),
    });
    if (this.failing.has(command)) return fail(this.failing.get(command)!);
    try {
      return { header: { status: 'Completed' }, response_body: JSON.parse(JSON.stringify((await this.run(command, body)) ?? {})) };
    } catch (error: any) {
      if (error?.code === 'ERR_ASSERTION') throw error;
      return fail(error.message);
    }
  }

  private openings = 0;
  private readonly token = Math.random();
  getOpening(): string { return `${this.token}-${this.openings}`; }

  private async run(command: string, b: any): Promise<any> {
    if (['CloseSession', 'OpenSession', 'CreateSession'].includes(command)) this.openings++;
    if (!this.open && !['GetSessionName', 'OpenSession', 'CreateSession'].includes(command)) throw new Error('No session is open');
    const samples = (v: string) => { assert.match(String(v), /^\d+$/); return Number(v); };
    switch (command) {
      case 'GetSessionName': if (!this.open) throw new Error('No session is open'); return { session_name: path.basename(this.open, '.ptx') };
      case 'GetSessionPath': return { session_path: { path: this.open } };
      case 'GetSessionSampleRate': return { sample_rate: 'SR_48000' };
      case 'SaveSession': return {};
      case 'CloseSession': this.open = null; this.tracks = []; return {};
      case 'OpenSession':
        if (this.open) throw new Error('a session is already open');
        if (!this.sessions.has(b.session_path)) throw new Error('cannot open');
        this.open = b.session_path; this.tracks = this.sessions.get(b.session_path)!; return {};
      case 'CreateSession':
        if (this.open) throw new Error('a session is already open');
        this.openFake(path.join(b.session_location, b.session_name, `${b.session_name}.ptx`)); return {};
      case 'GetTrackList': return {
        track_list: this.tracks.map((t, index) => ({
          id: t.id, name: t.name, type: t.type, format: t.format, index, color: t.color, height: t.height,
          parent_folder_name: t.parent, parent_folder_id: this.tracks.find((p) => p.name === t.parent)?.id ?? '',
          track_attributes: { is_muted: t.mute, is_soloed: t.solo, is_soloed_safe: t.safe, is_selected: this.selected.includes(t.name) ? 'TAState_SetExplicitly' : 'TAState_None' },
        })),
      };
      case 'SetTrackMuteState': for (const t of this.find(b)) t.mute = b.enabled; return {};
      case 'SetTrackSoloState': for (const t of this.find(b)) t.solo = b.enabled; return {};
      case 'SetTrackSoloSafeState': for (const t of this.find(b)) t.safe = b.enabled; return {};
      case 'SetTrackHeight': for (const t of this.find(b)) t.height = b.height; return {};
      case 'SetTrackColor': for (const t of this.find(b)) t.color = this.palette[b.color_index - 1]; return {};
      case 'GetColorPalette': return { color_list: this.palette };
      case 'GetTrackMainOutputAssignments': return { signalpath_ids: this.find(b).flatMap((t) => t.output) };
      case 'SetTrackMainOutputAssignments':
        if (this.paths.size) {
          for (const id of b.signalpath_ids) {
            const target = this.paths.get(id);
            if (!target) throw new Error(`Signal path with ID ${id} does not exist`);
            if (this.find(b).some((t) => t.type === 'TType_Master' && t.format !== target.master)) throw new Error('An internal Pro Tools application error was encountered');
          }
        }
        for (const t of this.find(b)) t.output = b.signalpath_ids; return {};
      case 'ClearTrackMainOutputAssignments': for (const t of this.find(b)) t.output = []; return {};
      case 'GetExportMixSourceList':
        if (b.type === 'EMSType_Renderer') throw new Error('no renderer');
        return { source_list: b.type === 'EMSType_Bus' ? [...new Set([...this.buses.map((x) => x.name), ...this.tracks.flatMap((t) => t.output.flatMap((id) => this.paths.get(id)?.names ?? []))])] : b.type === 'EMSType_Output' ? ['Main Out'] : [] };
      case 'DeleteTracks': { const gone = this.find(b); this.tracks = this.tracks.filter((t) => !gone.includes(t)); return {}; }
      case 'CreateSignalPath': {
        const bus = { id: `0xb${this.nextId++}`, name: b.signalpath_name };
        this.buses.push(bus);
        return { signalpath_info: bus };
      }
      case 'RenameTargetTrack': {
        const track = this.tracks.find((t) => t.name === b.current_name);
        if (!track) throw new Error(`no track ${b.current_name}`);
        if (this.tracks.some((t) => t !== track && t.name === b.new_name)) throw new Error('name taken');
        track.name = b.new_name; return {};
      }
      case 'CreateNewTracks': {
        const track = this.add(b.track_name, { type: b.track_type, format: b.track_format, ...(this.paths.size ? { output: ['0x301'] } : {}), parent: /First|Last/.test(b.insertion_point_position ?? '') ? b.insertion_point_track_name : this.tracks.find((t) => t.name === b.insertion_point_track_name)?.parent ?? '' });
        return { created_track_names: [track.name], created_track_ids: [track.id] };
      }
      case 'Import': {
        // As Pro Tools 2026.4 does when a field is left out.
        for (const field of ['audio_handle_size', 'timecode_mapping_start_time', 'adjust_session_start_time_to_match_source']) {
          if (!(field in b.session_data)) throw new Error(field);
        }
        if (!('track_data_preset_path' in b.session_data.track_data_to_import)) throw new Error('unknown error');
        for (const t of this.sessions.get(b.session_path)!) this.add(t.name, { ...t });
        return {};
      }
      case 'ImportAudioToClipList': return {
        failure_list: [],
        file_list: b.file_list.map((file: string) => {
          assert.ok(fs.existsSync(file));
          const header = fs.readFileSync(file);
          const channels = header.readUInt16LE(22);
          const frames = Math.round(header.readUInt32LE(40) / header.readUInt16LE(32) * (b.audio_operations === 'AOperations_ConvertAudio' ? RATE / header.readUInt32LE(24) : 1));
          const id = `f${this.nextId++}`;
          const copy = this.linkImports ? file : path.join(path.dirname(this.open!), 'Audio Files', path.basename(file));
          fs.mkdirSync(path.dirname(copy), { recursive: true });
          if (copy !== file) fs.copyFileSync(file, copy);
          this.files.push({ file_id: id, path: copy });
          const clips = Array.from({ length: channels }, (_, c) => ({ ...this.clipEntry(id, path.basename(file, '.wav') + (channels > 1 ? '.LR'.replace('LR', 'LR'[c]) : ''), 0, frames), channels }));
          this.clipList.push(...clips);
          return { original_input_path: file.replace(/\\/g, '/'), destination_file_list: [{ file_id: id, file_path: copy, clip_id_list: clips.map((c) => c.clip_id) }] };
        }),
      };
      case 'SpotClipsByID': {
        const track = this.tracks.find((t) => t.id === b.dst_track_id)!;
        const clips = this.clipList.filter((c) => b.src_clips.includes(c.clip_id));
        assert.equal(clips.length, track.format === 'TFormat_Stereo' ? 2 : 1, 'a clip per channel');
        const start = samples(b.dst_location_data.location.location);
        track.clips.push({ name: clips[0].clip_full_name.replace(/\.[LR]$/, ''), start, end: start + clips[0].path_length });
        return {};
      }
      case 'GetClipList': return { clip_list: this.clipList };
      case 'GetFileLocation': return { file_locations: this.files };
      case 'GetMemoryLocations': return { memory_locations: this.markers };
      case 'GetTimeAsType': {
        const [bar, beat] = b.location.location.split('|').map(Number);
        assert.equal(b.location.time_type, 'TLType_BarsBeats');
        return { converted_location: { location: String(((bar - 1) * 4 + beat - 1) * (RATE / 2)) } };
      }
      case 'GetTimelineSelection': return { in_time: String(this.selection.start), out_time: String(this.selection.end) };
      case 'SetTimelineSelection':
        assert.equal(b.location_type, 'TLType_Samples');
        this.selection = { start: samples(b.in_time), end: samples(b.out_time) }; return {};
      case 'GetTransportState': return { current_setting: this.transport };
      case 'TogglePlayState':
        this.transport = this.transport === 'TState_TransportStopped' ? 'TState_TransportPlaying' : 'TState_TransportStopped';
        return {};
      case 'GetEditMode': return { current_setting: this.editMode };
      case 'SetEditMode': this.editMode = b.edit_mode; return {};
      case 'GetEditModeOptions': return { edit_mode_options: this.editOptions };
      case 'SetEditModeOptions': this.editOptions = b.edit_mode_options; return {};
      case 'SelectTracksByName':
        this.selected = b.selection_mode === 'SMode_Subtract' ? this.selected.filter((n) => !b.track_names.includes(n)) : b.track_names;
        return {};
      case 'Clear': {
        if (this.selected.some((s) => this.locked.includes(s))) return {};
        this.undoStack.push(JSON.stringify(this.tracks.map((t) => t.clips)));
        const { start, end } = this.selection;
        const hit = this.selected.some((n) => this.editGroup.includes(n)) ? [...this.selected, ...this.editGroup] : this.selected;
        for (const t of this.tracks.filter((x) => hit.includes(x.name))) {
          t.clips = t.clips.flatMap((c) => (end <= c.start || start >= c.end ? [c]
            : [{ ...c, end: start }, { ...c, start: end }].filter((x) => x.end > x.start)));
          if (/Shuffle/.test(this.editMode)) t.clips = t.clips.map((c) => (c.start >= end ? { ...c, start: c.start - (end - start), end: c.end - (end - start) } : c));
        }
        return {};
      }
      case 'Undo': {
        assert.equal(b.levels, 1, 'without levels, the proto default is 0');
        const clips = JSON.parse(this.undoStack.pop()!); this.tracks.forEach((t, i) => (t.clips = clips[i]));
        return {};
      }
      case 'ExportSessionInfoAsText': {
        assert.match(b.location_type, /^TLType_(Samples|TimeCode)$/);
        const lines = ['SESSION NAME:\tSong', '', 'T R A C K  L I S T I N G'];
        for (const t of this.tracks.filter((x) => x.type === 'TT_Audio' || x.type === 'TType_Audio')) {
          lines.push(`TRACK NAME:\t${t.name}${t.format === 'TFormat_Stereo' ? ' (Stereo)' : ''}`, 'CHANNEL \tEVENT   \tCLIP NAME \tSTART TIME \tEND TIME \tDURATION \tSTATE');
          for (const channel of t.format === 'TFormat_Stereo' ? [1, 2] : [1]) {
            [...t.clips].sort((x, y) => x.start - y.start).forEach((c, i) => lines.push(`${channel}\t${i + 1}\t${c.name}\t${c.start}\t${c.end}\t${c.end - c.start}\tUnmuted`));
          }
          lines.push('');
        }
        return { session_info: lines.join('\n') };
      }
      case 'ExportMix': {
        if (this.exportDelay) await new Promise((r) => setTimeout(r, this.exportDelay));
        const level = this.audible().reduce((sum, t) => sum + t.level, 0);
        const { file_destination, directory: given } = b.location_info;
        const directory = file_destination === 'EMFDestination_SessionFolder' ? path.join(path.dirname(this.open!), given ?? '') : given;
        assert.match(directory, /[\\/]$/, 'trailing separator');
        assert.ok(fs.existsSync(directory), 'the folder exists');
        // Without a range the proto says the whole session is exported: 10 seconds here.
        const seconds = b.start_time ? (samples(b.end_time.location) - samples(b.start_time.location)) / RATE + this.extraSeconds : 10;
        writeWav(path.join(directory, `${b.file_name}.wav`), seconds, [() => level, () => level]);
        return {};
      }
      default: throw new Error(`the fake does not know ${command}`);
    }
  }

  palette = Array.from({ length: 69 }, (_, i) => `#ff${(i * 3).toString(16).padStart(2, '0')}00${(200 - i).toString(16).padStart(2, '0')}`);

  async call(tool: string, args: any = {}): Promise<{ text: string; isError: boolean }> {
    const result = await handleToolCall(tool, args, this);
    return { text: result.content[0].text, isError: !!result.isError };
  }
}

/** Peak of a 16-bit WAV made by the fake, as a level. */
export function levelOf(file: string): number {
  return Math.round((fs.readFileSync(file).readInt16LE(44) / 32768) * 1000) / 1000;
}
