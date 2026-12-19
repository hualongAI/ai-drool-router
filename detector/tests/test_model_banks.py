# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later

"""Model-specific drawing banks and group/model aggregate stats."""
import json
import tempfile
import unittest

from detector.monitor import Store, hour
from detector.prompts import (DRAWING_BANK, DRAWING_BANK_63, DRAWING_BANK_63_VERSION,
                              DRAWING_BANK_VERSION, drawing_bank_for, select_drawing)


class ModelBankTests(unittest.TestCase):
    def test_banks_route_by_model(self):
        self.assertEqual(drawing_bank_for('gpt-6.3-astra'), (DRAWING_BANK_63, DRAWING_BANK_63_VERSION))
        self.assertEqual(drawing_bank_for('openai/gpt-6.3-astra')[0], DRAWING_BANK_63)
        self.assertEqual(drawing_bank_for('GPT-6.3-ASTRA')[0], DRAWING_BANK_63)
        self.assertEqual(drawing_bank_for('gpt-6.2-astra'), (DRAWING_BANK, DRAWING_BANK_VERSION))
        self.assertEqual(drawing_bank_for('gpt-6.2-sol'), (DRAWING_BANK, DRAWING_BANK_VERSION))
        self.assertEqual(len(DRAWING_BANK_63), 3)
        self.assertEqual(len(DRAWING_BANK), 4)
        self.assertEqual({item['id'] for item in DRAWING_BANK_63},
                         {'drawing-beyond-blue-v1', 'drawing-voxel-palace-v1',
                          'drawing-pelican-bicycle-v1'})

    def test_63_rotation_is_stable_and_cycles_three(self):
        slot = 1794969600
        seen = {select_drawing(slot + 600 * step, 'gpt-6.3-astra')['id'] for step in range(3)}
        self.assertEqual(seen, {item['id'] for item in DRAWING_BANK_63})
        self.assertEqual(select_drawing(slot, 'gpt-6.3-astra'),
                         select_drawing(slot, 'gpt-6.3-astra'))
        self.assertIn(select_drawing(slot, 'gpt-6.3-astra')['id'],
                      {item['id'] for item in DRAWING_BANK_63})
        chosen = select_drawing(slot, 'gpt-6.3-astra')
        chosen['prompt'] = 'mutated'
        self.assertNotEqual(select_drawing(slot, 'gpt-6.3-astra')['prompt'], 'mutated')
        # 6.2 keeps the original four-prompt rotation.
        legacy = {select_drawing(slot + 600 * step, 'gpt-6.2-sol')['id'] for step in range(4)}
        self.assertEqual(legacy, {item['id'] for item in DRAWING_BANK})

    def test_sync_plans_the_models_own_drawing_bank(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([
                {'id': 201, 'name': '旗舰分组 · 6.3 Astra', 'model': 'gpt-6.3-astra',
                 'group': 'flagship', 'group_label': '旗舰分组', 'multiplier': 0.26,
                 'platform': 'openai', 'type': 'apikey'},
                {'id': 202, 'name': '旗舰分组 · 6.2 Sol', 'model': 'gpt-6.2-sol',
                 'group': 'flagship', 'group_label': '旗舰分组', 'multiplier': 0.26,
                 'platform': 'openai', 'type': 'apikey'},
            ], hour(), 'manual')
            rows = {row['account_id']: row for row in store.pending(hour()) if row['kind'] == 'drawing'}
            new = rows[201]
            self.assertEqual(new['bank_version'], DRAWING_BANK_63_VERSION)
            self.assertIn(json.loads(new['question_plan'])[0], DRAWING_BANK_63)
            old = rows[202]
            self.assertEqual(old['bank_version'], DRAWING_BANK_VERSION)
            self.assertIn(json.loads(old['question_plan'])[0], DRAWING_BANK)

    def test_state_publishes_groups_and_model_stats(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([
                {'id': 301, 'name': '旗舰分组 · 6.3 Astra', 'model': 'gpt-6.3-astra',
                 'group': 'flagship', 'group_label': '旗舰分组', 'multiplier': 0.26,
                 'platform': 'openai', 'type': 'apikey'},
                {'id': 302, 'name': 'Pro 分组 · 6.2 Sol', 'model': 'gpt-6.2-sol',
                 'group': 'pro', 'group_label': 'Pro 分组', 'multiplier': 0.15,
                 'platform': 'openai', 'type': 'apikey'},
            ], hour(), 'manual')
            candy = {row['account_id']: row for row in store.pending(hour()) if row['kind'] == 'candy'}
            store.update(candy[301]['id'], status='pass', first_status='pass', answer='21')
            store.update(candy[302]['id'], status='fail', first_status='fail', answer='33')
            store.publish_state()
            state = json.loads((store.public / 'state.json').read_text())
            by_name = {account['name']: account for account in state['accounts']}
            first = by_name['旗舰分组 · 6.3 Astra']
            self.assertEqual((first['group'], first['group_label'], first['multiplier']),
                             ('flagship', '旗舰分组', 0.26))
            groups = {item['group']: item for item in state['group_stats']['groups']}
            self.assertEqual(groups['flagship']['label'], '旗舰分组')
            self.assertEqual((groups['flagship']['rate'], groups['flagship']['samples']), (100.0, 1))
            self.assertEqual((groups['pro']['rate'], groups['pro']['samples']), (0.0, 1))
            models = {item['model']: item for item in state['model_stats']['models']}
            self.assertEqual(models['gpt-6.3-astra']['rate'], 100.0)
            self.assertEqual(models['gpt-6.2-sol']['rate'], 0.0)
            self.assertEqual(state['group_stats']['overall']['samples'], 2)


if __name__ == '__main__':
    unittest.main()
