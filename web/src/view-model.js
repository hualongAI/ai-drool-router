// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

import {tr} from './i18n-core.js';

export const PAGE_SIZE = 100;
export const latest = rows => [...rows].reverse().find(row => row.id);
export const firstVerdict = row => row.first_status || (['pass','fail'].includes(row.status) ? row.status : null);
const isFailFast = row => Boolean(row?.bank_version?.startsWith('original-candy-v3-fail-fast-'));
export const isTwoPass = row => isFailFast(row) || Boolean(row?.bank_version?.startsWith('original-candy-v2-two-pass-'));
export const isDisplaySingle = row => ['doubao-single-candy-v1','qwen-single-candy-v1','kimi-single-candy-v1','deepseek-single-candy-v1'].includes(row?.bank_version);
export const stageLabel = (row, index) => isDisplaySingle(row) ? tr('stage.single')
  : isTwoPass(row) ? tr(index ? 'stage.second' : 'stage.first') : tr(index ? 'stage.review' : 'stage.primary');
export function resultLabel(row) {
  // Drawing runs carry their own bank version but are never graded answers;
  // they must fall through to the drawing-specific status text.
  if (row?.kind === 'drawing') return null;
  if (isDisplaySingle(row)) {
    if (row.status === 'pass') return tr('verdict.singlePass');
    if (row.status === 'fail') return tr('verdict.singleFail');
  }
  if (isTwoPass(row)) {
    if (isFailFast(row) && row.status === 'fail' && row.first_status === 'fail') return tr('verdict.firstFailStop');
    if (row.status === 'running' && row.phase === 'verification') return tr('verdict.secondRunning');
    if (row.status === 'pass') return tr('verdict.doublePass');
    if (row.status === 'fail') return tr('verdict.doubleFail');
    if (row.error_code === 'NON_CONSECUTIVE_PASSES') return tr('verdict.awaitConsecutive');
  }
  if (row?.status === 'running' && row.phase === 'review') return tr('verdict.reviewing');
  if (row?.status === 'pass' && row.first_status === 'fail') return tr('verdict.legacyReviewPass');
  if (row?.status === 'pass' && row.bank_version && !isTwoPass(row) && !isDisplaySingle(row)) return tr('verdict.legacyPass');
  if (row?.status === 'fail' && row.bank_version) return tr(row.bank_version.startsWith('original-candy-') ? 'verdict.twoWrong' : 'verdict.twoQuestionFail');
  if (row?.error_code === 'UNGRADABLE_ANSWER') return tr('verdict.answerPending');
  return null;
}
export function questionResult(detail, index) {
  const result = detail.question_results?.[index];
  return result?.question_id === detail.questions?.[index]?.id ? result : undefined;
}
export const answerText = value => value == null ? tr('answer.unknown') : typeof value === 'object' ? JSON.stringify(value) : String(value);
export function candyAnswers(detail) {
  if (!detail.questions?.length) return [{label:tr('label.modelAnswer'), expected:detail.expected_answer,
    answer:detail.answer, status:detail.status, response:detail.response}];
  const questions = isFailFast(detail) && detail.status === 'fail' && detail.first_status === 'fail'
    ? detail.questions.slice(0, detail.question_results?.length || 1) : detail.questions;
  return questions.map((question, index) => {
    const result = questionResult(detail, index);
    return {label:isDisplaySingle(detail) ? tr('label.singleAnswer')
      : isTwoPass(detail) ? tr('label.answerStage',{stage:stageLabel(detail,index)})
      : tr(index ? 'label.reviewedAnswer' : 'label.firstAnswer'), expected:question.expected,
      answer:result?.answer, status:result?.status || (detail.status === 'quota' ? 'quota' : 'pending'),
      response:result?.response || result?.error || (detail.status === 'quota' ? detail.error : undefined)};
  });
}
export function responseExcerpt(text, limit = 160) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim();
  return compact.length > limit ? compact.slice(0, limit) + '…' : compact;
}
export function logicStats(rows) {
  const answers = rows.map(firstVerdict).filter(value => ['pass','fail'].includes(value));
  const passed = answers.filter(value => value === 'pass').length;
  return {passed, samples:answers.length, rate:answers.length ? passed / answers.length : -1,
    recent:answers.at(-1) === 'pass' ? 1 : 0,
    reviewed:rows.filter(row => !isTwoPass(row) && row.first_status === 'fail' && row.status === 'pass').length};
}
export function showCandyMeme(rows) {
  const completed = [...rows].reverse().find(row => row.id && ['pass', 'fail'].includes(row.status));
  return completed?.status === 'fail';
}
export const CATEGORIES = [{id:'all',label:'全部',labelKey:'category.all'},
  {id:'oauth',label:'OAuth（GPT）',labelKey:'category.oauth'},
  {id:'apikey',label:'第三方 GPT',labelKey:'category.apikey'},
  {id:'grok',label:'Grok',labelKey:'category.grok'},
  {id:'gemini',label:'Gemini',labelKey:'category.gemini'},
  {id:'claude',label:'Claude',labelKey:'category.claude'}];

