import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { encodeWav } from '../../src/audio/render-engine.js';
import { registerSurge } from './register-surge.mjs';
import { referenceTargetWav } from './chrono-horizon.mjs';

const bars = 28, bpm = 126, measure = 3840;
const sections = [['Intro', 1, 4], ['Verse', 5, 12], ['Build', 13, 16], ['Chorus', 17, 24], ['Outro', 25, 28]]
  .map(([name, startBar, endBar]) => ({ id: name.toLowerCase(), name, startBar, endBar }));

function score() {
  const parts = [
    ['Pulse', 'sfz-acoustic-kit', 'beats', 0, -6],
    ['Shimmer', 'sfz-acoustic-kit', 'beats', 0.28, -9],
    ['Orbit Bass', 'sfz-electric-bass', 'band', 0, -8],
    ['Piano', 'sfz-grand-piano', 'band', -0.25, -15],
    ['Nylon', 'sfz-acoustic-guitar', 'band', 0.36, -13],
    ['Strings', 'sfz-strings-ensemble', 'band', -0.15, -15],
    ['Brass', 'sfz-brass-ensemble', 'band', 0.22, -12],
    ['Corona', 'synth-pad', 'sky', -0.1, -13],
    ['Solar Lead', 'synth-bright-lead', 'sky', 0.08, -10],
    ['Reverse Arc', 'audio-sample', 'master', 0, -18],
  ].map(([name, patchId, outputBusId, pan, gainDb]) => ({ name, patchId, outputBusId, pan, gainDb, notes: [] }));
  const changes = [[33, 48, 52, 55, 59], [29, 48, 52, 53, 57], [36, 48, 52, 55, 62], [31, 47, 50, 55, 57]];
  const hook = [[76, 79, 81, 72, 76], [77, 76, 72, 69, 72], [79, 76, 74, 72, 67], [71, 74, 79, 76, 74]];
  for (let bar = 0; bar < bars; bar++) {
    const [root, ...chord] = changes[bar % 4];
    const drop = bar >= 16 && bar < 24, build = bar >= 12 && bar < 16;
    const add = (part, step, pitch, length, velocity, probability) => parts[part].notes.push({
      tick: bar * measure + step * 240, duration: length * 240 - 20, velocity, pitch,
      ...(probability !== undefined && { probability }),
    });
    chord.forEach((pitch, i) => {
      add(7, 0, pitch, bar === 27 ? 8 : 15, drop ? 95 : 72);
      if (bar < 12 || drop || bar >= 24) add(3, i * 2, pitch + 12, 5, 88 - 5 * i);
      if (build || drop) add(5, 0, pitch, 15, build ? 66 + (bar - 12) * 8 : 100);
    });
    if (bar >= 4 && bar < 26) {
      for (const step of [0, 4, 8, 12]) {
        add(0, step, 36, 1, drop ? 120 : 102);
        add(2, step, root + (step === 12 ? 12 : 0), 3, drop ? 116 : 94);
        add(4, step + 2, chord[step / 4], 2, 82);
        if (drop) add(6, step + 1, chord[step / 4] + 7, 2, 100);
      }
      for (let step = 0; step < 16; step += drop || build ? 1 : 2) {
        add(1, step, step === 14 ? 46 : 42, 1, step % 2 ? 55 : 85, step % 2 ? 52 : 95);
      }
      for (const step of build ? [4, 8, 10, 12, 13, 14, 15] : [4, 12]) add(1, step, 38, 1, 98);
    }
    if (drop || build || bar === 11 || bar === 24) {
      hook[bar % 4].forEach((pitch, i) => add(8, [0, 3, 6, 10, 12][i], pitch - (drop ? 0 : 12),
        [3, 2, 4, 2, 3][i], drop ? 110 : 78));
    }
  }
  return parts;
}

async function sweep() {
  // A descending, decaying chirp becomes a rising pickup when reversed.
  const length = Math.ceil(48000 * 8 * 60 / bpm * 2 ** (300 / 1200));
  let phase = 0;
  const samples = Float32Array.from({ length }, (_, i) => {
    const t = i / length;
    phase += Math.PI * 2 * 2100 * 2 ** (-3.5 * t) / 48000;
    return (1 - t) * (0.45 * Math.sin(phase) + 0.2 * Math.sin(phase * 1.51));
  });
  const wav = encodeWav({ length, numberOfChannels: 1, sampleRate: 48000, getChannelData: () => samples }, 'pcm24');
  return new Uint8Array(await wav.arrayBuffer());
}

