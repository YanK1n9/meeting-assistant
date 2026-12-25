import tempfile
import unittest
from pathlib import Path

import core
from core import Term


def seg(i, start, end, spk, text):
    return {"id": i, "start": start, "end": end, "spk": spk, "text": text}


class Terms(unittest.TestCase):
    def test_alias_is_single_pass_and_spares_correct_terms(self):
        terms = [Term("差分隐私", ["差分引思"]), Term("联邦学习", ["联帮学习", "学习"])]
        s = [seg(0, 0, 1, "0", "差分引思和联帮学习还有联邦学习")]
        log = core.apply_aliases(s, terms)
        self.assertEqual(s[0]["text"], "差分隐私和联邦学习还有联邦学习")
        self.assertEqual(len(log), 2)

    def test_llm_corrections_are_checked(self):
        terms = [Term("差分隐私"), Term("张量"), Term("联邦学习")]
        s = [seg(0, 0, 1, "0", "我们用差分引思做实验，学习很快")]
        ok, bad = core.apply_corrections(s, [
            {"id": 0, "wrong": "差分引思", "right": "差分隐私"},
            {"id": 0, "wrong": "实验", "right": "张量"},
            {"id": 0, "wrong": "做实验", "right": "做试验"},
            {"id": 9, "wrong": "x", "right": "张量"},
            {"id": 0, "wrong": "没有这句", "right": "张量"},
            {"id": 0, "wrong": "学习", "right": "联邦学习"},
            "garbage",
        ], terms)
        self.assertEqual([a["right"] for a in ok], ["差分隐私"])
        self.assertEqual([b["reason"] for b in bad], ["does not sound alike", "not in lexicon", "malformed",
                                                    "not found exactly once", "would add words", "malformed"])
        self.assertIn("差分隐私做实验", s[0]["text"])

    def test_nested_terms_count_once(self):
        self.assertEqual(core.count_terms("联邦学习，学习", [Term("学习"), Term("联邦学习")]), {"联邦学习": 1, "学习": 1})


class Speakers(unittest.TestCase):
    prints = {"甲": [1.0, 0.0, 0.0], "乙": [0.0, 1.0, 0.0], "丙": [0.0, 0.0, 1.0]}

    def test_identify(self):
        r = core.identify({"0": [0.9, 0.1, 0], "1": [0.7, 0.69, 0], "2": [0, 0, 1]}, self.prints, ["甲", "乙"], 0.5, 0.1)
        self.assertEqual(r["0"]["name"], "甲")
        self.assertIsNone(r["1"]["name"])  # too close to call
        self.assertIsNone(r["2"]["name"])  # 丙 is not on the attendee list
        self.assertNotIn("丙", r["2"]["scores"])

    def test_content_cannot_override_or_invent(self):
        s = [seg(0, 0, 1, "1", "我是乙，我来汇报")]
        def run(**kw):
            sp = {"0": {"name": "甲", "by": "voice", "scores": {}}, "1": {"name": None, "by": None, "scores": {"甲": 0.4, "乙": 0.3, "丁": 0.0}}}
            bad = core.accept_content(sp, [{"speaker": "1", "name": "乙", "segment": 0, "quote": "我是乙", **kw}], s, ["甲", "乙", "丁"], 0.1)
            return sp, [b["reason"] for b in bad]
        self.assertEqual(run()[0]["1"]["name"], "乙")
        sp, bad = run(speaker="0")
        self.assertEqual((sp["0"]["name"], len(bad)), ("甲", 1))
        self.assertEqual(run(quote="我就是乙")[1], ["quote not in transcript"])
        self.assertEqual(run(name="外人")[1], ["not an attendee"])
        self.assertEqual(run(name="丁")[1], ["voice does not match"])
        self.assertEqual(run(name=None), (run(name=None)[0], []))


class Score(unittest.TestCase):
    ref = [{"start": 0, "end": 10, "speaker": "甲", "text": "差分隐私很好"}, {"start": 10, "end": 20, "speaker": "乙", "text": "对"}]

    def test_perfect(self):
        hyp = [seg(0, 0, 10, "5", "差分隐私，很好。"), seg(1, 10, 20, "7", "对")]
        r = core.score(self.ref, hyp, {"5": {"name": "甲"}, "7": {"name": "乙"}}, [Term("差分隐私")])
        self.assertEqual((r["cer"], r["der"], r["speaker_correct"], r["term_recall"], r["term_spurious"]), (0, 0, 1, 1, 0))

    def test_split_ok_but_wrong_and_pending_names(self):
        hyp = [seg(0, 0, 10, "5", "差分引思很好"), seg(1, 10, 20, "7", "对")]
        r = core.score(self.ref, hyp, {"5": {"name": "乙"}, "7": {"name": None}}, [Term("差分隐私")])
        self.assertEqual((r["der"], r["speaker_wrong"], r["speaker_pending"], r["term_recall"]), (0, 0.5, 0.5, 0))

    def test_merged_speakers_and_gap(self):
        hyp = [seg(0, 0, 5, "5", "差分隐私很好"), seg(1, 10, 20, "5", "对")]
        r = core.score(self.ref, hyp, {"5": {"name": "乙"}}, [])
        self.assertAlmostEqual(r["der"], 0.5)  # 5 s missed + 5 s confused, of 20 s
        self.assertEqual((r["speaker_missed"], r["speaker_wrong"], r["speaker_correct"]), (0.25, 0.25, 0.5))

    def test_overlapping_reference(self):
        ref = [{"start": 0, "end": 10, "speaker": "甲", "text": "a"}, {"start": 5, "end": 10, "speaker": "乙", "text": "b"}]
        r = core.score(ref, [seg(0, 0, 10, "0", "a")], {"0": {"name": "甲"}}, [])
        self.assertAlmostEqual(r["der"], 5 / 15, places=3)

    def test_edit_distance(self):
        self.assertEqual(core.edit_distance("kitten", "sitting"), 3)


class DataDir(unittest.TestCase):
    def test_refuses_git_checkout(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(core.check_data_dir(d), Path(d).resolve())
            (Path(d) / ".git").mkdir()
            (Path(d) / "data").mkdir()
            with self.assertRaises(SystemExit):
                core.check_data_dir(str(Path(d) / "data"))


if __name__ == "__main__":
    unittest.main()
