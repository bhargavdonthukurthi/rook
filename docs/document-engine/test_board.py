"""Coordination checks; no application implementation or repository mutation."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from board import inspect

class BoardTests(unittest.TestCase):
    def run_board(self, records):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); (root/'status').mkdir(); (root/'tasks').mkdir()
            for t in records:
                (root/'status'/f"D{t['id']}.json").write_text(json.dumps(t))
                (root/'tasks'/f"{t['id']}.md").write_text('packet')
            return inspect(root)
    def task(self,id,deps=(),**kw):
        return dict(id=id,dependencies=list(deps),status=kw.pop('status','todo'),owner=None,evidence=[],reservations=[],**kw)
    def test_review_does_not_unlock(self):
        a=self.task('A',status='review'); a.update(owner='agent',evidence=['checks'])
        result=self.run_board([a,self.task('B',['A'])])
        self.assertEqual([t['id'] for t in result['waiting']],['B'])
    def test_integrated_done_unlocks(self):
        a=self.task('A',status='done'); a.update(evidence=['checks'],integrated_commit='sha')
        result=self.run_board([a,self.task('B',['A'])])
        self.assertEqual([t['id'] for t in result['ready']],['B']); self.assertFalse(result['errors'])
    def test_cycle_and_missing_dependency(self):
        result=self.run_board([self.task('A',['B']),self.task('B',['A','missing'])])
        self.assertTrue(any('cycle' in e for e in result['errors']))
        self.assertTrue(any('unknown dependency' in e for e in result['errors']))
    def test_reservation_conflicts(self):
        a=self.task('A',status='in_progress'); a.update(owner='one',reservations=['shared'])
        b=copy.deepcopy(a); b.update(id='B',owner='two')
        self.assertEqual(self.run_board([a,b])['reservation_conflicts'],{'shared':['A','B']})

if __name__=='__main__': unittest.main()
