import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMixAnalysisReport } from '../../src/audio/analysis/report.js';

// The export path has already verified the host's canonical 44-byte header,
// stereo format and exact frame count. Measure the quantized samples as written.
function decodeStereo(wav, first, end) {
  const left = new Float32Array(end - first);
  const right = new Float32Array(end - first);
  for (let i = 0, offset = 44 + first * 6; i < left.length; i++, offset += 6) {
    left[i] = wav.readIntLE(offset, 3) / 8388608;
    right[i] = wav.readIntLE(offset + 3, 3) / 8388608;
  }
  return [left, right];
}

export async function analyzeClapRender({ project, startBar = 1, endBar = project.transport.totalBars, includeStems = false },
  renderFiles, tempRoot = tmpdir()) {
  const { totalBars } = project.transport;
  if (!Number.isInteger(startBar) || !Number.isInteger(endBar) ||
      startBar < 1 || endBar < startBar || endBar > totalBars) {
    throw new Error('Invalid CLAP analysis bar range');
  }
  const dir = await mkdtemp(join(tempRoot, 'muse-clap-'));
  try {
    // Render from the beginning to retain sustained notes and oscillator phase.
    const outputPath = join(dir, 'master.wav');
    const { sampleRate, bytes, stems = [] } = await renderFiles({
      project, outputPath, format: 'wav24_48k', stems: includeStems,
    }, includeStems ? dir : undefined);
    // The reference host accepts only fixed-tempo 4/4 with equal-length bars.
    const framesPerBar = (bytes - 44) / 6 / totalBars;
    async function channels(path) {
      const wav = await readFile(path);
      if (wav.length !== bytes) throw new Error('Invalid CLAP host WAV');
      return decodeStereo(wav, (startBar - 1) * framesPerBar, endBar * framesPerBar);
    }
    const masterChannels = await channels(outputPath);
    const measured = [];
    for (const { trackId, name, role, path } of stems) {
      measured.push({ trackId, name, role, channels: await channels(path) });
    }
    return await buildMixAnalysisReport({ masterChannels, sampleRate, startBar, endBar, stems: measured });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
