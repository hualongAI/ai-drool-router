// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {setActiveLanguage} from '../i18n-core.js';
import {runSelfTest} from './run.js';
import {keyTail, listModels, listPanelKeys, looksLikeKey, normalizeKey, readEmbeddedParams} from './keys.js';
import {appendHistory, clearHistory, readHistory, removeFromHistory, HISTORY_LIMIT, HISTORY_KEY} from './history.js';

setActiveLanguage('en');
const encoder = new TextEncoder();
const bodyOf = (...chunks) => new ReadableStream({start(controller) {
  for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
  controller.close();
}});
const sse = (...events) => events.map(event => (typeof event === 'string' ? event : 'data: ' + JSON.stringify(event)) + '\n\n').join('');
const KEY = 'sk-test-key-00000000000000000000abcd';
const QUESTION = {kind: 'candy', prompt: 'q', instructions: 'answer', promptId: 'original-candy'};
const ok = text => async () => ({ok: true, status: 200, headers: new Headers({'content-type': 'text/event-stream'}), body: bodyOf(text)});
const done = sse({type: 'response.output_text.delta', delta: '最终答案：21'}, {type: 'response.completed', response: {status: 'completed', model: 'gpt-6-astra', usage: {input_tokens: 9, output_tokens: 5}}});
const run = ({signal = new AbortController().signal, ...options} = {}) => runSelfTest({key: KEY, model: 'gpt-6-astra', protocol: 'auto', effort: 'default', question: QUESTION, signal, ...options});

// ---------- keys ----------
test('a pasted key is trimmed and a Bearer prefix is tolerated', () => {
  assert.equal(normalizeKey('  Bearer sk-abc \n'), 'sk-abc');
  assert.equal(normalizeKey(undefined), '');
  assert.equal(looksLikeKey('sk-short'), false);
  assert.equal(looksLikeKey(KEY), true);
  assert.equal(keyTail(KEY), 'abcd');
});

test('embedded mode needs the panel token and one more marker of the panel', () => {
  assert.deepEqual(readEmbeddedParams('?user_id=12&token=tok&ui_mode=embedded'), {token: 'tok', userId: '12'});
  assert.deepEqual(readEmbeddedParams('?user_id=12&token=tok'), {token: 'tok', userId: '12'});
  assert.deepEqual(readEmbeddedParams('?token=tok&ui_mode=embedded'), {token: 'tok', userId: ''});
  assert.equal(readEmbeddedParams('?user_id=12'), null);
  assert.equal(readEmbeddedParams('?ui_mode=embedded'), null);
  assert.equal(readEmbeddedParams('?token=%20'), null);
});

test('the panel key list follows every page and keeps only what the picker shows', async () => {
  const calls = [];
  const fetcher = async (path, init) => {
    calls.push([path, init]);
    const page = Number(new URL(path, 'http://x').searchParams.get('page'));
    return {ok: true, status: 200, json: async () => ({code: 0, message: 'ok', data: {items: page === 1
      ? [{id: 1, key: 'k1', name: 'prod', group: {name: 'GPT'}, ip_whitelist: []}, {broken: true}]
      : [{id: 2, key: 'k2', name: '', group: null}], total: 2, page, page_size: 100, pages: 2}})};
  };
  assert.deepEqual(await listPanelKeys('jwt', fetcher), [{id: 1, key: 'k1', name: 'prod', group: 'GPT'}, {id: 2, key: 'k2', name: '', group: ''}]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '/api/v1/keys?status=active&page_size=100&page=1');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer jwt');
  assert.equal(calls[0][1].cache, 'no-store');
});

test('a valid 16-character custom panel key can load its model list', async () => {
  const customKey = 'custom_key_12345'; // Sub2API accepts custom keys from 16 characters.
  assert.equal(customKey.length, 16);
  const selected = (await listPanelKeys('jwt', async () => ({
    ok: true,
    status: 200,
    json: async () => ({code: 0, data: {items: [{id: 7, key: customKey, name: 'custom', group: {name: 'GPT'}}], pages: 1}}),
  })))[0];
  assert.equal(selected.key, customKey);

  let requestedModels = false;
  if (looksLikeKey(selected.key)) {
    await listModels(selected.key, async (path, init) => {
      requestedModels = true;
      assert.equal(path, '/v1/models');
      assert.equal(init.headers.Authorization, 'Bearer ' + customKey);
      return {ok: true, status: 200, json: async () => ({data: [{id: 'gpt-custom'}]})};
    });
  }
  assert.equal(requestedModels, true);
});

