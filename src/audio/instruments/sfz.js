const KEY_OFFSETS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KEY_OPCODES = new Set(['key', 'lokey', 'hikey', 'pitch_keycenter']);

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
  let header = '', defaultPath = '', global = {}, group = {}, region;
  if (source.slice(0, tokens[0]?.index).trim()) throw new Error('Expected an SFZ header');
  for (const [index, token] of tokens.entries()) {
    const [match, nextHeader, opcode] = token;
    const value = source.slice(token.index + match.length, tokens[index + 1]?.index).trim();
    if (nextHeader) {
      if (value) throw new Error('Invalid text after SFZ header: ' + value);
      header = nextHeader.toLowerCase();
      switch (header) {
        case 'control': defaultPath = ''; break;
        case 'global': global = {}; group = {}; break;
        case 'group': group = {}; break;
        case 'region':
          region = { lokey: 0, hikey: 127, pitch_keycenter: 60, lovel: 0, hivel: 127, ...global, ...group, defaultPath };
          regions.push(region);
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
    else if (key === 'lovel' || key === 'hivel') target[key] = integer(value, 0, 127, key);
    else if (key === 'sample') target.sample = value;
    else throw new Error('Unsupported SFZ opcode: ' + opcode);
  }
  if (!regions.length) throw new Error('SFZ has no regions');
  for (const region of regions) {
    if (!region.sample || region.lokey > region.hikey || region.lovel > region.hivel) {
      throw new Error('Invalid SFZ region: ' + (region.sample ?? 'missing sample'));
    }
  }
  return regions;
}

function playRegion(context, destination, region, midi, time, duration, velocity) {
  const source = context.createBufferSource();
  source.buffer = region.buffer;
  source.playbackRate.value = 2 ** ((midi - region.pitch_keycenter) / 12);
  const gain = context.createGain();
  gain.gain.value = velocity / 127;
  source.connect(gain).connect(destination);
  source.start(time);
  if (duration !== null) {
    const end = time + duration;
    gain.gain.setValueAtTime(gain.gain.value, end);
    gain.gain.linearRampToValueAtTime(0, end + 0.005);
    source.stop(end + 0.005);
  }
}

export function createSfzPatch(regions) {
  return {
    createPlayer(context) {
      return (destination, midi, time, duration, velocity) => {
        for (const region of regions) {
          if (midi < region.lokey || midi > region.hikey || velocity < region.lovel || velocity > region.hivel) continue;
          playRegion(context, destination, region, midi, time, duration, velocity);
        }
      };
    },
  };
}
