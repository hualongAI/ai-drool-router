#!/usr/bin/env python3

# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later
"""Serve the dashboard with synthetic data so the UI can be reviewed offline.

This never contacts Sub2API and never reads a credential. It writes a small
state.json into a temporary data directory and starts the read-only dashboard,
which is what a deployer sees in production minus the live probes.

    python3 scripts/dev_preview.py
    python3 scripts/dev_preview.py --port 4192
    python3 scripts/dev_preview.py --write-only --data /tmp/drool-preview
"""
import argparse
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from detector import server

HOUR = 3600
# Synthetic data is anchored to a fixed moment so the static demo builds
# byte-for-byte reproducibly. Override with DROOL_DEMO_EPOCH for a live-looking
# preview without breaking `build_demo.py --check`.
ANCHOR = int(os.environ.get('DROOL_DEMO_EPOCH') or 1790640000)


def _slot(offset_hours):
    return ANCHOR - offset_hours * HOUR


def _run_id(slot, salt):
    return '%032x' % ((slot * 2654435761 + salt) % (1 << 128))


ARTIFACT_TEMPLATE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demo artwork</title>
<style>html,body{margin:0;height:100%;background:#8fd0e8}svg{display:block;width:100%;height:100%}</style>
</head><body>
<svg viewBox="0 0 640 360" role="img" aria-label="Two flamingos riding a tandem bicycle">
  <rect width="640" height="360" fill="#8fd0e8"/>
  <circle cx="540" cy="66" r="34" fill="#ffe9a3"/>
  <path d="M0 268h640v92H0z" fill="#f0d9a8"/>
  <path d="M0 268c90-26 190-26 280 0s270 26 360 0v20c-90 26-270 26-360 0S90 288 0 288z" fill="#7fc4dd"/>
  <g stroke="#2b3a4a" stroke-width="6" fill="none">
    <circle cx="250" cy="286" r="34"/><circle cx="452" cy="286" r="34"/>
    <path d="M250 286h96l46-70"/><path d="M346 286l44-70"/>
    <animateTransform attributeName="transform" type="translate" values="0 0;4 0;0 0" dur="1.6s" repeatCount="indefinite"/>
  </g>
  <g fill="#ff8fb8" stroke="#d95f8c" stroke-width="3">
    <g><ellipse cx="300" cy="150" rx="44" ry="30"/><circle cx="336" cy="116" r="17"/>
      <path d="M350 118c14 2 22 8 26 14-10 4-20 2-28-4z" fill="#ffd166" stroke="none"/>
      <path d="M330 150c-8 18-6 34 4 44" fill="none"/><path d="M292 176l-10 34" fill="none"/></g>
    <g><ellipse cx="416" cy="168" rx="34" ry="23"/><circle cx="444" cy="140" r="13"/>
      <path d="M455 142c11 2 18 6 21 11-8 3-16 2-22-3z" fill="#ffd166" stroke="none"/>
      <path d="M420 188l-6 26" fill="none"/></g>
  </g>
</svg></body></html>
"""


def _detail(run, name, platform, model, kind):
    """Build the per-run record the dashboard fetches from /api/runs/<id>."""
    expected = 21 if kind == 'candy' else None
    answer = run.get('answer')
    prompt = ('在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状。最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？'
              if kind == 'candy' else
              '创建一个 HTML，用 SVG 绘制一只大火烈鸟和一只小火烈鸟骑双人自行车的 2D 动画，不需要任何测试。')
    response = ('最终答案：%s' % answer) if kind == 'candy' and answer is not None else (
        '<!doctype html><html><body><svg viewBox="0 0 640 360">…</svg></body></html>' if kind == 'drawing' else None)
    detail = {
        'id': run['id'], 'name': name, 'slot': run['slot'], 'kind': kind, 'status': run['status'],
        'attempts': run.get('attempts', 1), 'created_at': run['slot'], 'finished_at': run['slot'] + 96,
        'duration': run.get('duration'), 'error_code': run.get('error_code'), 'error': None,
        'answer': answer, 'response': response, 'actual_model': None, 'source': 'demo',
        'model': model, 'effort': 'medium', 'platform': 'masked',
        'prompt': prompt, 'instructions': '请独立解答用户的题目。可以先解释推理，最后一行严格使用“最终答案：N”。',
        'expected_answer': expected, 'tokens': {'input_tokens': 128, 'output_tokens': 1024},
        'attempt_log': [{'attempt': 1, 'status': run['status'], 'seconds': run.get('duration') or 12.0,
                         'request_id': _run_id(run['slot'], 909)}],
        'artifact_url': ('/artifacts/%s.html' % run['id']) if kind == 'drawing' and run['status'] == 'pass' else None,
        'bank_version': run.get('bank_version'), 'first_status': run.get('first_status'),
        'phase': run.get('phase'),
    }
    if kind == 'candy':
        question = {'id': 'original-candy', 'title': '原始糖果题', 'prompt': prompt,
                    'instructions': detail['instructions'], 'expected': '21', 'source': 'demo fixture',
                    'version': 'original-candy-v3-fail-fast-demo'}
        detail['questions'] = [question, question] if run['status'] == 'pass' else [question]
        detail['question_results'] = [{'question_id': 'original-candy',
                                       'answer': str(answer) if answer is not None else None,
                                       'status': run['status'], 'response': response}
                                      for _ in detail['questions']]
    return detail


def _candy(slot, status, answer, ident=None):
    row = {'slot': slot, 'kind': 'candy', 'status': status, 'attempts': 1}
    if status in ('pass', 'fail'):
        row.update({'id': ident or _run_id(slot, 11), 'answer': answer, 'first_status': status,
                    'phase': 'complete', 'duration': 42.5,
                    'bank_version': 'original-candy-v3-fail-fast-demo'})
    return row


def _drawing(slot, status, ident=None):
    row = {'slot': slot, 'kind': 'drawing', 'status': status,
           'attempts': 1 if status == 'pass' else 2}
    if ident:
        row.update({'id': ident, 'duration': 96.4,
                    'error_code': None if status == 'pass' else 'GENERATION_BUDGET_EXCEEDED'})
    return row


def _metric(**overrides):
    metric = {'score': 84.2, 'actual_priority': 1680, 'quality_score': 100.0, 'cost_score': 71.4,
              'stability_score': 100.0, 'speed_score': 63.1, 'quality_rounds': 3,
              'stability_rounds': 3, 'speed_rounds': 3, 'speed_samples': 6,
              'quality_pass': 3, 'quality_fail': 0, 'successful_requests': 6, 'failed_requests': 0,
              'availability': 100.0, 'speed_first_text_seconds': 12.4, 'speed_tokens_per_second': 48.2,
              'status': 'applied', 'updated_at': ANCHOR - 600, 'multiplier': 0.4}
    metric.update(overrides)
    return metric


def _price(multiplier, revision, age=600):
    stamp = ANCHOR - age
    return {'multiplier': multiplier, 'mode': 'fixed', 'updated_at': stamp,
            'evaluated_at': stamp, 'revision': revision * 64}


TIERS = [('0.26 档', 0.26), ('0.15 档', 0.15), ('0.1 档', 0.1)]
MODEL_LABELS = {'gpt-6-astra': 'Astra', 'gpt-6.1-sol': '6.1-Sol'}


def accounts():
    now = ANCHOR
    rows = []
    serial = 0
    for tier_index, (tier_label, _multiplier) in enumerate(TIERS):
        for model in ('gpt-6-astra', 'gpt-6.1-sol'):
            serial += 1
            ident = ('%012d' % serial) * 2
            priority = 100 + 10 * tier_index + ('gpt-6-astra', 'gpt-6.1-sol').index(model)
            candy = [_candy(_slot(i + 1), 'pass' if (i + serial) % 5 else 'fail',
                            21 if (i + serial) % 5 else 33, _run_id(_slot(i + 1), 100 + serial))
                     for i in range(18)]
            drawing = []
            for i in range(18):
                ok = (i + serial) % 6 != 0
                drawing.append(_drawing(_slot(i + 1), 'pass' if ok else 'error',
                                        _run_id(_slot(i + 1), 200 + serial) if ok else None))
            rows.append({'id': ident, 'name': tier_label + ' · ' + MODEL_LABELS[model],
                         'type': None, 'platform': 'masked', 'model': model, 'effort': 'medium',
                         'configured': True, 'paused': False, 'resume_at': 0,
                         'routing': None,
                         'circuit': {'active': 0, 'opened_at': now - 9000, 'trigger_slot': _slot(3)},
                         'priority': _metric(actual_priority=priority, multiplier=None, status='ready',
                                             quality_pass=15, quality_fail=3, successful_requests=33,
                                             failed_requests=3, availability=91.7, updated_at=now - 600),
                         'price': None,
                         'history': {'candy': candy, 'drawing': drawing}})
    return rows


def _models(platform, amount, unpriced=0):
    return {'platform': platform, 'amount_usd': amount, 'unpriced_requests': unpriced}


def state():
    now = ANCHOR
    return {
        'title': 'AI 流口水降智调度 · 示例看板', 'model': 'gpt-6-astra', 'effort': 'medium', 'expected_answer': 21,
        'server_time': now, 'generated_at': now, 'next_run_at': now + 1260,
        'history_hours': 24, 'interval_seconds': 900, 'max_retries': 2, 'refresh_seconds': 30,
        'schedule': {'timezone': 'Asia/Shanghai', 'regular_seconds': 900, 'quiet_seconds': 5400,
                     'quiet_start': '04:00', 'quiet_end': '08:00', 'current_slot': _slot(1),
                     'next_slot': now + 1260, 'interval_seconds': 900},
        'accounts': accounts(),
        # 7 天档位统计（生产由 worker 聚合下发；离线演示给一份合理样本让大数字有值）
        'tier_stats': {'tiers': [], 'overall': {'rate': 97.7, 'samples': 288}},
        'scheduler': {'running': False, 'last_source': 'demo', 'last_completed_slot': _slot(1),
                      'last_account_sync': now - 300, 'quality_routing_enabled': False,
                      'priority_routing_enabled': False, 'sync_error': None},
        'costs': None,
                'request_policy': 'two-request-errors-v1',
        'question_bank': {'version': 'original-candy-v3-fail-fast-demo', 'templates': 1,
                          'confirmation': 'two_consecutive_correct_independent_requests',
                          'failure': 'first_wrong_answer_stops', 'ranking': 'first_answer_rate'},
        'prompts': {
            'candy': '在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状（圆形和五角星形，不同的形状靠手感可以分辨）。现已知不同口味的糖和不同形状的数量统计如下表。参赛者需要在活动前决定摸出的糖果数目，那么，最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？ 苹果味 桃子味 西瓜味 圆形 7 9 8 五角星形 7 6 4',
            'drawing': '创建一个 HTML，用 SVG 绘制一只大火烈鸟和一只小火烈鸟骑双人自行车的 2D 动画，不需要任何测试。'},
        'instructions': {
            'candy': '请独立解答用户的题目。可以先解释推理，最后一行严格使用“最终答案：N”，其中 N 为你的整数答案。',
            'drawing': '先用一小段自然语言简述实现方案，然后给出用户要求的完整、可独立打开的 HTML 源代码。不要调用工具，不要运行测试。'},
        'request_client': None,
        'benchmarks': {'openai': {'model': 'gpt-6-astra / gpt-6.1-sol', 'effort': 'medium', 'label': '分组探针', 'protocol': 'gateway'}},
        # A demo must never look like it is authorised to write to a gateway.
        'routing_writes': {'priority': False, 'callable': False},
        'controls_enabled': True,
        'method': '独立探针定时向各分组发送标准检测题；判分规则公开透明，详见「题目与判定规则」。',
    }


def write_dataset(root, controls_enabled=True):
    """Write one synthetic dataset (state + run records + artwork) under ``root``.

    Shared by the live preview server and the static GitHub Pages demo so both
    render from byte-identical fixtures.
    """
    public = Path(root) / 'public'
    public.mkdir(parents=True, exist_ok=True)
    (Path(root) / 'controls').mkdir(parents=True, exist_ok=True)
    snapshot = state()
    snapshot['controls_enabled'] = bool(controls_enabled)
    (public / 'state.json').write_text(json.dumps(snapshot, ensure_ascii=False))
    written = 0
    for account in snapshot['accounts']:
        for kind in ('candy', 'drawing'):
            for run in account['history'][kind]:
                if not run.get('id'):
                    continue
                detail = _detail(run, account['name'], account['platform'], account['model'], kind)
                (public / (run['id'] + '.json')).write_text(json.dumps(detail, ensure_ascii=False))
                written += 1
                if detail['artifact_url']:
                    (public / (run['id'] + '.html')).write_text(ARTIFACT_TEMPLATE)
    return snapshot, written


def main():
    parser = argparse.ArgumentParser(description='Preview the dashboard with synthetic data.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4191)
    parser.add_argument('--data', default='')
    parser.add_argument('--write-only', action='store_true',
                        help='write the synthetic state and exit; print its directory')
    args = parser.parse_args()
    root = Path(args.data) if args.data else Path(tempfile.mkdtemp(prefix='drool-preview-'))
    public = root / 'public'
    _snapshot, written = write_dataset(root, controls_enabled=False)
    if args.write_only:
        print(root)
        return
    dist = Path(__file__).resolve().parent.parent / 'web' / 'dist'
    if not (dist / 'index.html').exists():
        raise SystemExit('The dashboard has not been built yet: run `cd web && npm ci && npm run build`.')
    httpd = server.make_server(args.host, args.port, dist, public, False)
    print('preview: http://%s:%d/  (data: %s)' % (args.host, args.port, root), flush=True)
    print('Ctrl+C to stop.', flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        if not args.data:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == '__main__':
    main()
