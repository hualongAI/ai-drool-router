#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later
"""Write the probe requests detector.upstream would send, as fixtures for the dashboard tests.

web/src/selftest/protocol.test.js builds the same requests in the browser's shape and compares
them with this file, which is why it must come from the worker's own builder and not from hand.
Fake credentials only. Run from the repo root:

    DROOL_CONFIG=$PWD/config.example.json python3 scripts/selftest_reference_requests.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from detector import upstream

REQUEST_ID = '0f5b1a2c-3d4e-4f50-9a61-7c8d9e0f1a2b'
KEY = 'sk-fixture-key-0000000000000000'
BASE = {'id': 'a' * 12, 'name': 'fixture', 'type': 'apikey', 'status': 'active',
        'credentials': {'api_key': KEY, 'base_url': 'https://gateway.invalid'}}
CASES = {
    # name: (account, kind)
    'responses': ({**BASE, 'platform': 'openai', 'model': 'gpt-6-astra', 'effort': 'medium'}, 'candy'),
    'responses-default': ({**BASE, 'platform': 'openai', 'model': 'gpt-6-astra', 'effort': 'default'}, 'drawing'),
    'chat': ({**BASE, 'platform': 'openai', 'model': 'gpt-6-astra', 'effort': 'high',
              'extra': {'openai_responses_supported': False}}, 'candy'),
    'messages': ({**BASE, 'platform': 'anthropic', 'model': 'claude-sonnet-5-5', 'effort': 'high'}, 'drawing'),
    'gemini': ({**BASE, 'platform': 'gemini', 'model': 'gemini-3-pro', 'effort': 'low'}, 'candy'),
}
PROMPT = '题面 fixture'
INSTRUCTIONS = '作答说明 fixture'  # build_request adds the fresh-request prefix itself


def main():
    out = {}
    for name, (account, kind) in CASES.items():
        url, headers, payload = upstream.build_request(account, kind, prompt=PROMPT, instructions=INSTRUCTIONS, request_id=REQUEST_ID)
        out[name] = {'url': url, 'headers': headers, 'payload': payload}
    target = Path(__file__).resolve().parent.parent / 'web' / 'src' / 'selftest' / 'fixtures' / 'probe-requests.json'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'wrote {target} ({len(out)} requests, {REQUEST_ID})')


if __name__ == '__main__':
    main()
