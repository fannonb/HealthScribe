import { claudeStructuredResponse } from './claude.js';
import { structuredResponse as openAiStructuredResponse } from './openai.js';

// Hybrid routing for structured calls. The evaluation draft is written by Claude
// (caller passes the Anthropic key); every other structured call (speaker-role
// suggestions) stays on the cheaper OpenAI model (caller passes the OpenAI key).
// Audio transcription/diarisation never pass through here — they stay on OpenAI.
export async function structuredResponse(key, instructions, input, schema, signal,
  name = 'dshs_evaluation', options = {}) {
  if (name === 'dshs_evaluation') {
    return claudeStructuredResponse(key, instructions, input, schema, signal, name, options);
  }
  return openAiStructuredResponse(key, instructions, input, schema, signal, name, options);
}
