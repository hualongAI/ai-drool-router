// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// Local history of finished self-tests: what was asked and what came back. A key is never written,
// here or anywhere else; only the fields listed below survive a round trip through storage.
export const HISTORY_KEY = 'fullblood_selftest_history';
export const HISTORY_LIMIT = 20;
const ANSWER_LIMIT = 60_000;
const FIELDS = ['id', 'at', 'kind', 'promptId', 'question', 'title', 'reference', 'model', 'keyTail', 'keyLabel',
                'protocol', 'effort', 'status', 'firstData', 'firstText', 'elapsed', 'usage', 'actualModel', 'requestId', 'answer', 'grade'];
const STATUSES = ['done', 'cut', 'failed'];

function store() {
  try { return globalThis.localStorage; }
  catch { return null; } // storage can be blocked; history then lives in memory for this visit only
}

function cleanEntry(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || typeof value.model !== 'string') return null;
  if (!STATUSES.includes(value.status)) return null;
  const entry = {};
  for (const field of FIELDS) if (value[field] !== undefined && value[field] !== null) entry[field] = value[field];
  for (const field of ['question', 'title', 'reference', 'answer', 'actualModel']) {
    if (typeof entry[field] === 'string' && entry[field].length > (field === 'answer' ? ANSWER_LIMIT : 8000)) entry[field] = entry[field].slice(0, field === 'answer' ? ANSWER_LIMIT : 8000);
  }
  if (typeof entry.keyTail === 'string') entry.keyTail = entry.keyTail.slice(-4);
  return entry;
}

export function readHistory() {
  const storage = store();
  if (!storage) return [];
  try {
    const list = JSON.parse(storage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list.map(cleanEntry).filter(Boolean) : [];
  }
  catch { return []; }
}

function write(list) {
  const storage = store();
  if (storage) { try { storage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* full or blocked: keep the in-memory copy */ } }
  return list;
}

// Newest first, capped, with the same id replacing its earlier self.
export const appendHistory = (entry, current = readHistory()) =>
  write([cleanEntry(entry), ...current.filter(item => item.id !== entry.id)].filter(Boolean).slice(0, HISTORY_LIMIT));

export const removeFromHistory = (id, current = readHistory()) => write(current.filter(item => item.id !== id));

export const clearHistory = () => write([]);
