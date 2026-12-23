import { RequestError } from './http.js';
import { postRequest } from './openai.js';

const api = 'https://api.anthropic.com/v1';
export const claudeNoteModel = process.env.CLAUDE_NOTE_MODEL?.trim() || 'claude-sonnet-5-5';

const allowedEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const requestedEffort = process.env.CLAUDE_REASONING_EFFORT?.trim().toLowerCase();
export const claudeEffort = allowedEfforts.has(requestedEffort) ? requestedEffort : 'low';
if (requestedEffort && !allowedEfforts.has(requestedEffort)) {
  console.warn(`[claude] Ignoring invalid CLAUDE_REASONING_EFFORT "${requestedEffort}"; using "low".`);
}

// Sends one Messages API request with Anthropic-style error mapping. The transport is injectable
// so tests can exercise request shaping and response parsing without network calls.
async function callClaude(key, body, signal, timeout = 240_000, transport = postRequest) {
  if (!key) {
    throw new RequestError(400, 'Add an Anthropic API key in Settings first, or set ANTHROPIC_API_KEY.');
  }
  const headers = {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json',
  };
  const payload = Buffer.from(JSON.stringify(body));
  const timer = AbortSignal.timeout(timeout);
  let response;
  try {
    response = await transport(`${api}/messages`, headers, payload, AbortSignal.any([signal, timer]));
  } catch (error) {
    if (signal.aborted) throw error;
    if (timer.aborted) {
      throw new RequestError(504, `Claude did not finish within ${Math.round(timeout / 60_000)} minutes. Try again, or use a shorter transcript.`);
    }
    throw new RequestError(502, 'Could not reach Claude. Check the internet connection and try again.');
  }
  let parsed;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    throw new RequestError(502, 'Claude returned an unreadable response. Please try again.');
  }
  if (response.status >= 200 && response.status < 300) return parsed;
  // Anthropic error bodies carry a short problem description; log status/type only, never PHI payloads.
  console.error(`[claude] request failed (${response.status}): ${parsed?.error?.type ?? 'unknown error'}`);
  if (response.status === 401) throw new RequestError(401, 'Anthropic rejected the API key. Update it in Settings.');
  if (response.status === 403 || response.status === 404) {
    throw new RequestError(502, 'The Anthropic project could not access the selected model. Check your project settings.');
  }
  if (response.status === 429) {
    throw new RequestError(429, 'Claude reached a rate or usage limit. Check the project billing and limits before retrying.');
  }
  throw new RequestError(502, 'Claude could not process this request. Try again, or shorten the transcript.');
}

// Drafts the structured evaluation with Claude. Same contract as the OpenAI structuredResponse:
// instructions + JSON input in, parsed JSON object out with a non-enumerable normalised `usage`.
export async function claudeStructuredResponse(key, instructions, input, schema, signal,
  name = 'dshs_evaluation', { maxTokens = 16_000, timeout = 240_000, transport = postRequest } = {}) {
  const result = await callClaude(key, {
    model: claudeNoteModel,
    max_tokens: maxTokens,
    system: instructions,
    messages: [{ role: 'user', content: input }],
    output_config: {
      effort: claudeEffort,
      format: { type: 'json_schema', schema },
    },
  }, signal, timeout, transport);

  const output = (result.content ?? [])
    .filter(item => item.type === 'text')
    .map(item => item.text)
    .join('');
  if (result.stop_reason === 'max_tokens') {
    throw new RequestError(502, 'The evaluation draft ran past the output limit. Try again, or shorten the transcript.');
  }
  if (!output || !['end_turn', 'stop_sequence'].includes(result.stop_reason)) {
    throw new RequestError(502, 'Claude did not return a complete result. Review the transcript and try again.');
  }
  try {
    const usage = result.usage ?? {};
    const normalized = {
      input_tokens: usage.input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
    };
    console.log(`[${name}] ${claudeNoteModel} (${claudeEffort} effort): ` +
      `${normalized.input_tokens} input, ${normalized.output_tokens} output tokens`);
    return Object.defineProperty(JSON.parse(output), 'usage', { value: normalized, enumerable: false });
  } catch {
    throw new RequestError(502, 'Claude returned an unreadable result. Please try again.');
  }
}
