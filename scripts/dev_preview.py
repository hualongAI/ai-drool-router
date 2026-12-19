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
from detector.prompts import (DRAWING_BANK, DRAWING_BANK_63, DRAWING_BANK_63_VERSION,
                              DRAWING_BANK_VERSION)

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


def _bank_item(prompt_id):
    for item in (*DRAWING_BANK, *DRAWING_BANK_63):
        if item['id'] == prompt_id:
            return item
    return DRAWING_BANK[0]


def _scene(title, body, background):
    """One tiny self-contained SVG scene for a demo artifact."""
    return ("""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>%s</title>
<style>html,body{margin:0;height:100%%;background:%s}svg{display:block;width:100%%;height:100%%}</style>
</head><body><svg viewBox="0 0 640 360" role="img" aria-label="%s">%s</svg></body></html>"""
            % (title, background, title, body))


SKY_ISLAND = _scene('空岛战争', """
  <rect width="640" height="360" fill="#bfe8f7"/>
  <ellipse cx="120" cy="80" rx="46" ry="18" fill="#ffffff"/><ellipse cx="540" cy="120" rx="54" ry="20" fill="#ffffff"/>
  <g>
    <rect x="250" y="150" width="150" height="46" fill="#7fbf6a"/><rect x="262" y="196" width="126" height="54" fill="#8a6a4a"/>
    <rect x="250" y="150" width="150" height="10" fill="#9ad57f"/>
    <rect x="300" y="110" width="14" height="44" fill="#7a5a3a"/><ellipse cx="307" cy="98" rx="34" ry="26" fill="#5fae57"/>
    <rect x="352" y="126" width="20" height="24" fill="#d9d9d9"/><rect x="356" y="118" width="12" height="10" fill="#e84a4a"/>
  </g>
  <g fill="#ffffff" opacity=".8"><circle cx="180" cy="240" r="16"/><circle cx="206" cy="238" r="12"/><circle cx="470" cy="250" r="14"/></g>
""", '#bfe8f7')

TOWN_ROAD = _scene('小镇马路', """
  <rect width="640" height="360" fill="#ffe9c7"/>
  <rect y="236" width="640" height="124" fill="#c9c9cf"/><rect y="286" width="640" height="8" fill="#ffffff"/>
  <rect x="40" y="120" width="120" height="116" fill="#e8b07a"/><rect x="60" y="140" width="26" height="26" fill="#7fc4dd"/>
  <rect x="470" y="100" width="140" height="136" fill="#d98f6a"/><rect x="496" y="122" width="28" height="28" fill="#7fc4dd"/>
  <g>
    <circle cx="320" cy="196" r="18" fill="#f0c49a"/><rect x="308" y="214" width="24" height="52" fill="#4a6fa5"/>
    <rect x="330" y="206" width="52" height="8" fill="#c0c8d0"/><rect x="378" y="198" width="10" height="24" fill="#e02020"/>
    <rect x="304" y="266" width="10" height="30" fill="#2f3b52"/><rect x="326" y="266" width="10" height="30" fill="#2f3b52"/>
  </g>
  <ellipse cx="520" cy="70" rx="40" ry="16" fill="#ffffff" opacity=".9"/>
""", '#ffe9c7')

BEAR_SEA = _scene('棕熊北极熊 · 大海游泳', """
  <rect width="640" height="360" fill="#8fd0e8"/>
  <circle cx="560" cy="64" r="34" fill="#ffe9a3"/>
  <path d="M0 232h640v128H0z" fill="#4aa3c9"/>
  <path d="M0 232c90-22 180-22 270 0s270 22 370 0v18c-100 22-270 22-370 0s-180-22-270 0z" fill="#7fc4dd"/>
  <g>
    <ellipse cx="300" cy="250" rx="74" ry="40" fill="#c98a5a"/>
    <circle cx="238" cy="222" r="30" fill="#c98a5a"/><circle cx="228" cy="212" r="7" fill="#8a5a34"/>
    <circle cx="250" cy="214" r="7" fill="#8a5a34"/><circle cx="232" cy="226" r="4" fill="#2b2b2b"/>
    <ellipse cx="352" cy="278" rx="18" ry="14" fill="#c98a5a"/>
  </g>
  <g fill="#ffffff"><circle cx="200" cy="300" r="10"/><circle cx="420" cy="296" r="12"/><circle cx="470" cy="312" r="8"/></g>
""", '#8fd0e8')


