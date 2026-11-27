// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {translate} from './i18n-core.js';

// Every string the self-test tab can show, read straight out of the source that asks for it.
const here = new URL('.', import.meta.url);
const sources = ['SelfTest.jsx', 'main.jsx', ...readdirSync(new URL('selftest/', here)).filter(name => name.endsWith('.js') && !name.endsWith('.test.js')).map(name => 'selftest/' + name)];
const used = new Set(sources.flatMap(name => [...readFileSync(new URL(name, here), 'utf8').matchAll(/'((?:self|tabs)\.[A-Za-z.]+)'/g)].map(match => match[1])));
const defined = [...readFileSync(new URL('i18n-core.js', here), 'utf8').matchAll(/'((?:self|tabs)\.[A-Za-z.]+)':/g)].map(match => match[1]);
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

test('every self-test string exists in both languages', () => {
  for (const key of used) {
    assert.notEqual(translate('zh', key), key, 'zh is missing ' + key);
    assert.notEqual(translate('en', key), key, 'en is missing ' + key);
  }
  for (const key of defined) {
    assert.notEqual(translate('en', key), key, 'en is missing ' + key);
    assert.notEqual(translate('zh', key), key, 'zh is missing ' + key);
  }
});

test('placeholders mean the same thing in both languages', () => {
  for (const key of used) assert.deepEqual(placeholders(translate('en', key)), placeholders(translate('zh', key)), key);
});

test('no self-test string is left unused', () => {
  assert.deepEqual([...new Set(defined)].filter(key => !used.has(key)), []);
});

test('a variable fills every placeholder', () => {
  assert.equal(translate('en', 'self.form.modelReady', {n: 7}), 'Key accepted: 7 models to choose from.');
  assert.equal(translate('zh', 'self.form.count', {n: 3, max: 8000}), '3 / 8000 字');
});
