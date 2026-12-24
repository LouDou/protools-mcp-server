import * as fs from 'fs';

/**
 * Reading WAV (including RF64/BW64) and AIFF/AIFF-C files without external programs.
 */

export interface AudioInfo {
  path: string;
  container: 'WAV' | 'AIFF';
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  isFloat: boolean;
  littleEndian: boolean;
  frames: number;
  dataOffset: number;
  /** Bytes per frame, all channels. */
  blockAlign: number;
}

const WAVE_PCM = 1;
const WAVE_FLOAT = 3;
const WAVE_EXTENSIBLE = 0xfffe;

async function readAt(file: fs.promises.FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** The 80-bit extended float AIFF stores its sample rate in. */
function readExtended(b: Buffer): number {
  const exponent = (b.readUInt16BE(0) & 0x7fff) - 16383;
  return b.readUInt32BE(2) * 2 ** (exponent - 31) + b.readUInt32BE(6) * 2 ** (exponent - 63);
}

/** Read the format of a WAV or AIFF file; throws for anything else. */
export async function readAudioInfo(path: string): Promise<AudioInfo> {
  const file = await fs.promises.open(path, 'r');
  try {
    const { size } = await file.stat();
    const head = await readAt(file, 0, 12);
    const magic = head.toString('latin1', 0, 4);
    const form = head.toString('latin1', 8, 12);
    const isWave = ['RIFF', 'RF64', 'BW64'].includes(magic) && form === 'WAVE';
    const isAiff = magic === 'FORM' && (form === 'AIFF' || form === 'AIFC');
    if (!isWave && !isAiff) throw new Error('not a WAV or AIFF file');

    let format: Omit<AudioInfo, 'path' | 'frames' | 'dataOffset'> | null = null;
    let dataOffset = -1;
    let dataSize = 0;
    let largeDataSize = 0;

    let position = 12;
    while (position + 8 <= size && (!format || dataOffset < 0)) {
      const header = await readAt(file, position, 8);
      const id = header.toString('latin1', 0, 4);
      let length = isWave ? header.readUInt32LE(4) : header.readUInt32BE(4);
      const start = position + 8;

      if (isWave && id === 'ds64') {
        largeDataSize = Number((await readAt(file, start, 16)).readBigUInt64LE(8));
      } else if (isWave && id === 'fmt ') {
        const b = await readAt(file, start, Math.min(length, 40));
        let tag = b.readUInt16LE(0);
        if (tag === WAVE_EXTENSIBLE && b.length >= 26) tag = b.readUInt16LE(24);
        if (tag !== WAVE_PCM && tag !== WAVE_FLOAT) throw new Error(`compressed WAV (format ${tag}) is not supported`);
        format = {
          container: 'WAV', channels: b.readUInt16LE(2), sampleRate: b.readUInt32LE(4), blockAlign: b.readUInt16LE(12),
          bitsPerSample: b.readUInt16LE(14), isFloat: tag === WAVE_FLOAT, littleEndian: true,
        };
      } else if (isWave && id === 'data') {
        if (length === 0xffffffff && largeDataSize) length = largeDataSize;
        dataOffset = start;
        dataSize = Math.min(length, size - start);
      } else if (isAiff && id === 'COMM') {
        const b = await readAt(file, start, Math.min(length, 22));
        const compression = form === 'AIFC' ? b.toString('latin1', 18, 22) : 'NONE';
        if (!['NONE', 'twos', 'sowt', 'fl32', 'FL32'].includes(compression)) {
          throw new Error(`compressed AIFF (${compression}) is not supported`);
        }
        const channels = b.readUInt16BE(0);
        const bitsPerSample = b.readUInt16BE(6);
        format = {
          container: 'AIFF', channels, bitsPerSample, sampleRate: Math.round(readExtended(b.subarray(8, 18))),
          blockAlign: channels * Math.ceil(bitsPerSample / 8),
          isFloat: /^fl32$/i.test(compression), littleEndian: compression === 'sowt',
        };
      } else if (isAiff && id === 'SSND') {
        const offset = (await readAt(file, start, 4)).readUInt32BE(0);
        dataOffset = start + 8 + offset;
        dataSize = Math.min(length - 8 - offset, size - dataOffset);
      }
      position = start + length + (length % 2);
    }

    if (!format || dataOffset < 0) throw new Error('no audio data found');
    const bytes = format.channels > 0 ? format.blockAlign / format.channels : 0;
    if (!(format.isFloat ? [4, 8] : [1, 2, 3, 4]).includes(bytes)) {
      throw new Error(`${format.bitsPerSample}-bit audio is not supported`);
    }
    return { path, ...format, dataOffset, frames: Math.floor(dataSize / format.blockAlign) };
  } finally {
    await file.close();
  }
}

/** Decode interleaved bytes into one array per channel, scaled to -1..1. */
function decode(info: AudioInfo, bytes: Buffer): Float64Array[] {
  const { channels, blockAlign, littleEndian: le } = info;
  const width = blockAlign / channels;
  const frames = Math.floor(bytes.length / blockAlign);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let read: (offset: number) => number;
  if (info.isFloat) {
    read = width === 8 ? (o) => view.getFloat64(o, le) : (o) => view.getFloat32(o, le);
  } else if (width === 4) {
    read = (o) => view.getInt32(o, le) / 2147483648;
  } else if (width === 3) {
    read = le
      ? (o) => ((view.getInt8(o + 2) << 16) | view.getUint16(o, true)) / 8388608
      : (o) => ((view.getInt8(o) << 16) | view.getUint16(o + 1, false)) / 8388608;
  } else if (width === 2) {
    read = (o) => view.getInt16(o, le) / 32768;
  } else {
    // 8-bit WAV is unsigned, 8-bit AIFF signed.
    read = info.container === 'WAV' ? (o) => (view.getUint8(o) - 128) / 128 : (o) => view.getInt8(o) / 128;
  }

  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float64Array(frames);
    let offset = channel * width;
    for (let i = 0; i < frames; i++, offset += blockAlign) out[i] = read(offset);
    return out;
  });
}

