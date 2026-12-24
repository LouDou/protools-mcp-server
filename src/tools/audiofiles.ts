import * as fs from 'fs';
import * as path from 'path';
import { estimateKey, estimateTempo, formatDb, measureLevels } from '../audio/analysis.js';
import { AudioInfo, readAudioInfo } from '../audio/wav.js';
import { ToolResult, errorText, failure, formatSeconds, success } from './support.js';

export const audioFileTools = [
  {
    name: 'analyze_audio_files',
    description:
      'Analyse WAV and AIFF files on disk, without importing them or needing Pro Tools: format, length, peak and RMS level, silence, ' +
      'fake stereo (identical channels, or one silent), and optionally tempo and key. ' +
      'Tempo can be out by a factor of two and key by a relative major/minor, so check the alternatives given. ' +
      'Setting the tempo in Pro Tools is not possible over PTSL.',
    inputSchema: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files or folders (folders are not searched recursively)' },
        detect_tempo: { type: 'boolean', description: 'Estimate tempo (default false)' },
        detect_key: { type: 'boolean', description: 'Estimate key (default false)' },
        combine: { type: 'boolean', description: 'Treat the files as stems of one song for tempo and key, giving one answer (default false)' },
      },
      required: ['files'],
    },
  },
];

/** Extensions Pro Tools can import as audio. */
export const AUDIO_FILE = /\.(wav|wave|bwf|aif|aiff|aifc|mp3|m4a|aac|mp4)$/i;

/** Expand folders to the audio files directly inside them. Throws for a path that does not exist. */
export function expandAudioPaths(paths: string[]): string[] {
  const files: string[] = [];
  for (const entry of paths) {
    if (!path.isAbsolute(entry)) throw new Error(`"${entry}" is not an absolute path.`);
    if (!fs.existsSync(entry)) throw new Error(`Nothing exists at ${entry}.`);
    if (fs.statSync(entry).isDirectory()) {
      files.push(...fs.readdirSync(entry)
        .filter((name) => AUDIO_FILE.test(name) && !name.startsWith('.'))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map((name) => path.join(entry, name)));
    } else {
      files.push(entry);
    }
  }
  return [...new Set(files)];
}

const STEREO_NOTES: Record<string, string> = {
  dual_mono: 'fake stereo: both channels are identical',
  left_only: 'only the left channel has sound',
  right_only: 'only the right channel has sound',
};

async function tempoAndKey(files: AudioInfo[], args: any): Promise<string[]> {
  const lines: string[] = [];
  if (args.detect_tempo) {
    const tempo = await estimateTempo(files);
    lines.push(tempo
      ? `Tempo: ${tempo.bpm} bpm (confidence ${Math.round(tempo.confidence * 100)}%${tempo.alternatives.length ? `; could be ${tempo.alternatives.join(' or ')}` : ''})`
      : 'Tempo: no steady pulse found');
  }
  if (args.detect_key) {
    const key = await estimateKey(files);
    lines.push(key
      ? `Key: ${key.key} (fit ${Math.round(key.confidence * 100)}%; next ${key.runnerUp}, ${Math.round(key.runnerUpConfidence * 100)}%)`
      : 'Key: nothing clearly pitched');
  }
  return lines;
}

export async function handleAudioFileTool(_toolName: string, args: any): Promise<ToolResult> {
  try {
    const files = expandAudioPaths(args.files ?? []);
    if (files.length === 0) return failure('No audio files were given or found.');
    const sections: string[] = [];
    const readable: AudioInfo[] = [];
    let errors = 0;
    for (const file of files) {
      try {
        const info = await readAudioInfo(file);
        readable.push(info);
        const levels = await measureLevels(info);
        const lines = [
          `${info.container}, ${info.channels} channel${info.channels === 1 ? '' : 's'}, ${info.sampleRate} Hz, ${info.bitsPerSample}-bit${info.isFloat ? ' float' : ''}, ${formatSeconds(info.frames / info.sampleRate)} (${info.frames} samples)`,
          levels.silent ? 'Silent throughout' : `Peak ${formatDb(levels.peak)}, RMS ${formatDb(levels.rms)}`,
          ...(levels.stereo && STEREO_NOTES[levels.stereo] ? [STEREO_NOTES[levels.stereo]] : []),
          ...(args.combine ? [] : await tempoAndKey([info], args)),
        ];
        sections.push(`**${path.basename(file)}**\n${lines.map((l) => `- ${l}`).join('\n')}`);
      } catch (error) {
        errors++;
        sections.push(`**${path.basename(file)}**\n- Could not be read: ${errorText(error)}`);
      }
    }
    if (args.combine && readable.length && (args.detect_tempo || args.detect_key)) {
      sections.push(`**All ${readable.length} files together**\n${(await tempoAndKey(readable, args)).map((l) => `- ${l}`).join('\n')}`);
    }
    return { ...success(sections.join('\n\n')), ...(errors === files.length ? { isError: true } : {}) };
  } catch (error) {
    return failure(errorText(error));
  }
}
