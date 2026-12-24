import { measureImpulseResponse, synthesizeImpulseResponse } from '../src/audio/dsp/ir-synth.js';
import { harmonizeAudioChannels } from '../src/audio/dsp/formant.js';
import { cleanAudioChannels } from '../src/audio/dsp/audio-clean.js';
import { separateAudioStems } from '../src/audio/dsp/stem-separate.js';
import { encodeWav } from '../src/audio/render-engine.js';
import { detectAudioTempo } from '../src/audio/analysis/tempo.js';
import { correctAudioChannels, measurePitchDeviation, correctionSchedule } from '../src/audio/dsp/pitch-correct.js';
import { generateChordProgression, inferHarmonyFromTracks } from '../src/core/harmony.js';
import { detectAudioHarmony } from '../src/audio/analysis/chroma.js';
import { transcribeDrumsToMidi } from '../src/audio/analysis/drums.js';
import { keyAtBar, scalePitchClasses } from '../src/core/harmony.js';
import { transcribeAudioToMidi, extractGrooveFromOnsets } from '../src/audio/analysis/pitch.js';
import { inspectAudio } from './audio-files.mjs';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadProject, saveProject, tempAssets } from './project-files.mjs';
import { fileURLToPath } from 'node:url';
import { decodeAudioFilePcm } from './reference-compare.mjs';
import { detectAudioSlices } from '../src/audio/analysis/transients.js';
import { clipRange, measureMap, secondsBetweenTicks, tempoAtTick } from '../src/core/timeline.js';
import { ProjectSession } from '../src/core/commands.js';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';

export class SessionStore {
  #dir;
  #assetPaths = new Map();
  #session = new ProjectSession();

  async comp({ segments, ...options }) {
    const session = this.#session, original = session.getProject(), paths = new Map();
    const resolved = [];
    for (const { path, ...segment } of segments) {
      if (path) {
        if (segment.assetId || segment.sourceTrackId) throw new Error('Specify one take source');
        const { file, asset, hash } = await inspectAudio(path);
        segment.assetId = 'audio-' + hash.slice(0, 12);
        segment.asset = asset;
        if (asset.uri.startsWith('muse-asset://')) paths.set(asset.uri, file);
      }
      resolved.push(segment);
    }
    if (session !== this.#session || !isDeepStrictEqual(original, session.getProject())) throw new Error('Project changed during comp');
    const result = session.compTrack({ ...options, segments: resolved });
    for (const [uri, file] of paths) this.#assetPaths.set(uri, file);
    return result;
  }

  async #source(doc, path, assetId) {
    if (Boolean(path) === Boolean(assetId)) throw new Error('Specify either path or assetId');
    const uri = doc.assets?.[assetId]?.uri;
    if (!path && /^assets\/(?!.*\.\.)[\w./ -]+$/.test(uri)) path = fileURLToPath(new URL('../' + uri, import.meta.url));
    path ??= this.#assetPaths.get(uri);
    if (!path) throw new Error('Unknown audio asset');
    const { asset, file, hash } = await inspectAudio(path);
    if (assetId && asset.uri !== uri) throw new Error('Audio asset changed');
    return { asset, file, hash, ...await decodeAudioFilePcm(file) };
  }

  async #commitGeneratedAudio(session, doc, generated, buildEdits) {
    this.#dir ??= await tempAssets();
    const files = [];
    try {
      for (const { channels, sampleRate, kind = 'audio' } of generated) {
        const file = join(this.#dir, randomUUID() + '.wav');
        const entry = { file };
        files.push(entry);
        const wav = encodeWav({ length: channels[0].length, sampleRate, numberOfChannels: channels.length,
          getChannelData: c => channels[c] }, 'pcm24');
        await writeFile(file, new Uint8Array(await wav.arrayBuffer()));
        const { hash, asset } = await inspectAudio(file);
        Object.assign(entry, { asset: { ...asset, kind }, assetId: kind + '-' + hash });
      }
      if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during audio processing');
      const results = session.applyBatch(buildEdits(files));
      for (const { asset, file } of files) this.#assetPaths.set(asset.uri, file);
      return results;
    } catch (error) {
      await Promise.all(files.map(({ file }) => rm(file, { force: true })));
      throw error;
    }
  }