export function accountCategory(account) {
  const platform = account.platform || 'openai';
  if (platform === 'openai') return ['oauth', 'apikey'].includes(account.type) ? account.type : 'unknown';
  return {grok:'grok', gemini:'gemini', anthropic:'claude', claude:'claude'}[platform] || 'unknown';
}

export function drawingPreview(rows, selectedId = null) {
  const current = latest(rows);
  const selected = selectedId && rows.find(row => row.id === selectedId);
  const previous = [...rows].reverse().find(row => row.id && row.status === 'pass');
  const art = selected || previous || current;
  return {art, current, selected: Boolean(selected), previous: Boolean(!selected && art?.id && art.id !== current?.id)};
}

// Tier grouping: probe names look like "0.26-astra" — the numeric prefix is
// the group rate tier shown in the left rail.
export function tierOf(account) {
  const match = String(account?.name || '').match(/^([\d.]+)-/);
  return match ? match[1] : null;
}

export function groupTiers(accounts) {
  const groups = new Map();
  for (const account of accounts) {
    const tier = tierOf(account) || 'other';
    if (!groups.has(tier)) groups.set(tier, []);
    groups.get(tier).push(account);
  }
  return [...groups.entries()].map(([tier, items]) => ({tier, accounts: items}))
    .sort((a, b) => {
      const left = parseFloat(a.tier), right = parseFloat(b.tier);
      if (!isNaN(left) && !isNaN(right) && left !== right) return right - left;
      return a.tier.localeCompare(b.tier);
    });
}

// Filter the drawing timeline to one prompt; other prompts' runs become inert
// gaps so the time axis stays intact. Legacy runs without a plan are the
// original flamingo prompt.
export function filterDrawingRows(rows, filter, legacyId = 'drawing-flamingo-tandem-v1') {
  if (!filter || filter === 'all') return rows;
  return rows.map(row => (row.drawing || legacyId) === filter
    ? row
    : {...row, status: 'empty', id: null, drawing: row.drawing});
}

export function quality(account) {
  return logicStats(account.history.candy);
}

export const SORT_OPTIONS = [
  {id:'priority',label:'调用优先级',labelKey:'sort.priority',description:'Sub2API 实际调用优先级（数值越小越优先）',descriptionKey:'sort.priority.tip'},
  {id:'quality',label:'智力水平',labelKey:'sort.quality',description:'最近 3 轮通过率',descriptionKey:'sort.quality.tip'},
  {id:'stability',label:'稳定性',labelKey:'sort.stability',description:'最近 3 轮评测请求成功率',descriptionKey:'sort.stability.tip'},
  {id:'cost',label:'成本',labelKey:'sort.cost',description:'供货倍率，越低越优先',descriptionKey:'sort.cost.tip'},
];

export function nextSort(current, key) {
  return {key, direction:current.key === key && current.direction === 'desc' ? 'asc' : 'desc'};
}

function sortValue(account, key) {
  const metric=account.priority;
  const value = key === 'cost' ? account.price?.multiplier : metric?.[
    {priority:'actual_priority',quality:'quality_score',stability:'stability_score'}[key]];
  return Number.isFinite(value) ? value : null;
}

function compareAccounts(a, b, key, direction) {
  const left = sortValue(a,key), right = sortValue(b,key);
  // Unknown is not zero and stays last in both directions.
  if (left === null && right !== null) return 1;
  if (right === null && left !== null) return -1;
  // Sub2API's smaller numbers mean higher calling priority.
  const order = (direction === 'asc' ? 1 : -1) * (key === 'priority' ? -1 : 1);
  return (left === null ? 0 : (left-right)*order) ||
    a.name.localeCompare(b.name,'zh-CN',{numeric:true}) || a.id.localeCompare(b.id);
}

export function accountPage(accounts, {query = '', category = 'all', status = 'all', page = 1, sort = 'priority', direction = 'desc'} = {}) {
  const counts = Object.fromEntries(CATEGORIES.map(item => [item.id, item.id === 'all' ? accounts.length : 0]));
  accounts.forEach(account => {const group = accountCategory(account); if (Object.hasOwn(counts, group)) counts[group]++;});
  const filtered = accounts.filter(account => category === 'all' || accountCategory(account) === category)
    .filter(account => account.name.toLowerCase().includes(query.trim().toLowerCase()))
    .filter(account => status === 'all' || account.circuit?.active || ['candy', 'drawing'].some(kind => ['fail', 'error', 'quota'].includes(latest(account.history[kind])?.status)))
    .sort((a,b)=>compareAccounts(a,b,SORT_OPTIONS.some(option=>option.id===sort)?sort:'priority',direction));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.max(1, Math.min(page, pages));
  return {counts, total: filtered.length, pages, page: current, start: (current - 1) * PAGE_SIZE,
    accounts: filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)};
}

