// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {setActiveLanguage} from '../i18n-core.js';
import {UpstreamError, httpFailure, normalizeUsage, readAnswer, readErrorBody, sseLines} from './stream.js';

setActiveLanguage('en');
const encoder = new TextEncoder();
const bodyOf = (...chunks) => new ReadableStream({start(controller) {
  for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
  controller.close();
}});
const sse = (...events) => events.map(event => (typeof event === 'string' ? event : 'data: ' + JSON.stringify(event)) + '\n\n').join('');
const response = (text, type = 'text/event-stream') => ({headers: new Headers({'content-type': type}), body: bodyOf(text)});
const code = expected => error => error instanceof UpstreamError && error.code === expected;

test('a responses stream ends with the canonical text and its usage', async () => {
  const texts = [];
  const progress = [];
  const result = await readAnswer(response(sse({type: 'response.reasoning_summary_text.delta', delta: 'thinking'},
    {type: 'response.output_text.delta', delta: '4'}, {type: 'response.output_text.delta', delta: '2'},
    {type: 'response.completed', response: {status: 'completed', model: 'gpt-6-astra',
      output: [{type: 'message', content: [{type: 'output_text', text: '42'}]}],
      usage: {input_tokens: 279, output_tokens: 1230, input_tokens_details: {cached_tokens: 0}, output_tokens_details: {reasoning_tokens: 924}}}})),
    {onText: value => texts.push(value), onProgress: value => progress.push(value.reasoningEvents)});
  assert.deepEqual(result, {text: '42', actualModel: 'gpt-6-astra', finishReason: 'completed',
    usage: {input_tokens: 279, output_tokens: 1230, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_tokens: 924}});
  assert.deepEqual(texts, ['4', '2', null, '42']); // null: the completed event replaced the deltas with its own text
  assert.deepEqual(progress, [1]);
});

test('a chat stream reads deltas, takes usage from the trailing chunk and stops at [DONE]', async () => {
  const result = await readAnswer(response(sse(
    {model: 'deepseek-v5', choices: [{delta: {role: 'assistant', content: ''}, finish_reason: null}]},
    {model: 'deepseek-v5', choices: [{delta: {content: '你'}, finish_reason: null}]},
    {model: 'deepseek-v5', choices: [{delta: {content: '好'}, finish_reason: 'stop'}]},
    {model: 'deepseek-v5', choices: [], usage: {prompt_tokens: 5, completion_tokens: 7, completion_tokens_details: {reasoning_tokens: 2}, total_tokens: 12}},
    'data: [DONE]\n\n', 'data: {"model":"never","choices":[{"delta":{"content":"x"}}]}\n\n')));
  assert.deepEqual(result, {text: '你好', actualModel: 'deepseek-v5', finishReason: 'stop',
    usage: {input_tokens: 5, output_tokens: 7, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_tokens: 2, total_tokens: 12}});
});

test('an anthropic stream merges usage across its start and delta events', async () => {
  const result = await readAnswer(response(sse(
    {type: 'message_start', message: {model: 'claude-sonnet-5-5', usage: {input_tokens: 3, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0}}},
    {type: 'content_block_delta', delta: {type: 'thinking_delta', thinking: '…'}},
    {type: 'content_block_delta', delta: {type: 'text_delta', text: 'hi'}},
    {type: 'message_delta', delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 6}},
    {type: 'message_stop'})));
  assert.equal(result.text, 'hi');
  assert.equal(result.actualModel, 'claude-sonnet-5-5');
  assert.deepEqual(result.usage, {input_tokens: 3, output_tokens: 6, cached_input_tokens: 0, cache_creation_input_tokens: 0});
});

test('a gemini stream leaves thoughts out of the text but counts them', async () => {
  const result = await readAnswer(response(sse({modelVersion: 'gemini-3-pro',
    candidates: [{content: {parts: [{thought: true, text: 'private'}, {text: 'answer'}]}, finishReason: 'STOP'}],
    usageMetadata: {promptTokenCount: 11, candidatesTokenCount: 4, thoughtsTokenCount: 6, totalTokenCount: 21}})));
  assert.deepEqual(result, {text: 'answer', actualModel: 'gemini-3-pro', finishReason: 'STOP',
    usage: {input_tokens: 11, output_tokens: 10, cached_input_tokens: 0, reasoning_tokens: 6, total_tokens: 21}});
});

