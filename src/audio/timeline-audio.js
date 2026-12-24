import { shiftFormantBuffer } from './dsp/formant.js';
import { correctPitchBuffer, correctionSchedule } from './dsp/pitch-correct.js';
import { V1_TO_V2_TICK_SCALE } from '../core/constants.js';
import { warpAudioRegion } from './dsp/warp.js';
import { secondsBetweenTicks, tempoAtTick } from '../core/timeline.js';
import { cachedDecode } from './decoded-cache.js';

export function hasTimelineAudio(track){
  return track.kind === 'audio' && track.clips?.some(c => c.audioAssetId && c.notes === undefined);
}

export function audioAssetLoader(project, assetBase, sampleRate = 48000){
  let decoder;
  return async function load(id){
    const asset = project.assets?.[id];
    if (!['audio','audio-ir'].includes(asset?.kind)) throw new Error('Missing timeline audio: ' + id);
    const { uri } = asset;
    const logical = uri.startsWith('muse-asset://');
    const local = assetBase instanceof Map ? assetBase.get(uri) : null;
    const url = local ? uri : logical ? (assetBase instanceof Map ? '/__muse_sync/assets/' : assetBase) + uri.slice('muse-asset://'.length)
      : new URL(uri, new URL('../../', import.meta.url)).href;
    const decode = async () => {
      let bytes = local?.slice(0);
      if (!bytes){
        const response = await fetch(url, { redirect: 'error' });
        if (!response.ok) throw new Error('Cannot load timeline audio: ' + id);
        bytes = await response.arrayBuffer();
      }
      if (logical){
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        if (!uri.startsWith('muse-asset://' + hash + '.')) throw new Error('Timeline audio content changed: ' + id);
      }
      decoder ??= new OfflineAudioContext(2, 1, sampleRate);
      return decoder.decodeAudioData(bytes);
    };
    return logical ? cachedDecode(sampleRate === 48000 ? url : url + '@' + sampleRate, decode) : decode();
  };
}

export async function prepareTimelineAudio(project, tracks, assetBase){
  const mapped = new Map();
  const sources = new Map();
  const load = audioAssetLoader(project, assetBase);
  await Promise.all(project.tracks.map(async (track, i) => {
    if (!hasTimelineAudio(track)) return;
    const clips = track.clips.filter(c => c.audioAssetId && c.notes === undefined);
    mapped.set(tracks[i], await Promise.all(clips.map(async clip => {
      const id = clip.audioAssetId;
      if (!sources.has(id)) sources.set(id, load(id));
      return { ...clip, ...(clip.pitchCorrection?.enabled && { keySchedule: correctionSchedule(project, clip) }), buffer: await sources.get(id),
        start: clip.startTick / V1_TO_V2_TICK_SCALE,
        end: (clip.startTick + clip.durationTicks) / V1_TO_V2_TICK_SCALE };
    })));
  }));
  return mapped;
}

const reversed = new WeakMap();

function reverseRegion(context, buffer, offset, duration){
  const first = Math.round(offset * buffer.sampleRate);
  const end = Math.min(buffer.length, Math.round((offset + duration) * buffer.sampleRate));
  if (end <= first) return null;
  if (!reversed.has(buffer)) reversed.set(buffer, new Map());
  const regions = reversed.get(buffer);
  const key = first + ':' + end;
  if (!regions.has(key)){
    const result = context.createBuffer(buffer.numberOfChannels, end - first, buffer.sampleRate);
    for (let i = 0; i < buffer.numberOfChannels; i++){
      const samples = result.getChannelData(i);
      samples.set(buffer.getChannelData(i).subarray(first, end));
      samples.reverse();
    }
    regions.set(key, result);
  }
  return regions.get(key);
}