// ---------------------------------------------------------------------------
// Matrix board (2026-12-19): five groups x three models. The display unit is a
// "group x model" cell, so every helper below works on the explicit `group`
// field the worker publishes instead of parsing the price tier out of a name.
// ---------------------------------------------------------------------------

export const MODEL_ORDER = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.3-astra'];
export const MODEL_LABELS = {'gpt-6.2-astra': '6.2 Astra', 'gpt-6.2-sol': '6.2 Sol', 'gpt-6.3-astra': '6.3 Astra'};
export const GROUP_ORDER = ['flagship', 'pro', 'billion', 'trillion', 'activity'];
export const GROUP_LABELS = {flagship: '旗舰分组', pro: 'Pro 分组', billion: '特惠分组',
  trillion: '限时特惠分组', activity: '6.3 Astra 活动分组'};
export const NEW_BANK_MODEL = 'gpt-6.3-astra';

export function groupKey(account) {
  return account?.group || account?.group_key || 'other';
}

export function groupLabel(account) {
  return account?.group_label || GROUP_LABELS[groupKey(account)] || groupKey(account);
}

export function multLabel(value) {
  if (value == null || value === '') return '';
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toFixed(2)}×` : '';
}

export function modelLabel(model) {
  return MODEL_LABELS[model] || String(model || '');
}

function meanRate(accounts) {
  const rates = accounts.map(tileStats).map(stats => stats.rate).filter(value => value != null);
  if (!rates.length) return null;
  return Math.round(rates.reduce((sum, value) => sum + value, 0) / rates.length * 10) / 10;
}

// One column per model, in display order. A model the worker no longer probes
// disappears from the board; an unknown model still shows up at the end.
export function modelColumns(accounts, modelStats) {
  const present = [...new Set(accounts.map(account => account.model).filter(Boolean))];
  const rank = model => {
    const index = MODEL_ORDER.indexOf(model);
    return index === -1 ? MODEL_ORDER.length : index;
  };
  // Only models that are actually probed get a column; an unconfigured model
  // would otherwise render five dashed "not open" cells and read as an outage.
  const order = present.sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
  const statsList = modelStats?.models || modelStats?.groups || [];
  return order.map(model => {
    const rows = accounts.filter(account => account.model === model);
    const stats = statsList.find(group => (group.model || group.group) === model);
    return {id: model, code: model, name: modelLabel(model), isNew: model === NEW_BANK_MODEL,
      avg: stats?.rate ?? meanRate(rows), accounts: rows};
  });
}

// Rows for one model column, in group order. A group the model cannot serve
// (the 6.3 activity group) yields `account: null` so the board can draw a
// dashed "not open" cell instead of silently dropping the row.
export function groupRows(accounts, modelId) {
  const byGroup = new Map();
  for (const account of accounts) {
    if (account.model === modelId) byGroup.set(groupKey(account), account);
  }
  const keys = [...GROUP_ORDER, ...[...byGroup.keys()].filter(key => !GROUP_ORDER.includes(key)).sort()];
  return keys.map(key => {
    const account = byGroup.get(key) || null;
    return {group: key, label: account ? groupLabel(account) : GROUP_LABELS[key] || key,
      multiplier: account?.multiplier ?? null, account};
  });
}

export function accountState(account) {
  const candy = latest(account?.history?.candy || []), drawing = latest(account?.history?.drawing || []);
  if (account?.paused) return 'paused';
  if (account?.configured === false) return 'unconfigured';
  if ([candy, drawing].some(row => row?.status === 'error')) return 'error';
  if ([candy, drawing].some(row => row?.status === 'fail')) return 'fail';
  if ([candy, drawing].some(row => row?.status === 'quota')) return 'quota';
  if ([candy, drawing].some(row => ['running', 'pending'].includes(row?.status))) return 'running';
  if (candy?.status === 'pass' && drawing?.status === 'pass') return 'pass';
  return 'empty';
}

// A tile is "fluctuating" when the latest logic answer is wrong, the request
// errored or a quota skip landed; the dot is a summary, the sparkline is the
// evidence.
export function tileStats(account) {
  const candy = account?.history?.candy || [];
  const stats = logicStats(candy);
  const rate = stats.rate >= 0 ? Math.round(stats.rate * 1000) / 10 : null;
  const current = latest(candy);
  const drawing = latest(account?.history?.drawing || []);
  const status = account?.paused ? 'paused'
    : account?.circuit?.active || ['fail', 'error', 'quota'].includes(current?.status)
      || ['error', 'quota'].includes(drawing?.status) ? 'fluctuating' : 'stable';
  const spark = candy.filter(row => row.id).slice(-24).map(row => row.status);
  return {rate, samples: stats.samples, status, spark};
}

export function overallStats(data) {
  return data?.group_stats?.overall || data?.tier_stats?.overall || {rate: null, samples: 0};
}

export function filterAccounts(accounts, query = '') {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return accounts;
  return accounts.filter(account => [account.name, account.model, modelLabel(account.model),
    groupLabel(account)].filter(Boolean).some(value => String(value).toLowerCase().includes(needle)));
}

const SORT_VALUE = {
  rate: account => tileStats(account).rate,
  stability: account => account?.priority?.stability_score,
  priority: account => account?.priority?.actual_priority,
  cost: account => account?.price?.multiplier,
  group: (account, row) => {
    const index = GROUP_ORDER.indexOf(row.group);
    return index === -1 ? GROUP_ORDER.length : index;
  },
};

export function sortGroupRows(rows, key = 'group', direction = 'asc') {
  const value = SORT_VALUE[key] || SORT_VALUE.rate;
  return [...rows].sort((left, right) => {
    const a = value(left.account, left), b = value(right.account, right);
    if (a == null && b == null) return left.label.localeCompare(right.label, 'zh-CN');
    if (a == null) return 1;
    if (b == null) return -1;
    // Gateway priority counts down; group order is already ascending.
    const order = key === 'priority' ? -1 : 1;
    return (a - b) * order * (direction === 'asc' ? 1 : -1) || left.label.localeCompare(right.label, 'zh-CN');
  });
}

export function bankPrompts(data, modelId) {
  const all = data?.drawings || [];
  const ids = data?.drawing_banks?.[modelId] || data?.drawing_banks?.default || all.map(prompt => prompt.id);
  return ids.map(id => all.find(prompt => prompt.id === id)).filter(Boolean);
}

export function promptTitle(data, id) {
  return (data?.drawings || []).find(prompt => prompt.id === id)?.title || '';
}

// The showcase collects the newest passing drawing per prompt (every target
// draws the same prompt in one slot, so without this the wall would be five
// copies of one picture), puts the new 6.3 bank in front, then fills the rest
// with the newest remaining works.
export function gallery(data, accounts, drawingFilter = 'all') {
  const byPrompt = new Map();
  for (const account of accounts) {
    for (const run of account.history?.drawing || []) {
      if (!run.id || run.status !== 'pass') continue;
    const promptId = run.drawing || 'drawing-flamingo-tandem-v1';
      if (drawingFilter !== 'all' && promptId !== drawingFilter) continue;
      const current = byPrompt.get(promptId);
      if (!current || run.slot > current.run.slot) byPrompt.set(promptId, {account, run, promptId});
    }
  }
  const newBank = data?.drawing_banks?.[NEW_BANK_MODEL] || [];
  const items = [...byPrompt.values()].map(({account, run, promptId}) => ({
      account, run, promptId, model: account.model, modelName: modelLabel(account.model),
      group: groupKey(account), groupLabel: groupLabel(account), slot: run.slot,
      title: promptTitle(data, promptId) || tr('kind.drawing'),
      bankIndex: newBank.indexOf(promptId),
      isNew: account.model === NEW_BANK_MODEL}));
  return items.sort((left, right) => (Number(right.isNew) - Number(left.isNew))
    || (left.bankIndex - right.bankIndex) || (right.slot - left.slot));
}

export function liveFeed(accounts, limit = 6) {
  const rows = [];
  for (const account of accounts) {
    for (const kind of ['candy', 'drawing']) {
      for (const run of account.history?.[kind] || []) {
        if (run.id) rows.push({run, kind, account});
      }
    }
  }
  return rows.sort((left, right) => right.run.slot - left.run.slot).slice(0, limit)
    .map(({run, kind, account}) => ({run, kind, modelName: modelLabel(account.model),
      groupLabel: groupLabel(account), status: run.status}));
}

export function anomalies(accounts, limit = 2) {
  return accounts.map(account => ({account, candy: latest(account.history?.candy),
    drawing: latest(account.history?.drawing)}))
    .filter(({candy, drawing}) => ['fail', 'error', 'quota'].includes(candy?.status)
      || ['error', 'quota'].includes(drawing?.status))
    .sort((left, right) => (right.candy?.slot || 0) - (left.candy?.slot || 0))
    .slice(0, limit)
    .map(({account, candy, drawing}) => ({account, modelName: modelLabel(account.model),
      groupLabel: groupLabel(account), slot: candy?.slot || drawing?.slot || 0,
      status: candy?.status === 'fail' ? 'fail' : candy?.status || drawing?.status}));
}
