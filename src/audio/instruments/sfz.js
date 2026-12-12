const KEY_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KEY_OPCODES = new Set(['key', 'lokey', 'hikey', 'pitch_keycenter']);
const INTEGER_OPCODES = {
  lovel: [0, 127], hivel: [0, 127], seq_length: [1, 100], seq_position: [1, 100],
  group: [-2147483648, 2147483647], off_by: [-2147483648, 2147483647],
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
    else if (key === 'loop_mode' && ['no_loop', 'one_shot'].includes(value)) target[key] = value;
    else if (key === 'trigger' && ['attack', 'release'].includes(value)) target[key] = value;
    else if (key === 'ampeg_release' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100) {
      target[key] = Number(value);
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

function playRegion(context, destination, region, midi, time, duration, velocity, controls) {
  const source = context.createBufferSource();
  source.buffer = region.buffer;
  source.playbackRate.value = 2 ** ((midi - region.pitch_keycenter) / 12);
  const gain = context.createGain();
  const level = velocity / 127;
  gain.gain.value = level;
  if (controls && source.detune) {
    controls.pitch.connect(source.detune);
    controls.mod.connect(source.detune);
    source.addEventListener('ended', () => {
      if (controls.disposed) return;
      controls.pitch.disconnect(source.detune);
      controls.mod.disconnect(source.detune);
    }, { once: true });
  }
  source.connect(gain).connect(destination);
  source.start(time);
  const oneShot = duration === null || region.loop_mode === 'one_shot' || region.trigger === 'release';
  const releaseStart = oneShot ? Infinity : time + duration;
  const release = region.ampeg_release ?? CHOKE_SECONDS;
  let end = time + source.buffer.duration / source.playbackRate.value;
  if (releaseStart < end) {
    gain.gain.setValueAtTime(level, releaseStart);
    gain.gain.linearRampToValueAtTime(0, releaseStart + release);
    end = Math.min(end, releaseStart + release);
    source.stop(end);
  }
  return {
    time,
    get end() { return end; },
    choke(when) {
      const cutoff = Math.min(end, when + CHOKE_SECONDS);
      gain.gain.cancelScheduledValues(when);
      const fraction = when <= releaseStart ? 1 : Math.max(0, 1 - (when - releaseStart) / release);
      gain.gain.setValueAtTime(level * fraction, when);
      gain.gain.linearRampToValueAtTime(0, cutoff);
      end = cutoff;
      source.stop(end);
    },
  };
}

export function createSfzPatch(regions) {
  return {
    tailSeconds: Math.max(...regions.map(region =>
      region.loop_mode === 'one_shot' || region.trigger === 'release'
        ? region.buffer.duration * 2 ** ((region.pitch_keycenter - region.lokey) / 12)
        : region.ampeg_release ?? CHOKE_SECONDS)),
    createPlayer(context) {
      const sequence = new Map();
      let voices = [];
      function select(midi, velocity, trigger) {
        const positions = new Map();
        return regions.filter(region => {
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
      return (destination, midi, time, duration, velocity, controls) => {
        voices = voices.filter(({ voice }) => voice.end > time);
        const attacks = select(midi, velocity, 'attack');
        const groups = new Set(attacks.map(region => region.group).filter(group => group !== undefined));
        voices = voices.filter(({ offBy, voice }) => {
          if (!groups.has(offBy) || voice.time >= time) return true;
          voice.choke(time);
          return false;
        });
        for (const region of attacks) {
          const voice = playRegion(context, destination, region, midi, time, duration, velocity, controls);
          if (region.off_by !== undefined) voices.push({ offBy: region.off_by, voice });
        }
        if (attacks.length && duration !== null) {
          for (const region of select(midi, velocity, 'release')) {
            playRegion(context, destination, region, midi, time + duration, null, velocity, controls);
          }
        }
      };
    },
  };
}
