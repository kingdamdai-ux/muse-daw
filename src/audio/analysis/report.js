import { inspectExportAudio, measureObjectiveAudioMetrics } from './diagnostics.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from './spectrum.js';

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
