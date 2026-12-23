import { projectPpqn, secondsBetweenTicks } from '../../core/timeline.js';
import { inspectExportAudio, measureFrameMetrics, measureObjectiveAudioMetrics } from './diagnostics.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from './spectrum.js';

// Each section uses the already rendered master. Round shared boundaries
// once and exclude the post-roll, even for the final section.
function barBoundaries(project, channels, rate, first, last, renderedBarFrames){
  const frames = [0];
  const meters = new Map(project.transport?.timeSignatures?.map(m => [m.bar, m]));
  let [numerator, denominator] = project.transport?.initialTimeSignature ?? [4, 4];
  let tick = 0, origin = 0;
  for (let bar = 1; bar <= last; bar++){
    if (meters.has(bar)) ({ numerator, denominator } = meters.get(bar));
    if (bar === first) origin = tick;
    tick += projectPpqn(project) * numerator * 4 / denominator;
    if (bar < first) continue;
    const end = renderedBarFrames
      ? (renderedBarFrames[bar] ?? Math.round(secondsBetweenTicks(project, 0, tick) * rate)) - renderedBarFrames[first - 1]
      : Math.round(secondsBetweenTicks(project, origin, tick) * rate);
    frames.push(Math.min(end, channels[0].length));
  }
  return frames;
}

function measureBars(channels, rate, first, frames){
  return frames.slice(1).map((end, i) => {
    const start = frames[i];
    const { rmsDbfs, samplePeakDbfs, crestFactorDb, phaseCorrelation } =
      measureFrameMetrics(channels.map(c => c.subarray(start, end)));
    return { bar: first + i, durationSec: (end - start) / rate, rmsDbfs, samplePeakDbfs, crestFactorDb, phaseCorrelation };
  });
}

function measureSections(project, channels, rate, first, last, frames){
  if (!project?.sections?.length) return [];
  const sections = [];
  for (const section of project.sections){
    const startBar = Math.max(first, section.startBar);
    const endBar = Math.min(last, section.endBar);
    if (startBar > endBar) continue;
    const start = frames[startBar - first], end = frames[endBar - first + 1];
    if (end <= start) continue;
    const slice = channels.map(channel => channel.subarray(start, end));
    const { integratedLufs, shortTermMaxLufs, truePeakDbtp, samplePeakDbfs, rmsDbfs, crestFactorDb } =
      measureObjectiveAudioMetrics(slice, rate);
    sections.push({ id: section.id, name: section.name, startBar, endBar, durationSec: (end - start) / rate,
      integratedLufs, shortTermMaxLufs, truePeakDbtp, samplePeakDbfs, rmsDbfs, crestFactorDb,
      bandRmsDbfs: measure7BandRmsDbfs(slice, rate) });
  }
  return sections;
}

// Map the renderer's frame origin to the score. End frames are exclusive.
function findingLocator(project, rate, first, last, barFrames){
  const meters = new Map(project.transport?.timeSignatures?.map(m => [m.bar, m]));
  let [numerator, denominator] = project.transport?.initialTimeSignature ?? [4, 4];
  let tick = 0, origin = 0;
  const bars = [];
  for (let bar = 1; bar <= last; bar++){
    if (meters.has(bar)) ({ numerator, denominator } = meters.get(bar));
    if (bar === first) origin = tick;
    const unit = projectPpqn(project) * 4 / denominator;
    if (bar >= first){
      const frame = barFrames ? barFrames[bar - 1] - barFrames[first - 1]
        : Math.round(secondsBetweenTicks(project, origin, tick) * rate);
      bars.push({ bar, tick, frame, unit, numerator });
    }
    tick += numerator * unit;
  }
  function locate(frame){
    const m = bars.findLast(b => b.frame <= frame);
    let lo = 0, hi = m.numerator;
    // Invert the tempo integral, including ramps. Clamp post-roll to the last beat.
    for (let i = 0; i < 24; i++){
      const mid = (lo + hi) / 2;
      if (secondsBetweenTicks(project, m.tick, m.tick + m.unit * mid) * rate < frame - m.frame) lo = mid;
      else hi = mid;
    }
    return { bar: m.bar, beat: 1 + Math.min(m.numerator - 0.001, Math.round(hi * 1000) / 1000) };
  }
  return item => {
    const start = locate(item.first);
    const end = locate(Math.max(item.first, item.end - 1));
    const result = { ...item, startBar: start.bar, startBeat: start.beat, endBar: end.bar };
    if (item.kind === 'phase-cancellation') result.correlation = Number(item.value.toFixed(3));
    if (item.kind === 'peak'){
      const peak = locate(item.peakFrame);
      Object.assign(result, { peakBar: peak.bar, peakBeat: peak.beat });
    }
    if (['peak', 'dc', 'quiet-track'].includes(item.kind)) result.valueDb = 20 * Math.log10(item.value);
    return result;
  };
}

