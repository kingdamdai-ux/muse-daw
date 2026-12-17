import { midiFreq } from '../../core/constants.js';
import { findRouteAPatch } from '../../core/patch-catalog.js';

const worklets = new WeakMap();
const patch = findRouteAPatch('wasm-fm-keys');

export function normalizeFmParams(params = {}) {
  const settings = { ...patch.defaults, ...params };
  return Object.fromEntries(Object.entries(patch.parameters).map(([key, { min, max }]) => {
    const value = settings[key];
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(key + ' must be between ' + min + ' and ' + max);
    }
    return [key, value];
  }));
}

export function createWasmFmPatch(module, params) {
  const { ratio, modulationIndex, attackMs, releaseMs } = normalizeFmParams(params);
  if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'fm_sample' && entry.kind === 'function')) {
    throw new Error('WASM FM module must export fm_sample');
  }
  return {
    tailSeconds: releaseMs / 1000,
    prepareContext(context) {
      if (!worklets.has(context)) {
        worklets.set(context, context.audioWorklet.addModule(new URL('./fm-worklet.js', import.meta.url)));
      }
      return worklets.get(context);
    },
    createPlayer(context, onError) {
      const destinations = new Map();
      const attack = Math.max(1, Math.round(attackMs * context.sampleRate / 1000));
      const release = Math.max(1, Math.round(releaseMs * context.sampleRate / 1000));
      const offline = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext;
      const frameAt = time => Math.round(time * context.sampleRate);
      function connect(destination, controls, options, notify) {
        const node = new AudioWorkletNode(context, 'muse-wasm-fm', {
          numberOfInputs: 0, outputChannelCount: [options.live || options.notes.some(n => n.expression?.pan) ? 2 : 1],
          processorOptions: { module, ratio, modulationIndex, ...options },
        });
        node.onprocessorerror = () => notify?.(new Error('The WASM FM audio processor stopped'));
        const detune = node.parameters.get('detune');
        controls?.pitch.connect(detune);
        controls?.mod.connect(detune);
        node.connect(destination);
        return node;
      }
      let nextVoiceId = 0;
      function schedule(destination, midi, time, duration, velocity, controls, detuneCents = 0, _articulation, expression) {
        const start = frameAt(time);
        const gate = duration === null && !offline ? null : Math.max(1, frameAt(duration ?? 0.5));
        const note = {
          ...(expression && { expression }),
          start, end: gate === null ? Infinity : start + gate + release,
          attack: gate === null ? attack : Math.min(gate, attack), release,
          phase: 0, increment: midiFreq(midi + detuneCents / 100) / context.sampleRate, level: 0.18 * velocity / 127,
        };
        if (offline) {
          if (!destinations.has(destination)) destinations.set(destination, { notes: [], controls });
          destinations.get(destination).notes.push(note);
          return;
        }
        if (!destinations.has(destination)) {
          destinations.set(destination, { node: connect(destination, controls, { live: true }, onError), controls });
        }
        const { port } = destinations.get(destination).node;
        const voiceId = gate === null ? nextVoiceId++ : null;
        port.postMessage({ type: 'noteOn', ...(expression && { expression }), voiceId, startFrame: start, gateFrames: gate,
          attack: note.attack, release, increment: note.increment, level: note.level });
        if (gate !== null) return;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          port.postMessage({ type: 'noteOff', voiceId, releaseFrame: frameAt(context.currentTime) });
        };
      }
      if (offline) schedule.finishScheduling = notify => {
        for (const [destination, { notes, controls }] of destinations) {
          notes.sort((a, b) => a.start - b.start);
          connect(destination, controls, { notes }, notify);
        }
      };
      else {
        schedule.disposeDestination = destination => {
          const entry = destinations.get(destination);
          if (!entry) return;
          const { node, controls } = entry;
          if (controls && !controls.disposed) {
            const detune = node.parameters.get('detune');
            controls.pitch.disconnect(detune);
            controls.mod.disconnect(detune);
          }
          node.port.postMessage({ type: 'dispose' });
          node.disconnect();
          destinations.delete(destination);
        };
        schedule.dispose = () => {
          for (const destination of destinations.keys()) schedule.disposeDestination(destination);
        };
      }
      return schedule;
    },
  };
}
