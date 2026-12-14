import { open } from 'node:fs/promises';

// Protocol v1 uses a canonical 44-byte PCM header, with no optional chunks.
export async function verifyWav(path, { frames, sampleRate }) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(44);
    const { bytesRead } = await file.read(header);
    const bytes = 44 + frames * 6;
    if (bytesRead !== 44 || (await file.stat()).size !== bytes ||
        header.toString('latin1', 0, 4) !== 'RIFF' || header.readUInt32LE(4) !== bytes - 8 ||
        header.toString('latin1', 8, 16) !== 'WAVEfmt ' || header.readUInt32LE(16) !== 16 ||
        header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 2 ||
        header.readUInt32LE(24) !== sampleRate || header.readUInt32LE(28) !== sampleRate * 6 ||
        header.readUInt16LE(32) !== 6 || header.readUInt16LE(34) !== 24 ||
        header.toString('latin1', 36, 40) !== 'data' || header.readUInt32LE(40) !== bytes - 44) {
      throw new Error('Invalid CLAP host WAV');
    }
    return bytes;
  } finally {
    await file.close();
  }
}
