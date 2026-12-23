// Objective export preflight inspection & mix metrics (DOM-independent).

import { LoudnessMeter } from './loudness.js';

export const EXPORT_DIAGNOSIS = {
  peak: 10 ** (-1 / 20),
  silence: 10 ** (-60 / 20),
  quiet: 10 ** (-40 / 20),
  dc: 10 ** (-40 / 20),
  minimumGapSeconds: 0.5,
};

export async function inspectExportAudio(buffer, arrangementSeconds, track = null, { yieldToUi = false } = {}){
  var isMix = track === null;
  var rate = buffer.sampleRate;
  var arrangementEnd = Math.min(buffer.length, Math.round(arrangementSeconds * rate));
  var channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  var totals = channels.map(() => 0);
  var windowSize = Math.round(rate / 10);
  var findings = [];
  var last = {};
  var hasSignal = false;
  var firstSignal = arrangementEnd, lastSignal = 0, loudestWindow = 0;
  function record(kind, first, end, value = 0, peakFrame = first){
    var previous = last[kind];
    if (previous?.end === first){
      previous.end = end;
      if (kind === 'phase-cancellation' ? value < previous.value : value > previous.value) Object.assign(previous, { value, peakFrame });
    } else {
      last[kind] = { kind, first, end, value, peakFrame, track, rate };
      findings.push(last[kind]);
    }
  }

  for (var first = 0, windowIndex = 0; first < buffer.length; windowIndex++){
    var limit = first < arrangementEnd ? arrangementEnd : buffer.length;
    var end = Math.min(limit, first + windowSize);
    var peak = 0, peakFrame = first, rms = 0;
    let ll = 0, rr = 0, lr = 0;
    channels.forEach(function(samples, channel){
      var squares = 0, sum = 0;
      for (var frame = first; frame < end; frame++){
        var sample = samples[frame];
        var amplitude = Math.abs(sample);
        if (amplitude > peak){
          peak = amplitude;
          peakFrame = frame;
        }
        squares += sample * sample;
        if (channel === 1) lr += channels[0][frame] * sample;
        sum += sample;
      }
      if (channel === 0) ll = squares;
      if (channel === 1) rr = squares;
      totals[channel] += sum;
      rms = Math.max(rms, Math.sqrt(squares / (end - first)));
    });
    if (channels.length === 2 && rms > EXPORT_DIAGNOSIS.quiet && ll * rr > 0){
      const correlation = lr / Math.sqrt(ll * rr);
      if (correlation < -0.2) record('phase-cancellation', first, end, correlation);
    }
    if (peak >= EXPORT_DIAGNOSIS.peak) record('peak', first, end, peak, peakFrame);
    if (first < arrangementEnd){
      if (peak <= EXPORT_DIAGNOSIS.silence) record('silence', first, end);
      else if (rms <= EXPORT_DIAGNOSIS.quiet) record('quiet', first, end);
      if (peak > 0.0000001){
        firstSignal = Math.min(firstSignal, first);
        lastSignal = end;
        loudestWindow = Math.max(loudestWindow, rms);
      }
    }
    hasSignal ||= peak > EXPORT_DIAGNOSIS.silence;
    first = end;
    if (yieldToUi && windowIndex % 10 === 9) await new Promise(resolve => setTimeout(resolve, 0));
  }
  var dc = Math.max(...totals.map(sum => Math.abs(sum / buffer.length)));
  if (dc >= EXPORT_DIAGNOSIS.dc) record('dc', 0, buffer.length, dc);
  var quietTrack = !isMix && lastSignal > firstSignal && loudestWindow <= EXPORT_DIAGNOSIS.quiet;
  if (quietTrack) record('quiet-track', firstSignal, lastSignal, loudestWindow);
  return findings.filter(function(item){
    if (item.kind === 'silence' && !isMix && (hasSignal || quietTrack)) return false;
    if (item.kind === 'quiet' && quietTrack) return false;
    return item.kind === 'peak' || item.kind === 'dc' || item.kind === 'quiet-track' ||
      item.end - item.first >= EXPORT_DIAGNOSIS.minimumGapSeconds * rate;
  }).sort((a, b) => a.first - b.first);
}

/**
 * Computes objective acoustic metrics (LUFS, True Peak, Sample Peak, RMS, Crest Factor, DC Offset, Stereo Correlation)
 * from channel Float32Arrays. Serves both headless regression testing and future MCP `audio_analyze_mix`.
 */
export function measureObjectiveAudioMetrics(channels, sampleRate, onMeter){
  var numChannels = channels.length;
  var frames = channels[0]?.length ?? 0;
  if (!numChannels || !frames){
    return {
      integratedLufs: -Infinity,
      lraLu: null,
      shortTermLufs: -Infinity,
      shortTermMaxLufs: -Infinity,
      truePeakDbtp: -Infinity,
      samplePeakDbfs: -Infinity,
      rmsDbfs: -Infinity,
      crestFactorDb: 0,
      dcOffsetDb: -Infinity,
      phaseCorrelation: 1,
    };
  }
  var meter = new LoudnessMeter(sampleRate, numChannels, true);
  meter.push(channels, 0, frames, true);
  var loudness = meter.read();
  onMeter?.(meter);

  return {
    integratedLufs: loudness.integrated,
    lraLu: meter.loudnessRange(),
    shortTermLufs: loudness.shortTerm,
    shortTermMaxLufs: meter.shortTermMax,
    truePeakDbtp: loudness.truePeak,
    ...measureFrameMetrics(channels),
  };
}

export function measureFrameMetrics(channels){
  const numChannels = channels.length, frames = channels[0].length;
  var samplePeak = 0;
  var totalSquares = 0;
  var maxDc = 0;
  for (var ch = 0; ch < numChannels; ch++){
    var data = channels[ch];
    var sum = 0;
    var sq = 0;
    for (var i = 0; i < frames; i++){
      var s = data[i];
      var a = Math.abs(s);
      if (a > samplePeak) samplePeak = a;
      sum += s;
      sq += s * s;
    }
    totalSquares += sq;
    var dc = Math.abs(sum / frames);
    if (dc > maxDc) maxDc = dc;
  }
  var rmsLinear = Math.sqrt(totalSquares / (frames * numChannels));
  var samplePeakDbfs = 20 * Math.log10(samplePeak);
  var rmsDbfs = 20 * Math.log10(rmsLinear);
  var crestFactorDb = Number.isFinite(samplePeakDbfs) && Number.isFinite(rmsDbfs)
    ? samplePeakDbfs - rmsDbfs
    : 0;

  var phaseCorrelation = 1;
  if (numChannels >= 2){
    var left = channels[0], right = channels[1];
    var sumLR = 0, sumLL = 0, sumRR = 0;
    for (var j = 0; j < frames; j++){
      var l = left[j], r = right[j];
      sumLR += l * r;
      sumLL += l * l;
      sumRR += r * r;
    }
    var denom = Math.sqrt(sumLL * sumRR);
    phaseCorrelation = denom > 1e-20 ? sumLR / denom : 1;
  }

  return {
    samplePeakDbfs,
    rmsDbfs,
    crestFactorDb,
    dcOffsetDb: 20 * Math.log10(maxDc),
    phaseCorrelation,
  };
}
