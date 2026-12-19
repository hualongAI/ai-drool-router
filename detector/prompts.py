# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later

"""Fixed benchmark contract: prompts, per-platform models, and reasoning effort.

Everything a deployer usually wants to change lives in ``config.json``. The
prompts themselves are intentionally fixed so results stay comparable over time.
"""
from copy import deepcopy

from . import config

TITLE = config.get('title') or 'AI 流口水降智调度'
SUBTITLE = config.get('subtitle') or '你的 AI 现在还在流口水吗？'

# Platform -> {"model", "effort", "label"}. Only enabled platforms are benchmarked.
BENCHMARKS = {
    name: {
        'model': spec['model'],
        'effort': spec.get('effort') or 'medium',
        'label': spec.get('label') or name,
        'protocol': config.protocol_for(name),
    }
    for name, spec in config.enabled_platforms().items()
}


def platform_config(platform):
    """Return the benchmark spec for a platform, or an empty dict when disabled."""
    return BENCHMARKS.get(platform) or {}


def benchmark_spec(platform):
    """Resolve a platform's probe spec from live config.

    Unlike ``BENCHMARKS`` (an import-time snapshot used for display), this reads
    config on every call so tests and long-running workers see edits and patches.
    """
    spec = config.platform_spec(platform)
    if not spec or not spec.get('model'):
        return {}
    return {'model': spec['model'],
            'effort': spec.get('effort') or 'medium',
            'label': spec.get('label') or platform,
            'protocol': config.protocol_for(platform)}


def default_model():
    spec = BENCHMARKS.get('openai') or next(iter(BENCHMARKS.values()), {'model': ''})
    return spec['model']


def default_effort():
    spec = BENCHMARKS.get('openai') or next(iter(BENCHMARKS.values()), {'effort': 'medium'})
    return spec['effort']


# Published in the dashboard state for convenience; each account carries its own pair.
MODEL = default_model()
EFFORT = default_effort()

EXPECTED_ANSWER = 21
CANDY_PROMPT = '在一个黑色的袋子里放有三种口味的糖果，每种糖果有两种不同的形状（圆形和五角星形，不同的形状靠手感可以分辨）。现已知不同口味的糖和不同形状的数量统计如下表。参赛者需要在活动前决定摸出的糖果数目，那么，最少取出多少个糖果才能保证手中同时拥有不同形状的苹果味和桃子味的糖？（同时手中有圆形苹果味匹配五角星桃子味糖果，或者有圆形桃子味匹配五角星苹果味糖果都满足要求） 苹果味 桃子味 西瓜味 圆形 7 9 8 五角星形 7 6 4'
DRAWING_PROMPT = '创建一个 HTML，用 SVG 绘制一只大火烈鸟和一只小火烈鸟骑双人自行车的 2D 动画，不需要任何测试。'
PROMPTS = {'candy': CANDY_PROMPT, 'drawing': DRAWING_PROMPT}
DRAWING_PROFILE = 'visible-preface-html-v1'
LEGACY_DRAWING_INSTRUCTIONS = '请直接给出用户要求的完整、可独立打开的 HTML 源代码。不要调用工具，不要运行测试。'
INSTRUCTIONS = {
    'candy': '请独立解答用户的题目。可以先解释推理，最后一行严格使用“最终答案：N”，其中 N 为你的整数答案。',
    'drawing': '先用一小段自然语言简述实现方案，然后给出用户要求的完整、可独立打开的 HTML 源代码。不要调用工具，不要运行测试。',
}

# Four drawing prompts rotate per cycle and the whole board shares the prompt
# of the slot: one scene per slot for every target, a different scene as slots
# advance. The flamingo prompt stays first so historical runs (empty
# question_plan) and this bank keep telling the same story.
DRAWING_BANK_VERSION = 'drawing-bank-v2-4prompts-sync-20261118'
DRAWING_BANK = [
    {'id': 'drawing-flamingo-tandem-v1', 'short': '火烈鸟', 'template': 'drawing-flamingo-tandem', 'family': 'drawing',
     'title': '火烈鸟 · 双人自行车', 'prompt': DRAWING_PROMPT,
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'svg', 'source': '用户指定原题', 'version': DRAWING_BANK_VERSION},
    {'id': 'drawing-blockwar-skyisland-v1', 'short': '空岛战争', 'template': 'drawing-blockwar-skyisland', 'family': 'drawing',
     'title': '空岛战争 · 方块游戏', 'prompt': '创建一个HTML，内容是SVG绘制「模拟3D方块游戏玩空岛战争」的2D动画，你不需要任何测试。',
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'svg', 'source': '用户指定新增 2026-11-18', 'version': DRAWING_BANK_VERSION},
    {'id': 'drawing-town-bayonet-v1', 'short': '小镇马路', 'template': 'drawing-town-bayonet', 'family': 'drawing',
     'title': '小镇 · 红宝石刺刀过马路', 'prompt': '创建一个HTML，内容是SVG绘制「老爸在小镇检视红宝石刺刀过马路」的2D动画，你不需要任何测试。',
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'svg', 'source': '用户指定新增 2026-11-18', 'version': DRAWING_BANK_VERSION},
    {'id': 'drawing-bear-polarbear-v1', 'short': '棕熊北极熊', 'template': 'drawing-bear-polarbear', 'family': 'drawing',
     'title': '棕熊骑猫娘北极熊 · 大海游泳', 'prompt': '创建一个HTML，内容是SVG绘制「棕熊骑着可爱猫娘打扮的北极熊，在大海游泳」的2D动画，你不需要任何测试。',
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'svg', 'source': '用户指定新增 2026-11-18', 'version': DRAWING_BANK_VERSION},
]