// Clip envelopes stay anchored to the original timeline, even when seeking into a fade.
export function startTimelineAudio(context, destination, project, clips, firstTick, when, endTick){
  const playing = [];
  for (const { buffer: raw, pitchCorrection, keySchedule, start, end, warp, stretchRatio, sourceBpm, loop, pitchCents = 0, formantCents = 0, preserveFormants, pan = 0, reverse, audioOffsetSec = 0, gainDb = 0, fadeShape, fadeInSec = 0, fadeOutSec = 0 } of clips){
    const first = Math.max(firstTick, start);
    if (first >= Math.min(end, endTick)) continue;
    const span = secondsBetweenTicks(project, start, end);
    const warped = warp || stretchRatio !== undefined || sourceBpm !== undefined;
    const pitch = 2 ** (pitchCents / 1200);
    const rate = warped || loop ? 1 : pitch;
    const corrected = pitchCorrection?.enabled && pitchCorrection.strengthPct > 0
      ? correctPitchBuffer(context, raw, { ...pitchCorrection, keySchedule, offsetSec: audioOffsetSec,
        durationSec: loop ? raw.duration-audioOffsetSec : span*(stretchRatio ?? (sourceBpm ?
          tempoAtTick(project, project.transport ? start*V1_TO_V2_TICK_SCALE : start)/sourceBpm : rate)) }) : raw;
    const shift = Math.max(-1200, Math.min(1200, formantCents - (preserveFormants ? pitchCents : 0)));
    const buffer = shift ? shiftFormantBuffer(context, corrected, { formantCents:shift }) : corrected;
    let period;
    if (warped || loop){
      const localBpm = tempoAtTick(project, project.transport ? start * V1_TO_V2_TICK_SCALE : start);
      const stretch = warped ? stretchRatio ?? (sourceBpm ? localBpm / sourceBpm : 1) : pitch;
      const ratio = Math.max(0.25, Math.min(4, stretch));
      period = warpAudioRegion(context, buffer, { offsetSec: audioOffsetSec, reverse, pitchCents, loop,
        stretchRatio: ratio, sourceDurationSec: Math.min(buffer.duration - audioOffsetSec, span * ratio) });
      if (!period) continue;
    }
    const length = loop ? span : Math.min(span, period?.duration ?? (buffer.duration - audioOffsetSec) / rate);
    const elapsed = secondsBetweenTicks(project, start, first);
    const last = Math.min(length, secondsBetweenTicks(project, start, Math.min(end, endTick)));
    if (last <= elapsed) continue;
    const time = when + secondsBetweenTicks(project, firstTick, first);
    const source = context.createBufferSource();
    source.buffer = period ?? (reverse ? reverseRegion(context, buffer, audioOffsetSec, length * rate) : buffer);
    if (loop) source.loop = true;
    if (!source.buffer) continue;
    source.playbackRate.value = rate;
    const gain = context.createGain();
    const panner = pan !== 0 && context.createStereoPanner?.();
    if (panner){
      panner.pan.value = pan;
      gain.connect(panner).connect(destination);
    } else gain.connect(destination);
    source.connect(gain);
    const scale = Math.max(1, (fadeInSec + fadeOutSec) / length);
    const rise = fadeInSec / scale, fall = fadeOutSec / scale;
    const curved = fadeShape === 'equal_power' || fadeShape === 's_curve';
    const shape = u => fadeShape === 'equal_power' ? Math.sin(Math.PI / 2 * u) : u * u * (3 - 2 * u);
    const level = curved ? t => 10 ** (gainDb / 20) * shape(Math.max(0, Math.min(1,
      rise ? t / rise : 1, fall ? (length - t) / fall : 1))) : t => 10 ** (gainDb / 20) * Math.min(1, rise ? t / rise : 1, fall ? (length - t) / fall : 1);
    gain.gain.setValueAtTime(level(elapsed), time);
    const points = new Set([rise, length - fall, last]);
    if (curved) for (let i = 1; i <= 32; i++){
      points.add(rise * i / 32);
      points.add(length - fall * i / 32);
    }
    for (const t of [...points].sort((a, b) => a - b)){
      if (t > elapsed && t <= last) gain.gain.linearRampToValueAtTime(level(t), time + (t - elapsed));
    }
    const offset = period ? Math.round(elapsed * period.sampleRate) % period.length / period.sampleRate
      : (reverse ? 0 : audioOffsetSec) + elapsed * rate;
    source.start(time, offset, (last - elapsed) * rate);
    source.onended = () => { source.disconnect(); gain.disconnect(); if (panner) panner.disconnect(); };
    playing.push(source);
  }
  return { stop(time){ for (const source of playing) source.stop(time); } };
}
