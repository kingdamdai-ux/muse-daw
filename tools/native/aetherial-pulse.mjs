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

import { encodeMidi } from '../../mcp/tools/midi.mjs';
import { createEmptyProjectV2 } from '../../src/core/schema-v2.js';

const bars = 32, bpm = 128, measure = 3840;
const sections = [['Intro', 1, 4], ['Verse', 5, 12], ['Pre-Chorus', 13, 16], ['Drop/Chorus', 17, 24],
  ['Bridge', 25, 28], ['Outro', 29, 32]].map(([name, startBar, endBar]) =>
    ({ id: 'section-' + startBar, name, startBar, endBar }));

function score() {
  const parts = [
    ['Gravity', 'sfz-acoustic-kit', 'beats', 'kick', 0, -12],
    ['Backbeat', 'sfz-acoustic-kit', 'beats', 'snare', 0.12, -13],
    ['Current', 'sfz-electric-bass', 'band', 'bass', 0, -14],
    ['Rain', 'sfz-grand-piano', 'band', 'keys', -0.3, -19],
    ['Chops', 'sfz-acoustic-guitar', 'band', 'guitar', 0.4, -16],
    ['Frost', 'sfz-strings-ensemble', 'band', 'strings', -0.2, -18],
    ['Sunrise', 'sfz-brass-ensemble', 'band', 'brass', 0.24, -16],
    ['Air', 'synth-pad', 'sky', 'pad', -0.12, -14],
    ['Beacon', 'synth-bright-lead', 'sky', 'lead', 0.08, -12],
    ['Tidal ticks', 'audio-sample', 'beats', 'percussion', 0, -19],
    ['Glass drops', 'user-sampler', 'sky', 'arp', 0.28, -15],
  ].map(([name, patchId, outputBusId, role, pan, gainDb]) => ({ name, patchId, outputBusId, role, pan, gainDb, notes: [] }));
  // Dm9 / Bbmaj7 / Fadd9 / C6. Leave space for the imported hook.
  const changes = [[38, 50, 53, 57, 64], [34, 50, 53, 57, 58], [29, 48, 53, 55, 57], [36, 48, 52, 55, 57]];
  for (let bar = 0; bar < bars; bar++) {
    const [root, ...chord] = changes[bar % 4];
    const drop = bar >= 16 && bar < 24, build = bar >= 12 && bar < 16;
    const add = (part, step, pitch, length, velocity) => parts[part].notes.push({
      tick: bar * measure + step * 240, duration: length * 240 - 30, velocity, pitch,
    });
    chord.forEach((pitch, i) => {
      add(7, 0, pitch, bar === 31 ? 6 : 15, drop ? 104 : 75);
      if (!build) add(3, [0, 3, 6, 10][i], pitch + (bar >= 24 ? 12 : 0), 5, 86 - i * 4);
      if (drop || build || bar >= 24 && bar < 28) add(5, 0, pitch, 15, drop ? 110 : 74);
      if (drop) add(6, [2, 6, 7, 14][i], pitch + 12, 2, 109);
    });
    if (bar < 31) for (const step of (drop ? [2, 5, 8, 11, 14] : [2, 11])) {
      add(10, step, chord[(bar + step) % 4] + 12, 1, step === 2 ? 97 : 76);
    }
    if (bar >= 4 && bar < 24 || bar === 28) {
      for (const step of [0, 4, 8, 12]) {
        if (bar !== 15 || step < 8) add(0, step, 36, 1, drop ? 123 : 94);
        add(2, step + 1, root + (step === 12 ? 12 : 0), 3, drop ? 119 : 90);
        add(4, step + 2, chord[step / 4], 2, drop ? 105 : 78);
        if (drop) add(1, step + 2, 46, 1, 82);
      }
      for (const step of build ? [4, 8, 10, 12, 13, 14, 15] : [4, 12]) add(1, step, 38, 1, 97);
    }
  }
  return parts;
}

function motif() {
  const project = createEmptyProjectV2({ totalBars: 4, initialBpm: bpm });
  const notes = [[62, 65, 69, 64, 65], [62, 65, 70, 69, 65], [60, 65, 67, 69, 72], [67, 64, 60, 62, 64]]
    .flatMap((line, bar) => line.map((pitch, i) => ({
      pitch, velocity: [96, 80, 104, 82, 88][i], tick: bar * measure + [0, 3, 5, 10, 13][i] * 240,
      duration: [3, 2, 4, 3, 2][i] * 240 - 40,
    })));
  project.tracks.push({ kind: 'instrument', name: 'Beacon', clips: [{ startTick: 0, durationTicks: measure * 4, notes }] });
  return encodeMidi(project);
}

async function texture(path, seconds, signal) {
  const length = Math.round(48000 * seconds);
  const channels = [0, 1].map(c => Float32Array.from({ length }, (_, i) => signal(i / 48000, c)));
  const wav = encodeWav({ length, numberOfChannels: 2, sampleRate: 48000, getChannelData: c => channels[c] }, 'pcm24');
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
}

