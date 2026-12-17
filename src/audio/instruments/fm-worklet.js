class MuseFmProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'detune', defaultValue: 0 }];
  }

  constructor({ processorOptions }) {
    super();
    const { module, notes = [], ratio, modulationIndex, live = false } = processorOptions;
    this.sample = new WebAssembly.Instance(module).exports.fm_sample;
    this.notes = notes;
    this.next = 0;
    this.active = [];
    this.ratio = ratio;
    this.modulationIndex = modulationIndex;
    this.live = live;
    if (live) {
      const held = new Map();
      this.port.onmessage = ({ data }) => {
        if (data.type === 'dispose') {
          this.notes.length = 0;
          this.active.length = 0;
          held.clear();
          this.live = false;
        } else if (data.type === 'noteOn') {
          const { voiceId, startFrame, gateFrames, attack, release, increment, level } = data;
          const start = Math.max(startFrame, currentFrame);
          const note = {
            start, attack, release, increment, level, phase: 0, expression: data.expression,
            end: gateFrames === null ? Infinity : start + gateFrames + release,
          };
          if (voiceId !== null) held.set(voiceId, note);
          this.notes.push(note);
          this.notes.sort((a, b) => a.start - b.start);
        } else if (data.type === 'noteOff') {
          const note = held.get(data.voiceId);
          if (!note) return;
          held.delete(data.voiceId);
          const releaseFrame = Math.max(data.releaseFrame, currentFrame, note.start);
          note.releaseFrame = releaseFrame;
          note.releaseLevel = Math.min(1, (releaseFrame - note.start) / note.attack);
          note.end = releaseFrame + note.release;
        }
      };
    }
  }

  process(_inputs, [output], { detune }) {
    const channel = output[0];
    for (let index = 0; index < channel.length; index++) {
      const frame = currentFrame + index;
      while (this.notes[this.next]?.start <= frame) this.active.push(this.notes[this.next++]);
      const pitchScale = 2 ** ((detune[index] ?? detune[0]) / 1200);
      let sum = 0, right = 0;
      for (let voice = this.active.length - 1; voice >= 0; voice--) {
        const note = this.active[voice];
        if (frame >= note.end) { this.active.splice(voice, 1); continue; }
        const envelope = frame >= note.releaseFrame
          ? note.releaseLevel * (note.end - frame) / note.release
          : Math.min(1, (frame - note.start) / note.attack, (note.end - frame) / note.release);
        const e = note.expression;
        const modulation = e?.brightness === undefined ? this.modulationIndex : this.modulationIndex * (0.4 + 1.2 * e.brightness);
        const sample = this.sample(note.phase, this.ratio, modulation) * envelope * note.level * (1 + 0.5 * (e?.pressure ?? 0));
        sum += sample * Math.sqrt(1 - (e?.pan ?? 0));
        if (output[1]) right += sample * Math.sqrt(1 + (e?.pan ?? 0));
        const progress = e?.glideCents ? Math.min(1, (frame - note.start) / Math.max(1, note.end - note.start - note.release)) : 0;
        note.phase += note.increment * pitchScale * (progress ? 2 ** (progress * e.glideCents / 1200) : 1);
      }
      channel[index] = sum;
      if (output[1]) output[1][index] = right;
    }
    if (this.live && this.next) {
      this.notes.splice(0, this.next);
      this.next = 0;
    }
    return this.live || this.next < this.notes.length || this.active.length > 0;
  }
}

registerProcessor('muse-wasm-fm', MuseFmProcessor);
