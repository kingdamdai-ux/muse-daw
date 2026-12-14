import { projectPpqn, secondsBetweenTicks } from '../../core/timeline.js';
import { inspectExportAudio, measureObjectiveAudioMetrics } from './diagnostics.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from './spectrum.js';

// Each section uses the already rendered master. Round shared boundaries
// once and exclude the post-roll, even for the final section.
function measureSections(project, channels, rate, first, last, renderedBarFrames){
  if (!project?.sections?.length) return [];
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
  project, includeSections = false, barFrames,
}){
  const length = masterChannels[0]?.length ?? 0;
  const durationSec = length / sampleRate;
  const { shortTermLufs, phaseCorrelation, ...metrics } =
    measureObjectiveAudioMetrics(masterChannels, sampleRate);
  const findings = length ? await inspectExportAudio({
    sampleRate,
    length,
    numberOfChannels: masterChannels.length,
    getChannelData: channel => masterChannels[channel],
  }, arrangementSeconds ?? durationSec) : [];

  return {
    range: { startBar, endBar, sampleRate, durationSec },
    ...(includeSections && { sections: measureSections(project, masterChannels, sampleRate, startBar, endBar, barFrames) }),
    master: {
      ...metrics,
      stereo: {
        phaseCorrelation,
        lowBandSideDbfs: measureLowBandSideDbfs(masterChannels, sampleRate),
      },
      bandRmsDbfs: measure7BandRmsDbfs(masterChannels, sampleRate),
      findings,
    },
    stems: stems.map(({ trackId, name, role, channels }) => {
      const { integratedLufs, truePeakDbtp, crestFactorDb } =
        measureObjectiveAudioMetrics(channels, sampleRate);
      return {
        trackId,
        name,
        role,
        integratedLufs,
        truePeakDbtp,
        crestFactorDb,
        bandRmsDbfs: measure7BandRmsDbfs(channels, sampleRate),
      };
    }),
  };
}