const BLOCK_FRAMES = 65536;

/** Read frames [start, end) in blocks. */
export async function* readBlocks(info: AudioInfo, start = 0, end = info.frames): AsyncGenerator<Float64Array[]> {
  const file = await fs.promises.open(info.path, 'r');
  try {
    const last = Math.min(end, info.frames);
    for (let frame = Math.max(0, start); frame < last; frame += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, last - frame);
      const bytes = await readAt(file, info.dataOffset + frame * info.blockAlign, count * info.blockAlign);
      if (bytes.length < info.blockAlign) return;
      yield decode(info, bytes);
    }
  } finally {
    await file.close();
  }
}

/** Write the first channel of a file as a mono WAV, copying its samples byte for byte. */
export async function writeFirstChannel(info: AudioInfo, destination: string): Promise<void> {
  const width = info.blockAlign / info.channels;
  const dataSize = info.frames * width;
  if (dataSize > 0xffffff00) throw new Error('the file is too large to convert');

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + dataSize + (dataSize % 2), 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(info.isFloat ? WAVE_FLOAT : WAVE_PCM, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(info.sampleRate, 24);
  header.writeUInt32LE(info.sampleRate * width, 28);
  header.writeUInt16LE(width, 32);
  header.writeUInt16LE(width * 8, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(dataSize, 40);

  const source = await fs.promises.open(info.path, 'r');
  const target = await fs.promises.open(destination, 'wx');
  try {
    await target.write(header);
    for (let frame = 0; frame < info.frames; frame += BLOCK_FRAMES) {
      const count = Math.min(BLOCK_FRAMES, info.frames - frame);
      const bytes = await readAt(source, info.dataOffset + frame * info.blockAlign, count * info.blockAlign);
      const out = Buffer.alloc(count * width);
      for (let i = 0; i < count; i++) {
        for (let b = 0; b < width; b++) {
          // WAV is little-endian, and its 8-bit samples are unsigned.
          const value = bytes[i * info.blockAlign + (info.littleEndian ? b : width - 1 - b)];
          out[i * width + b] = width === 1 && info.container === 'AIFF' ? value ^ 0x80 : value;
        }
      }
      await target.write(out);
    }
    if (dataSize % 2) await target.write(Buffer.alloc(1));
  } finally {
    await source.close();
    await target.close();
  }
}
