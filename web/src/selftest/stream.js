// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// Reads one completion from the gateway. Event handling mirrors detector/upstream.parse_events,
// so "complete", "cut off" and "token count" mean the same thing here as on the board.
import {tr} from '../i18n-core.js';
import {LIMITS} from './protocol.js';

export class UpstreamError extends Error {
  constructor(code, key, detail = '') {
    super(tr(key) + (detail ? '：' + detail : ''));
    this.name = 'UpstreamError';
    this.code = code;
    this.key = key;
    this.detail = detail;
  }
}

async function* chunks(body) {
  const reader = body.getReader();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return;
      if (value?.length) yield value;
    }
  } finally {
    // Leaving early (stop button, a cap, an error) must also end the download.
    reader.cancel().catch(() => {});
  }
}

export async function* sseLines(body, onBytes) {
  const decoder = new TextDecoder();
  let buffer = '', total = 0;
  for await (const value of chunks(body)) {
    total += value.byteLength;
    onBytes?.(total);
    if (total > LIMITS.stream) throw new UpstreamError('STREAM_TOO_LARGE', 'self.error.streamTooLarge');
    buffer += decoder.decode(value, {stream: true});
    let cut;
    while ((cut = buffer.indexOf('\n')) >= 0) {
      yield buffer.slice(0, cut).replace(/\r$/, '');
      buffer = buffer.slice(cut + 1);
    }
    if (buffer.length > LIMITS.event) throw new UpstreamError('EVENT_TOO_LARGE', 'self.error.eventTooLarge');
  }
  buffer += decoder.decode();
  if (buffer) yield buffer.replace(/\r$/, '');
}

const pick = values => Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'number' && Number.isFinite(value)));

// Same fields as costs.normalize_usage: output always includes reasoning, reasoning is reported apart.
export function normalizeUsage(raw, platform = 'openai') {
  if (!raw || typeof raw !== 'object') return {};
  const count = value => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) ? Number(value) : undefined;
  if (platform === 'gemini' && 'promptTokenCount' in raw) {
    const out = pick({input_tokens: count(raw.promptTokenCount), output_tokens: count(raw.candidatesTokenCount),
                      cached_input_tokens: count(raw.cachedContentTokenCount ?? 0), reasoning_tokens: count(raw.thoughtsTokenCount ?? 0),
                      total_tokens: count(raw.totalTokenCount)});
    if (out.output_tokens != null && out.reasoning_tokens != null) out.output_tokens += out.reasoning_tokens;
    return out;
  }
  const inputDetails = raw.input_tokens_details || raw.prompt_tokens_details || {};
  const outputDetails = raw.output_tokens_details || raw.completion_tokens_details || {};
  return pick({input_tokens: count(raw.input_tokens ?? raw.prompt_tokens),
               output_tokens: count(raw.output_tokens ?? raw.completion_tokens),
               cached_input_tokens: count(raw.cache_read_input_tokens ?? inputDetails.cached_tokens ?? 0),
               cache_creation_input_tokens: count(raw.cache_creation_input_tokens ?? 0),
               reasoning_tokens: count(outputDetails.reasoning_tokens),
               total_tokens: count(raw.total_tokens)});
}

const outputText = body => (Array.isArray(body?.output) ? body.output : [])
  .filter(item => item?.type === 'message').flatMap(item => Array.isArray(item?.content) ? item.content : [])
  .filter(part => part?.type === 'output_text').map(part => part.text || '').join('');

