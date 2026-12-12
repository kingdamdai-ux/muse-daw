import { V2_PPQN } from '../../src/core/constants.js';
import { validateProjectV2 } from '../../src/core/schema-v2.js';

const sampleRate = 48000;
const bpm = 120;
const framesPerTick = sampleRate * 60 / (bpm * V2_PPQN);
export const referencePatch = 'basic-sine';
export const surgeIds = ['synth-bass', 'synth-chords', 'synth-lead', 'synth-pad'];

function requireSupport(condition, feature) {
  if (!condition) throw new Error('CLAP render requires ' + feature);
}

function hasAutomation(lanes) {
  return Object.values(lanes ?? {}).some(lane => lane.points.length);
}

function checkMix({ buses, master }, { channel, outputBusId, automation }) {
  requireSupport(!buses?.length && !channel.sends?.length && (outputBusId ?? 'master') === 'master',
    'direct output to master without sends or buses');
  requireSupport(!hasAutomation(automation) && !hasAutomation(master.automation), 'no automation');
  requireSupport(!channel.eq?.enabled && !channel.sidechain?.enabled &&
    !channel.inserts?.some(insert => insert.enabled), 'no track DSP');
  const quality = master.quality;
  requireSupport(!quality?.saturation?.enabled && !quality?.imager?.enabled &&
    (quality?.oversample ?? 'none') === 'none' && !master.maximizer?.enabled &&
    (!Object.keys(master.multiband ?? {}).length || master.multiband.enabled === false), 'no master DSP');
}

function noteEvents(clips, totalTicks) {
  let noteId = 0;
  const events = [];
  for (const clip of clips) {
    requireSupport(clip.audioAssetId === undefined && !clip.audioOffsetSec && !hasAutomation(clip.controllers),
      'note clips without audio or controllers');
    for (const note of clip.notes ?? []) {
      requireSupport((note.probability ?? 100) === 100 && !note.detuneCents && note.articulation === undefined,
        'notes without probability, detune or articulation');
      const start = clip.startTick + note.tick;
      const end = start + note.duration;
      requireSupport(end <= totalTicks, 'notes ending within the song');
      const key = note.pitch;
      events.push({ frame: start * framesPerTick, type: 'on', noteId, key, velocity: note.velocity / 127 },
        { frame: end * framesPerTick, type: 'off', noteId, key, velocity: 0 });
      noteId++;
    }
  }
  // Absolute frames keep boundary events (including the final off) unambiguous
  // even when the host processes a short last block. Stable sort preserves ties.
  return events.sort((a, b) => a.frame - b.frame || Number(a.type === 'on') - Number(b.type === 'on'));
}

// Route A solos affect the mix only. A muted solo still engages solo mode.
export function selectClapTracks(tracks) {
  const solo = tracks.some(track => track.channel.solo);
  return tracks.map(({ channel }) => ({
    inMix: !channel.mute && (!solo || channel.solo),
    inStems: !channel.mute,
  }));
}

function prepareTrack(project, track, totalTicks, inMix) {
  const { patchId, params, assetId, articulation } = track.instrument;
  const reference = patchId === referencePatch;
  requireSupport((reference || surgeIds.includes(patchId)) && assetId === undefined && articulation === undefined &&
    Object.entries(params ?? {}).every(([name, value]) => reference &&
      ((name === 'waveform' && value === 'sine') || (name === 'octave' && value === 0))),
    'basic-sine or a registered Surge patch with default settings');
  checkMix(project, track);
  return {
    trackGainDb: track.channel.gainDb, pan: track.channel.pan, inMix,
    events: noteEvents(track.clips, totalTicks),
  };
}

export function prepareClapRender({ project, format, startBar = 1, endBar, stems = false }) {
  const { transport, tracks, master } = validateProjectV2(project);
  const { initialBpm, initialTimeSignature, totalBars, swing, tempoMap, timeSignatures } = transport;
  requireSupport(format === 'wav24_48k', 'wav24_48k');
  requireSupport(startBar === 1 && (endBar === undefined || endBar === totalBars), 'the full song');
  requireSupport(totalBars <= 8 && initialTimeSignature.join('/') === '4/4' &&
    !timeSignatures?.some(change => change.numerator !== 4 || change.denominator !== 4), '1–8 bars of 4/4');
  requireSupport(initialBpm === bpm && !swing && !tempoMap?.some(change => change.bpm !== bpm),
    'fixed 120 BPM without swing');
  requireSupport(tracks.length >= 1 && tracks.length <= 8 && tracks.every(t => t.kind === 'instrument'),
    '1–8 instrument tracks');
  requireSupport(new Set(tracks.map(t => t.id)).size === tracks.length, 'unique track IDs');
  const totalTicks = totalBars * 4 * V2_PPQN;
  const selection = selectClapTracks(tracks);
  const channels = tracks.map((track, i) => prepareTrack(project, track, totalTicks, selection[i].inMix));
  const common = { sampleRate, blockSize: 512, frames: totalTicks * framesPerTick, masterGainDb: master.gainDb };
  const [first] = channels;
  const surge = tracks.filter(t => t.instrument.patchId !== referencePatch).length;
  requireSupport(!surge || surge === tracks.length, 'one CLAP binary per project');
  if (surge) return { version: 3, ...common, tracks: channels };
  if (!stems && channels.length === 1 && first.inMix && first.pan === 0) {
    return { version: 1, ...common, trackGainDb: first.trackGainDb, events: first.events };
  }
  return { version: 2, ...common, tracks: channels };
}
