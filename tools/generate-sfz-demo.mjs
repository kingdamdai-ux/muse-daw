import { writeFileSync } from 'node:fs';

const sampleRate = 48000;
const frames = sampleRate / 2;

for (const [name, harmonics] of [['soft', [1]], ['bright', [0.35, 1]]]) {
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) {
    const phase = 2 * Math.PI * 261.625565 * frame / sampleRate;
    const wave = harmonics.reduce((sum, level, index) => sum + level * Math.sin(phase * (index + 1)), 0);
    const envelope = Math.min(1, frame / 240, (frames - frame) / 240);
    wav.writeInt16LE(Math.round(wave * envelope * 9000), 44 + frame * 2);
  }
  writeFileSync(new URL('../assets/instruments/sfz-demo/' + name + '.wav', import.meta.url), wav);
}