def _detail(run, name, platform, model, kind):
    """Build the per-run record the dashboard fetches from /api/runs/<id>."""
    expected = 21 if kind == 'candy' else None
    answer = run.get('answer')
    drawing_item = _bank_item(run.get('drawing')) if kind == 'drawing' else None
    prompt = ('在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状。最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？'
              if kind == 'candy' else
              drawing_item['prompt'])
    instructions = ('请独立解答用户的题目。可以先解释推理，最后一行严格使用“最终答案：N”，其中 N 为你的整数答案。'
                    if kind == 'candy' else drawing_item['instructions'])
    response = ('最终答案：%s' % answer) if kind == 'candy' and answer is not None else (
        '<!doctype html><html><body><svg viewBox="0 0 640 360">…</svg></body></html>' if kind == 'drawing' else None)
    detail = {
        'id': run['id'], 'name': name, 'slot': run['slot'], 'kind': kind, 'status': run['status'],
        'attempts': run.get('attempts', 1), 'created_at': run['slot'], 'finished_at': run['slot'] + 96,
        'duration': run.get('duration'), 'error_code': run.get('error_code'), 'error': None,
        'answer': answer, 'response': response, 'actual_model': None, 'source': 'demo',
        'model': model, 'effort': 'medium', 'platform': 'masked',
        'prompt': prompt, 'instructions': instructions,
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
    else:
        detail['questions'] = [{'id': drawing_item['id'], 'title': drawing_item['title'],
                                'prompt': drawing_item['prompt'],
                                'instructions': drawing_item['instructions'], 'expected': None,
                                'source': drawing_item.get('source', 'demo fixture'),
                                'version': drawing_item.get('version')}]
    return detail


def _candy(slot, status, answer, ident=None):
    row = {'slot': slot, 'kind': 'candy', 'status': status, 'attempts': 1}
    if status in ('pass', 'fail'):
        row.update({'id': ident or _run_id(slot, 11), 'answer': answer, 'first_status': status,
                    'phase': 'complete', 'duration': 42.5,
                    'bank_version': 'original-candy-v3-fail-fast-demo'})
    return row


def _drawing(slot, status, ident=None, prompt_id=None, bank_version=None):
    row = {'slot': slot, 'kind': 'drawing', 'status': status,
           'attempts': 1 if status == 'pass' else 2,
           'drawing': prompt_id or DRAWING_BANK[0]['id'],
           'bank_version': bank_version or DRAWING_BANK_VERSION}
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


# Five groups x three models (13 targets): the 6.3Astra activity group only
# carries 6.3 Astra. `rate`/`samples` are the 7-day aggregates shown above the
# matrix; the per-account histories below produce the tile sparklines.
GROUPS = [
    ('flagship', '旗舰分组', 0.26, 99.3, 486),
    ('pro', 'Pro 分组', 0.15, 99.0, 472),
    ('billion', '特惠分组', 0.10, 98.7, 458),
    ('trillion', '限时特惠分组', 0.06, 97.6, 436),
    ('activity', '6.3 Astra 活动分组', 0.10, 97.4, 236),
]
MODELS = [
    ('gpt-6.2-astra', '6.2 Astra', 99.1),
    ('gpt-6.2-sol', '6.2 Sol', 98.6),
    ('gpt-6.3-astra', '6.3 Astra', 97.4),
]

# Real 6.3 Astra artifacts produced for the new three-prompt bank, kept under
# scripts/demo-art so the static demo and the live preview show them without
# setup. DROOL_DEMO_ART overrides the directory.
DEMO_ART = Path(__file__).resolve().parent / 'demo-art'
REAL_ART = {
    'drawing-beyond-blue-v1': 'beyond-blue.html',
    'drawing-voxel-palace-v1': 'voxel-palace.html',
    'drawing-pelican-bicycle-v1': 'pelican-bicycle.html',
}


def accounts():
    now = ANCHOR
    rows = []
    serial = 0
    fail_period = {'flagship': 48, 'pro': 48, 'billion': 40, 'trillion': 28, 'activity': 48}
    for gi, (gkey, glabel, mult, _grate, _gsamples) in enumerate(GROUPS):
        for mi, (model, mlabel, _mrate) in enumerate(MODELS):
            if gkey == 'activity' and model != 'gpt-6.3-astra':
                continue
            serial += 1
            ident = ('%012d' % serial) * 2
            bank, version = ((DRAWING_BANK_63, DRAWING_BANK_63_VERSION) if model == 'gpt-6.3-astra'
                             else (DRAWING_BANK, DRAWING_BANK_VERSION))
            period = fail_period[gkey]
            if model == 'gpt-6.3-astra':
                period = max(16, period * 3 // 4)
            candy, drawing = [], []
            for i in range(48):
                # Production history is oldest-first; keep the fixture in the
                # same order so `latest()` and the showcase pick the newest run.
                slot = _slot(48 - i)
                passed = (i + serial * 7) % period != 0
                candy.append(_candy(slot, 'pass' if passed else 'fail',
                                    21 if passed else 33, _run_id(slot, 100 + serial)))
                # The newest four slots always pass so the showcase (and the
                # 24-hour artifact window) has fresh artwork for every prompt.
                ok = i >= 44 or (i + serial) % (20 if model == 'gpt-6.3-astra' else 24) != 0
                # Hourly fixture slots advance by six 10-minute blocks, which
                # leaves a three-prompt bank stuck on one index. Rotate by run
                # order instead so the preview exercises every prompt.
                prompt = bank[i % len(bank)]
                drawing.append(_drawing(slot, 'pass' if ok else 'error',
                                        _run_id(slot, 200 + serial) if ok else None,
                                        prompt['id'], version))
            passed_count = sum(1 for row in candy if row['status'] == 'pass')
            rows.append({'id': ident, 'name': glabel + ' · ' + mlabel,
                         'group': gkey, 'group_label': glabel, 'multiplier': mult,
                         'type': None, 'platform': 'masked', 'model': model, 'effort': 'medium',
                         'configured': True, 'paused': False, 'resume_at': 0,
                         'routing': None,
                         'circuit': {'active': 0, 'opened_at': now - 9000, 'trigger_slot': _slot(3)},
                         'priority': _metric(actual_priority=100 + 10 * gi + mi, multiplier=mult,
                                             status='ready', quality_pass=passed_count,
                                             quality_fail=48 - passed_count, successful_requests=96,
                                             failed_requests=48 - passed_count,
                                             availability=round(passed_count / 48 * 100, 1),
                                             updated_at=now - 600),
                         'price': None,
                         'history': {'candy': candy, 'drawing': drawing}})
    return rows


def _models(platform, amount, unpriced=0):
    return {'platform': platform, 'amount_usd': amount, 'unpriced_requests': unpriced}


def _group_stats():
    total = sum(group[4] for group in GROUPS)
    overall = sum(group[3] * group[4] for group in GROUPS) / total
    return {'groups': [{'group': key, 'label': label, 'rate': rate, 'samples': samples}
                       for key, label, _mult, rate, samples in GROUPS],
            'overall': {'rate': round(overall, 1), 'samples': total}}


def _model_stats():
    samples = {'gpt-6.2-astra': 478, 'gpt-6.2-sol': 452, 'gpt-6.3-astra': 426}
    items = [{'model': model, 'rate': rate, 'samples': samples[model]}
             for model, _label, rate in MODELS]
    total = sum(item['samples'] for item in items)
    overall = sum(item['rate'] * item['samples'] for item in items) / total
    return {'models': items, 'overall': {'rate': round(overall, 1), 'samples': total}}


def _drawing_catalog():
    return [{'id': item['id'], 'short': item['short'], 'title': item['title'], 'prompt': item['prompt']}
            for item in (*DRAWING_BANK, *DRAWING_BANK_63)]


def state():
    now = ANCHOR
    groups = _group_stats()
    return {
        'title': 'AI 流口水降智调度 · 智商检测', 'model': 'gpt-6.2-astra', 'effort': 'medium', 'expected_answer': 21,
        'server_time': now, 'generated_at': now, 'next_run_at': now + 1260,
        'history_hours': 48, 'interval_seconds': 900, 'max_retries': 2, 'refresh_seconds': 30,
        'schedule': {'timezone': 'Asia/Shanghai', 'regular_seconds': 900, 'quiet_seconds': 5400,
                     'quiet_start': '04:00', 'quiet_end': '08:00', 'current_slot': _slot(1),
                     'next_slot': now + 1260, 'interval_seconds': 900},
        'accounts': accounts(),
        # 7 天聚合（生产由 worker 下发；离线演示给一份合理样本让大数字有值）
        'tier_stats': {
            'tiers': [{'tier': label, 'rate': rate, 'samples': samples}
                      for _key, label, _mult, rate, samples in GROUPS],
            'overall': groups['overall'],
        },
        'group_stats': groups,
        'model_stats': _model_stats(),
        'drawings': _drawing_catalog(),
        'drawing_banks': {'default': [item['id'] for item in DRAWING_BANK],
                          'gpt-6.3-astra': [item['id'] for item in DRAWING_BANK_63]},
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
        'benchmarks': {'openai': {'model': 'gpt-6.2-astra / gpt-6.2-sol / gpt-6.3-astra',
                                  'effort': 'medium', 'label': '分组探针', 'protocol': 'gateway'}},
        # A demo must never look like it is authorised to write to a gateway.
        'routing_writes': {'priority': False, 'callable': False},
        'controls_enabled': True,
        'method': '独立探针定时向各分组发送标准检测题；判分规则公开透明，详见「题目与判定规则」。',
    }


LEGACY_ART = {
    'drawing-flamingo-tandem-v1': ARTIFACT_TEMPLATE,
    'drawing-blockwar-skyisland-v1': SKY_ISLAND,
    'drawing-town-bayonet-v1': TOWN_ROAD,
    'drawing-bear-polarbear-v1': BEAR_SEA,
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
    art_dir = Path(os.environ['DROOL_DEMO_ART']) if os.environ.get('DROOL_DEMO_ART') else DEMO_ART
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
                    html = LEGACY_ART.get(run.get('drawing'), ARTIFACT_TEMPLATE)
                    filename = (REAL_ART.get(run.get('drawing'))
                                if account['model'] == 'gpt-6.3-astra' else None)
                    if filename and art_dir and art_dir.is_dir():
                        candidate = art_dir / filename
                        if candidate.exists():
                            html = candidate.read_text(encoding='utf-8')
                    (public / (run['id'] + '.html')).write_text(html)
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
