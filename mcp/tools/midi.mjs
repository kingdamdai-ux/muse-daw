import { open } from 'node:fs/promises';
import { parseSmfBytes } from '../../src/core/midi-smf.js';
import { barBeatToTick } from '../../src/core/commands.js';
import { tempoAtTick } from '../../src/core/timeline.js';

export async function importMidi(session, { path, ...options }) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error('Expected MIDI file up to 4 MiB');
    const parsed = parseSmfBytes(await file.readFile());
    return session.importMidiData({ parsed, ...options });
  } finally {
    await file.close();
  }
}

function vlq(ticks) {
  if (!Number.isInteger(ticks) || ticks < 0 || ticks > 0x0fffffff) {
    throw new RangeError('MIDI event delta is outside the SMF range');
  }
  const bytes = [ticks & 0x7f];
  while ((ticks >>= 7)) bytes.unshift((ticks & 0x7f) | 0x80);
  return bytes;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.write(type, 'ascii');
  head.writeUInt32BE(data.length, 4);
  return Buffer.concat([head, data]);
}

function trackChunk(events, start, end) {
  let previous = start;
  const bytes = [];
  events.sort((a, b) => a.tick - b.tick || (a.order ?? 0) - (b.order ?? 0));
  for (const { tick, data } of events) {
    bytes.push(...vlq(tick - previous), ...data);
    previous = tick;
  }
  bytes.push(...vlq(end - previous), 0xff, 0x2f, 0);
  return chunk('MTrk', Buffer.from(bytes));
}

function timeSignatures(project) {
  const { initialTimeSignature, totalBars, timeSignatures = [] } = project.transport;
  const changes = new Map([[1, initialTimeSignature]]);
  for (const { bar, numerator, denominator } of timeSignatures) {
    if (bar <= totalBars) changes.set(bar, [numerator, denominator]);
  }
  return [...changes].map(([bar, meter]) => ({
    tick: barBeatToTick(project, { bar }), meter,
  })).sort((a, b) => a.tick - b.tick);
}

function conductorEvents(project, start, end, meters) {
  const events = [];
  const initial = meters.findLast(({ tick }) => tick <= start);
  for (const { tick, meter: [numerator, denominator] } of [
    { ...initial, tick: start }, ...meters.filter(({ tick }) => tick > start && tick < end),
  ]) {
    events.push({ tick, data: [0xff, 0x58, 4, numerator, Math.log2(denominator), 24, 8] });
  }
  const tempos = project.transport.tempoMap ?? [];
  const ticks = new Set([start, ...tempos.map(({ tick }) => tick).filter(tick => tick > start && tick < end)]);
  // SMF tempo events are steps. Sample linear ramps at 16th-note intervals.
  for (const [index, point] of tempos.entries()) {
    const next = tempos[index + 1];
    if (point.curve !== 'linear' || !next) continue;
    const step = project.transport.ppqn / 4;
    for (let tick = Math.max(start, point.tick) + step; tick < Math.min(end, next.tick); tick += step) {
      ticks.add(tick);
    }
  }
  for (const tick of ticks) {
    const micros = Math.round(60_000_000 / tempoAtTick(project, tick));
    events.push({ tick, data: [0xff, 0x51, 3, micros >> 16, (micros >> 8) & 255, micros & 255] });
  }
  return events;
}

const midiValue = (value, max) => Math.max(0, Math.min(max, Math.round(value)));

function channelEvents(track, channel, start, end) {
  const name = Buffer.from(track.name);
  const events = [{ tick: start, order: -3, data: [0xff, 3, ...vlq(name.length), ...name] }];
  const previous = new Map();
  for (const clip of track.clips) {
    for (const { tick, duration, pitch, velocity } of clip.notes ?? []) {
      const from = clip.startTick + tick;
      const to = from + duration;
      if (to <= start || from >= end) continue;
      events.push({ tick: Math.max(start, from), order: 1, data: [0x90 | channel, pitch, velocity] });
      events.push({ tick: Math.min(end, to), data: [0x80 | channel, pitch, 0] });
    }
    for (const [key, { points }] of Object.entries(clip.controllers ?? {})) {
      const cc = /^cc(\d{1,3})$/.exec(key)?.[1];
      if (key !== 'pitch' && (cc === undefined || Number(cc) > 127)) continue;
      for (const point of points) {
        const tick = clip.startTick + point.tick;
        if (tick >= end) continue;
        const bend = midiValue(point.value, 16383);
        const data = key === 'pitch'
          ? [0xe0 | channel, bend & 127, bend >> 7]
          : [0xb0 | channel, Number(cc), midiValue(point.value, 127)];
        const event = { tick, order: -1, data };
        if (tick >= start) events.push(event);
        else if (!previous.has(key) || previous.get(key).tick <= tick) previous.set(key, event);
      }
    }
  }
  for (const event of previous.values()) events.push({ ...event, tick: start, order: -2 });
  return events;
}

export function encodeMidi(project, { startBar = 1, endBar = project.transport.totalBars } = {}) {
  const { ppqn, totalBars } = project.transport;
  const start = barBeatToTick(project, { bar: startBar });
  const lastBar = barBeatToTick(project, { bar: endBar });
  if (endBar < startBar) throw new RangeError('endBar must be at or after startBar');
  const meters = timeSignatures(project);
  const [numerator, denominator] = meters.findLast(({ tick }) => tick <= lastBar).meter;
  const end = endBar < totalBars
    ? barBeatToTick(project, { bar: endBar + 1 })
    : lastBar + numerator * ppqn * 4 / denominator;
  const chunks = [trackChunk(conductorEvents(project, start, end, meters), start, end)];
  const channels = Array.from({ length: 16 }, (_, channel) => channel).filter(channel => channel !== 9);
  let pitched = 0;
  for (const track of project.tracks) {
    if (track.kind === 'audio') continue;
    const channel = track.kind === 'drum' ? 9 : channels[pitched++ % channels.length];
    chunks.push(trackChunk(channelEvents(track, channel, start, end), start, end));
  }
  const header = Buffer.alloc(6);
  header.writeUInt16BE(1, 0);
  header.writeUInt16BE(chunks.length, 2);
  header.writeUInt16BE(ppqn, 4);
  return Buffer.concat([chunk('MThd', header), ...chunks]);
}