export async function createSolarisEclipse(call, dir) {
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Solaris-Eclipse' + suffix);
  await writeFile(file('-sweep.wav'), await sweep());
  await writeFile(file('-reference.wav'), referenceTargetWav());
  await call('project_manage', { action: 'create', title: 'Solaris Eclipse' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: bpm, initialKey: { root: 9, scale: 'minor' }, sections });
  const hp = (channel, freqHz) => ({ type: 'highpass', channel, freqHz, q: 0.707, gainDb: 0 });
  for (const busId of ['beats', 'band', 'sky']) {
    await call('bus_configure', { busId, name: busId, kind: 'group',
      eq: { enabled: true, bands: [hp('side', 150)] } });
    await call('automation_write', { targetId: busId, param: 'vol',
      points: [0.35, 0.4, 0.5, 1, 0.43].map((value, i) => ({
        tick: (sections[i].startBar - 1) * measure, value, interp: i === 2 ? 'linear' : 'step',
      })) });
  }
  await call('bus_configure', { busId: 'room', kind: 'aux', gainDb: -8,
    eq: { enabled: true, bands: [hp('stereo', 250), hp('side', 350),
      { type: 'lowpass', freqHz: 7000, q: 0.707, gainDb: 0 }] },
    inserts: [{ id: 'studio', type: 'reverb', preset: 'openair-rymer', enabled: true }] });
  await call('bus_configure', { busId: 'delay', kind: 'aux', gainDb: -10,
    inserts: [{ id: 'bounce', type: 'delay', enabled: true,
      params: { delayDivision: 'dottedEighth', delayFeedback: 0.3, delayPingPong: true } }] });

  const parts = score();
  for (const [i, part] of parts.entries()) {
    const { name, patchId, outputBusId, notes, pan, gainDb } = part;
    const { trackId } = await call('track_configure', { action: 'add', name, instrument: { patchId },
      outputBusId, kind: i === 9 ? 'audio' : 'instrument' });
    part.trackId = trackId;
    await call('mixer_set_channel', { trackId, pan, gainDb,
      ...(i === 2 && { sidechain: { enabled: true, sourceTrackId: parts[0].trackId, mode: 'audio',
        maxFreqHz: 150, attackMs: 5, releaseMs: 135, depthPct: 55 } }),
      ...(i === 8 && { inserts: [{ id: 'solar', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
        params: { 'Output Mix': 0.2, 'Delay Time Left': 0.48, 'Delay Time Right': 0.55 } }] }),
      sends: i === 8 ? [{ busId: 'delay', gainDb: -9 }] : i >= 3 ? [{ busId: 'room', gainDb: -12 }] : [],
    });
    if (i === 8) await call('automation_write', { targetId: trackId, param: 'fx:solar:Output Mix',
      points: [{ tick: 0, value: 0.1 }, { tick: 12 * measure, value: 0.15, interp: 'linear' },
        { tick: 16 * measure, value: 0.48 }, { tick: 20 * measure, value: 0.24 }] });
    if (i === 9) await call('audio_clip_write', { trackId, path: file('-sweep.wav'), startBar: 15,
      durationBeats: 8, reverse: true, pitchCents: 300, pan: -0.3, fadeInSec: 1, fadeOutSec: 0.05 });
    else await call('clip_write', { trackId, startBar: 1, endBar: bars, notes });
  }
  await call('master_set_chain', { gainDb: -8 });
  const mastering = await call('audio_auto_master', { targetLufs: -13, ceilingDbtp: -1,
    referencePath: file('-reference.wav'), sideHighpassHz: 140 });
  const report = await call('audio_analyze_mix', { includeStems: true, includeSections: true });
  await call('project_manage', { action: 'save', path: file('.muse.json') });
  await writeFile(file('-analysis.json'), JSON.stringify({ ...report, mastering }, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'],
    ['-stems.zip', 'wav24_48k', { stems: true }], ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses' }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(), 'muse-solaris-'));
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createSolarisEclipse(createToolHandler(new SessionStore(), backend),
      resolve(process.argv[2] ?? '.tmp/Solaris-Eclipse'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
