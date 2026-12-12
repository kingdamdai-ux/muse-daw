const DELAYS_MS = [17.3, 23.9, 31.1, 37.7, 43.1, 53.3, 61.7, 71.9];
const SCALE = 1 / Math.sqrt(DELAYS_MS.length);
const INPUT_LEFT = [1, 1, -1, -1, 1, 1, -1, -1];
const INPUT_RIGHT = [1, -1, 1, -1, 1, -1, 1, -1];
const OUTPUT_RIGHT = [1, 1, 1, 1, -1, -1, -1, -1];

export function fdnTailSeconds({ decaySec, preDelayMs }) {
  return (preDelayMs + Math.max(...DELAYS_MS)) / 1000 + 1.5 * decaySec;
}

export function createFdnRoom(sampleRate, { decaySec, dampingHz, preDelayMs }) {
  const delays = DELAYS_MS.map(ms => new Float32Array(Math.max(1, Math.round(ms * sampleRate / 1000))));
  const feedback = delays.map(delay => 10 ** (-3 * delay.length / (sampleRate * decaySec)));
  const damping = Math.exp(-2 * Math.PI * dampingHz / sampleRate);
  const indices = new Uint32Array(delays.length);
  const filtered = new Float64Array(delays.length);
  const mix = new Float64Array(delays.length);
  const preFrames = Math.round(preDelayMs * sampleRate / 1000);
  const preLeft = new Float32Array(preFrames);
  const preRight = new Float32Array(preFrames);
  let preIndex = 0;

  return (input, output) => {
    for (let frame = 0; frame < output[0].length; frame++) {
      let left = input[0]?.[frame] ?? 0;
      let right = input[1]?.[frame] ?? left;
      if (preFrames) {
        const savedLeft = preLeft[preIndex], savedRight = preRight[preIndex];
        preLeft[preIndex] = left;
        preRight[preIndex] = right;
        left = savedLeft;
        right = savedRight;
        if (++preIndex === preFrames) preIndex = 0;
      }
      let wetLeft = 0, wetRight = 0;
      for (let line = 0; line < delays.length; line++) {
        const sample = delays[line][indices[line]];
        wetLeft += sample;
        wetRight += sample * OUTPUT_RIGHT[line];
        filtered[line] = sample + damping * (filtered[line] - sample);
        mix[line] = filtered[line] * feedback[line];
      }
      output[0][frame] = wetLeft * SCALE;
      if (output[1]) output[1][frame] = wetRight * SCALE;

      // These butterflies compute an orthogonal Hadamard transform with the
      // normalization applied at the delay inputs. Feedback has no net gain.
      for (let width = 1; width < mix.length; width *= 2) {
        for (let start = 0; start < mix.length; start += 2 * width) {
          for (let index = start; index < start + width; index++) {
            const a = mix[index], b = mix[index + width];
            mix[index] = a + b;
            mix[index + width] = a - b;
          }
        }
      }
      for (let line = 0; line < delays.length; line++) {
        delays[line][indices[line]] = (left * INPUT_LEFT[line] + right * INPUT_RIGHT[line] + mix[line]) * SCALE;
        if (++indices[line] === delays[line].length) indices[line] = 0;
      }
    }
  };
}
