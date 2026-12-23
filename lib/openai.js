import { request } from 'node:https';
import { RequestError } from './http.js';

const api = 'https://api.openai.com/v1';
export const transcriptionModel = 'gpt-transcribe';
export const noteModel = process.env.OPENAI_NOTE_MODEL?.trim() || 'gpt-6-luna';
// Optional: none, minimal, low, medium, high, or xhigh. Lower effort uses fewer hidden reasoning tokens.
export const reasoningEffort = process.env.OPENAI_REASONING_EFFORT?.trim() || '';

// Sends a POST with node:https. The built-in fetch stops waiting for response headers after
// 300 seconds, which cut off long speaker-labeling and drafting requests before OpenAI replied.
function post(url, headers, payload, signal) {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { method: 'POST', headers: { ...headers, 'Content-Length': payload.length }, signal }, incoming => {
      const chunks = [];
      incoming.on('data', chunk => chunks.push(chunk));
      incoming.on('end', () => resolve({ status: incoming.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      incoming.on('error', reject);
    });
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
}

async function call(path, key, body, signal, timeout = 240_000) {
  if (!key) throw new RequestError(400, 'Add an OpenAI API key in Settings first.');
  const headers = { Authorization: `Bearer ${key}` };
  let payload;
  if (body instanceof FormData) {
    const encoded = new Response(body);
    headers['Content-Type'] = encoded.headers.get('content-type');
    payload = Buffer.from(await encoded.arrayBuffer());
  } else {
    headers['Content-Type'] = 'application/json';
    payload = Buffer.from(JSON.stringify(body));
  }
  const timer = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await post(api + path, headers, payload, AbortSignal.any([signal, timer]));
  } catch (error) {
    if (signal.aborted) throw error;
    if (timer.aborted) {
      throw new RequestError(504, `OpenAI did not finish within ${Math.round(timeout / 60_000)} minutes. Try again, or use a shorter recording.`);
    }
    throw new RequestError(502, 'Could not reach OpenAI. Check the internet connection and try again.');
  }
  response.ok = response.status >= 200 && response.status < 300;
  response.json = () => {
    try {
      return JSON.parse(response.text);
    } catch {
      throw new RequestError(502, 'OpenAI returned an unreadable response. Please try again.');
    }
  };
  if (!response.ok) {
    if (response.status === 401) throw new RequestError(401, 'OpenAI rejected the API key. Update it in Settings.');
    if (response.status === 403 || response.status === 404) {
      throw new RequestError(502, 'The OpenAI project could not access the selected model. Check your project settings.');
    }
    if (response.status === 429) {
      throw new RequestError(429, 'OpenAI reached a rate or usage limit. Check the project billing and limits before retrying.');
    }
    throw new RequestError(502, 'OpenAI could not process this request. Try again with a supported recording or a shorter transcript.');
  }
  return response.json();
}

export async function transcribe(key, data, name, signal) {
  const body = new FormData();
  body.set('model', transcriptionModel);
  body.set('file', new Blob([data], { type: name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg' }), name);
  body.set('prompt', 'Return the actual dialogue verbatim in the original spoken language. Preserve the order of speech, exact wording, negations, and medication names. Start a new paragraph when a change of speaker is clear. Avoid adding speaker identities, commentary, or summaries. Mark unintelligible speech as [inaudible] and leave silent audio blank.');
  const result = await call('/audio/transcriptions', key, body, signal);
  if (typeof result.text !== 'string') throw new RequestError(502, 'OpenAI returned an unreadable transcript.');
  return result.text.trim();
}

// Speaker labeling replies only after the whole recording is processed, about a third of its
// length in testing (6.5 minutes for 21 minutes of audio), so the wait scales with the recording.
export function transcribeWithSpeakers(key, data, model, signal, seconds = 0) {
  const timeout = Math.round(Math.max(600, (Number.isFinite(seconds) ? seconds : 7200) * 0.75 + 300) * 1000);
  const body = new FormData();
  body.set('model', model);
  body.set('file', new Blob([data], { type: 'audio/webm' }), 'recording.webm');
  body.set('response_format', 'diarized_json');
  body.set('chunking_strategy', 'auto');
  return call('/audio/transcriptions', key, body, signal, timeout);
}

export async function structuredResponse(key, instructions, input, schema, signal, name = 'dshs_evaluation',
  { maxTokens = 16_000, timeout = 240_000 } = {}) {
  const result = await call('/responses', key, {
    model: noteModel,
    instructions,
    input,
    store: false,
    max_output_tokens: maxTokens,
    ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    text: { format: { type: 'json_schema', name, strict: true, schema } },
  }, signal, timeout);
  const output = (result.output ?? []).flatMap(item => item.content ?? [])
    .filter(item => item.type === 'output_text').map(item => item.text).join('');
  if (result.status === 'incomplete' && result.incomplete_details?.reason === 'max_output_tokens') {
    throw new RequestError(502, 'The evaluation draft ran past the output limit. Try again, or shorten the transcript.');
  }
  if (result.status !== 'completed' || !output) {
    throw new RequestError(502, 'OpenAI did not return a complete result. Review the transcript and try again.');
  }
  try {
    const usage = result.usage ?? {};
    console.log(`[${name}] ${noteModel}${reasoningEffort ? ' (' + reasoningEffort + ' effort)' : ''}: ` +
      `${usage.input_tokens ?? '?'} input, ${usage.output_tokens ?? '?'} output tokens ` +
      `(${usage.output_tokens_details?.reasoning_tokens ?? '?'} reasoning)`);
    return Object.defineProperty(JSON.parse(output), 'usage', { value: usage, enumerable: false });
  } catch {
    throw new RequestError(502, 'OpenAI returned an unreadable result. Please try again.');
  }
}

// Shared HTTPS transport, reused by the Claude adapter (lib/claude.js).
export { post as postRequest };
