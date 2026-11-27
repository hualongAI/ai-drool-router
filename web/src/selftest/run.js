// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// One self-test: a fresh streaming request signed with the customer's key, then the board's own
// grader for a published question. No React in here; the tab renders whatever this reports.
import {tr} from '../i18n-core.js';
import {endpoint} from '../endpoints.js';
import {LIMITS, buildRequest, requestInstructions} from './protocol.js';
import {UpstreamError, httpFailure, readAnswer, readErrorBody} from './stream.js';

export const newRequestId = () => globalThis.crypto?.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => { const r = Math.random() * 16 | 0; return (ch === 'x' ? r : r & 3 | 8).toString(16); });
// Far below the edge's request body limit, so grading a long drawing never turns into a 413.
export const INSPECT_TEXT_LIMIT = 200_000;
const THROTTLE_MS = 100;

// Grade or analyse a finished answer with the board's grader. The body carries the answer text only.
export async function inspectAnswer({kind, text, promptId}, fetcher = fetch) {
  const response = await fetcher(endpoint('/api/selftest/inspect'), {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({kind, text, prompt_id: promptId || null}), cache: 'no-store'});
  if (!response.ok) throw Error('INSPECT_' + response.status);
  return response.json();
}

const describe = error => error.status || error.titleKey
  ? {code: error.code, status: error.status, titleKey: error.titleKey, hintKey: error.hintKey, detail: error.detail}
  : {code: error.code, message: error.message};

// question: {kind, prompt, instructions, promptId}. onUpdate gets snapshots while the answer streams.
export async function runSelfTest({key, model, protocol, effort, question, signal, onUpdate, fetcher = fetch,
                                   inspector = inspectAnswer, requestId = newRequestId(), now = () => performance.now(),
                                   budgetMs = LIMITS.seconds * 1000}) {
  const startedAt = Date.now(), t0 = now();
  const result = {id: requestId, status: 'running', model, path: '', requestId, startedAt, shown: '', headers: null,
                  firstData: null, firstText: null, elapsed: 0, receivedBytes: 0, usage: {}, actualModel: '', reasoningEvents: 0};
  let lastEmit = -Infinity, seenText = false;
  // Snapshots are throttled: a fast stream produces many more chunks than anyone can read.
  const emit = force => {
    const time = now();
    if (!force && time - lastEmit < THROTTLE_MS) return;
    lastEmit = time;
    result.elapsed = (time - t0) / 1000;
    onUpdate?.({...result, usage: {...result.usage}});
  };
  // One wall clock for the whole request; ending it early stays the visitor's choice.
  const clock = new AbortController();
  const relay = () => clock.abort(signal.reason);
  signal.addEventListener('abort', relay, {once: true});
  if (signal.aborted) relay();
  const timer = setTimeout(() => clock.abort(new UpstreamError('REQUEST_TIMEOUT', 'self.error.budget')), budgetMs);
  try {
    const request = buildRequest({key, model, protocol, effort, kind: question.kind, prompt: question.prompt,
                                  instructions: requestInstructions(question.instructions, requestId), requestId});
    result.path = request.path;
    result.endpoint = request.shown;
    result.wire = request.wire;
    const response = await fetcher(request.path, {method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: clock.signal, cache: 'no-store'});
    result.headers = (now() - t0) / 1000;
    if (!response.ok) {
      const failure = httpFailure(response.status, await readErrorBody(response));
      throw Object.assign(new UpstreamError(failure.code, failure.titleKey, failure.detail), failure);
    }
    const answer = await readAnswer(response, {
      onBytes: total => { result.receivedBytes = total; if (result.firstData == null) { result.firstData = (now() - t0) / 1000; emit(true); } },
      onText: value => {
        result.shown = value === null ? '' : result.shown + value;   // null: the final event carried the canonical text
        if (!seenText && value) { seenText = true; result.firstText = (now() - t0) / 1000; }
        emit();
      },
      onUsage: usage => { result.usage = usage; },
      onProgress: progress => { result.reasoningEvents = progress.reasoningEvents; },
    });
    result.shown = answer.text;
    result.actualModel = answer.actualModel;
    result.usage = answer.usage;
    result.finishReason = answer.finishReason;
    result.status = 'done';
    if (question.kind !== 'custom') {
      // Grading is a courtesy on top of a finished answer: if it fails, the answer still stands.
      try {
        if (new TextEncoder().encode(result.shown).length > INSPECT_TEXT_LIMIT) result.inspectNote = 'tooLarge';
        else result.inspect = await inspector({kind: question.kind, text: result.shown, promptId: question.promptId}, fetcher);
      }
      catch { result.inspectNote = 'unavailable'; }
    }
  }
  catch (error) {
    if (signal.aborted) result.status = 'stopped';
    else if (error instanceof UpstreamError && ['STREAM_INTERRUPTED', 'INCOMPLETE_RESPONSE', 'REQUEST_TIMEOUT'].includes(error.code)) {
      result.status = 'cut';
      result.failure = describe(error);
    }
    else if (error instanceof UpstreamError) { result.status = 'failed'; result.failure = describe(error); }
    else if (error?.code === 'PROTOCOL_UNSUPPORTED') { result.status = 'failed'; result.failure = {code: error.code, message: tr('self.error.protocol')}; }
    else { result.status = 'failed'; result.failure = {code: 'NETWORK_ERROR', titleKey: 'self.fail.network', hintKey: 'self.fail.networkHint'}; }
  }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', relay);
  }
  if (result.firstData == null && result.headers != null) result.firstData = result.headers;
  emit(true);
  return result;
}
