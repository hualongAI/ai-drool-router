# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later

"""Self-test support on the credential-free web service (2026-11-25).

The dashboard's 自助检测 tab needs three things from this process and nothing else:
a sandboxed preview host, the board's own grader behind a bounded stateless call,
and the published answer contracts. None of them may accept or store a credential.
"""
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from detector import server

STATE = {'title': 'board', 'generated_at': 1, 'expected_answer': 21,
         'accounts': [], 'tier_stats': {'tiers': [], 'overall': {'rate': None, 'samples': 0}},
         'prompts': {'candy': 'q', 'drawing': 'd'}, 'drawings': [], 'scheduler': {}}
HTML = '<!doctype html><html><body>方案<svg viewBox="0 0 10 10"><desc>踩踏</desc></svg></body></html>'
CANVAS_HTML = '<!doctype html><html><body><canvas id="scene"></canvas></body></html>'
THREE_HTML = '<!doctype html><html><body><script src="https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js"></script></body></html>'


class SelfTestApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        (root / 'public').mkdir()
        (root / 'public' / 'state.json').write_text(json.dumps(STATE), encoding='utf-8')
        (root / 'dist').mkdir()
        (root / 'dist' / 'index.html').write_text('<!doctype html>', encoding='utf-8')
        cls.httpd = server.make_server('127.0.0.1', 0, root / 'dist', root / 'public')
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(5)
        cls.tmp.cleanup()

    def call(self, method, path, body=None, headers=None, raw=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.httpd.server_address[1], timeout=10)
        payload = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        base = {} if body is None else {'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:%d' % self.httpd.server_address[1]}
        connection.request(method, path, body=payload, headers={**base, **(headers or {})})
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response, data

    def inspect(self, **overrides):
        body = {'kind': 'candy', 'text': '推理略\n最终答案：21', **overrides}
        return self.call('POST', '/api/selftest/inspect', body)

    # ---- preview host ----
    def test_preview_frame_is_sandboxed_by_its_own_policy_and_stores_nothing(self):
        response, data = self.call('GET', '/api/selftest/preview-frame')
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('Content-Security-Policy'), server.PREVIEW_CSP)
        self.assertIn('sandbox allow-scripts', response.getheader('Content-Security-Policy'))
        self.assertIn("connect-src 'none'", response.getheader('Content-Security-Policy'))
        self.assertEqual(response.getheader('Cache-Control'), 'no-store')
        self.assertEqual(response.getheader('X-Content-Type-Options'), 'nosniff')
        self.assertIn(b'selftest-preview', data)
        # Only the parent window may hand in content, and only as a string.
        self.assertIn(b'event.source!==parent', data)
        self.assertIn(b"typeof data.html!=='string'", data)
        self.assertNotIn(b'fetch(', data)

    def test_other_pages_keep_the_app_policy(self):
        for path in ('/', '/api/state', '/missing-selftest'):
            response, _ = self.call('GET', path)
            self.assertEqual(response.getheader('Content-Security-Policy'), server.APP_CSP, path)

    # ---- published contracts ----
    def test_state_carries_the_answer_contracts(self):
        response, data = self.call('GET', '/api/state')
        self.assertEqual(response.status, 200)
        instructions = json.loads(data)['instructions']
        self.assertEqual(set(instructions), {'candy', 'drawing'})
        self.assertIn('最终答案', instructions['candy'])

    # ---- grader shared with the board ----
    def test_candy_is_graded_by_the_board_grader(self):
        _, data = self.inspect(text='所以最少需要取出 21 个糖果。\n最终答案：21')
        self.assertEqual(json.loads(data), {'grade': {'status': 'pass', 'answer': '21'}})
        _, data = self.inspect(text='最终答案：22')
        self.assertEqual(json.loads(data)['grade']['status'], 'fail')
        _, data = self.inspect(text='我认为可能是 20 也可能是 21。')
        self.assertEqual(json.loads(data)['grade'], {'status': 'unknown', 'answer': None})

    def test_drawing_reports_completeness_and_signals(self):
        _, data = self.inspect(kind='drawing', text='方案：踩踏与沿途风景。\n```html\n' + HTML + '\n```',
                               prompt_id='drawing-flamingo-tandem-v1')
        result = json.loads(data)
        self.assertTrue(result['drawing']['complete'])
        self.assertEqual(result['drawing']['expect'], 'svg')
        self.assertTrue(result['html']['document'] and result['html']['svg'])
        self.assertEqual(result['drawing']['signals']['version'], 'visible-text-signals-v1')
        self.assertEqual(result['drawing']['signals']['prompt'], 'drawing-flamingo-tandem-v1')
        self.assertIn('踩踏', result['drawing']['signals']['preface']['positive'])

    def test_drawing_completeness_follows_prompt_contract(self):
        _, data = self.inspect(kind='drawing', text=THREE_HTML, prompt_id='drawing-beyond-blue-v1')
        result = json.loads(data)
        self.assertEqual(result['drawing']['expect'], 'canvas')
        self.assertTrue(result['drawing']['complete'])
        self.assertEqual(result['html'], {'document': True, 'svg': False})
        _, data = self.inspect(kind='drawing', text=CANVAS_HTML, prompt_id='drawing-voxel-palace-v1')
        result = json.loads(data)
        self.assertEqual(result['drawing']['expect'], 'canvas')
        self.assertTrue(result['drawing']['complete'])
        _, data = self.inspect(kind='drawing', text=HTML, prompt_id='drawing-voxel-palace-v1')
        result = json.loads(data)
        self.assertEqual(result['drawing']['expect'], 'canvas')
        self.assertFalse(result['drawing']['complete'])
        _, data = self.inspect(kind='drawing', text=CANVAS_HTML, prompt_id='drawing-flamingo-tandem-v1')
        result = json.loads(data)
        self.assertEqual(result['drawing']['expect'], 'svg')
        self.assertFalse(result['drawing']['complete'])
        _, data = self.inspect(kind='drawing', text=HTML, prompt_id='drawing-pelican-bicycle-v1')
        result = json.loads(data)
        self.assertEqual(result['drawing']['expect'], 'svg')
        self.assertTrue(result['drawing']['complete'])

    def test_incomplete_or_unsafe_drawing_input_is_reported_not_guessed(self):
        _, data = self.inspect(kind='drawing', text='<html><svg></svg>', prompt_id='x"><script>')
        result = json.loads(data)
        self.assertFalse(result['drawing']['complete'])
        self.assertEqual(result['drawing']['expect'], 'svg')
        self.assertFalse(result['html']['document'])
        self.assertIsNone(result['drawing']['signals']['prompt'])
        _, data = self.inspect(kind='custom', text='只有一段 SVG：<svg></svg>')
        result = json.loads(data)
        self.assertNotIn('drawing', result)
        self.assertEqual(result['html'], {'document': False, 'svg': True})

    # ---- the endpoint is bounded and same-origin only ----
    def test_gate_rejects_everything_that_is_not_a_same_origin_json_post(self):
        same = 'http://127.0.0.1:%d' % self.httpd.server_address[1]
        json_type = {'Content-Type': 'application/json'}
        oversized = json.dumps({'kind': 'candy', 'text': 'x' * (server.SELF_TEST_BODY_BYTES + 1)}).encode()
        cases = [
            ('no origin', json_type, b'{}', 403),
            ('foreign origin', {**json_type, 'Origin': 'https://evil.example'}, b'{}', 403),
            ('origin host mismatch', {**json_type, 'Origin': 'http://127.0.0.1:1'}, b'{}', 403),
            ('not json content', {'Origin': same}, b'{}', 415),
            ('empty body', {**json_type, 'Origin': same}, b'', 413),
            # the size is refused from Content-Length alone: the body is never read
            ('oversized body', {**json_type, 'Origin': same, 'Content-Length': str(len(oversized))}, b'', 413),
            ('not json', {**json_type, 'Origin': same}, b'not json', 400),
            ('array', {**json_type, 'Origin': same}, b'[]', 400),
            ('text not a string', {**json_type, 'Origin': same}, b'{"kind":"candy","text":5}', 400),
            ('unknown kind', {**json_type, 'Origin': same}, b'{"kind":"other","text":"x"}', 400),
            ('text missing', {**json_type, 'Origin': same}, b'{"kind":"candy"}', 400),
        ]
        for name, headers, raw, expected in cases:
            with self.subTest(case=name):
                response, _ = self.call('POST', '/api/selftest/inspect', raw=raw, headers=headers)
                self.assertEqual(response.status, expected)
        response, data = self.call('POST', '/api/selftest/inspect', raw=b'{"kind":"candy","text":"\xe6\x9c\x80\xe7\xbb\x88\xe7\xad\x94\xe6\xa1\x88\xef\xbc\x9a21"}',
                                   headers={**json_type, 'Origin': same})
        self.assertEqual((response.status, json.loads(data)), (200, {'grade': {'status': 'pass', 'answer': '21'}}))

    def test_inspect_is_never_reachable_by_get_or_put(self):
        response, _ = self.call('GET', '/api/selftest/inspect')
        self.assertEqual(response.status, 404)
        response, _ = self.call('PUT', '/api/selftest/inspect', {'kind': 'candy', 'text': '最终答案：21'})
        self.assertEqual(response.status, 405)

    def test_other_methods_and_paths_stay_read_only(self):
        response, _ = self.call('POST', '/api/selftest/nothing', {'kind': 'candy', 'text': 'x'},
                                headers={'Origin': 'http://127.0.0.1:%d' % self.httpd.server_address[1]})
        self.assertEqual(response.status, 405)


if __name__ == '__main__':
    unittest.main()
