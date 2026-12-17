const KEY_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KEY_OPCODES = new Set(['key', 'lokey', 'hikey', 'pitch_keycenter']);
const INTEGER_OPCODES = {
  lovel: [0, 127], hivel: [0, 127], seq_length: [1, 100], seq_position: [1, 100],
  group: [-2147483648, 2147483647], off_by: [-2147483648, 2147483647],
  loop_start: [0, Number.MAX_SAFE_INTEGER], loop_end: [0, Number.MAX_SAFE_INTEGER],
  end: [0, Number.MAX_SAFE_INTEGER],
  offset: [0, Number.MAX_SAFE_INTEGER],
};
const NUMBER_OPCODES = {
  volume: [-60, 24], tune: [-100, 100], ampeg_attack: [0, 10],
  amp_veltrack: [0, 100], ampeg_release: [0, 100],
};
const CHOKE_SECONDS = 0.005;

function integer(value, min, max, opcode) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error('Invalid SFZ ' + opcode + ': ' + value);
  }
  return number;
}

function midiKey(value, opcode) {
  const name = /^([A-G])([#b]?)(-?\d+)$/i.exec(value);
  const key = name
    ? (Number(name[3]) + 1) * 12 + KEY_OFFSETS[name[1].toUpperCase()] + (name[2] === '#' ? 1 : name[2] ? -1 : 0)
    : value;
  return integer(key, 0, 127, opcode);
}

/** Parse the supported SFZ subset into ordered regions without loading audio. */
export function parseSfz(text) {
  const source = text.replace(/\/\/[^\r\n]*/g, '');
  const tokens = [...source.matchAll(/<([a-z]+)>|([a-z][a-z0-9_]*)\s*=/gi)];
  const regions = [];
  let header = '', defaultPath = '', global = {}, group = {}, region, groupIndex = 0;
  if (source.slice(0, tokens[0]?.index).trim()) throw new Error('Expected an SFZ header');
  for (const [index, token] of tokens.entries()) {
    const [match, nextHeader, opcode] = token;
    const value = source.slice(token.index + match.length, tokens[index + 1]?.index).trim();
    if (nextHeader) {
      if (value) throw new Error('Invalid text after SFZ header: ' + value);
      header = nextHeader.toLowerCase();
      switch (header) {
        case 'control': defaultPath = ''; break;
        case 'global': global = {}; group = {}; groupIndex++; break;
        case 'group': group = {}; groupIndex++; break;
        case 'region':
          region = { lokey: 0, hikey: 127, pitch_keycenter: 60, lovel: 0, hivel: 127, ...global, ...group, defaultPath };
          regions.push({ region, groupIndex });
          break;
        default: throw new Error('Unsupported SFZ header: ' + header);
      }
      continue;
    }
    const key = opcode.toLowerCase();
    if (!header || !value || /[\r\n]/.test(value)) throw new Error('Invalid SFZ assignment: ' + opcode);
    if (header === 'control' && key === 'default_path') { defaultPath = value; continue; }
    if (header === 'control') throw new Error('Unsupported SFZ control opcode: ' + opcode);
    const target = header === 'global' ? global : header === 'group' ? group : region;
    if (key === 'key') target.lokey = target.hikey = target.pitch_keycenter = midiKey(value, key);
    else if (KEY_OPCODES.has(key)) target[key] = midiKey(value, key);
    else if (Object.hasOwn(INTEGER_OPCODES, key)) target[key] = integer(value, ...INTEGER_OPCODES[key], key);
    else if (key === 'loop_mode' && ['no_loop', 'one_shot', 'loop_continuous', 'loop_sustain'].includes(value)) target[key] = value;
    else if (key === 'trigger' && ['attack', 'release'].includes(value)) target[key] = value;
    else if (Object.hasOwn(NUMBER_OPCODES, key)) {
      const number = Number(value);
      const [min, max] = NUMBER_OPCODES[key];
      if (!Number.isFinite(number) || number < min || number > max) {
        throw new Error('Invalid SFZ ' + key + ': ' + value);
      }
      target[key] = number;
    }
    else if (key === 'sample') target.sample = value;
    else throw new Error('Unsupported SFZ opcode: ' + opcode);
  }
  if (!regions.length) throw new Error('SFZ has no regions');
  return regions.map(({ region, groupIndex }) => {
    if (!region.sample || region.lokey > region.hikey || region.lovel > region.hivel) {
      throw new Error('Invalid SFZ region: ' + (region.sample ?? 'missing sample'));
    }
    if ((region.seq_position ?? 1) > (region.seq_length ?? 1)) {
      throw new Error('Invalid SFZ sequence position for ' + region.sample);
    }
    if (region.seq_length > 1) region.sequenceGroup = groupIndex;
    return region;
  });
}

function isLooped(region) {
  return region.loop_mode === 'loop_continuous' || region.loop_mode === 'loop_sustain';
}

function playRegion(context, destination, region, midi, time, duration, velocity, controls, pieceMix = null, expression = {}) {
  const source = context.createBufferSource();
  source.buffer = region.buffer;
  source.playbackRate.value = 2 ** ((midi - region.pitch_keycenter + (region.tune ?? 0) / 100) / 12);
  if (expression.glideCents && duration) {
    source.detune.setValueAtTime(0, time);
    source.detune.linearRampToValueAtTime(expression.glideCents, time + duration);
  }
  const loop = isLooped(region) && region.trigger !== 'release';
  const offset = region.offset === undefined ? 0 : region.offset / source.buffer.sampleRate;
  if (loop) {
    source.loop = true;
    source.loopStart = region.loop_start / source.buffer.sampleRate;
    source.loopEnd = (region.loop_end + 1) / source.buffer.sampleRate;
  }
  const gain = context.createGain();
  const tracking = (region.amp_veltrack ?? 100) / 100;
  const pieceGainDb = pieceMix?.gainDb ?? 0;
  const level = ((1 - tracking) + tracking * (velocity / 127)) * 10 ** (((region.volume ?? 0) + pieceGainDb) / 20) *
    (1 + (expression.pressure ?? 0) * 0.5) * (0.5 + (expression.brightness ?? 0.5));
  const attack = region.ampeg_attack ?? 0;
  const oneShot = region.loop_mode === 'one_shot' || region.trigger === 'release';
  let releaseStart = !oneShot && duration !== null ? time + duration : Infinity;
  const release = region.ampeg_release ?? CHOKE_SECONDS;
  const sliced = !loop && region.end !== undefined;
  const limit = sliced ? (region.end + 1) / source.buffer.sampleRate : source.buffer.duration;
  const naturalEnd = loop ? Infinity : time + Math.max(0, (limit - offset) / source.playbackRate.value);
  if (sliced) releaseStart = Math.min(releaseStart, naturalEnd - Math.min(0.003, (naturalEnd - time) * 0.2));
  let end = naturalEnd;
  const attackLevel = when => attack ? level * Math.min(1, (when - time) / attack) : level;
  gain.gain.value = level;
  if (attack) {
    gain.gain.setValueAtTime(0, time);
    const attackEnd = Math.min(time + attack, releaseStart);
    gain.gain.linearRampToValueAtTime(attackLevel(attackEnd), attackEnd);
  }
  if (controls && source.detune) {
    controls.pitch.connect(source.detune);
    controls.mod.connect(source.detune);
    source.addEventListener('ended', () => {
      if (controls.disposed) return;
      controls.pitch.disconnect(source.detune);
      controls.mod.disconnect(source.detune);
    }, { once: true });
  }
  const piecePan = Math.max(-1, Math.min(1, (pieceMix?.pan ?? region.pan ?? 0) + (expression.pan ?? 0)));
  if (piecePan !== 0 && typeof context.createStereoPanner === 'function') {
    const panner = context.createStereoPanner();
    panner.pan.value = piecePan;
    source.connect(gain).connect(panner).connect(destination);
  } else {
    source.connect(gain).connect(destination);
  }
  source.start(time, offset);
  function fade(when, seconds, startLevel) {
    gain.gain.setValueAtTime(startLevel, when);
    end = Math.min(naturalEnd, when + seconds);
    gain.gain.linearRampToValueAtTime(0, sliced ? end : when + seconds);
    source.stop(end);
  }
  if (releaseStart < end) fade(releaseStart, sliced && (oneShot || duration === null || releaseStart < time + duration) ? end - releaseStart : release, attackLevel(releaseStart));
  return {
    time,
    get end() { return end; },
    noteOff: !oneShot && duration === null ? when => {
      if (when >= releaseStart || when >= end) return;
      if (sliced) gain.gain.cancelScheduledValues(when);
      releaseStart = when;
      if (attack && when < time + attack) {
        gain.gain.cancelScheduledValues(when);
        // Restore the attack slope up to the release point after canceling its endpoint.
        gain.gain.linearRampToValueAtTime(attackLevel(when), when);
      }
      fade(when, release, attackLevel(when));
    } : null,
    choke(when) {
      const cutoff = Math.min(end, when + CHOKE_SECONDS);
      gain.gain.cancelScheduledValues(when);
      const startLevel = when <= releaseStart ? attackLevel(when)
        : attackLevel(releaseStart) * Math.max(0, 1 - (when - releaseStart) / release);
      if (attack && when < Math.min(time + attack, releaseStart)) {
        gain.gain.linearRampToValueAtTime(startLevel, when);
      }
      gain.gain.setValueAtTime(startLevel, when);
      gain.gain.linearRampToValueAtTime(0, cutoff);
      end = cutoff;
      source.stop(end);
    },
  };
}

export function createSfzPatch(regions) {
  for (const region of regions) {
    if (region.end !== undefined && (region.end >= region.buffer.length || (region.offset ?? 0) > region.end)) {
      throw new Error('Invalid SFZ end for ' + region.sample);
    }
    if (region.offset !== undefined && region.offset >= region.buffer.length) {
      throw new Error('Invalid SFZ offset for ' + region.sample);
    }
    if (isLooped(region) && !(region.loop_start < region.loop_end && region.loop_end < region.buffer.length)) {
      throw new Error('Invalid SFZ loop points for ' + region.sample);
    }
  }
  return {
    tailSeconds: Math.max(...regions.map(region =>
      region.loop_mode === 'one_shot' || region.trigger === 'release'
        ? (region.end === undefined ? region.buffer.duration : (region.end + 1 - (region.offset ?? 0)) / region.buffer.sampleRate) * 2 ** ((region.pitch_keycenter - region.lokey - (region.tune ?? 0) / 100) / 12)
        : region.ampeg_release ?? CHOKE_SECONDS)),
    createPlayer(context, _onError, pitchMix = null) {
      const sequence = new Map();
      let voices = [];
      function select(midi, velocity, trigger, articulation) {
        const positions = new Map();
        return regions.filter(region => {
          if (articulation !== undefined && region.articulation !== undefined && region.articulation !== articulation) return false;
          if ((region.trigger ?? 'attack') !== trigger ||
              midi < region.lokey || midi > region.hikey || velocity < region.lovel || velocity > region.hivel) return false;
          if (!(region.seq_length > 1)) return true;
          const key = [trigger, midi, region.sequenceGroup, region.seq_length].join(':');
          if (!positions.has(key)) {
            const position = (sequence.get(key) ?? 0) % region.seq_length + 1;
            sequence.set(key, position);
            positions.set(key, position);
          }
          return positions.get(key) === (region.seq_position ?? 1);
        });
      }
      return (destination, midi, time, duration, velocity, controls, detuneCents = 0, articulation, expression) => {
        const pieceMix = pitchMix?.get(midi) ?? null;
        voices = voices.filter(({ voice }) => voice.end > time);
        const attacks = select(midi, velocity, 'attack', articulation);
        const groups = new Set(attacks.map(region => region.group).filter(group => group !== undefined));
        voices = voices.filter(({ offBy, voice }) => {
          if (!groups.has(offBy) || voice.time >= time) return true;
          voice.choke(time);
          return false;
        });
        const sustained = [];
        for (const region of attacks) {
          const voice = playRegion(context, destination, region, midi + detuneCents / 100, time, duration, velocity, controls, pieceMix, expression);
          if (voice.noteOff) sustained.push(voice);
          if (region.off_by !== undefined) voices.push({ offBy: region.off_by, voice });
        }
        function playReleases(when) {
          for (const region of select(midi, velocity, 'release', articulation)) {
            playRegion(context, destination, region, midi + detuneCents / 100, when, null, velocity, controls, pieceMix, expression);
          }
        }
        if (attacks.length && duration !== null) playReleases(time + duration);
        if (!sustained.length) return;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          const when = Math.max(time, context.currentTime);
          for (const voice of sustained) voice.noteOff(when);
          playReleases(when);
        };
      };
    },
  };
}

export function withSfzPitchMix(patch, pitchMix) {
  return {
    tailSeconds: patch.tailSeconds,
    createPlayer(context, onError) {
      return patch.createPlayer(context, onError, pitchMix);
    },
  };
}