test('a stream that never says it finished is an interruption, whatever the protocol', async () => {
  await assert.rejects(readAnswer(response(sse({choices: [{delta: {content: 'partial'}, finish_reason: null}]}))), code('STREAM_INTERRUPTED'));
  await assert.rejects(readAnswer(response(sse({choices: [{delta: {content: 'partial'}}]}, 'data: [DONE]\n\n'))), code('STREAM_INTERRUPTED'));
  await assert.rejects(readAnswer(response(sse({type: 'content_block_delta', delta: {type: 'text_delta', text: 'partial'}}, {type: 'message_stop'}))), code('STREAM_INTERRUPTED'));
  await assert.rejects(readAnswer(response(sse({candidates: [{content: {parts: [{text: 'partial'}]}}]}))), code('STREAM_INTERRUPTED'));
  await assert.rejects(readAnswer(response(sse({type: 'response.output_text.delta', delta: 'partial'}))), code('STREAM_INTERRUPTED'));
  await assert.rejects(readAnswer(response('')), code('STREAM_INTERRUPTED'));
});

test('an early end is reported with the reason the upstream gave', async () => {
  const cases = [
    [{choices: [{delta: {content: 'x'}, finish_reason: 'length'}]}, 'data: [DONE]\n\n'],
    [{candidates: [{content: {parts: []}, finishReason: 'MAX_TOKENS'}]}],
    [{candidates: [{content: {parts: []}, finishReason: 'SAFETY'}]}],
    [{type: 'message_delta', delta: {stop_reason: 'max_tokens'}}, {type: 'message_stop'}],
    [{type: 'response.completed', response: {status: 'incomplete', output: []}}],
  ];
  for (const events of cases) await assert.rejects(readAnswer(response(sse(...events))), code('INCOMPLETE_RESPONSE'));
  await assert.rejects(readAnswer(response(sse({choices: [{delta: {}, finish_reason: 'length'}]}))), error => error.detail === 'length');
  await assert.rejects(readAnswer(response(sse({candidates: [{content: {parts: []}, finishReason: 'SAFETY'}]}))), error => error.detail === 'SAFETY');
});

test('failure events inside a 200 stream are failures', async () => {
  await assert.rejects(readAnswer(response(sse({type: 'response.failed', response: {error: {message: 'boom'}}}))), error => error.code === 'UPSTREAM_RESPONSE_ERROR' && error.detail === 'boom');
  await assert.rejects(readAnswer(response(sse({type: 'error', error: {type: 'overloaded_error', message: 'Overloaded'}}))), error => error.code === 'UPSTREAM_RESPONSE_ERROR' && error.detail === 'Overloaded');
  await assert.rejects(readAnswer(response(sse({error: 'plain'}))), code('UPSTREAM_RESPONSE_ERROR'));
  await assert.rejects(readAnswer(response(sse({promptFeedback: {blockReason: 'SAFETY'}, candidates: []}))), code('UPSTREAM_RESPONSE_ERROR'));
});

test('keep-alive comments, event names and unparsable lines are ignored', async () => {
  const result = await readAnswer(response(': ping\r\n\r\nevent: message\r\ndata: not-json\r\n\r\n' + sse({choices: [{delta: {content: 'ok'}, finish_reason: 'stop'}]}) + 'data: [DONE]\n\n'));
  assert.equal(result.text, 'ok');
});

test('a multibyte character split across two network chunks survives', async () => {
  const bytes = encoder.encode('data: 你好\n\n');
  const lines = [];
  for await (const line of sseLines(bodyOf(bytes.slice(0, 8), bytes.slice(8)))) lines.push(line);
  assert.deepEqual(lines, ['data: 你好', '']);  // the blank line that closes the event is part of the framing
});

test('an aborted stream surfaces the abort itself, for the caller to label as stopped', {timeout: 5000}, async () => {
  // fetch errors the body stream when its signal fires; the rejection must pass through untouched
  const body = new ReadableStream({start(controller) {
    controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"a"}}}]}\n\n'));
    setTimeout(() => controller.error(new DOMException('The user aborted a request.', 'AbortError')), 5);
  }});
  await assert.rejects(readAnswer({headers: new Headers(), body}), error => error.name === 'AbortError');
});

