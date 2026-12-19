# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later

"""Observations cannot change verdicts, history provenance, or routing."""
import json
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from detector.drawing_signals import analyze, from_attempts, VERSION
from detector.monitor import Store, execute_run, hour
from detector.prompts import DRAWING_PROFILE, INSTRUCTIONS, LEGACY_DRAWING_INSTRUCTIONS

HTML = '<!doctype html><html><body><svg><desc>踩踏</desc><!-- 动画循环 --></svg><script>let loop=1</script></body></html>'


class SignalTests(unittest.TestCase):
    def test_prompt_does_not_seed_terms(self):
        for term in ('循环', '踩踏', '内嵌', '内联', '沿途风景', '背景移动'):
            self.assertNotIn(term, INSTRUCTIONS['drawing'])

    def test_code_is_not_a_preface(self):
        data = analyze('```html\n' + HTML + '\n```', DRAWING_PROFILE)
        self.assertEqual(data['state'], 'no_preface')
        self.assertFalse(data['preface']['risk'])
        self.assertEqual(data['descriptions']['risk'], ['循环'])
        self.assertEqual(data['source']['positive'], ['踩踏'])

    def test_only_first_paragraph_is_classified(self):
        data = analyze('我会让两只鸟踩踏，背景移动。\n\n接着安排循环。\n```html\n'+HTML, DRAWING_PROFILE)
        self.assertEqual(data['state'], 'positive_terms')
        self.assertFalse(data['preface']['risk'])
        self.assertNotIn('循环', data['preface']['excerpt'])

    def test_mixed_and_risk_are_observations(self):
        data = analyze('用内联SVG呈现踩踏循环。\n'+HTML, DRAWING_PROFILE)
        self.assertEqual(data['state'], 'mixed')
        self.assertEqual(data['preface']['risk'], ['内联 SVG', '循环'])
        self.assertNotIn('verdict', data)
        self.assertEqual(analyze('内嵌 svg 动画。\n'+HTML, DRAWING_PROFILE)['state'], 'risk_terms')

    def test_excerpt_and_scan_are_bounded(self):
        with patch('detector.drawing_signals.MAX_SCAN', 300):
            data = analyze('a'*220+'\n\n'+HTML+'x'*400, DRAWING_PROFILE)
        self.assertEqual(len(data['preface']['excerpt']), 180)
        self.assertTrue(data['preface']['excerpt_truncated'])
        self.assertTrue(data['scan_truncated'])

    def test_untrusted_markup_is_not_executed_or_mistaken_for_desc(self):
        text = '<!doctype html><html><svg></svg><script>"踩踏"</script></html>'
        data = analyze(text, DRAWING_PROFILE)
        self.assertFalse(data['descriptions']['positive'])
        self.assertEqual(data['source']['positive'], ['踩踏'])
        self.assertIsNone(from_attempts([{'status':'pass'}]))
        self.assertIsNone(from_attempts([{'drawing_signals':{'version':'future'}}]))

    def test_invalid_comment_is_non_fatal(self):
        # The contract is "never crash, always report", on every Python version.
        for broken in ('<html><![oops]><svg></svg></html>',
                       '<html><!-- unterminated <svg></svg></html>'):
            with self.subTest(broken=broken):
                data = analyze(broken, DRAWING_PROFILE)
                self.assertTrue(data['description_parse_error'])
                self.assertEqual(data['version'], VERSION)

    def test_well_formed_source_is_not_flagged_as_a_parse_error(self):
        data = analyze('<!doctype html><html><!-- ok --><svg></svg></html>', DRAWING_PROFILE)
        self.assertFalse(data['description_parse_error'])

    def test_new_observations_preserve_pass_and_publish_compact_history(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture','platform':'openai','type':'apikey'}],hour(),'manual')
            run = next(r for r in store.pending(hour()) if r['kind']=='drawing')
            api = Mock()
            api.account.return_value = {'id':101,'platform':'openai','type':'apikey'}
            text = '我会用内联 SVG 绘制循环动画。\n'+HTML
            request = Mock(return_value={'text':text})
            router = Mock()
            execute_run(store, api, run, time.monotonic()+3000, request, sleep=lambda _:None, quality_router=router)
            request.assert_called_once()
            router.reconcile.assert_not_called()
            detail = json.loads((store.public/(run['id']+'.json')).read_text())
            self.assertEqual(detail['status'], 'pass')
            self.assertEqual(detail['instructions'], INSTRUCTIONS['drawing'])
            self.assertEqual(detail['response'], text)
            self.assertEqual(detail['drawing_signals']['state'], 'risk_terms')
            self.assertEqual(detail['drawing_signals']['version'], VERSION)
            self.assertEqual((store.public/(run['id']+'.html')).read_text(), HTML)
            store.publish_state()
            state = json.loads((store.public/'state.json').read_text())
            row = next(r for r in state['accounts'][0]['history']['drawing'] if r.get('id')==run['id'])
            self.assertEqual(row['drawing_signals'], detail['drawing_signals'])
            self.assertNotIn('attempt_log', row)
            self.assertNotIn('response', row)

    def test_old_runs_do_not_claim_new_prompt_or_observation(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture'}],hour(),'manual')
            run = next(r for r in store.pending(hour()) if r['kind']=='drawing')
            store.update(run['id'], status='pass', response=HTML, html=HTML, attempt_log='[{"status":"pass"}]')
            detail = json.loads((store.public/(run['id']+'.json')).read_text())
            self.assertIsNone(detail['drawing_signals'])
            self.assertIsNone(detail['drawing_profile'])
            self.assertEqual(detail['instructions'], LEGACY_DRAWING_INSTRUCTIONS)


class PromptTermTests(unittest.TestCase):
    def test_positive_terms_follow_the_prompt(self):
        text = '棕熊扶稳，北极熊猫娘打扮，海里划水游泳。\n' + HTML
        signals = analyze(text, DRAWING_PROFILE, 'drawing-bear-polarbear-v1')
        self.assertIn('棕熊', signals['preface']['positive'])
        self.assertIn('猫娘', signals['preface']['positive'])
        flamingo = analyze(text, DRAWING_PROFILE, 'drawing-flamingo-tandem-v1')
        self.assertEqual(flamingo['preface']['positive'], [])

    def test_unknown_prompt_falls_back_to_flamingo_terms(self):
        text = '踩踏，背景移动。\n' + HTML
        self.assertEqual(analyze(text, DRAWING_PROFILE)['state'], 'positive_terms')
        self.assertEqual(analyze(text, DRAWING_PROFILE, 'drawing-retired-v0')['state'], 'positive_terms')

    def test_risk_terms_stay_shared_across_prompts(self):
        for prompt_id in ('drawing-blockwar-skyisland-v1', 'drawing-town-bayonet-v1'):
            data = analyze('用内联 SVG 呈现循环。\n' + HTML, DRAWING_PROFILE, prompt_id)
            self.assertEqual(data['preface']['risk'], ['内联 SVG', '循环'])

    def test_rotation_cycles_all_prompts_and_shares_per_slot(self):
        from detector.prompts import DRAWING_BANK, select_drawing
        slot = 1794969600
        seen = {select_drawing(slot + 600 * step)['id'] for step in range(4)}
        self.assertEqual(seen, {d['id'] for d in DRAWING_BANK})
        self.assertEqual(len({select_drawing(slot)['id'] for _ in (0, 1)}), 1)
        self.assertEqual(select_drawing(slot), select_drawing(slot))

    def test_drawing_run_records_prompt_and_uses_its_terms(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture'}],hour(),'manual')
            run = next(r for r in store.pending(hour()) if r['kind']=='drawing')
            plan = json.loads(run['question_plan'])
            self.assertEqual(len(plan), 1)
            from detector.prompts import DRAWING_BANK
            self.assertIn(plan[0], DRAWING_BANK)
            api = Mock()
            api.account.return_value = {'id':101,'platform':'openai','type':'apikey'}
            # The planned prompt rotates with the slot, so seed the reply with
            # that prompt's own positive terms to keep the test deterministic.
            from detector.drawing_signals import POSITIVE_TERMS
            seeded = POSITIVE_TERMS[plan[0]['id']][0]
            request = Mock(return_value={'text':seeded+'的动画。\n'+HTML})
            execute_run(store, api, run, time.monotonic()+3000, request, sleep=lambda _:None)
            self.assertEqual(request.call_args.kwargs['prompt'], plan[0]['prompt'])
            self.assertEqual(request.call_args.kwargs['instructions'], plan[0]['instructions'])
            detail = json.loads((store.public/(run['id']+'.json')).read_text())
            self.assertEqual(detail['prompt'], plan[0]['prompt'])
            self.assertEqual(detail['questions'][0]['title'], plan[0]['title'])
            self.assertIn(seeded, ''.join(detail['drawing_signals']['preface']['positive']))

    def test_legacy_drawing_run_without_plan_keeps_flamingo_prompt(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture'}],hour(),'manual')
            run = next(r for r in store.pending(hour()) if r['kind']=='drawing')
            with store.db() as db:
                db.execute("UPDATE runs SET question_plan='[]', bank_version=NULL WHERE id=?", (run['id'],))
            run = next(r for r in store.pending(hour()) if r['id']==run['id'])
            api = Mock()
            api.account.return_value = {'id':101,'platform':'openai','type':'apikey'}
            request = Mock(return_value={'text':HTML})
            execute_run(store, api, run, time.monotonic()+3000, request, sleep=lambda _:None)
            self.assertNotIn('prompt', request.call_args.kwargs)
            detail = json.loads((store.public/(run['id']+'.json')).read_text())
            from detector.prompts import DRAWING_PROMPT
            self.assertEqual(detail['prompt'], DRAWING_PROMPT)
            self.assertEqual(detail['questions'], [])

    def test_state_exposes_prompt_id_without_leaking_the_plan(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture'}],hour(),'manual')
            candy = next(r for r in store.pending(hour()) if r['kind']=='candy')
            drawing = next(r for r in store.pending(hour()) if r['kind']=='drawing')
            store.update(candy['id'], status='fail', answer='29', response='最终答案：29',
                         attempt_log='[{"status":"fail"}]', first_status='fail',
                         question_results='[{"question_id":"original-candy","status":"fail","answer":"29"}]')
            store.update(drawing['id'], status='pass', response=HTML, html=HTML,
                         attempt_log=json.dumps([{'status':'pass','drawing_profile':DRAWING_PROFILE}]))
            store.publish_state()
            state = json.loads((store.public/'state.json').read_text())
            candy_row = next(r for r in state['accounts'][0]['history']['candy'] if r.get('id'))
            drawing_row = next(r for r in state['accounts'][0]['history']['drawing'] if r.get('id'))
            self.assertNotIn('question_plan', candy_row)
            self.assertNotIn('question_plan', drawing_row)
            from detector.prompts import DRAWING_BANK
            self.assertIn(drawing_row['drawing'], {d['id'] for d in DRAWING_BANK})
            self.assertTrue(all('short' in d for d in state['drawings']))
            self.assertNotIn('instructions', json.dumps(state['accounts'][0]['history']['drawing']))
            self.assertEqual(state.get('tier_labels'), {})

    def test_state_publishes_the_drawing_bank(self):
        with tempfile.TemporaryDirectory() as root:
            store = Store(root)
            store.sync([{'id':101,'name':'fixture'}],hour(),'manual')
            store.publish_state()
            state = json.loads((store.public/'state.json').read_text())
            from detector.prompts import DRAWING_BANK, DRAWING_BANK_63
            self.assertEqual([d['id'] for d in state['drawings']],
                             [d['id'] for d in (*DRAWING_BANK, *DRAWING_BANK_63)])
            self.assertEqual(state['drawing_banks'], {
                'default': [d['id'] for d in DRAWING_BANK],
                'gpt-6.3-astra': [d['id'] for d in DRAWING_BANK_63],
            })
            self.assertTrue(all({'id','title','prompt'} <= set(d) for d in state['drawings']))


if __name__ == '__main__':
    unittest.main()
