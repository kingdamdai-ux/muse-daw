import { V2_PPQN } from './constants.js';

export function gmInstrument(channel, program = 0){
  const patchId = channel === 9 ? 'sfz-acoustic-kit'
    : program >= 24 && program <= 31 ? 'sfz-acoustic-guitar'
    : program >= 32 && program <= 39 ? 'sfz-electric-bass'
    : program >= 40 && program <= 51 ? 'sfz-strings-ensemble'
    : program >= 56 && program <= 63 ? 'sfz-brass-ensemble'
    : program >= 80 && program <= 87 ? 'synth-lead'
    : program >= 88 && program <= 95 ? 'synth-pad' : 'sfz-grand-piano';
  return { kind: 'instrument', patchId, ...(channel === 9 && { role: 'rhythm_drums' }) };
}

export function parseSmfBytes(bytes){
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected MIDI bytes');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0, end = bytes.length;
  function requireMidi(ok, message = 'Malformed MIDI file'){
    if (!ok) throw new Error(message);
  }
  function take(n){
    requireMidi(pos + n <= end, 'Truncated MIDI data');
    pos += n;
    return pos - n;
  }
  const byte = () => view.getUint8(take(1));
  const word = () => view.getUint16(take(2));
  function chunk(tag){
    requireMidi(view.getUint32(take(4)) === tag, 'Invalid MIDI chunk');
    const size = view.getUint32(take(4));
    requireMidi(pos + size <= bytes.length);
    end = pos + size;
  }
  function vlq(){
    let value = 0;
    for (let i = 0; i < 4; i++){
      const b = byte();
      value = value * 128 + (b & 127);
      if (b < 128) return value;
    }
    throw new Error('Invalid MIDI variable length');
  }

  chunk(0x4d546864);
  const format = word(), count = word(), division = word();
  requireMidi(count && (format === 1 || (format === 0 && count === 1)), 'Expected MIDI format 0 or 1');
  requireMidi(division > 0 && division < 32768, 'Expected positive PPQN, SMPTE is unsupported');
  pos = end;
  const tracks = [], tempos = [], timeSignatures = [], keys = [];
  let durationTicks = 0;
  for (let index = 0; index < count; index++){
    end = bytes.length;
    chunk(0x4d54726b);
    const channels = new Map(), pending = new Map();
    let raw = 0, tick = 0, running, name, closed = false;
    while (pos < end){
      raw += vlq();
      tick = Math.round(raw * V2_PPQN / division);
      requireMidi(Number.isSafeInteger(tick));
      let status = byte();
      if (status < 128){
        requireMidi(running !== undefined, 'Missing MIDI running status');
        status = running;
        pos--;
      }
      running = status < 240 ? status : undefined;
      if (status === 240 || status === 247){
        take(vlq());
        continue;
      }
      if (status === 255){
        const type = byte(), size = vlq(), at = take(size);
        if (type === 47){
          requireMidi(!size && pos === end, 'Invalid MIDI end of track');
          closed = true;
        } else if (type === 3){
          name = new TextDecoder().decode(bytes.subarray(at, at + size)).slice(0, 80);
        } else if (type === 81){
          requireMidi(size === 3);
          const us = bytes[at] * 65536 + view.getUint16(at + 1);
          requireMidi(us > 0);
          tempos.push({ tick, bpm: Math.min(1000, Math.max(4, 60000000 / us)) });
        } else if (type === 88){
          requireMidi(size === 4 && bytes[at] >= 1 && bytes[at] <= 32 && bytes[at + 1] <= 5);
          timeSignatures.push({ tick, numerator: bytes[at], denominator: 2 ** bytes[at + 1] });
        } else if (type === 89){
          requireMidi(size === 2);
          const fifths = view.getInt8(at), minor = bytes[at + 1];
          requireMidi(Math.abs(fifths) <= 7 && minor <= 1);
          keys.push({ tick, root: (84 + fifths * 7 + minor * 9) % 12, scale: minor ? 'minor' : 'major' });
        }
        continue;
      }
      requireMidi(status < 240);
      const channel = status & 15, op = status >> 4;
      const a = byte(), b = op === 12 || op === 13 ? 0 : byte();
      requireMidi(a < 128 && b < 128);
      if (!channels.has(channel)) channels.set(channel, { channel, notes: [], controllers: {} });
      const track = channels.get(channel);
      const id = channel * 128 + a;
      if (op === 9 && b){
        const note = { tick, pitch: a, velocity: b };
        track.notes.push(note);
        if (!pending.has(id)) pending.set(id, { notes: [], head: 0 });
        pending.get(id).notes.push(note);
      } else if (op === 8 || op === 9){
        const queue = pending.get(id);
        if (queue && queue.head < queue.notes.length){
          const note = queue.notes[queue.head++];
          note.duration = Math.max(1, tick - note.tick);
        }
      } else if (op === 11 || op === 14){
        const key = op === 11 ? 'cc' + a : 'pitch';
        (track.controllers[key] ??= { points: [] }).points.push({ tick, value: op === 11 ? b : a + b * 128 });
      } else if (op === 12) track.program ??= a;
    }
    requireMidi(closed, 'Missing MIDI end of track');
    durationTicks = Math.max(durationTicks, tick);
    for (const track of channels.values()){
      if (!track.notes.length && !Object.keys(track.controllers).length) continue;
      for (const note of track.notes){
        note.duration ??= Math.max(1, tick - note.tick);
        durationTicks = Math.max(durationTicks, note.tick + note.duration);
      }
      for (const lane of Object.values(track.controllers)) durationTicks = Math.max(durationTicks, lane.points.at(-1).tick + 1);
      tracks.push({ ...track, name, ...gmInstrument(track.channel, track.program) });
    }
  }
  requireMidi(pos === bytes.length, 'Unexpected trailing MIDI data');
  const ordered = events => [...new Map(events.map(e => [e.tick, e])).values()].sort((a, b) => a.tick - b.tick);
  return { format, division, ppqn: V2_PPQN, tracks, durationTicks,
    tempos: ordered(tempos), timeSignatures: ordered(timeSignatures), keys: ordered(keys) };
}
