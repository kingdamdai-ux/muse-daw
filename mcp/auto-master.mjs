import { isDeepStrictEqual } from 'node:util';
import { compareMixToReference } from './reference-compare.mjs';

const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

function masterEq(eq, delta, strength, sideHz) {
  const bands = [];
  if (sideHz) bands.push({ type: 'highpass', channel: 'side', freqHz: sideHz, q: 0.707, gainDb: 0 });
  if (delta && strength) {
    for (const [type, freqHz, keys] of [
      ['lowshelf', 90, ['sub_20_60', 'bass_60_150']],
      ['peaking', 320, ['lowMid_150_400']],
      ['peaking', 2500, ['mid_400_2k', 'presence_2k_6k']],
      ['highshelf', 9000, ['brilliance_6k_12k', 'air_12k_20k']],
    ]) {
      const values = keys.map(k => delta[k]).filter(Number.isFinite);
      const mean = values.reduce((sum, x) => sum + x, 0) / (values.length || 1);
      bands.push({ type, freqHz, q: 0.707, gainDb: -strength * clamp(mean, -3.5, 3.5) });
    }
  } else if (eq?.enabled) {
    bands.push(...eq.bands.filter(b => !(sideHz && b.channel === 'side' && b.type === 'highpass')));
  }
  return { enabled: true, bands: bands.slice(0, 8) };
}

const profiles = {
  streaming: { targetLufs:-14, ceilingDbtp:-1, glueMultiband:true, warmthPct:18 },
  apple_music: { targetLufs:-16, ceilingDbtp:-1, glueMultiband:false },
  ebu_r128: { targetLufs:-23, ceilingDbtp:-1, glueMultiband:false },
  club_loud: { targetLufs:-9.5, ceilingDbtp:-.8, glueMultiband:true, warmthPct:32, sideHighpassHz:110 },
  dynamic_film: { targetLufs:-18, ceilingDbtp:-1.5, glueMultiband:false },
};

export async function autoMaster(session, analyzeMix, options) {
  const { profile,
  targetLufs = -13, ceilingDbtp = -1, referencePath, toneMatchStrength = 0.5, sideHighpassHz, glueMultiband = false, warmthPct, ...range
  } = { ...profiles[options.profile], ...options };
  const project = session.getProject();
  const measure = master => analyzeMix({ ...range, project: { ...project, master }, includeStems: false });
  const initial = await measure(project.master);
  const before = initial.master;
  if (!Number.isFinite(before.integratedLufs)) throw new Error('Cannot master a silent mix');
  const master = structuredClone(project.master);
  if (warmthPct !== undefined) {
    const current = master.quality?.oversample ?? 'none';
    master.quality = { ...master.quality, oversample: warmthPct && current === 'none' ? '2x' : current,
      saturation: { enabled: warmthPct > 0, warmth: warmthPct } };
  }
  if (glueMultiband) {
    const rms = before.rmsDbfs ?? before.integratedLufs;
    const crest = clamp(before.crestFactorDb ?? 10, 3, 18);
    const band = (key, ratio, attack, release) => {
      const measured = before.bandRmsDbfs?.[key];
      const level = Number.isFinite(measured) ? measured : rms-6;
      return { threshold: clamp(Math.max(level, rms-14)+crest*0.4, -60, 0), ratio, attack, release, makeup: 0 };
    };
    master.multiband = { enabled: true, lowHz: 160, highHz: 3200, bands: [
      band('bass_60_150',2.2,24,160), band('mid_400_2k',1.8,15,100), band('brilliance_6k_12k',2.5,4,65),
    ] };
  }
  if (referencePath || sideHighpassHz) {
    const comparison = referencePath && await compareMixToReference(() => initial, project, { referencePath });
    master.eq = masterEq(master.eq, comparison?.delta.normalizedBandDeltaDb, toneMatchStrength, sideHighpassHz);
  }

  // The maximizer applies ceiling - threshold dB of drive before limiting.
  // Solve for total drive, using the measured slope once limiting becomes significant.
  const old = master.maximizer;
  let drive = Math.min(0, master.gainDb) + (old?.enabled ? (old.ceilingDbtp ?? -1) - (old.thresholdDb ?? -4) : 0)
    + targetLufs - before.integratedLufs;
  let previous, ceiling = ceilingDbtp;
  for (let iterations = 1; iterations <= 5; iterations++) {
    master.gainDb = clamp(drive - ceiling, -120, 0);
    master.maximizer = { enabled: true, thresholdDb: clamp(ceiling + master.gainDb - drive, -30, 0),
      ceilingDbtp: ceiling, releaseMs: 50 };
    const { master: after } = await measure(structuredClone(master));
    const { integratedLufs: lufs, truePeakDbtp: peak } = after;
    if (!Number.isFinite(lufs) || !Number.isFinite(peak)) throw new Error('Invalid mastering measurement');
    const error = targetLufs - lufs;
    if (Math.abs(error) <= 0.3 && peak <= ceilingDbtp + 0.05) {
      if (!isDeepStrictEqual(session.getProject(), project)) throw new Error('Project changed during mastering');
      session.setMasterChain(master);
      return { ...(profile && { profile }), before, after, master: session.getProject().master, iterations };
    }
    if (peak > ceilingDbtp + 0.05) ceiling = Math.max(-6, ceiling - (peak - ceilingDbtp) - 0.05);
    const slope = previous && drive !== previous.drive ? (lufs - previous.lufs) / (drive - previous.drive) : 1;
    previous = { drive, lufs };
    drive += error / clamp(slope, 0.25, 1.2);
  }
  throw new Error('Mastering target not reached in five iterations. Project unchanged.');
}
