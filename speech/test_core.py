import itertools
import random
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

    def test_noise(self):
        clusters = {"0": [1.0, 0.0], "1": [0.0, 1.0], "-1": []}
        s = [seg(0, 0, 2, "-1", "a"), seg(1, 2, 4, "-1", "b"), seg(2, 4, 4.5, "-1", "c"), seg(3, 5, 6, "0", "d")]
        self.assertEqual(core.place_noise(s, {0: [0.1, 0.9], 1: [-1, -1]}, clusters), 1)
        self.assertEqual([x["spk"] for x in s], ["1", "-1", "-1", "0"])
        self.assertIsNone(core.identify(clusters, {"甲": [1.0, 0.0]}, ["甲"], 0.5, 0.1)["-1"]["name"])

    def test_assign_uses_named_stretches(self):
        a, b, weak = [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.5, 0.0, 0.866]  # weak: 甲 after the microphone moved
        s = [{"id": i, "start": i * 3.0, "end": i * 3.0 + 3, "spk": "0", "text": ""} for i in range(7)]
        emb = {0: weak, 1: weak, 2: b, 3: weak, 4: weak, 5: weak, 6: weak}
        core.assign_sentences(s, emb, {"甲": a, "乙": b}, 0.6, 0.15, {i: {"甲": 0.2} for i in range(5)})
        self.assertEqual([x["spk"] for x in s], ["甲", "甲", "乙", "甲", "甲", core.NOISE, core.NOISE])

    def test_second_voice_and_core_rows(self):
        a, b, far = [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.6, 0.8]
        s = [{"id": i, "start": i * 3.0, "end": i * 3.0 + 3, "spk": "0", "text": ""} for i in range(4)]
        core.assign_sentences(s, {0: a, 1: far, 2: far, 3: b}, {"甲": a, "甲#2": far, "乙": b}, 0.6, 0.15)
        self.assertEqual([x["spk"] for x in s], ["甲", "甲", "甲", "乙"])
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "s.csv"
            p.write_text("name,start,end,core\n甲,0,10,\n甲,20,30,1\n乙,40,50,\n", encoding="utf-8")
            self.assertEqual(core.load_schedule(p, ["甲", "乙"], shared=False), {"甲": [(20, 30)], "乙": [(40, 50)]})
            self.assertEqual(core.load_schedule(p, ["甲", "乙"])["甲"], [(0, 10), (20, 30)])

    def test_follow_labels(self):
        seg = lambda i, spk, lo, hi: {"id": i, "spk": spk, "start": lo, "end": hi, "text": ""}
        s = [seg(0, "乙", 0, 10), seg(1, "乙", 10, 20), seg(2, "甲", 20, 30), seg(3, "丙", 30, 40), seg(4, "甲", 40, 43),
             seg(5, "乙", 43, 60), seg(6, "乙", 60, 70)]
        core.follow_labels(s, {"甲": [(0, 10), (10, 40)], "乙": [(10, 40)], core.DISCUSSION: [(60, 70)]})
        self.assertEqual([x["spk"] for x in s], ["甲", "乙", "甲", core.NOISE, core.NOISE, "乙", core.NOISE])

    def test_align_other_transcript(self):
        ours = [{"spk": "甲", "start": 0, "end": 4, "text": "今天讲联帮学习"}, {"spk": "乙", "start": 5, "end": 8, "text": "好的谢谢"},
                {"spk": "甲", "start": 20, "end": 24, "text": "下面看结果"}]
        ps = core.parse_other_text("[00:00] 发言人1: 今天讲联邦学习，好的谢谢。\n\n[00:20] 发言人2: 下面看结果。\n")
        got = core.align_text(ps, ours, 25)
        self.assertEqual([(g["spk"], g["text"]) for g in got], [("甲", "今天讲联邦学习，"), ("乙", "好的谢谢。"), ("甲", "下面看结果。")])
        self.assertTrue(got[0]["end"] <= 4 and 5 <= got[1]["start"] and got[1]["end"] <= 8 and got[2]["start"] >= 20)

    def test_second_transcript_supports_corrections(self):
        s = [{"id": 0, "start": 0, "text": "讲知识徒谱的数据"}, {"id": 1, "start": 5, "text": "讲知识徒谱的数据"}]
        ok, bad = core.apply_corrections(s, [{"id": 0, "wrong": "知识徒谱", "right": "知识图谱"}, {"id": 1, "wrong": "知识徒谱", "right": "知识图谱"}],
                                         [], heard={0: "我们讲知识图谱的数据", 1: "没有"})
        self.assertEqual((len(ok), len(bad), s[0]["text"]), (1, 1, "讲知识图谱的数据"))
        s = [{"id": 0, "start": 0, "text": "建知识库"}, {"id": 1, "start": 5, "text": "联帮学习患者"}]
        ok, bad = core.apply_corrections(s, [{"id": 0, "wrong": "知识库", "right": "知识图谱"}, {"id": 1, "wrong": "联帮学习", "right": "联邦学习"}],
                                         [Term("知识图谱"), Term("联邦学习")], heard={0: "建知识库", 1: "联帮学习患者"})
        self.assertEqual([c["right"] for c in ok], ["联邦学习"])

    def test_two_voices(self):
        near, away = [1.0, 0.1, 0.0], [-0.2, 0.0, 1.0]
        v = [near, away, [0.9, 0.3, 0.1], near, [-0.3, 0.3, 0.9]]
        one, two = core.two_voices(v, [5.0, 3, 4, 5, 3])
        self.assertEqual((sorted(one), sorted(two)), ([0, 2, 3], [1, 4]))
        self.assertEqual(one[-1], 2)

    def test_shared_rows(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "s.csv"
            p.write_text("name,start,end\n甲&乙,0:00:10,0:00:20\n甲,0:01:00,0:02:00\n", encoding="utf-8")
            self.assertEqual(core.load_schedule(p, ["甲", "乙"]), {"甲": [(10, 20), (60, 120)], "乙": [(10, 20)]})
            self.assertEqual(core.load_schedule(p, ["甲", "乙"], shared=False), {"甲": [(60, 120)]})

    def test_label_rows(self):
        seg = lambda spk, lo, hi: {"spk": spk, "start": lo, "end": hi, "text": spk}
        rows = core.label_rows([seg("甲", 0, 15), seg("甲", 15, 30), seg("乙", 30, 36), seg("甲", 36, 40), seg("丙", 40, 41), seg("乙", 41, 70)])
        self.assertEqual([(r["start"], r["end"], r["speakers"]) for r in rows], [(0, 30, ["甲"]), (30, 41, ["乙", "甲"]), (41, 70, ["乙"])])

    def test_follow_agenda(self):
        # A stray vote for a later or earlier item does not pull the whole meeting there; item 2 is skipped.
        votes = [{0: 1}, {}, {3: 0.4}, {0: 1}, {1: 1}, {0: 0.4}, {1: 1}, {3: 1}, {}, {3: 1}]
        self.assertEqual(core.follow_agenda(votes, 4), [0, 0, 0, 0, 1, 1, 1, 3, 3, 3])

    def test_report_blocks(self):
        # Three reports by different voices, the middle one short, with mixed chatter between them.
        rows = []
        def say(axes, lo, hi):
            for k, t in enumerate(range(lo, hi, 5)):
                v = [0.3] * 6
                v[axes[k % len(axes)]] += 1
                rows.append((float(t), v))
        say([0], 0, 300)
        say([3, 4, 5, 1], 300, 600)
        say([1], 600, 720)
        say([5, 3, 4, 0], 720, 1020)
        say([2], 1020, 1320)
        got = core.report_blocks([t for t, _ in rows], [v for _, v in rows], [5.0] * len(rows), 3)
        self.assertEqual(got, [(0, 300), (600, 720), (1020, 1320)])

    def test_assign_sentences(self):
        a, b, x = [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]
        s = [seg(0, 0, 5, "0", ""), seg(1, 5, 5.7, "0", ""), seg(2, 6, 11, "0", ""), seg(3, 11, 16, "0", ""), seg(4, 16, 21, "0", "")]
        core.assign_sentences(s, {0: a, 1: [0.5, 0.6, 0.0], 2: a, 3: b, 4: x}, {"甲": a, "乙": b}, 0.4, 0.15)
        self.assertEqual([r["spk"] for r in s], ["甲", "甲", "甲", "乙", "-1"])

    def test_main_voice_drops_interjections(self):
        a, b = [1.0, 0.1], [0.0, 1.0]
        self.assertEqual(core.main_voice([a, b, a, a], [5, 6, 5, 5]), [0, 2, 3])

    def test_schedule(self):
        self.assertEqual([core.parse_clock(t) for t in ("75", "1:15", "1:02:03")], [75, 75, 3723])
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "schedule.csv"
            f.write_text("name,start,end\n甲,0:10,5:00\n甲,8:00,9:00\n", encoding="utf-8")
            self.assertEqual(core.load_schedule(f, ["甲"]), {"甲": [(10, 300), (480, 540)]})
            for bad in ("乙,0,5", "甲,9,5", "甲,x,5"):
                f.write_text("name,start,end\n" + bad, encoding="utf-8")
                with self.assertRaises(SystemExit):
                    core.load_schedule(f, ["甲"])

    def test_names_from_person(self):
        sp = {"0": {}, "1": {}, "2": {}, "-1": {}}
        r = core.names_from_person([{"spk": "0", "name": "甲"}, {"spk": "2", "name": " 甲 "}, {"spk": "1", "name": ""}], sp, ["甲"])
        self.assertEqual([r[k]["name"] for k in sp], ["甲", None, "甲", None])
        for row in ({"spk": "0", "name": "错字"}, {"spk": "-1", "name": "甲"}, {"spk": "9", "name": "甲"}):
            with self.assertRaises(SystemExit):
                core.names_from_person([row], sp, ["甲"])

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

    def test_best_mapping_matches_brute_force(self):
        rng = random.Random(1)
        for _ in range(200):
            n, m = rng.randint(1, 5), rng.randint(1, 5)
            o = [[rng.choice([0, 0, rng.randint(1, 50)]) for _ in range(m)] for _ in range(n)]
            wide = o if n <= m else [list(c) for c in zip(*o)]
            brute = max(sum(r[j] for r, j in zip(wide, p)) for p in itertools.permutations(range(len(wide[0])), len(wide)))
            self.assertEqual(core._best_mapping(o), brute)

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
