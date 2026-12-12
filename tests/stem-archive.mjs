import assert from 'node:assert/strict';

// Independent reader for the stored (uncompressed) UTF-8 WAV entries.
export function readStemArchive(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let directory = zip.readUInt32LE(end + 16);
  assert.equal(directory + zip.readUInt32LE(end + 12), end);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(directory), 0x02014b50);
    const offset = zip.readUInt32LE(directory + 42);
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    assert.equal(zip.readUInt16LE(offset + 6), 0x800);
    assert.equal(zip.readUInt16LE(offset + 8), 0);
    const length = zip.readUInt16LE(offset + 26);
    const name = zip.toString('utf8', offset + 30, offset + 30 + length);
    assert.equal(zip.toString('utf8', directory + 46, directory + 46 + length), name);
    const start = offset + 30 + length;
    const wav = zip.subarray(start, start + zip.readUInt32LE(offset + 18));
    let crc = -1;
    for (const byte of wav) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    assert.equal(~crc >>> 0, zip.readUInt32LE(offset + 14));
    assert.equal(~crc >>> 0, zip.readUInt32LE(directory + 16));
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(34), 24);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    entries.set(name, wav);
    directory += 46 + length;
  }
  assert.equal(entries.size, count);
  assert.equal(directory, end);
  return entries;
}
