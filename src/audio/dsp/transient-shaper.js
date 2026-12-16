import { amplitudeDb, linkedPeak, timeCoefficient } from './dynamics.js';

export function createTransientShaper(sampleRate, params) {
  const fastAttack = timeCoefficient(1, sampleRate);
  const fastRelease = timeCoefficient(25, sampleRate);
  const slowAttack = timeCoefficient(24, sampleRate);
  const slowRelease = timeCoefficient(160, sampleRate);
  let fast = 0, slow = 0;
  return (input, output) => {
    const { attackDb, sustainDb } = params;
    for (let frame = 0; frame < output[0].length; frame++) {
      const peak = linkedPeak(input, frame);
      fast = peak + (peak > fast ? fastAttack : fastRelease) * (fast - peak);
      slow = peak + (peak > slow ? slowAttack : slowRelease) * (slow - peak);
      const difference = amplitudeDb(fast) - amplitudeDb(slow);
      const amount = Math.min(Math.abs(difference) / 15, 1);
      const gain = 10 ** (amount * (difference > 0 ? attackDb : sustainDb) / 20);
      for (let channel = 0; channel < output.length; channel++) {
        output[channel][frame] = (input[channel]?.[frame] ?? 0) * gain;
      }
    }
  };
}