  async configureImpulse({ busId = 'ir-aux', name, gainDb = -10, path, lowCutHz, highCutHz, mixPct, dryRun, ...options }) {
    const session = this.#session, doc = session.getProject();
    const bus = doc.buses?.find(b=>b.id===busId);
    if (bus && bus.kind !== 'aux') throw new Error('Custom impulse configuration requires an Aux bus');
    const source = path ? await this.#source(doc,path,undefined) :
      { sampleRate:48000, channels:synthesizeImpulseResponse(options) };
    const { channels,sampleRate } = source;
    const metrics = { sampleRate,channels:channels.length,...measureImpulseResponse(channels,sampleRate) };
    if (dryRun) return metrics;
    let registered;
    await this.#commitGeneratedAudio(session,doc,[{ channels,sampleRate,kind:'audio-ir' }],([{ asset,assetId }])=>{
      registered = assetId;
      const inserts = (bus?.inserts ?? []).filter(f=>f.id!=='convolver');
      inserts.push({ id:'convolver',type:'convolution-reverb',enabled:true,assetId,params:{
        preDelayMs:path ? options.preDelayMs ?? 0 : 0,lowCutHz:lowCutHz ?? 60, highCutHz:highCutHz ?? 16000, mixPct:mixPct ?? 100,
      } });
      return [{ command:'registerImpulse',params:{ asset,assetId } },
        { command:'configureBus',params:{ busId,kind:'aux',name,gainDb,inserts } }];
    });
    return { ...metrics,busId,assetId:registered };
  }

  async harmonize({ path, assetId, sourceTrackId, startBar = 1, endBar, dryRun, outputBusId,
    namePrefix = 'Harmony', ...options }) {
    const session = this.#session, doc = session.getProject(), map = measureMap(doc);
    if ([path,assetId,sourceTrackId].filter(x=>x!==undefined).length !== 1) throw new Error('Specify one harmony source');
    const { start, end } = clipRange(map,startBar,endBar ?? doc.transport.totalBars);
    const sourceTrack = sourceTrackId && doc.tracks.find(t=>t.id===sourceTrackId && t.kind==='audio');
    const clip = sourceTrack?.clips.find(c => c.audioAssetId && c.startTick < end && c.startTick+c.durationTicks>start);
    if (sourceTrackId && !clip) throw new Error('No audio clip in the harmony range');
    let { channels, sampleRate } = await this.#source(doc,path,clip?.audioAssetId ?? assetId);
    const startTick = Math.max(start,clip?.startTick ?? start);
    const first = Math.round(sampleRate*((clip?.audioOffsetSec ?? 0)+secondsBetweenTicks(doc,clip?.startTick ?? start,startTick)));
    const length = Math.round(sampleRate*secondsBetweenTicks(doc,startTick,Math.min(end,clip ? clip.startTick+clip.durationTicks : end)));
    channels = channels.map(x=>x.subarray(first,first+length));
    const report = harmonizeAudioChannels(doc,channels,sampleRate,{ ...options,startTick,dryRun });
    const { voices, ...meta } = report;
    if (dryRun) return { ...meta, voiceCount:voices.length, voices };
    const placement = map.findLastIndex(m=>m.tick<=startTick);
    const trackIds = voices.map(()=> 'harmony-'+randomUUID().slice(0,12));
    const results = await this.#commitGeneratedAudio(session,doc,voices.map(v=>({...v,sampleRate})),files =>
      files.flatMap(({ asset,assetId },i)=>{
        const trackId = trackIds[i], { pan, gainDb, label } = voices[i];
        return [
          { command:'configureTrack', params:{ action:'add',trackId,kind:'audio',role:'vocal',outputBusId,name:namePrefix+' '+label } },
          { command:'setChannelStrip', params:{ trackId,pan,gainDb } },
          { command:'writeAudioClip', params:{ trackId,asset,assetId,startBar:placement+1,
            startTick } },
        ];
      }));
    return { ...meta, voiceCount:voices.length, tracks:voices.map(({ meanTargetMidi,pan,gainDb },i)=>
      ({ ...results[3*i+2], trackId:trackIds[i], meanTargetMidi,pan,gainDb })) };
  }

  async clean({ path, assetId, trackId, clipId, startBar = 1, endBar, dryRun, mode, ...options }) {
    const session = this.#session, doc = session.getProject();
    const { start, end } = clipRange(measureMap(doc), startBar, endBar ?? doc.transport.totalBars);
    const standalone = path !== undefined || assetId !== undefined;
    if (standalone && !trackId && !dryRun) throw new Error('Standalone audio requires trackId or dryRun');
    const track = doc.tracks.find(t => t.id === trackId);
    if (track && track.kind !== 'audio') throw new Error('Expected an audio track');
    const clips = standalone ? [null] : track?.clips.filter(c => c.audioAssetId &&
      (clipId ? c.id === clipId : c.startTick < end && c.startTick+c.durationTicks > start));
    if (!clips?.length) throw new Error('No matching audio clips');
    const generated = [], reports = [];
    for (const clip of clips) {
      const source = await this.#source(doc, path, clip?.audioAssetId ?? assetId);
      const result = cleanAudioChannels(source.channels, source.sampleRate, options);
      generated.push(result);
      reports.push({ ...(clip && { clipId: clip.id }), sampleRate: source.sampleRate,
        durationSecBefore: source.frames/source.sampleRate, durationSecAfter: result.durationSec, ...result.metrics });
    }
    if (!dryRun) {
      const results = await this.#commitGeneratedAudio(session, doc, generated, files => {
        if (standalone) return [
          ...(!track ? [{ command: 'configureTrack', params: { action:'add', trackId, kind:'audio' } }] : []),
          { command:'writeAudioClip', params:{ trackId, startBar, mode, ...files[0] } },
        ];
        return files.map(({ asset, assetId }, i) => ({ command:'replaceAudioSource',
          params:{ trackId, clipId:clips[i].id, asset, assetId, trimmedLeadSec:reports[i].trimmedLeadSec } }));
      });
      reports.forEach((report,i) => Object.assign(report, results.at(standalone ? -1 : i)));
    }
    return standalone ? reports[0] : { trackId, clips: reports };
  }

  async separate({ path, assetId, mode = '3stem', bassCutoffHz, startBar = 1, outputBusId,
    muteSourceTrackId, namePrefix = 'Remix', dryRun }) {
    const session = this.#session, doc = session.getProject();
    const { channels, sampleRate, frames } = await this.#source(doc, path, assetId);
    const { stems } = separateAudioStems(channels, sampleRate, { mode, bassCutoffHz });
    const report = { sampleRate, durationSec: frames/sampleRate, mode, stems: stems.map(({ channels, ...meta }) => meta) };
    if (dryRun) return report;
    const edits = [], paths = [], files = [];
    this.#dir ??= await tempAssets();
    try {
      for (const [i, stem] of stems.entries()) {
        const file = join(this.#dir, randomUUID() + '.wav');
        files.push(file);
        const wav = encodeWav({ length: frames, sampleRate, numberOfChannels: channels.length,
          getChannelData: c => stem.channels[c] }, 'pcm24');
        await writeFile(file, new Uint8Array(await wav.arrayBuffer()));
        const { asset, hash } = await inspectAudio(file);
        paths.push([asset.uri,file]);
        const trackId = 'stem-' + stem.key + '-' + randomUUID().slice(0,8);
        edits.push({ command: 'configureTrack', params: { action: 'add', trackId, kind: 'audio',
          name: namePrefix + ' ' + stem.label, role: stem.role, outputBusId } });
        edits.push({ command: 'writeAudioClip', params: { trackId, asset, assetId: 'audio-' + hash.slice(0,12), startBar } });
        report.stems[i].trackId = trackId;
      }
      if (muteSourceTrackId) edits.push({ command: 'setChannelStrip', params: { trackId: muteSourceTrackId, mute: true } });
      if (session !== this.#session || !isDeepStrictEqual(doc,session.getProject())) throw new Error('Project changed during separation');
      const results = session.applyBatch(edits);
      report.stems.forEach((stem,i) => {
        const { assetId, clipId } = results[2*i+1];
        Object.assign(stem,{ assetId, clipId });
      });
      for (const [uri,file] of paths) this.#assetPaths.set(uri,file);
      return report;
    } catch (error) {
      await Promise.all(files.map(file => rm(file,{ force:true })));
      throw error;
    }
  }

  async detectTempo({ path, assetId, applyToTransport, applyMeter, alignClip, dryRun, ...options }) {
    const session = this.#session, doc = session.getProject();
    const { channels, sampleRate, frames, asset, file, hash } = await this.#source(doc, path, assetId);
    const timing = detectAudioTempo(channels, sampleRate, options);
    const report = { sampleRate, durationSec: frames/sampleRate, ...timing, beatCount: timing.beatsSec.length };
    if (dryRun || (!applyToTransport && !alignClip)) return report;
    const edits = [];
    if (applyToTransport) edits.push({ command: 'setArrangementStructure',
      params: { initialBpm: timing.bpm, ...(applyMeter && { initialTimeSignature: timing.meter }) } });
    if (alignClip) {
      const { trackId, alignToDownbeat, ...placement } = alignClip;
      if (!doc.tracks.some(t => t.id === trackId)) edits.push({ command: 'configureTrack',
        params: { action: 'add', trackId, name: trackId, kind: 'audio' } });
      edits.push({ command: 'writeAudioClip', params: { trackId, startBar: 1, ...placement,
        asset, assetId: assetId ?? 'audio-' + hash.slice(0,12), warp: true, sourceBpm: timing.bpm,
        audioOffsetSec: alignToDownbeat === false ? timing.firstBeatSec : timing.firstDownbeatSec } });
    }
    if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during detection');
    const results = session.applyBatch(edits);
    if (alignClip) {
      report.clip = results.at(-1);
      if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
    }
    return report;
  }

  async correctPitch({ trackId, clipId, startBar = 1, endBar, path, assetId, dryRun,
    enabled = true, strengthPct = 85, retuneSpeedMs = 25, preserveVibratoPct = 35, followProjectKey = true, ...key }) {
    const session = this.#session, doc = session.getProject();
    const { start, end } = clipRange(measureMap(doc), startBar, endBar ?? doc.transport.totalBars);
    const pitchCorrection = { enabled, strengthPct, retuneSpeedMs, preserveVibratoPct, followProjectKey, ...key };
    const track = doc.tracks.find(t => t.id === trackId && t.kind === 'audio');
    if (!trackId && !dryRun) throw new Error('Standalone audio requires dryRun');
    const clips = trackId ? track?.clips.filter(c => c.audioAssetId && (clipId ? clipId === c.id :
      c.startTick < end && c.startTick+c.durationTicks > start)) : [{ startTick: start, durationTicks: end-start, audioAssetId: assetId }];
    if (!clips?.length) throw new Error('No matching audio clips');
    const report = { trackId, clipCount: clips.length, voicedFrameCount: 0, noteCount: 0, pitchCorrection };
    const sources = new Map();
    for (const clip of clips) {
      const id = clip.audioAssetId;
      if (!sources.has(id)) sources.set(id, await this.#source(doc, trackId ? undefined : path, id));
      const { channels, sampleRate } = sources.get(id);
      const speed = clip.stretchRatio ?? (clip.sourceBpm ? tempoAtTick(doc,clip.startTick)/clip.sourceBpm :
        clip.warp ? 1 : 2**((clip.pitchCents ?? 0)/1200));
      const opts = { ...pitchCorrection, keySchedule: correctionSchedule(doc,clip,pitchCorrection),
        offsetSec: clip.audioOffsetSec ?? 0, durationSec: track && !clip.loop ?
          secondsBetweenTicks(doc,clip.startTick,clip.startTick+clip.durationTicks)*speed : undefined };
      const corrected = correctAudioChannels(channels,sampleRate,opts);
      for (const [suffix, audio] of [['Before',channels],['After',corrected]]) {
        const m = measurePitchDeviation(audio,sampleRate,opts);
        if (suffix === 'Before') {
          report.voicedFrameCount += m.voicedFrameCount;
          report.noteCount += m.noteCount;
        }
        const total = 'frames'+suffix, error = 'meanAbsCents'+suffix, outside = 'outOfScaleNotes'+suffix;
        report[total] = (report[total] ?? 0)+m.voicedFrameCount;
        report[error] = (report[error] ?? 0)+m.meanAbsCents*m.voicedFrameCount;
        report[outside] = (report[outside] ?? 0)+m.outOfScaleNotes;
      }
    }
    for (const suffix of ['Before','After']) {
      report['meanAbsCents'+suffix] /= report['frames'+suffix] || 1;
      delete report['frames'+suffix];
    }
    if (!dryRun) {
      if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during correction');
      session.setAudioPitchCorrection({ trackId, clipIds: clips.map(c => c.id), pitchCorrection });
    }
    return report;
  }

  async planHarmony(options) {
    const session = this.#session, doc = session.getProject();
    const { mode, startBar = 1, endBar = doc.transport.totalBars, path, assetId, sourceBpm,
      applyKey, replaceMode, dryRun, harmonicRhythmBeats } = options;
    const { start, end } = clipRange(measureMap(doc), startBar, endBar);
    let plan;
    if (mode === 'generate') plan = generateChordProgression(doc, options);
    else if (mode === 'infer_midi') plan = inferHarmonyFromTracks(doc, options);
    else {
      const { channels, sampleRate } = await this.#source(doc, path, assetId);
      const bpm = sourceBpm ?? (options.autoDetectBpm ? detectAudioTempo(channels, sampleRate).bpm : tempoAtTick(doc, start));
      plan = detectAudioHarmony(channels, sampleRate, { bpm, harmonicRhythmBeats });
      const at = s => Math.min(end, start + Math.round(s * bpm * 16));
      plan.chords = plan.chords.map(({ startSec, endSec, ...c }) =>
        ({ ...c, tick: at(startSec), duration: at(endSec)-at(startSec) })).filter(c => c.duration > 0);
    }
    const report = { mode, startBar, endBar, ...plan };
    if (dryRun) return report;
    if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during inference');
    const chords = plan.chords.map(({ confidence, ...c }) => c);
    if (replaceMode !== 'replace_all') for (const c of doc.harmony.chords ?? []) {
      const until = c.tick + c.duration;
      if (c.tick < start) chords.push({ ...c, duration: Math.min(until,start)-c.tick });
      if (until > end) chords.push({ ...c, tick: Math.max(end,c.tick), duration: until-Math.max(end,c.tick) });
    }
    const edit = { chords: chords.sort((a,b) => a.tick-b.tick) };
    if (applyKey && plan.detectedKey) {
      const { root, scale } = plan.detectedKey;
      const mods = (doc.harmony.modulations ?? []).filter(m => m.bar < startBar || m.bar > endBar);
      if (startBar === 1) edit.initialKey = { root, scale };
      else mods.push({ bar: startBar, root, scale });
      edit.modulations = mods.concat(plan.modulations ?? []).sort((a,b) => a.bar-b.bar);
    }
    session.setArrangementStructure(edit);
    return report;
  }

  async transcribe({ path, assetId, mode = 'melodic', targetTrackId, patchId = mode === 'drums' ? 'sfz-acoustic-kit' : 'basic-sine', name,
    startBar = 1, sourceBpm, snapToKey, extractGroove, grooveSteps, applyGrooveTrackIds,
    insertMode = 'replace_range', dryRun, ...options }) {
    const session = this.#session, doc = session.getProject();
    const measures = measureMap(doc);
    const { start, end } = clipRange(measures, startBar, doc.transport.totalBars);
    const { channels, sampleRate, frames } = await this.#source(doc, path, assetId);
    const bpm = sourceBpm ?? (options.autoDetectBpm ? detectAudioTempo(channels, sampleRate).bpm : tempoAtTick(doc, start));
    const notes = [], edits = [], onsets = [];
    let groove, trackId = targetTrackId;
    const drums = mode === 'drums' && transcribeDrumsToMidi(channels, sampleRate, options);
    if (mode !== 'groove_only') {
      const key = keyAtBar(doc, startBar);
      const allowedPitchClasses = snapToKey ? scalePitchClasses(key.root, key.scale) : null;
      const tickAt = sec => start + Math.round(sec * bpm * doc.transport.ppqn / 60);
      const events = drums ? drums.hits : transcribeAudioToMidi(channels, sampleRate, { ...options, allowedPitchClasses });
      for (const { startSec, endSec, durationSec, confidence, piece, ...event } of events) {
        const tick = tickAt(startSec), duration = Math.min(end, drums ? tick+240 : tickAt(endSec)) - tick;
        if (duration > 0) { notes.push({ ...event, tick, duration }); onsets.push(startSec); }
      }
      if (!notes.length) throw new Error('No voiced notes in arrangement');
      if (trackId && doc.tracks.find(t => t.id === trackId)?.kind === 'audio') throw new Error('Expected MIDI target');
      if (!trackId) {
        trackId = 'midi-' + randomUUID();
        edits.push({ command: 'configureTrack', params: { action: 'add', trackId, name, instrument: { patchId }, ...(drums && { role: 'rhythm_drums' }) } });
      }
      const last = notes.at(-1);
      const endBar = measures.findIndex(m => m.tick >= last.tick + last.duration);
      edits.push({ command: 'writeClipNotes', params: { trackId, startBar, endBar, notes, mode: insertMode } });
    }
    if (extractGroove || mode === 'groove_only') {
      const times = notes.length >= 2 ? onsets
        : detectAudioSlices(channels, sampleRate, { maxSlices: 64 }).map(s => s.startSec);
      groove = extractGrooveFromOnsets(times, { bpm, stepCount: grooveSteps });
      const ids = applyGrooveTrackIds?.length ? applyGrooveTrackIds : mode === 'groove_only' && targetTrackId ? [targetTrackId] : [];
      for (const id of ids) edits.push({ command: 'configureTrack', params: { action: 'update', trackId: id, groove } });
      if (!ids.length && mode === 'groove_only') edits.push({ command: 'setArrangementStructure', params: { groove } });
    }
    const report = { sampleRate, durationSec: frames / sampleRate, notes, noteCount: notes.length, ...(drums && { pieceCounts: drums.pieceCounts }), ...(groove && { groove }) };
    if (dryRun) return report;
    if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during transcription');
    session.applyBatch(edits);
    return { ...report, ...(trackId && { trackId }) };
  }

  async slice({ path, assetId, trackId, target = 'sampler', sourceBpm, startBar = 1, rootStartPitch = 36,
    oneShot = true, writeMidiPattern = true, insertMode = 'replace_range', dryRun = false, ...options }) {
    const session = this.#session, doc = session.getProject();
    const { asset, file, hash, channels, sampleRate, frames } = await this.#source(doc, path, assetId);
    assetId ??= 'audio-' + hash.slice(0, 12);
    const measures = measureMap(doc);
    const { start, end } = clipRange(measures, startBar, doc.transport.totalBars);
    const bpm = sourceBpm ?? (options.autoDetectBpm ? detectAudioTempo(channels, sampleRate).bpm : tempoAtTick(doc, start));
    const slices = detectAudioSlices(channels, sampleRate, { ...options, bpm });
    if (!slices.length) throw new Error('No audio slices detected');
    const report = { sampleRate, durationSec: frames / sampleRate, sliceCount: slices.length, slices };
    if (dryRun) return report;
    const edits = [];
    const sampler = target === 'sampler';
    if (!trackId) {
      trackId = 'slice-' + randomUUID();
      edits.push({ command: 'configureTrack', params: { trackId, action: 'add', name: 'Slices', kind: sampler ? 'instrument' : 'audio' } });
    }
    const tickAt = sec => start + Math.round(sec * bpm * doc.transport.ppqn / 60);
    const notes = [], zones = [];
    let lastBar = startBar;
    for (const s of slices) {
      const pitch = rootStartPitch + s.index;
      if (sampler && pitch > 127) break;
      zones.push({ assetId, rootPitch: pitch, lowPitch: pitch, highPitch: pitch, offsetSec: s.startSec, endSec: s.endSec, oneShot });
      const tick = tickAt(s.startSec), until = Math.min(end, tickAt(s.endSec));
      if (tick >= until) continue;
      const duration = until - tick;
      if (sampler) {
        notes.push({ tick, duration, velocity: 110, pitch });
        lastBar = measures.findIndex(m => m.tick >= until);
      } else {
        const bar = measures.findIndex(m => m.tick > tick);
        const m = measures[bar - 1];
        edits.push({ command: 'writeAudioClip', params: { trackId, asset, assetId, mode: insertMode,
          startBar: bar, beat: 1 + (tick - m.tick) / m.beatTicks, durationTicks: duration,
          audioOffsetSec: s.startSec, fadeInSec: 0.002, fadeOutSec: 0.004 } });
      }
    }
    if (sampler) {
      edits.push({ command: 'configureSampler', params: { trackId, zones, assets: { [assetId]: asset } } });
      if (writeMidiPattern && notes.length) edits.push({ command: 'writeClipNotes',
        params: { trackId, startBar, endBar: lastBar, mode: insertMode, notes } });
    } else if (!edits.some(e => e.command === 'writeAudioClip')) throw new Error('No slices within arrangement');
    if (this.#session !== session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during slice');
    session.applyBatch(edits);
    if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
    return { ...report, trackId, assetId };
  }

  async writeAudioClip({ path, autoDetectBpm, ...params }) {
    if (autoDetectBpm && params.sourceBpm === undefined) {
      const session = this.#session, doc = session.getProject();
      const { channels, sampleRate, asset, hash, file } = await this.#source(doc, path, path ? undefined : params.assetId);
      if (session !== this.#session || !isDeepStrictEqual(doc, session.getProject())) throw new Error('Project changed during detection');
      const result = session.writeAudioClip({ ...params, asset, assetId: params.assetId ?? 'audio-' + hash.slice(0,12),
        sourceBpm: detectAudioTempo(channels, sampleRate).bpm });
      if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
      return result;
    }
    if (!path) return this.#session.writeAudioClip(params);
    const { file, hash, asset } = await inspectAudio(path);
    const assetId = params.assetId ?? 'audio-' + hash.slice(0, 12);
    const result = this.#session.writeAudioClip({ ...params, assetId, asset });
    if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
    return result;
  }

  async configureSampler({ trackId, zones }) {
    const assets = new Map(), paths = new Map(), regions = [];
    for (const { path, ...params } of zones) {
      const { file, hash, asset } = await inspectAudio(path);
      const assetId = params.assetId ?? 'audio-' + hash.slice(0, 12);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(assetId) ||
          (assets.has(assetId) && assets.get(assetId).uri !== asset.uri)) throw new Error('Invalid or duplicate asset ID');
      assets.set(assetId, asset);
      if (asset.uri.startsWith('muse-asset://')) paths.set(asset.uri, file);
      regions.push({ ...params, assetId });
    }
    const result = this.#session.configureSampler({ trackId, zones: regions, assets: Object.fromEntries(assets) });
    for (const [uri, file] of paths) this.#assetPaths.set(uri, file);
    return result;
  }

  audioPaths(project) {
    const paths = new Map();
    for (const track of project.tracks) {
      const ids = track.clips.map(c => c.audioAssetId);
      for (const zone of track.instrument.zones ?? []) ids.push(zone.assetId);
      for (const audioAssetId of ids) {
        const uri = project.assets?.[audioAssetId]?.uri;
        if (!uri?.startsWith('muse-asset://')) continue;
        if (!this.#assetPaths.has(uri)) throw new Error('Missing session audio asset ' + audioAssetId);
        paths.set(uri, this.#assetPaths.get(uri));
      }
    }
    for (const strip of [...project.tracks.map(t=>t.channel),...(project.buses ?? []),project.master]) {
      for (const effect of strip?.inserts ?? []) {
        const uri = project.assets?.[effect.assetId]?.uri;
        if (!uri?.startsWith('muse-asset://')) continue;
        if (!this.#assetPaths.has(uri)) throw new Error('Missing session impulse response '+effect.assetId);
        paths.set(uri,this.#assetPaths.get(uri));
      }
    }
    return paths;
  }
  #snapshots = new Map();

  get session() {
    return this.#session;
  }

  getSnapshot(id) {
    const snapshot = this.#snapshots.get(id);
    if (!snapshot) throw new Error(`Unknown snapshot: ${id}`);
    return structuredClone(snapshot);
  }

  async bounce(backend, { sourceId, startBar = 1, endBar, targetTrackId, targetStartBar = startBar,
    mode = 'post_fader', insertMode = 'replace_range', muteSource = false, name }) {
    const session = this.#session;
    const original = session.getProject(), project = structuredClone(original);
    endBar ??= project.transport.totalBars;
    const measures = measureMap(project);
    const { start, end } = clipRange(measures, startBar, endBar);
    const durationTicks = end - start;
    const placement = clipRange(measures, targetStartBar, project.transport.totalBars);
    if (durationTicks > placement.end - placement.start) throw new Error('Bounce exceeds arrangement');
    const track = project.tracks.find(t => t.id === sourceId);
    const source = track ?? project.buses?.find(b => b.kind === 'group' && b.id === sourceId);
    if (!source || (!track && mode === 'dry')) throw new Error('Expected a track or a non-dry group');
    if (targetTrackId && project.tracks.find(t => t.id === targetTrackId)?.kind !== 'audio'){
      throw new Error('Expected an audio destination');
    }
    project.master = { gainDb: 0 };
    const strip = track?.channel ?? source;
    strip.mute = false;
    if (mode !== 'post_fader'){
      strip.gainDb = strip.pan = 0;
      if (source.automation){
        delete source.automation.vol;
        delete source.automation.pan;
      }
    }
    if (mode === 'dry'){
      for (const key of ['eq', 'inserts', 'sidechain']) delete strip[key];
      for (const key of Object.keys(source.automation ?? {})){
        if (/^(fx|eq):/.test(key)) delete source.automation[key];
      }
    }
    const trackId = targetTrackId ?? 'audio-' + randomUUID();
    this.#dir ??= await tempAssets();
    const outputPath = join(this.#dir, randomUUID() + '.wav');
    try {
      await backend.renderExport({ project, outputPath, format: 'wav24_48k', startBar, endBar,
        bounce: { sourceId, start, end }, assetPaths: this.audioPaths(project) });
      const { asset, hash, file } = await inspectAudio(outputPath);
      if (asset.sampleRate !== 48000) throw new Error('Expected 48 kHz bounce');
      const assetId = 'audio-' + hash.slice(0, 12);
      const edits = [];
      if (!targetTrackId) edits.push({ command: 'configureTrack',
        params: { trackId, kind: 'audio', action: 'add', name: name ?? source.name + ' Bounce' } });
      const index = edits.length;
      edits.push({ command: 'writeAudioClip', params: { trackId, asset, assetId, startBar: targetStartBar,
        durationTicks, mode: insertMode } });
      if (muteSource) edits.push(track ? { command: 'setChannelStrip', params: { trackId: sourceId, mute: true } }
        : { command: 'configureBus', params: { busId: sourceId, mute: true } });
      if (session !== this.#session || !isDeepStrictEqual(session.getProject(), original)) throw new Error('Project changed during bounce');
      const result = session.applyBatch(edits)[index];
      this.#assetPaths.set(asset.uri, file);
      return { trackId, ...result, sampleRate: asset.sampleRate };
    } catch (error){
      await rm(outputPath, { force: true });
      throw error;
    }
  }

  async manage({ action, path, title, snapshotId, bundleAssets }) {
    switch (action) {
      case 'create':
        await this.#replace({ project: createEmptyProjectV2({ title }) });
        break;
      case 'load':
        await this.#replace(await loadProject(path, this.#assetPaths));
        break;
      case 'save':
        return saveProject(this.#session.getProject(), this.#assetPaths, path, bundleAssets);
      case 'snapshot': {
        const id = randomUUID();
        this.#snapshots.set(id, this.#session.getProject());
        return { snapshotId: id };
      }
      case 'restore':
        this.#session = new ProjectSession(this.getSnapshot(snapshotId));
        break;
      default:
        throw new Error(`Unknown project action: ${action}`);
    }
    return this.#session.getOverview({ includeBarSummary: false });
  }

  async dispose() {
    if (this.#dir) await rm(this.#dir, { recursive: true, force: true });
    this.#dir = undefined;
  }

  async #replace({ project, paths = new Map(), dir }) {
    const next = new ProjectSession(project);
    await this.dispose();
    this.#dir = dir;
    this.#assetPaths = paths;
    this.#session = next;
    this.#snapshots.clear();
  }
}