/**
 * Build the objective mix report from rendered PCM, including any render tail.
 * Stems are { trackId, name, role, channels }. arrangementSeconds excludes the
 * tail when checking for silence. Unmeasurable levels are represented by -Infinity.
 */
export async function buildMixAnalysisReport({
  masterChannels,
  sampleRate,
  startBar = 1,
  endBar = 1,
  arrangementSeconds,
  stems = [],
  project, includeSections = false, includeBarMetrics = false, includeDelivery = false, barFrames,
}){
  const length = masterChannels[0]?.length ?? 0;
  const durationSec = length / sampleRate;
  let momentaryMaxLufs = -Infinity;
  const { shortTermLufs, phaseCorrelation, ...metrics } =
    measureObjectiveAudioMetrics(masterChannels, sampleRate, meter => { momentaryMaxLufs = meter.momentaryMax; });
  const boundaries = (includeSections || includeBarMetrics) && barBoundaries(project, masterChannels, sampleRate, startBar, endBar, barFrames);
  const locate = project && findingLocator(project, sampleRate, startBar, endBar, barFrames);
  async function inspect(channels, track = null){
    const frames = channels[0]?.length ?? 0;
    if (!frames) return [];
    const findings = await inspectExportAudio({
      sampleRate, length: frames, numberOfChannels: channels.length,
      getChannelData: channel => channels[channel],
    }, arrangementSeconds ?? durationSec, track);
    return locate ? findings.map(locate) : findings;
  }

  return {
    range: { startBar, endBar, sampleRate, durationSec },
    ...(includeSections && { sections: measureSections(project, masterChannels, sampleRate, startBar, endBar, boundaries) }),
    ...(includeDelivery === true && { delivery: deliveryReport(metrics, momentaryMaxLufs) }),
    ...(includeBarMetrics && { bars: measureBars(masterChannels, sampleRate, startBar, boundaries) }),
    master: {
      ...metrics,
      stereo: {
        phaseCorrelation,
        lowBandSideDbfs: measureLowBandSideDbfs(masterChannels, sampleRate),
      },
      bandRmsDbfs: measure7BandRmsDbfs(masterChannels, sampleRate),
      findings: await inspect(masterChannels),
    },
    stems: await Promise.all(stems.map(async ({ trackId, name, role, channels }) => {
      const { integratedLufs, truePeakDbtp, crestFactorDb, lraLu, phaseCorrelation } =
        measureObjectiveAudioMetrics(channels, sampleRate);
      return {
        trackId,
        name,
        role,
        integratedLufs,
        truePeakDbtp,
        crestFactorDb,
        lraLu,
        stereo: { phaseCorrelation, lowBandSideDbfs: measureLowBandSideDbfs(channels, sampleRate) },
        bandRmsDbfs: measure7BandRmsDbfs(channels, sampleRate),
        ...(project && { findings: await inspect(channels, name) }),
      };
    })),
  };
}

function deliveryReport({ shortTermMaxLufs, integratedLufs, truePeakDbtp, lraLu }, momentaryMaxLufs){
  const targets = {};
  for (const [key,targetLufs,maxTruePeakDbtp] of [
    ['spotify',-14,-1], ['apple_music',-16,-1], ['youtube',-14,-1], ['ebu_r128',-23,-1], ['club_loud',-9.5,-.8],
  ]){
    const deltaLu = Number.isFinite(integratedLufs) ? integratedLufs-targetLufs : null;
    const truePeakPass = truePeakDbtp<=maxTruePeakDbtp+.05;
    targets[key] = { targetLufs, maxTruePeakDbtp, deltaLu, penaltyDb: deltaLu===null ? 0 : Math.min(0,-deltaLu),
      truePeakPass, compliant: deltaLu!==null && truePeakPass && Math.abs(deltaLu)<=(key==='club_loud' ? 1.2 : 1) };
  }
  return { momentaryMaxLufs, shortTermMaxLufs, integratedLufs, truePeakDbtp, lraLu, targets };
}
