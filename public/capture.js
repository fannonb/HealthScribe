class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(Math.round(sampleRate / 4));
    this.length = 0;
    this.active = true;
    this.port.onmessage = () => {
      this.active = false;
      this.flush();
      this.port.postMessage('finished');
    };
  }

  flush() {
    if (!this.length) return;
    const chunk = this.length === this.buffer.length ? this.buffer : this.buffer.slice(0, this.length);
    this.port.postMessage(chunk, [chunk.buffer]);
    this.buffer = new Int16Array(Math.round(sampleRate / 4));
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!this.active || !channel) return true;
    for (const sample of channel) {
      const clamped = Math.max(-1, Math.min(1, sample));
      this.buffer[this.length++] = clamped * (clamped < 0 ? 32768 : 32767);
      if (this.length === this.buffer.length) this.flush();
    }
    return true;
  }
}

registerProcessor('scribe-capture', Capture);
