// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// Where a key comes from: pasted by the visitor, or the panel's own key list when the dashboard is
// embedded. That list is read exactly the way the image canvas reads it (panel token, same route).
// Keys live in memory only; nothing in this file writes to storage.
import {tr} from '../i18n-core.js';

export class KeySourceError extends Error {
  constructor(kind, status) {
    super(kind);
    this.name = 'KeySourceError';
    this.kind = kind;
    this.status = status;
  }
}

export const normalizeKey = value => String(value ?? '').replace(/^\s*bearer\s+/i, '').trim();
export const keyTail = key => String(key || '').trim().slice(-4);
// Keep in sync with Sub2API's custom-key minimum; valid user-defined keys may be 16 characters.
export const looksLikeKey = value => normalizeKey(value).length >= 16;

export function readEmbeddedParams(search = typeof location === 'undefined' ? '' : location.search) {
  const params = new URLSearchParams(search);
  const token = (params.get('token') || '').trim();
  const userId = (params.get('user_id') || '').trim();
  const flagged = (params.get('ui_mode') || '').trim().toLowerCase() === 'embedded';
  return token && (flagged || userId) ? {token, userId} : null;
}

async function paged(token, path, fetcher) {
  const items = [];
  let page = 1, pages = 1;
  do {
    const response = await fetcher(path + '&page=' + page, {headers: {Authorization: 'Bearer ' + token}, cache: 'no-store'});
    if (response.status === 401) throw new KeySourceError('unauthorized', response.status);
    if (!response.ok) throw new KeySourceError('http', response.status);
    const envelope = await response.json();
    const data = envelope?.data;
    if ((envelope?.code ?? 0) !== 0 || !Array.isArray(data?.items)) throw new KeySourceError('shape', response.status);
    items.push(...data.items);
    pages = Number(data.pages) || 1;
    page += 1;
  } while (page <= pages && items.length < 1000);
  return items;
}

// -> [{id, key, name, group}] for the account's active keys.
export const listPanelKeys = (token, fetcher = fetch) =>
  paged(token, '/api/v1/keys?status=active&page_size=100', fetcher)
    .then(items => items.filter(item => typeof item?.key === 'string' && item.key)
      .map(item => ({id: item.id, key: item.key, name: String(item.name || ''), group: String(item.group?.name || '')})));

// The models this one key may call, straight from the gateway.
export async function listModels(key, fetcher = fetch) {
  const response = await fetcher('/v1/models', {headers: {Authorization: 'Bearer ' + key}, cache: 'no-store'});
  if (response.status === 401) throw new KeySourceError('unauthorized', response.status);
  if (response.status === 403) throw new KeySourceError('forbidden', response.status);
  if (!response.ok) throw new KeySourceError('http', response.status);
  const body = await response.json();
  const ids = (Array.isArray(body?.data) ? body.data : []).map(item => item?.id).filter(id => typeof id === 'string' && id);
  if (!ids.length) throw new KeySourceError('shape', response.status);
  return [...new Set(ids)];
}

export const keySourceMessage = error => error?.kind === 'unauthorized' ? tr('self.keys.panelExpired')
  : error?.kind === 'shape' ? tr('self.keys.panelShape') : tr('self.keys.panelUnavailable');