// One answer in the making. feed() returns true once the stream has said it is complete.
function createSession({onText, onUsage, onProgress} = {}) {
  const encoder = new TextEncoder();
  const state = {completed: false, finishedChat: false, finishedAnthropic: false, actualModel: '', usage: {}, platform: 'openai', finishReason: ''};
  const progress = {reasoningEvents: 0};
  let parts = [], outputBytes = 0;
  const mergeUsage = raw => {
    if (!raw || typeof raw !== 'object') return;
    state.usage = {...state.usage, ...raw};
    onUsage?.(normalizeUsage(state.usage, state.platform));
  };
  const replaceUsage = raw => {
    state.usage = raw && typeof raw === 'object' ? raw : {};
    onUsage?.(normalizeUsage(state.usage, state.platform));
  };
  const append = value => {
    if (!value) return;
    outputBytes += encoder.encode(value).byteLength;
    if (outputBytes > LIMITS.output) throw new UpstreamError('RESPONSE_TOO_LARGE', 'self.error.responseTooLarge');
    parts.push(value);
    onText?.(value);
  };
  const feed = event => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new UpstreamError('INVALID_RESPONSE', 'self.error.invalidResponse');
    const type = event.type || '';
    if (String(type).startsWith('response.reasoning')) { progress.reasoningEvents++; onProgress?.({...progress}); }
    if (type === 'message_start' || type === 'message_delta') { state.platform = 'anthropic'; mergeUsage(event.message?.usage); }
    if (event.usageMetadata) { state.platform = 'gemini'; mergeUsage(event.usageMetadata); }
    else mergeUsage(event.usage || event.response?.usage);
    if (event.error || ['error', 'response.failed', 'response.incomplete'].includes(type)) {
      const error = event.error || event.response?.error || {};
      const message = typeof error === 'object' && error ? error.message : error;
      throw new UpstreamError('UPSTREAM_RESPONSE_ERROR', 'self.error.upstream', String(message || '').slice(0, 400));
    }
    if (type === 'response.output_text.delta') append(event.delta);
    if (type === 'response.completed') {
      const response = event.response || {};
      if (response.status != null && response.status !== 'completed') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.incomplete');
      const canonical = outputText(response);
      if (canonical) { parts = []; outputBytes = 0; onText?.(null); append(canonical); }
      state.actualModel = response.model || state.actualModel;
      replaceUsage(response.usage);
      state.completed = true;
      state.finishReason = 'completed';
      return true;
    }
    if (type === 'message_start') {
      const message = event.message || {};
      state.actualModel = message.model || state.actualModel;
      mergeUsage(message.usage);
    }
    const delta = event.delta || {};
    if (type === 'content_block_delta' && delta.type === 'text_delta') append(delta.text);
    if (type === 'message_delta') {
      const reason = delta.stop_reason;
      if (reason && reason !== 'end_turn') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.endedEarly', String(reason));
      state.finishedAnthropic ||= reason === 'end_turn';
      mergeUsage(event.usage);
    }
    if (type === 'message_stop') { state.completed = state.finishedAnthropic; state.finishReason = state.completed ? 'end_turn' : ''; return true; }
    if (event.promptFeedback?.blockReason) throw new UpstreamError('UPSTREAM_RESPONSE_ERROR', 'self.error.blocked');
    if ('candidates' in event) {
      state.actualModel = event.modelVersion || state.actualModel;
      for (const candidate of (event.candidates || []).slice(0, 1)) {
        for (const part of candidate?.content?.parts || []) if (!part.thought) append(part.text);
        const reason = candidate?.finishReason;
        state.finishReason = reason ? String(reason) : state.finishReason;
        if (reason === 'MAX_TOKENS') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.maxTokens');
        if (reason && reason !== 'STOP') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.endedEarly', String(reason));
        state.completed ||= reason === 'STOP';
      }
    }
    if ('choices' in event) {
      state.actualModel = event.model || state.actualModel;
      for (const choice of event.choices || []) {
        append(choice?.delta?.content || '');
        const reason = choice?.finish_reason;
        if (reason && reason !== 'stop') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.endedEarly', String(reason));
        state.finishedChat ||= reason === 'stop';
      }
      if (event.usage) replaceUsage(event.usage);
    }
    return false;
  };
  const finish = () => {
    if (!state.completed) throw new UpstreamError('STREAM_INTERRUPTED', 'self.error.interrupted');
    const text = parts.join('').trim();
    if (!text) throw new UpstreamError('EMPTY_RESPONSE', 'self.error.empty');
    return {text, actualModel: state.actualModel, usage: normalizeUsage(state.usage, state.platform), finishReason: state.finishReason};
  };
  return {feed, finish, state, text: () => parts.join('')};
}