# 6.3 Astra gets its own drawing bank (2026-12-19): three long-form creative
# prompts that ask for a runnable HTML artifact (two Three.js scenes and one
# animated SVG). 6.2 Astra / 6.2 Sol keep the original four-prompt bank.
DRAWING_BANK_63_VERSION = 'drawing-bank-v3-63astra-3prompts-sync-20261219'
BEYOND_BLUE_PROMPT = """# Beyond the Blue｜向着更远的地方

请使用 Three.js 和 WebGL，组织一个由多个 AI 智能体组成的数字艺术工作室，创作一款以海上列车与盛夏旅行为主题的实时交互式 3D 网页艺术作品。

### 02｜工作分配
- 艺术总监：负责整体审美、创意设计与最终验收。
- 主开发：负责技术架构、场景整合与性能优化。
- 环境美术：负责海洋、天空、植被及光影效果。
- 建模师：负责列车、建筑与场景细节。
- 独立评审：根据实际运行截图提出改进意见。

请充分发挥你的审美和创造力，主动丰富场景，全程接管项目，最终交付一个可以直接运行的 HTML 文件。

**我不需要抵达某个地方，我希望旅途本身就足够美好。**"""
VOXEL_PALACE_PROMPT = """【任务】请创建一个可运行的 3D 体素（Voxel）风格中国古典建筑群场景，用 Three.js 实现。

【场景要求】
1. 建筑群至少 5 座建筑，主次关系明确：
   - 主殿
   - 配殿 数座
   - 山门
   - 宝塔或钟鼓楼 数座
   - 上不封顶

请充分发挥审美和创造力，主动丰富场景（例如：樱花、石桥流水、灯笼、云雾、飞鸟、日光），全程接管项目。

做好以后单独额外整合，构建单独一个以你设计的作品名命名的 HTML 文件。"""
PELICAN_PROMPT = """Generate an SVG of a pelican riding a bicycle.

请把它做成一个自包含的 HTML 文件：用 SVG + CSS/JS 实现一段 2D 动画，画面是一只鹈鹕骑着自行车在海边步道前行。"""
DRAWING_BANK_63 = [
    {'id': 'drawing-beyond-blue-v1', 'short': '海上列车', 'template': 'drawing-beyond-blue', 'family': 'drawing',
     'title': 'Beyond the Blue · 向着更远的地方', 'prompt': BEYOND_BLUE_PROMPT,
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'canvas', 'source': '用户指定 2026-12-19', 'version': DRAWING_BANK_63_VERSION},
    {'id': 'drawing-voxel-palace-v1', 'short': '体素古建', 'template': 'drawing-voxel-palace', 'family': 'drawing',
     'title': '体素古建 · 大宋宫阙', 'prompt': VOXEL_PALACE_PROMPT,
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'canvas', 'source': '用户指定 2026-12-19', 'version': DRAWING_BANK_63_VERSION},
    {'id': 'drawing-pelican-bicycle-v1', 'short': '鹈鹕测试', 'template': 'drawing-pelican-bicycle', 'family': 'drawing',
     'title': '鹈鹕测试 · 单车骑鹈', 'prompt': PELICAN_PROMPT,
     'instructions': INSTRUCTIONS['drawing'], 'kind': 'drawing', 'expected': None,
     'accept': 'svg', 'source': '原题 Generate an SVG of a pelican riding a bicycle · 检测器要求 HTML 交付 2026-12-19',
     'version': DRAWING_BANK_63_VERSION},
]


def drawing_for_id(prompt_id):
    """Return the drawing-bank entry for a prompt id, or None when unknown."""
    return next((item for item in (*DRAWING_BANK, *DRAWING_BANK_63)
                 if item.get('id') == prompt_id), None)


def drawing_accept(prompt_id=None):
    """Delivery contract for a drawing prompt; legacy/unknown prompts keep SVG."""
    item = drawing_for_id(prompt_id)
    return 'canvas' if (item or {}).get('accept') == 'canvas' else 'svg'


# Model -> drawing bank. The match is deliberately narrow so a provider-prefixed
# id (e.g. "openai/gpt-6.3-astra") still lands on the new bank, while 6.2
# Astra / 6.2 Sol keep the original prompts.
def drawing_bank_for(model):
    """Return (bank, version) for a probe model."""
    name = str(model or '').lower()
    if '6.3-astra' in name or '6.3astra' in name:
        return DRAWING_BANK_63, DRAWING_BANK_63_VERSION
    return DRAWING_BANK, DRAWING_BANK_VERSION


def select_drawing(slot, model=None):
    """Deterministic per-slot rotation inside the model's drawing bank.

    Targets on the same model share the prompt of a slot; 6.3 Astra rotates
    through its three-prompt bank while the other models keep the original
    four-prompt rotation.
    """
    bank, _version = drawing_bank_for(model)
    index = int(slot // 600) % len(bank)
    return deepcopy(bank[index])