test('a relay answering with one JSON document is read the same way', async () => {
  const json = value => response(JSON.stringify(value), 'application/json; charset=utf-8');
  assert.deepEqual(await readAnswer(json({status: 'completed', model: 'gpt-6-astra', output: [{type: 'message', content: [{type: 'output_text', text: 'whole'}]}], usage: {input_tokens: 1, output_tokens: 2}})),
    {text: 'whole', actualModel: 'gpt-6-astra', usage: {input_tokens: 1, output_tokens: 2, cached_input_tokens: 0, cache_creation_input_tokens: 0}, finishReason: 'completed'});
  assert.equal((await readAnswer(json({model: 'deepseek-v5', choices: [{message: {content: 'chat whole'}, finish_reason: 'stop'}], usage: {prompt_tokens: 1, completion_tokens: 2}}))).text, 'chat whole');
  assert.equal((await readAnswer(json({type: 'message', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{type: 'text', text: 'messages whole'}]}))).text, 'messages whole');
  assert.deepEqual(await readAnswer(json({modelVersion: 'gemini-3-pro', candidates: [{content: {parts: [{text: 'gemini whole'}]}, finishReason: 'STOP'}], usageMetadata: {promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 0, totalTokenCount: 3}})),
    {text: 'gemini whole', actualModel: 'gemini-3-pro', usage: {input_tokens: 1, output_tokens: 2, cached_input_tokens: 0, reasoning_tokens: 0, total_tokens: 3}, finishReason: 'completed'});
  await assert.rejects(readAnswer(json({choices: [{message: {content: 'cut'}, finish_reason: 'length'}]})), code('INCOMPLETE_RESPONSE'));
  await assert.rejects(readAnswer(json({status: 'failed', error: {message: 'nope'}})), code('UPSTREAM_RESPONSE_ERROR'));
  await assert.rejects(readAnswer(json([1, 2])), code('INVALID_RESPONSE'));
  await assert.rejects(readAnswer(response('<html>edge page</html>', 'application/json')), code('INVALID_RESPONSE'));
  await assert.rejects(readAnswer(json({status: 'completed', output: []})), code('EMPTY_RESPONSE'));
});

test('an answer with no text is empty, not a pass', async () => {
  await assert.rejects(readAnswer(response(sse({choices: [{delta: {}, finish_reason: 'stop'}]}, 'data: [DONE]\n\n'))), code('EMPTY_RESPONSE'));
});

test('usage fields line up across protocols: output includes reasoning, reasoning is reported apart', () => {
  assert.deepEqual(normalizeUsage({prompt_tokens: 10, completion_tokens: 5}), {input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, cache_creation_input_tokens: 0});
  assert.deepEqual(normalizeUsage({input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4, cache_creation_input_tokens: 2, cache_creation: {ephemeral_1h_input_tokens: 2}}), {input_tokens: 10, output_tokens: 5, cached_input_tokens: 4, cache_creation_input_tokens: 2});
  assert.deepEqual(normalizeUsage({prompt_tokens: '10', completion_tokens: 'x'}, 'openai'), {input_tokens: 10, cached_input_tokens: 0, cache_creation_input_tokens: 0});
  assert.deepEqual(normalizeUsage(null), {});
  assert.deepEqual(normalizeUsage('usage: 5'), {});
});

test('an HTTP status becomes a titled, hinted failure; only the gateway JSON is quoted', () => {
  const limited = httpFailure(429, '{"error":{"message":"rate limited","type":"rate_limit"}}');
  assert.deepEqual(limited, {code: 'HTTP_429', status: 429, titleKey: 'self.fail.rateLimited', hintKey: 'self.fail.rateLimitedHint', detail: 'rate limited'});
  assert.equal(httpFailure(401, '').titleKey, 'self.fail.unauthorized');
  assert.equal(httpFailure(403, '{"message":"blocked by policy"}').detail, 'blocked by policy');
  assert.equal(httpFailure(404, '{"error":"model not found"}').detail, 'model not found');
  assert.equal(httpFailure(502, '<html><body>502 Bad Gateway</body></html>').detail, '');
  assert.equal(httpFailure(502, '').titleKey, 'self.fail.upstream');
  assert.equal(httpFailure(524, '').titleKey, 'self.fail.timeout');
  assert.equal(httpFailure(418, '').code, 'HTTP_418');
  assert.equal(httpFailure(418, '').titleKey, 'self.fail.rejected');
});

test('an error body is read only up to a small limit', async () => {
  assert.equal(await readErrorBody({body: bodyOf(encoder.encode('x'.repeat(20_000)))}).then(text => text.length), 16_384);
  assert.equal(await readErrorBody({}), '');
});
