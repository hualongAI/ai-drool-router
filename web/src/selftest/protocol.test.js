// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CUSTOM_INSTRUCTIONS, autoProtocol, buildRequest, extractDocument, previewDocument, requestInstructions} from './protocol.js';

// Written by scripts/selftest_reference_requests.py from the worker's own builder, fake credentials only.
const reference = JSON.parse(readFileSync(new URL('./fixtures/probe-requests.json', import.meta.url), 'utf8'));
const REQUEST_ID = '0f5b1a2c-3d4e-4f50-9a61-7c8d9e0f1a2b';
const KEY = 'sk-fixture-key-0000000000000000';
const PROMPT = '题面 fixture';
const RAW = '作答说明 fixture';
const pathOf = url => new URL(url).pathname + new URL(url).search;
const MODELS = {'responses': 'gpt-6-astra', 'responses-default': 'gpt-6-astra', chat: 'gpt-6-astra', messages: 'claude-sonnet-5-5', gemini: 'gemini-3-pro'};
const build = (name, effort, protocol = name.split('-')[0]) => buildRequest({key: KEY, model: MODELS[name], protocol, effort,
  prompt: PROMPT, instructions: requestInstructions(RAW, REQUEST_ID), requestId: REQUEST_ID, kind: name === 'messages' ? 'drawing' : 'custom'});

test('the fresh-request prefix is the one the board sends', () => {
  assert.equal(requestInstructions(RAW, REQUEST_ID), reference.responses.payload.instructions);
});

test('a responses request is the board request, field for field', () => {
  const mine = build('responses', 'medium');
  assert.equal(mine.wire, 'responses');
  assert.equal(mine.path, pathOf(reference.responses.url));
  assert.deepEqual(mine.body, reference.responses.payload);
  for (const name of ['Authorization', 'Accept', 'Content-Type', 'X-Client-Request-Id', 'Cache-Control', 'Pragma']) {
    assert.equal(mine.headers[name], reference.responses.headers[name], name);
  }
});

test('a chat request is the board request plus the usage flag a stream needs to report tokens', () => {
  const mine = build('chat', 'high');
  assert.equal(mine.wire, 'chat');
  assert.equal(mine.path, pathOf(reference.chat.url));
  assert.deepEqual(mine.body, {...reference.chat.payload, stream_options: {include_usage: true}});
  assert.equal(mine.headers.Authorization, reference.chat.headers.Authorization);
});

test('a gemini request is the board request, field for field', () => {
  const mine = build('gemini', 'low');
  assert.equal(mine.wire, 'gemini');
  assert.equal(mine.path, pathOf(reference.gemini.url));
  assert.deepEqual(mine.body, reference.gemini.payload);
  assert.equal(mine.headers['x-goog-api-key'], reference.gemini.headers['x-goog-api-key']);
  assert.equal(mine.headers.Authorization, undefined);
});

test('a messages request keeps the board contract and drops what only the worker sends', () => {
  const mine = build('messages', 'high');
  const board = reference.messages;
  assert.equal(mine.wire, 'messages');
  assert.equal(mine.path, '/v1/messages');
  assert.equal(mine.headers['x-api-key'], board.headers['x-api-key']);
  assert.equal(mine.headers['anthropic-version'], board.headers['anthropic-version']);
  assert.equal(mine.body.max_tokens, board.payload.max_tokens);
  assert.equal(mine.body.max_tokens, 32768);
  assert.deepEqual(mine.body.output_config, board.payload.output_config);
  assert.deepEqual(mine.body.messages, board.payload.messages);
  // one system block with the answer contract: no client identity and no device metadata from a visitor's browser
  assert.deepEqual(mine.body.system, [board.payload.system[1]]);
  assert.equal(mine.body.metadata, undefined);
});

test('the default effort sends no effort at all, for every protocol', () => {
  assert.equal(build('responses', 'default').body.reasoning, undefined);
  assert.equal(build('chat', 'default').body.reasoning_effort, undefined);
  assert.equal(build('messages', 'default').body.output_config, undefined);
  assert.equal(build('gemini', 'default').body.generationConfig.thinkingConfig, undefined);
  assert.equal(build('responses', undefined).body.reasoning, undefined);
});

test('an answer that is not a drawing gets the smaller output budget', () => {
  assert.equal(buildRequest({key: KEY, model: 'claude-sonnet-5-5', protocol: 'messages', prompt: PROMPT, instructions: RAW, requestId: REQUEST_ID}).body.max_tokens, 8192);
});

test('the key travels in a header and never in the body', () => {
  for (const name of ['responses', 'chat', 'messages', 'gemini']) {
    const mine = build(name, 'medium');
    assert.equal(JSON.stringify(mine.body).includes(KEY), false, name);
    assert.equal(JSON.stringify(mine).split(KEY).length - 1, 1, name);
  }
});

test('a model name cannot break the gemini path', () => {
  assert.equal(buildRequest({key: KEY, model: 'gemini-3 pro?x=1', protocol: 'gemini', prompt: PROMPT, instructions: RAW, requestId: REQUEST_ID}).path,
    '/v1beta/models/gemini-3%20pro%3Fx%3D1:streamGenerateContent?alt=sse');
});

test('an unknown protocol is refused before anything is sent', () => {
  assert.throws(() => buildRequest({key: KEY, model: 'gpt-6-astra', protocol: 'grpc', prompt: PROMPT, instructions: RAW, requestId: REQUEST_ID}),
    error => error.code === 'PROTOCOL_UNSUPPORTED');
});

test('auto picks the wire by model family and falls back to chat', () => {
  const table = {'gpt-6-astra': 'responses', 'o9': 'responses', 'codex-1': 'responses', 'grok-5': 'responses', 'gemini-3-pro': 'gemini',
    'claude-sonnet-5-5': 'messages', 'kiro-opus': 'messages', 'fable-5-2': 'messages', 'mythos-52': 'messages',
    'deepseek-v5': 'chat', 'kimi-k4': 'chat', 'qwen4-max': 'chat', 'carbon': 'chat', '': 'chat'};
  for (const [model, wire] of Object.entries(table)) assert.equal(autoProtocol(model), wire, model);
});

test('custom questions only ask for a final-answer line when there is a reference to compare', () => {
  assert.match(CUSTOM_INSTRUCTIONS.final, /最终答案/);
  assert.doesNotMatch(CUSTOM_INSTRUCTIONS.plain, /最终答案/);
});

test('a whole HTML document is extracted on the same boundary as the board', () => {
  const html = '<!doctype html><html><body><svg></svg></body></html>';
  assert.equal(extractDocument('方案如下\n```html\n' + html + '\n```'), html);
  assert.equal(extractDocument('<html><body>cut'), '');
  assert.equal(extractDocument('no html here'), '');
});

test('the preview shows the document, or wraps a bare SVG fragment', () => {
  const html = '<!doctype html><html><body>draw</body></html>';
  assert.equal(previewDocument(html), html);
  const wrapped = previewDocument('```svg\n<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>\n```');
  assert.match(wrapped, /^<!doctype html>/);
  assert.match(wrapped, /<svg viewBox="0 0 4 4">/);
  assert.equal(previewDocument('just words'), '');
  assert.equal(previewDocument('<svg'), '');
});
