const segmentSeconds = 12;
const maxSeconds = 2 * 60 * 60;
// Call-style processing is off. Echo cancellation removes any voice played through this
// computer's speakers, such as a telephone or telehealth client on speaker, and noise
// suppression can clip quiet or distant speech. Automatic gain stays on for distant voices.
const microphoneSettings = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true };

// Reports the microphone's loudness (root mean square, 0 to 1) about 11 times a second.
// Returns a function that stops measuring.
function levelMeter(stream, level) {
  if (!level || !window.AudioContext) return () => {};
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  void context.resume();
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    level(Math.sqrt(sum / samples.length));
  }, 90);
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    void context.close();
  };
}

export async function microphoneForSpeakers({ update, stopped, level, limitSeconds = maxSeconds }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder?.isTypeSupported('audio/webm;codecs=opus')) {
    throw new Error('Audio speaker mode needs microphone recording support in Edge or Chrome.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneSettings, video: false });
  const stopMeter = levelMeter(stream, level);
  const release = () => {
    stopMeter();
    stream.getTracks().forEach(track => track.stop());
  };
  let recorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 24_000 });
    recorder.start(1000);
  } catch (error) {
    release();
    throw error;
  }
  const chunks = [];
  const startedAt = performance.now();
  let failure = '', disposed = false;
  function stop() {
    if (recorder.state === 'recording') recorder.stop();
  }
  const timer = setInterval(() => {
    const seconds = (performance.now() - startedAt) / 1000;
    update(seconds);
    if (seconds >= Math.min(maxSeconds, limitSeconds)) stop();
  }, 250);
  recorder.addEventListener('dataavailable', event => {
    if (!disposed && event.data.size) chunks.push(event.data);
  });
  recorder.addEventListener('error', () => { failure = 'The microphone stopped unexpectedly.'; });
  recorder.addEventListener('stop', () => {
    clearInterval(timer);
    release();
    if (!disposed) stopped(new Blob(chunks, { type: recorder.mimeType }), failure);
    chunks.length = 0;
  }, { once: true });
  return {
    stop,
    dispose() {
      disposed = true;
      clearInterval(timer);
      stop();
      release();
      chunks.length = 0;
    },
  };
}

export async function microphone({ send, update, stopped, level }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
    throw new Error('Microphone recording needs a recent browser on the local app address.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneSettings, video: false });
  let context;
  try {
    context = new AudioContext({ sampleRate: 24000 });
    await context.audioWorklet.addModule('/capture.js');
    await context.resume();
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    await context?.close();
    throw error;
  }
  const stopMeter = levelMeter(stream, level);
  const rate = context.sampleRate;
  const source = context.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(context, 'scribe-capture', { channelCount: 1, channelCountMode: 'explicit' });
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(capture).connect(silent).connect(context.destination);

  const segments = [];
  let current = new Int16Array(rate * segmentSeconds);
  let used = 0, total = 0, cursor = 0, started = true, stopping = false;
  let draining;
  let finish;
  let controller;
  function report() {
    const failures = segments.filter(segment => segment.error);
    const text = segments.some(segment => segment.text)
      ? segments.map(segment => segment.error ? '[Audio segment unavailable]' : segment.text).filter(Boolean).join('\n\n') : '';
    update({
      text,
      seconds: total / rate,
      failed: failures.length,
      pending: segments.length - cursor + (controller ? 1 : 0),
      active: started,
      error: failures[0]?.error,
    });
  }

  async function drain() {
    while (cursor < segments.length) {
      const segment = segments[cursor++];
      if (!segment.data || segment.error) continue;
      try {
        controller = new AbortController();
        segment.text = await send(segment.data, rate, controller.signal);
        segment.data = null;
      } catch (error) {
        segment.error = error.message;
      } finally {
        controller = undefined;
      }
      report();
    }
  }

  function startDrain() {
    draining ??= drain().finally(() => { draining = undefined; });
    return draining;
  }

  function flush() {
    if (!used) return;
    segments.push({ data: current.slice(0, used) });
    current = new Int16Array(rate * segmentSeconds);
    used = 0;
    startDrain();
  }

  async function stop(reason) {
    if (stopping || !started) return;
    stopping = true;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 500);
      finish = () => { clearTimeout(timer); resolve(); };
      capture.port.postMessage('stop');
    });
    capture.port.onmessage = null;
    stopMeter();
    stream.getTracks().forEach(track => track.stop());
    await context.close();
    started = false;
    flush();
    report();
    await draining;
    stopped(reason);
  }

  capture.port.onmessage = ({ data }) => {
    if (data === 'finished') {
      finish?.();
      return;
    }
    for (let offset = 0; offset < data.length;) {
      const size = Math.min(data.length - offset, current.length - used);
      current.set(data.subarray(offset, offset + size), used);
      offset += size;
      used += size;
      total += size;
      if (used === current.length) flush();
    }
    report();
    if (total >= maxSeconds * rate) void stop('Two-hour recording limit reached.');
    if (segments.length - cursor > 10 || segments.filter(segment => segment.error).length >= 10) {
      void stop('Recording stopped because audio segments could not be processed. Retry the missing audio.');
    }
  };
  for (const track of stream.getTracks()) {
    track.addEventListener('ended', () => void stop('The microphone disconnected.'), { once: true });
  }

  return {
    stop,
    async retry() {
      cursor = 0;
      for (const segment of segments) segment.error = null;
      report();
      await startDrain();
    },
    dispose() {
      capture.port.onmessage = null;
      stopMeter();
      stream.getTracks().forEach(track => track.stop());
      if (context.state !== 'closed') void context.close();
      segments.length = 0;
      controller?.abort();
    },
  };
}