// A relay that ignored stream:true answers with one JSON document instead of an event stream.
async function readWhole(body, hooks) {
  const parts = [];
  let total = 0;
  for await (const value of chunks(body)) {
    total += value.byteLength;
    if (total > LIMITS.stream) throw new UpstreamError('STREAM_TOO_LARGE', 'self.error.streamTooLarge');
    parts.push(value);
  }
  const merged = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { merged.set(part, at); at += part.byteLength; }
  let whole;
  try { whole = JSON.parse(new TextDecoder().decode(merged)); }
  catch { throw new UpstreamError('INVALID_RESPONSE', 'self.error.invalidResponse'); }
  if (!whole || typeof whole !== 'object' || Array.isArray(whole)) throw new UpstreamError('INVALID_RESPONSE', 'self.error.invalidResponse');
  const session = createSession(hooks);
  session.state.platform = whole.usageMetadata ? 'gemini' : whole.type === 'message' ? 'anthropic' : 'openai';
  session.state.actualModel = whole.model || whole.modelVersion || '';
  session.state.usage = whole.usageMetadata || whole.usage || {};
  hooks?.onUsage?.(normalizeUsage(session.state.usage, session.state.platform));
  if (whole.error || (whole.status != null && whole.status !== 'completed')) {
    const error = whole.error;
    throw new UpstreamError('UPSTREAM_RESPONSE_ERROR', 'self.error.upstream', String((typeof error === 'object' && error ? error.message : error) || '').slice(0, 400));
  }
  let text = outputText(whole);
  if (!text && Array.isArray(whole.choices) && whole.choices[0]) {
    const choice = whole.choices[0];
    if (choice.finish_reason !== 'stop') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.endedEarly', String(choice.finish_reason || ''));
    text = choice.message?.content || '';
  }
  if (!text && whole.type === 'message') {
    if (whole.stop_reason !== 'end_turn') throw new UpstreamError('INCOMPLETE_RESPONSE', 'self.error.endedEarly', String(whole.stop_reason || ''));
    text = (Array.isArray(whole.content) ? whole.content : []).filter(part => part?.type === 'text').map(part => part.text || '').join('');
  }
  if (!text && 'candidates' in whole) { session.feed(whole); text = session.text(); }
  if (!text) throw new UpstreamError('EMPTY_RESPONSE', 'self.error.empty');
  return {text: text.trim(), actualModel: session.state.actualModel, usage: normalizeUsage(session.state.usage, session.state.platform), finishReason: 'completed'};
}

export async function readAnswer(response, hooks = {}) {
  if ((response.headers.get('content-type') || '').includes('application/json')) return readWhole(response.body, hooks);
  const session = createSession(hooks);
  for await (const line of sseLines(response.body, hooks?.onBytes)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (raw === '[DONE]') { if (session.state.finishedChat) { session.state.completed = true; session.state.finishReason ||= 'stop'; } break; }
    if (!raw) continue;
    let event;
    try { event = JSON.parse(raw); }
    catch { continue; }
    if (session.feed(event)) break;
  }
  return session.finish();
}

const FAILURES = {
  400: ['self.fail.badRequest', 'self.fail.badRequestHint'],
  401: ['self.fail.unauthorized', 'self.fail.unauthorizedHint'],
  402: ['self.fail.payment', 'self.fail.paymentHint'],
  403: ['self.fail.forbidden', 'self.fail.forbiddenHint'],
  404: ['self.fail.notFound', 'self.fail.notFoundHint'],
  408: ['self.fail.timeout', 'self.fail.retryHint'],
  413: ['self.fail.tooLarge', 'self.fail.tooLargeHint'],
  429: ['self.fail.rateLimited', 'self.fail.rateLimitedHint'],
  502: ['self.fail.upstream', 'self.fail.retryHint'],
  503: ['self.fail.upstream', 'self.fail.retryHint'],
  504: ['self.fail.upstream', 'self.fail.retryHint'],
  524: ['self.fail.timeout', 'self.fail.retryHint'],
};

// The gateway's own error is JSON; a page substituted by the edge is HTML and says nothing useful.
function errorDetail(raw) {
  try {
    const body = JSON.parse(raw);
    const error = body?.error;
    const message = typeof error === 'string' ? error : error?.message || error?.msg || body?.message || body?.msg;
    return typeof message === 'string' ? message.slice(0, 500) : '';
  }
  catch { return ''; }
}

// -> {code, status, titleKey, hintKey, detail}; the keys are translated where the failure is shown.
export function httpFailure(status, raw) {
  const detail = errorDetail(raw);
  // The gateway names the real reason when the key's group does not serve the protocol that was chosen
  // ("API key group platform is not gemini" / "This group does not allow /v1/messages dispatch").
  if (/platform is not|group does not allow/i.test(detail)) return {code: 'HTTP_' + status, status, titleKey: 'self.fail.protocolMismatch', hintKey: 'self.fail.protocolMismatchHint', detail};
  const [titleKey, hintKey] = FAILURES[status] || (status >= 500 ? ['self.fail.upstream', 'self.fail.retryHint'] : ['self.fail.rejected', 'self.fail.retryHint']);
  return {code: 'HTTP_' + status, status, titleKey, hintKey, detail};
}

export async function readErrorBody(response, limit = 16_384) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if (!value?.length) continue;
      parts.push(value);
      total += value.byteLength;
      if (total >= limit) break;
    }
  }
  catch { /* the status alone is enough to explain the failure */ }
  finally { reader.cancel().catch(() => {}); }
  const merged = new Uint8Array(Math.min(total, limit));
  let at = 0;
  for (const part of parts) {
    if (at >= merged.length) break;
    merged.set(part.subarray(0, merged.length - at), at);
    at += Math.min(part.byteLength, merged.length - at);
  }
  return new TextDecoder().decode(merged);
}