test('an expired panel session is told apart from a broken answer', async () => {
  const unauthorized = await listPanelKeys('jwt', async () => ({ok: false, status: 401})).catch(error => error.kind);
  assert.equal(unauthorized, 'unauthorized');
  const shape = await listPanelKeys('jwt', async () => ({ok: true, status: 200, json: async () => ({code: 7, data: {items: []}})})).catch(error => error.kind);
  assert.equal(shape, 'shape');
  const http = await listModels(KEY, async () => ({ok: false, status: 500})).catch(error => error.kind);
  assert.equal(http, 'http');
  // The gateway's 403 is the key's own IP allowlist, which calls for different advice than a dead key.
  const forbidden = await listModels(KEY, async () => ({ok: false, status: 403})).catch(error => error.kind);
  assert.equal(forbidden, 'forbidden');
  const panelForbidden = await listPanelKeys('jwt', async () => ({ok: false, status: 403})).catch(error => error.kind);
  assert.equal(panelForbidden, 'http');
});

test('the model list is what the gateway says this key may call', async () => {
  const models = await listModels(KEY, async (path, init) => {
    assert.equal(path, '/v1/models');
    assert.equal(init.headers.Authorization, 'Bearer ' + KEY);
    return {ok: true, status: 200, json: async () => ({object: 'list', data: [{id: 'b'}, {id: 'a'}, {id: 'b'}, {nope: 1}]})};
  });
  assert.deepEqual(models, ['b', 'a']);
  await assert.rejects(listModels(KEY, async () => ({ok: true, status: 200, json: async () => ({data: []})})), error => error.kind === 'shape');
});

// ---------- history ----------
const useStorage = initial => { globalThis.localStorage = fakeStorage(initial); };
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => void map.set(key, value), removeItem: key => void map.delete(key), map};
}

test('history keeps the newest twenty and never a key', () => {
  useStorage();
  let list = [];
  for (let index = 1; index <= HISTORY_LIMIT + 3; index += 1) {
    list = appendHistory({id: 'r' + index, at: index, kind: 'custom', model: 'gpt-6-astra', key: 'sk-secret-00000000000000000000', token: 'jwt-secret',
      keyTail: '000000abcd', keyLabel: 'Key …abcd', status: 'done', question: 'q' + index, answer: 'a'.repeat(100_000), elapsed: 1}, list);
  }
  assert.equal(list.length, HISTORY_LIMIT);
  assert.equal(list[0].id, 'r' + (HISTORY_LIMIT + 3));
  const stored = globalThis.localStorage.getItem(HISTORY_KEY);
  assert.equal(stored.includes('sk-secret'), false);
  assert.equal(stored.includes('jwt-secret'), false);
  const reread = readHistory();
  assert.equal(reread[0].keyTail, 'abcd');
  assert.equal(reread[0].answer.length, 60_000);
  assert.equal(reread[0].key, undefined);
  assert.equal(removeFromHistory(list[0].id)[0].id, list[1].id);
  assert.equal(clearHistory().length, 0);
  assert.equal(readHistory().length, 0);
});

test('history rereads what a finished run wrote, and ignores damaged entries', () => {
  useStorage({[HISTORY_KEY]: JSON.stringify([{id: 'a', model: 'm', status: 'done', question: 'q'}, {id: 'b'}, {id: 'c', model: 'm', status: 'running'}, 'junk'])});
  assert.deepEqual(readHistory().map(entry => entry.id), ['a']);
  useStorage({[HISTORY_KEY]: '{not json'});
  assert.deepEqual(readHistory(), []);
});

// ---------- one run ----------
test('a finished run reports the request it made, the timings and the board verdict', {timeout: 5000}, async () => {
  const seen = [];
  const fetcher = async (path, init) => { seen.push([path, init]); return ok(done)(); };
  const inspected = [];
  let time = 0;
  const updates = [];
  const result = await run({question: QUESTION, fetcher, now: () => time,
    inspector: async payload => { inspected.push(payload); return {grade: {status: 'pass', answer: '21'}}; }, onUpdate: snapshot => updates.push(snapshot.status)});
  assert.equal(result.status, 'done');
  assert.equal(result.shown, '最终答案：21');
  assert.equal(result.actualModel, 'gpt-6-astra');
  assert.deepEqual(result.inspect, {grade: {status: 'pass', answer: '21'}});
  assert.equal(result.path, '/v1/responses');
  assert.equal(result.endpoint, 'POST /v1/responses');
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], '/v1/responses');
  assert.equal(seen[0][1].headers.Authorization, 'Bearer ' + KEY);
  assert.equal(seen[0][1].headers['X-Client-Request-Id'], result.requestId);
  assert.equal(seen[0][1].method, 'POST');
  assert.equal(seen[0][1].body.includes(KEY), false);
  assert.equal(JSON.parse(seen[0][1].body).instructions.includes(result.requestId), true, 'the fresh-request prefix carries the request id');
  assert.deepEqual(inspected, [{kind: 'candy', text: '最终答案：21', promptId: 'original-candy'}]);
  assert.deepEqual(updates, ['running', 'done']);  // the last snapshot carries the final status
  assert.equal(typeof result.firstData, 'number');
  assert.equal(typeof result.firstText, 'number');
});

