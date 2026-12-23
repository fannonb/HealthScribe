import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeStructuredResponse } from '../lib/claude.js';
import { RequestError } from '../lib/http.js';
import { structuredResponse } from '../lib/structured.js';

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: { ok: { type: 'boolean' } },
};

function stubTransport(response, captured = {}) {
  return async (url, headers, payload) => {
    captured.url = url;
    captured.headers = headers;
    captured.body = JSON.parse(payload.toString('utf8'));
    return { status: 200, text: JSON.stringify(response) };
  };
}

const okResponse = {
  content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3 },
};

test('Claude adapter shapes the Messages request and parses text + usage', async () => {
  const captured = {};
  const result = await claudeStructuredResponse(
    'sk-ant-test', 'SYSTEM-INstructions', '{"transcript":"hello"}', schema,
    new AbortController().signal, 'dshs_evaluation',
    { maxTokens: 4000, transport: stubTransport(okResponse, captured) },
  );
  assert.equal(result.ok, true);
  assert.equal(result.usage.input_tokens, 11);
  assert.equal(result.usage.output_tokens, 7);
  assert.equal(result.usage.cache_read_input_tokens, 3);
  assert.equal(JSON.stringify(result).includes('usage'), false);
  assert.match(captured.url, /api\.anthropic\.com\/v1\/messages$/);
  assert.equal(captured.headers['x-api-key'], 'sk-ant-test');
  assert.equal(captured.body.model, 'claude-sonnet-5-5');
  assert.equal(captured.body.max_tokens, 4000);
  assert.equal(captured.body.system, 'SYSTEM-INstructions');
  assert.deepEqual(captured.body.messages, [{ role: 'user', content: '{"transcript":"hello"}' }]);
  assert.deepEqual(captured.body.output_config.format, { type: 'json_schema', schema });
  assert.equal(captured.body.output_config.effort, 'low');
});

test('Claude adapter maps max_tokens stop to the draft-too-long error', async () => {
  const transport = stubTransport({ content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'max_tokens', usage: {} });
  await assert.rejects(
    claudeStructuredResponse('sk-ant-test', 's', '{}', schema, new AbortController().signal, 'dshs_evaluation', { transport }),
    error => error instanceof RequestError && error.status === 502 && /output limit/.test(error.message),
  );
});

test('Claude adapter requires a key', async () => {
  await assert.rejects(
    claudeStructuredResponse('', 's', '{}', schema, new AbortController().signal, 'dshs_evaluation', { transport: stubTransport(okResponse) }),
    error => error instanceof RequestError && error.status === 400 && /Anthropic API key/.test(error.message),
  );
});

test('dispatch routes dshs_evaluation to Claude', async () => {
  const captured = {};
  const result = await structuredResponse(
    'sk-ant-test', 's', '{}', schema, new AbortController().signal, 'dshs_evaluation',
    { transport: stubTransport(okResponse, captured) },
  );
  assert.equal(result.ok, true);
  assert.match(captured.url, /api\.anthropic\.com/);
});
