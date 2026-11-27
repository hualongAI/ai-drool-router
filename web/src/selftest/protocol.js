// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// Request shapes for the self-test tab. They mirror detector/upstream.py, so a request built in
// the customer's browser is the same shape as the board's probe, minus headers a page cannot set.

export const PROTOCOLS = ['auto', 'responses', 'chat', 'messages', 'gemini'];
export const EFFORTS = ['default', 'low', 'medium', 'high'];
// The worker's safety walls, kept identical: one answer is bounded in every direction.
export const LIMITS = Object.freeze({output: 8_000_000, event: 16_000_000, stream: 32_000_000, seconds: 900, question: 8000});
const MAX_TOKENS = {answer: 8192, drawing: 32768};
const GEMINI_MAX_OUTPUT_TOKENS = 32768;

// Answer contracts for the published questions. The board state carries the live copies; these
// are the fallback for a state file that predates them.
export const FALLBACK_INSTRUCTIONS = Object.freeze({
  candy: '请独立解答用户的题目。可以先解释推理，最后一行严格使用“最终答案：N”，其中 N 为你的整数答案。',
  drawing: '先用一小段自然语言简述实现方案，然后给出用户要求的完整、可独立打开的 HTML 源代码。不要调用工具，不要运行测试。'
});
export const CUSTOM_INSTRUCTIONS = {
  plain: '请直接、完整地回答用户的题目。',
  // Asking for a final-answer line is what makes a custom question comparable with a reference answer.
  final: '请独立解答用户的题目，可以先解释推理，最后一行严格使用“最终答案：”给出最终结论。'
};

export function autoProtocol(model) {
  const name = String(model || '').toLowerCase();
  if (/^(gpt|o\d|codex|grok)/.test(name)) return 'responses';
  if (/^gemini/.test(name)) return 'gemini';
  if (/^(claude|kiro|fable|mythos)/.test(name) || /(opus|sonnet|haiku)/.test(name)) return 'messages';
  return 'chat';
}

// Same prefix as detector/upstream.request_instructions: a unique id per request keeps cached
// history from helping, which is the whole point of a fresh probe.
export const requestInstructions = (instructions, requestId) =>
  '独立请求标识：' + requestId + '。此标识不是题目，不要在回答中复述。请独立完成本次请求，不引用其他对话。\n' + instructions;

// -> {wire, path, shown, headers, body}. The key goes straight into the headers and nowhere else.
export function buildRequest({key, model, protocol, effort = 'default', prompt, instructions, requestId, kind = 'custom'}) {
  const wire = protocol === 'auto' ? autoProtocol(model) : protocol;
  const thinking = Boolean(effort) && effort !== 'default';
  const headers = {'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'X-Client-Request-Id': requestId,
                   'Cache-Control': 'no-cache, no-store', 'Pragma': 'no-cache'};
  if (!PROTOCOLS.slice(1).includes(wire)) throw Object.assign(new Error('PROTOCOL_UNSUPPORTED'), {code: 'PROTOCOL_UNSUPPORTED'});
  if (wire === 'gemini') {
    const generationConfig = {maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS};
    if (thinking) generationConfig.thinkingConfig = {thinkingLevel: effort.toUpperCase()};
    return {wire, path: `/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
            shown: `POST /v1beta/models/${model}:streamGenerateContent`, headers: {...headers, 'x-goog-api-key': key},
            body: {systemInstruction: {parts: [{text: instructions}]},
                   contents: [{role: 'user', parts: [{text: prompt}]}], generationConfig}};
  }
  if (wire === 'messages') {
    const body = {model, stream: true, max_tokens: MAX_TOKENS[kind === 'drawing' ? 'drawing' : 'answer'],
                  system: [{type: 'text', text: instructions}],
                  messages: [{role: 'user', content: [{type: 'text', text: prompt}]}]};
    if (thinking) body.output_config = {effort};
    return {wire, path: '/v1/messages', shown: 'POST /v1/messages', headers: {...headers, 'x-api-key': key, 'anthropic-version': '2023-06-01'}, body};
  }
  headers.Authorization = 'Bearer ' + key;
  if (wire === 'responses') {
    const body = {model, stream: true, store: false, instructions,
                  input: [{role: 'user', content: [{type: 'input_text', text: prompt}]}]};
    if (thinking) body.reasoning = {effort};
    return {wire, path: '/v1/responses', shown: 'POST /v1/responses', headers, body};
  }
  const body = {model, stream: true, stream_options: {include_usage: true},
                messages: [{role: 'system', content: instructions}, {role: 'user', content: prompt}]};
  if (thinking) body.reasoning_effort = effort;
  return {wire: 'chat', path: '/v1/chat/completions', shown: 'POST /v1/chat/completions', headers, body};
}

// The model's own HTML document, if it returned a whole one (same boundary as monitor.extract_html).
export function extractDocument(text) {
  const bounded = String(text || '');
  const start = bounded.search(/<!doctype\s+html[^>]*>|<html\b/i);
  if (start < 0) return '';
  const ends = [...bounded.matchAll(/<\/html\s*>/gi)];
  const end = ends.length ? ends[ends.length - 1].index + ends[ends.length - 1][0].length : 0;
  return end > start ? bounded.slice(start, end) : '';
}

// What the preview frame should render: the document itself, or a short fragment wrapped so it can stand alone.
export function previewDocument(text) {
  const bounded = String(text || '').trim();
  const document = extractDocument(bounded);
  if (document) return document;
  if (!/<svg[\s>]/i.test(bounded)) return '';
  const fence = bounded.match(/```[a-z]*\s*([\s\S]*?)```/i);
  const fragment = (fence ? fence[1] : bounded).trim();
  return '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:16px;background:#fff;color:#111}svg{max-width:100%;height:auto}</style></head><body>' + fragment + '</body></html>';
}
