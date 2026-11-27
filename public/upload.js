// Transcribes an uploaded recording when the server has no FFmpeg, as on Vercel. The browser
// decodes the file to 16 kHz mono and sends it in one-minute pieces, each about 1.9 MB, which
// stays under Vercel's 4.5 MB request limit. Pieces end at the quietest moment near the cut so
// words are rarely split.
const rate = 16_000;
const pieceSeconds = 60;
const maxSeconds = 2 * 60 * 60;
const parallel = 3;

async function decode(file) {
  let audio;
  try {
    audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('This file could not be read as audio in the browser. Try an MP3, WAV, M4A, or WebM recording.');
  }
  if (audio.duration > maxSeconds) throw new Error('Recordings are limited to two hours.');
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let index = 0; index < data.length; index++) mono[index] += data[index] / audio.numberOfChannels;
  }
  return mono;
}

function boundaries(samples) {
  const size = rate * pieceSeconds, search = rate * 4, window = rate / 10;
  const pieces = [];
  for (let start = 0; start < samples.length;) {
    let end = Math.min(samples.length, start + size);
    if (end < samples.length) {
      let quietest = Infinity;
      for (let at = end - search; at + window <= end; at += window / 2) {
        let energy = 0;
        for (let index = at; index < at + window; index++) energy += samples[index] * samples[index];
        if (energy < quietest) {
          quietest = energy;
          end = at + window / 2;
        }
      }
    }
    pieces.push([start, end]);
    start = end;
  }
  return pieces;
}

function pcm(samples, start, end) {
  const out = new Int16Array(end - start);
  for (let index = start; index < end; index++) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    out[index - start] = value * (value < 0 ? 32768 : 32767);
  }
  return out;
}

// send(pcm, rate, signal) returns the text for one piece. progress(done, total, text) reports
// the transcript so far, in order. Returns the full transcript.
export async function transcribeInPieces(file, { send, progress, signal }) {
  const samples = await decode(file);
  const pieces = boundaries(samples);
  const texts = new Array(pieces.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < pieces.length) {
      const index = next++;
      const audio = pcm(samples, ...pieces[index]);
      try {
        texts[index] = await send(audio, rate, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        texts[index] = await send(audio, rate, signal);
      }
      done++;
      const ready = texts.findIndex(text => text === undefined);
      progress(done, pieces.length, texts.slice(0, ready === -1 ? texts.length : ready).filter(Boolean).join('\n\n'));
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, pieces.length) }, worker));
  return texts.filter(Boolean).join('\n\n');
}