export async function createAetherialPulse(call, dir) {
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Aetherial-Pulse' + suffix);
  await writeFile(file('-motif.mid'), motif());
  await texture(file('-loop.wav'), 2, (t, c) => {
    const u = t % 0.25;
    return 0.35 * Math.exp(-42 * u) * Math.sin(18000 * u + 7 * Math.sin((3400 + c * 63) * u));
  });
  const zones = [];
  for (const rootPitch of [62, 69]) {
    const path = file('-glass-' + rootPitch + '.wav');
    const omega = 2 * Math.PI * 440 * 2 ** ((rootPitch - 69) / 12);
    await texture(path, 0.45, t => 0.5 * Math.exp(-15 * t) * (Math.sin(omega * t) + 0.4 * Math.sin(omega * 3.01 * t)));
    zones.push({ path, rootPitch, lowPitch: rootPitch === 62 ? 55 : 66, highPitch: rootPitch === 62 ? 65 : 81, oneShot: true });
  }
  await writeFile(file('-reference.wav'), referenceTargetWav());
  await call('project_manage', { action: 'create', title: 'Aetherial Pulse' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: bpm, initialKey: { root: 2, scale: 'minor' }, sections });
  const hp = (channel, freqHz) => ({ type: 'highpass', channel, freqHz, q: 0.707, gainDb: 0 });
  for (const busId of ['beats', 'band', 'sky']) {
    await call('bus_configure', { busId, name: busId, kind: 'group',
      eq: { enabled: true, bands: [hp('side', 150)] } });
    await call('automation_write', { targetId: busId, param: 'vol',
      points: [0.32, 0.3, 0.42, 1, 0.45, 0.32].map((value, i) => ({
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
    const { trackId } = await call('track_configure', { action: 'add', name, role: part.role, instrument: { patchId: i === 10 ? 'sfz-demo' : patchId },
      outputBusId, kind: i === 9 ? 'audio' : 'instrument' });
    part.trackId = trackId;
    await call('mixer_set_channel', { trackId, pan, gainDb,
      ...(i === 2 && { sidechain: { enabled: true, sourceTrackId: parts[0].trackId, mode: 'audio',
        maxFreqHz: 150, attackMs: 5, releaseMs: 135, depthPct: 55 } }),
      ...(i === 8 && { inserts: [{ id: 'pulse', sidechainSourceId: parts[0].trackId, type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
        params: { 'Output Mix': 0.2, 'Delay Time Left': 0.48, 'Delay Time Right': 0.55 } }] }),
      sends: i === 9 ? [{ busId: 'room', preFader: true, gainDb: -18 }] : i === 8 ? [{ busId: 'delay', gainDb: -9 }] : i >= 3 ? [{ busId: 'room', gainDb: -12 }] : [],
    });
    if (i === 8) await call('automation_write', { targetId: trackId, param: 'fx:pulse:Output Mix',
      points: [{ tick: 0, value: 0.1 }, { tick: 12 * measure, value: 0.15, interp: 'linear' },
        { tick: 16 * measure, value: 0.48 }, { tick: 20 * measure, value: 0.24 }] });
    if (i === 9) {
      await call('audio_clip_write', { trackId, path: file('-loop.wav'), startBar: 3,
        durationBeats: 104, sourceBpm: 120, warp: true, loop: true, pitchCents: 200, fadeOutSec: 0.4 });
      await call('automation_write', { targetId: trackId, param: 'vol', points: [
        { tick: 0, value: 0.09 }, { tick: 12 * measure, value: 0.1, interp: 'linear' },
        { tick: 15 * measure, value: 0 }, { tick: 16 * measure, value: 0.18 }] });
    } else if (i === 8) {
      await call('midi_import', { path: file('-motif.mid'), targetTrackId: trackId, startBar: 5 });
      await call('clip_transform', { trackId, startBar: 5, endBar: 8, targetStartBar: 17,
        repeatCount: 2, transposeSemitones: 12, velocityScale: 1.12 });
    } else {
      if (i === 10) await call('sampler_configure', { trackId, zones });
      await call('clip_write', { trackId, startBar: 1, endBar: bars, notes });
    }
  }
  await call('master_set_chain', { gainDb: 0, inserts: [{ id: 'silk', type: 'dynamic-eq', enabled: true,
    params: { frequencyHz: 3200, q: 1.2, thresholdDb: -18, maxCutDb: 1.5 } }] });
  const mixing = await call('audio_auto_mix', {});
  const mastering = await call('audio_auto_master', { targetLufs: -13, ceilingDbtp: -1,
    referencePath: file('-reference.wav'), sideHighpassHz: 140 });
  const report = await call('audio_analyze_mix', { includeStems: true, includeSections: true });
  await call('project_manage', { action: 'save', path: file('.muse.json') });
  await writeFile(file('-analysis.json'), JSON.stringify({ ...report, mixing, mastering }, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'], ['.mid', 'midi'],
    ['-stems.zip', 'wav24_48k', { stems: true }], ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses', includeReturns: true }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return { ...report, mixing };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(), 'muse-aether-'));
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createAetherialPulse(createToolHandler(new SessionStore(), backend),
      resolve(process.argv[2] ?? '.tmp/Aetherial-Pulse'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