test('a custom question is not sent to the grader', {timeout: 5000}, async () => {
  let asked = 0;
  const result = await run({question: {kind: 'custom', prompt: 'q', instructions: 'answer'}, inspector: async () => { asked++; return {}; }});
  assert.equal(asked, 0);
  assert.equal(result.inspect, undefined);
});

test('a failed grade never costs the answer', {timeout: 5000}, async () => {
  const result = await run({fetcher: ok(done), inspector: async () => { throw Error('INSPECT_503'); }});
  assert.equal(result.status, 'done');
  assert.equal(result.inspectNote, 'unavailable');
});

test('an HTTP error is titled by its status and quotes only the gateway', {timeout: 5000}, async () => {
  const result = await run({fetcher: async () => ({ok: false, status: 429, body: bodyOf('{"error":{"message":"too many"}}')})});
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, {code: 'HTTP_429', status: 429, titleKey: 'self.fail.rateLimited', hintKey: 'self.fail.rateLimitedHint', detail: 'too many'});
  const edge = await run({fetcher: async () => ({ok: false, status: 503, body: bodyOf('<html>edge</html>')})});
  assert.equal(edge.failure.titleKey, 'self.fail.upstream');
  assert.equal(edge.failure.detail, '');
});

test('a protocol the key\'s group does not serve is pointed back to automatic', {timeout: 5000}, async () => {
  const raw = bodyOf('{"code":"FORBIDDEN","message":"API key group platform is not anthropic"}');
  const result = await run({fetcher: async () => ({ok: false, status: 403, body: raw})});
  assert.equal(result.failure.titleKey, 'self.fail.protocolMismatch');
  assert.equal(result.failure.detail, 'API key group platform is not anthropic');
  const messages = await run({fetcher: async () => ({ok: false, status: 403, body: bodyOf('{"error":{"message":"This group does not allow /v1/messages dispatch","type":"permission_error"}}')})});
  assert.equal(messages.failure.titleKey, 'self.fail.protocolMismatch');
});

test('a stream cut before its end keeps the part that arrived', {timeout: 5000}, async () => {
  const result = await run({fetcher: ok(sse({type: 'response.output_text.delta', delta: 'half'}))});
  assert.equal(result.status, 'cut');
  assert.equal(result.shown, 'half');
  assert.equal(result.failure.code, 'STREAM_INTERRUPTED');
  const long = await run({question: {kind: 'custom', prompt: 'q', instructions: 'a'}, fetcher: ok(sse({choices: [{delta: {content: 'long'}, finish_reason: 'length'}]}))});
  assert.equal(long.status, 'cut');
  assert.equal(long.failure.code, 'INCOMPLETE_RESPONSE');
});

test('stopping keeps the part that arrived and is not a failure', {timeout: 5000}, async () => {
  const controller = new AbortController();
  const fetcher = async (path, init) => ({ok: true, status: 200, headers: new Headers({'content-type': 'text/event-stream'}), body: new ReadableStream({start(stream) {
    stream.enqueue(encoder.encode(sse({choices: [{delta: {content: 'before stop'}}]})));
    init.signal.addEventListener('abort', () => stream.error(init.signal.reason), {once: true});
  }})});
  const pending = run({signal: controller.signal, fetcher, onUpdate: () => controller.abort()});
  const result = await pending;
  assert.equal(result.status, 'stopped');
  assert.equal(result.shown, 'before stop');
  assert.equal(result.failure, undefined);
});

test('the time budget ends a run that never finishes', {timeout: 5000}, async () => {
  const result = await run({budgetMs: 20, fetcher: async (path, init) => ({ok: true, status: 200, headers: new Headers({'content-type': 'text/event-stream'}), body: new ReadableStream({start(stream) {
    stream.enqueue(encoder.encode(sse({choices: [{delta: {content: 'still going'}}]})));
    init.signal.addEventListener('abort', () => stream.error(init.signal.reason), {once: true});
  }})})});
  assert.equal(result.status, 'cut');
  assert.equal(result.failure.code, 'REQUEST_TIMEOUT');
  assert.equal(result.shown, 'still going');
});

test('a network failure is reported as such', {timeout: 5000}, async () => {
  const result = await run({fetcher: async () => { throw new TypeError('Failed to fetch'); }});
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, {code: 'NETWORK_ERROR', titleKey: 'self.fail.network', hintKey: 'self.fail.networkHint'});
});
