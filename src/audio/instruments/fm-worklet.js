class MuseFmProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'detune', defaultValue: 0 }];
  }

  constructor({ processorOptions }) {
    super();
    const { module, notes, ratio, modulationIndex } = processorOptions;
    this.sample = new WebAssembly.Instance(module).exports.fm_sample;
    this.notes = notes;
    this.next = 0;
    this.active = [];
    this.ratio = ratio;
    this.modulationIndex = modulationIndex;
  }

  process(_inputs, [output], { detune }) {
    const channel = output[0];
    for (let index = 0; index < channel.length; index++) {
      const frame = currentFrame + index;
      while (this.notes[this.next]?.start <= frame) this.active.push(this.notes[this.next++]);
      const pitchScale = 2 ** ((detune[index] ?? detune[0]) / 1200);
      let sum = 0;
      for (let voice = this.active.length - 1; voice >= 0; voice--) {
        const note = this.active[voice];
        if (frame >= note.end) { this.active.splice(voice, 1); continue; }
        const envelope = Math.min(1, (frame - note.start) / note.attack, (note.end - frame) / note.release);
        sum += this.sample(note.phase, this.ratio, this.modulationIndex) * envelope * note.level;
        note.phase += note.increment * pitchScale;
      }
      channel[index] = sum;
    }
    return this.next < this.notes.length || this.active.length > 0;
  }
}

registerProcessor('muse-wasm-fm', MuseFmProcessor);
