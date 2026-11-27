import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { RequestError } from './http.js';

const run = promisify(execFile);
export const maxUpload = 250 * 1024 * 1024;
export const maxDuration = 120 * 60;
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const downloader = process.env.YTDLP_PATH || 'yt-dlp';
const audioFormats = 'aac,aiff,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,mpeg,mpegts,ogg,wav';

export async function mediaTools() {
  const found = await Promise.allSettled([
    run(ffmpeg, ['-version'], { timeout: 5000, windowsHide: true }),
    run(ffprobe, ['-version'], { timeout: 5000, windowsHide: true }),
    run(downloader, ['--version'], { timeout: 5000, windowsHide: true }),
  ]);
  return {
    recordings: found[0].status === 'fulfilled' && found[1].status === 'fulfilled',
    youtube: found[2].status === 'fulfilled',
  };
}

export function youtubeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new RequestError(400, 'Enter a YouTube video link.');
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new RequestError(400, 'Enter a complete YouTube video link.');
  }
  let id;
  if (url.protocol === 'https:' && !url.username && !url.password && !url.port) {
    if (url.hostname === 'youtu.be') id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      id = url.pathname === '/watch'
        ? url.searchParams.get('v')
        : /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    }
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(id ?? '')) {
    throw new RequestError(400, 'Enter a YouTube watch, share, or Shorts link for one video.');
  }
  return `https://www.youtube.com/watch?v=${id}`;
}

async function tool(command, args, signal, timeout, message) {
  try {
    return (await run(command, args, { timeout, signal, windowsHide: true, maxBuffer: 2_000_000 })).stdout;
  } catch (error) {
    if (signal.aborted) throw error;
    if (error.code === 'ENOENT') throw new RequestError(503, `Install ${command} and make it available on PATH.`);
    throw new RequestError(422, message);
  }
}

async function saveUpload(request, path, signal) {
  const length = Number(request.headers['content-length']);
  if (length > maxUpload) {
    request.resume();
    throw new RequestError(413, 'Audio uploads are limited to 250 MB.');
  }
  let size = 0;
  await pipeline(async function* () {
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxUpload) {
        request.resume();
        throw new RequestError(413, 'Audio uploads are limited to 250 MB.');
      }
      yield chunk;
    }
  }, createWriteStream(path), { signal });
  if (!size) throw new RequestError(400, 'Choose an audio recording first.');
}

async function downloadVideo(url, folder, signal) {
  const common = ['--ignore-config', '--no-playlist', '--no-cache-dir', '--no-progress', '--no-warnings', '--js-runtimes', 'node'];
  const durationText = await tool(downloader, [...common, '--skip-download', '--print', '%(duration)s', '--', url],
    signal, 60_000, 'YouTube could not open this video. Try an accessible video or upload its audio.');
  const duration = Number(durationText.trim());
  if (!Number.isFinite(duration) || duration <= 0 || duration > maxDuration) {
    throw new RequestError(422, 'Choose a completed YouTube video under two hours.');
  }
  const target = join(folder, 'youtube.%(ext)s');
  await tool(downloader, [...common, '--no-part', '--max-filesize', '240M', '-f', 'bestaudio/best',
    '-o', target, '--', url], signal, 240_000, 'YouTube could not download the audio. Upload the original recording instead.');
  const name = (await readdir(folder)).find(file => /^youtube\.[a-z0-9]+$/i.test(file));
  if (!name) throw new RequestError(422, 'The video has no downloadable audio within the size limit.');
  return join(folder, name);
}

export async function processRecording(source, transcribe, signal, onProgress, withSpeakers = false) {
  const folder = await mkdtemp(join(tmpdir(), 'health-scribe-'));
  try {
    let input;
    if (source.url) {
      onProgress('Importing YouTube audio…');
      input = await downloadVideo(source.url, folder, signal);
    } else {
      input = join(folder, 'recording');
      await saveUpload(source.request, input, signal);
    }
    const info = await tool(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', audioFormats, '-select_streams', 'a:0',
      '-show_entries', 'stream=index:format=duration', '-of', 'json', input],
      signal, 30_000, 'This file could not be read as an audio recording.');
    const { streams, format } = JSON.parse(info);
    const duration = Number(format?.duration);
    if (!streams?.length) throw new RequestError(422, 'No audio track was found.');
    if (duration > maxDuration) throw new RequestError(422, 'Recordings are limited to two hours.');
    onProgress('Preparing audio…');
    const inputArgs = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', audioFormats,
      '-i', input, '-map', '0:a:0', '-t', String(maxDuration + 1), '-ac', '1'];
    if (withSpeakers) {
      const prepared = join(folder, 'speakers.webm');
      // Keep the recording in one request so speaker IDs are consistent across the session.
      await tool(ffmpeg, [...inputArgs, '-ar', '24000', '-c:a', 'libopus', '-b:a', '20k', '-vbr', 'off',
        '-frame_duration', '40', prepared], signal, 180_000, 'The audio could not be prepared for speaker labeling.');
      const encoded = await readFile(prepared);
      if (encoded.length >= 24_000_000) throw new RequestError(422, 'This recording is too large for speaker mode. Try a shorter recording.');
      const minutes = Number.isFinite(duration) ? Math.max(1, Math.ceil(duration / 180)) : 0;
      onProgress('Transcribing and separating speakers…' +
        (minutes ? ` This usually takes about ${minutes} minute${minutes === 1 ? '' : 's'}. Keep this page open.` : ' Keep this page open.'));
      return await transcribe(encoded, 'speakers.webm', duration);
    }
    await tool(ffmpeg, [...inputArgs, '-ar', '16000',
      '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'segment', '-segment_time', '300',
      '-reset_timestamps', '1', join(folder, 'part-%03d.mp3')],
      signal, 180_000, 'The audio could not be converted. Try an MP3, WAV, or M4A recording.');
    const parts = (await readdir(folder)).filter(name => /^part-\d+\.mp3$/.test(name)).sort();
    if (!parts.length) throw new RequestError(422, 'No audio could be extracted.');
    // Streams without a duration still encounter the conversion cap.
    if (parts.length > Math.ceil(maxDuration / 300) && !Number.isFinite(duration)) {
      throw new RequestError(422, 'Recordings are limited to two hours.');
    }
    const transcript = [];
    for (const [index, name] of parts.entries()) {
      onProgress(`Transcribing part ${index + 1} of ${parts.length}…`);
      const text = await transcribe(await readFile(join(folder, name)), name);
      if (text) transcript.push(text);
      onProgress(null, transcript.join('\n\n'));
    }
    return transcript.join('\n\n');
  } finally {
    await rm(folder, { force: true, recursive: true, maxRetries: 3, retryDelay: 150 });
  }
}

export function wave(pcm, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
