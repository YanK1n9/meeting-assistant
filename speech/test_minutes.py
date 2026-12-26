import json
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest import mock

import minutes


class Minutes(unittest.TestCase):
    def test_numbers(self):
        self.assertEqual(minutes.chinese_number("二十六"), 26)
        self.assertEqual(minutes.chinese_number("一千七百"), 1700)
        self.assertEqual(minutes.chinese_number("二〇二六"), 2026)
        self.assertEqual(minutes.new_numbers("共26个数据集，召回率0.81", "补充了二十六个数据集"), ["0.81"])
        self.assertEqual(minutes.new_numbers("参会2,300人，用Qwen2.5", "两千三百多人"), [])

    def test_quotes_must_exist(self):
        lines = [{"who": "甲", "start": 1, "text": "这周我补充了，三个数据集。"}, {"who": "乙", "start": 9, "text": "好的没有问题"}]
        self.assertEqual(minutes.find_quote("我补充了三个数据集", lines)["start"], 1)
        self.assertEqual(minutes.find_quote("这周补充了三个数据集", lines)["start"], 1)
        self.assertIsNone(minutes.find_quote("下周提交论文初稿", lines))
        self.assertIsNone(minutes.find_quote("好的", lines))

    def test_turns_and_windows(self):
        seg = lambda spk, t, text: {"spk": spk, "start": t, "end": t + 1, "text": text}
        lines = minutes.turns([seg("1", 0, "一二三"), seg("1", 1, "四五"), seg("-1", 2, "嗯"), seg("1", 3, "六")], {"1": "甲", "-1": "讨论"})
        self.assertEqual([(x["who"], x["text"], x["end"]) for x in lines], [("甲", "一二三四五", 2), ("讨论", "嗯", 3), ("甲", "六", 4)])
        self.assertEqual([len(w) for w in minutes.windows(lines, 6)], [2, 1])

    def test_shortened_quote(self):
        lines = [{"who": "甲", "start": 1, "text": "模型分成三类来做比较"}, {"who": "甲", "start": 5, "text": "最后一类效果最好"}]
        self.assertEqual(minutes.find_quote("模型分成三类…一类效果最好", lines)["start"], 1)
        self.assertIsNone(minutes.find_quote("模型分成三类...完全没有说过的话", lines))

    def test_section_marks_and_kinds(self):
        lines = [{"who": w, "start": t, "end": t + 2, "text": x} for w, t, x in (("甲", 0, "一"), ("丙", 3, "二"), ("乙", 10, "三"))]
        self.assertEqual(minutes.with_sections(lines, [("甲", 0, 9), ("乙", 9, 20)]).split("\n"),
                         ["—— 大概轮到：甲 ——", "甲：一", "丙：二", "—— 大概轮到：乙 ——", "乙：三"])
        note = {"kind": "进展", "heard": "丙", "speaker": "丙", "person": "甲"}
        self.assertEqual(minutes.settle_kind(note, "丙"), "点评")
        self.assertEqual(minutes.settle_kind({**note, "heard": "讨论"}, "丙"), "进展")
        self.assertEqual(minutes.settle_kind({"kind": "点评", "heard": "甲", "speaker": "甲", "person": "甲"}, "丙"), "进展")

    def test_chinese_numerals(self):
        self.assertEqual([minutes.cn(i) for i in (1, 10, 11, 20, 21)], ["一", "十", "十一", "二十", "二十一"])

    def test_write_and_compare_with_a_scripted_model(self):
        def model(a, system, user):
            if '"notes"' in user:
                return {"notes": [
                    {"kind": "进展", "person": "甲", "speaker": "甲", "text": "补充3个数据集", "quote": "我补充了三个数据集"},
                    {"kind": "进展", "person": "甲", "speaker": "丙", "text": "要写清来源", "quote": "你要把来源写清楚"},
                    {"kind": "进展", "person": "甲", "speaker": "甲", "text": "编出来的", "quote": "这句话录音里没有"}] if "已经摘录过" not in user else []}
            if '"progress"' in user:
                return {"progress": "补充3个数据集，共9条", "advice": "把每个数据集的来源写清楚"}
            if '"topics"' in user:
                return {"topics": []}
            if '"actions"' in user:
                return {"actions": [{"task": "写清来源", "owner": "甲", "due": "", "from": [1]}, {"task": "无依据", "owner": "甲", "from": [99]}]}
            return {"results": [{"id": 0, "verdict": "写到" if "待评纪要" in system else "一致", "quote": "我补充了三个数据集"}]}

        with tempfile.TemporaryDirectory() as d, mock.patch.object(minutes, "chat", model), mock.patch("builtins.print"):
            out = Path(d) / "meetings/x/out"
            out.mkdir(parents=True)
            save = lambda p, v: p.write_text(json.dumps(v, ensure_ascii=False), encoding="utf-8")
            save(out.parent / "meta.json", {"attendees": ["甲", "丙"], "host": "丙", "consent": True})
            save(out / "t.json", {"speakers": {"1": {"name": "甲"}, "2": {"name": "丙"}}, "segments": [
                {"spk": "1", "start": 0, "end": 4, "text": "我补充了三个数据集。"}, {"spk": "2", "start": 5, "end": 8, "text": "你要把来源写清楚。"}]})
            save(out / "facts.json", [{"person": "甲", "kind": "进展", "fact": "补充三个数据集"}])
            a = Namespace(meeting="x", input="t", name="m", window=1800, passes=2, terms=None, no_background=False)
            minutes.cmd_write(Path(d), a)
            doc = json.loads((out / "m.json").read_text(encoding="utf-8"))
            self.assertEqual([(n["kind"], n["at"]) for n in doc["notes"]], [("进展", 0), ("点评", 5)])
            self.assertEqual([x["reason"] for x in doc["dropped"]], ["quote not in transcript"])
            self.assertEqual(doc["people"][0]["unheard"], ["9"])
            self.assertEqual([x["task"] for x in doc["actions"]], ["写清来源"])
            minutes.cmd_verify(Path(d), a)
            minutes.cmd_compare(Path(d), a)
            got = json.loads((out / "m-compare.json").read_text(encoding="utf-8"))
            self.assertEqual((got["facts"][0]["ours"], got["facts"][0]["heard"]), ("写到", "一致"))
            self.assertIn("甲（导师点评）", [x["person"] for x in got["ours"]])

    def test_nearest(self):
        lines = [{"who": "甲", "start": 0, "text": "差分隐私实验跑完了"}, {"who": "乙", "start": 1, "text": "今天天气不错"}]
        self.assertEqual([x["start"] for x in minutes.nearest("差分隐私的实验", lines, 1)], [0])

    def test_markdown_shows_reporter_and_times(self):
        doc = {"title": "t", "host": "丙", "attendees": ["甲", "丙"], "plans": [], "shares": [], "notes": [{"id": 0, "at": 65}],
               "people": [{"name": "甲", "progress": "完成实验", "advice": "补充对照", "reporter": "乙", "from": [0]}],
               "actions": [{"task": "补充对照", "owner": "甲", "due": "", "from": [0]}]}
        text = minutes.as_markdown(doc, times=True)
        for part in ("甲（由乙汇报）", "完成实验 〔0:01:05〕", "| 1 | 补充对照 〔0:01:05〕 | 甲 | 未定 |"):
            self.assertIn(part, text)
        self.assertNotIn("〔", minutes.as_markdown(doc))


if __name__ == "__main__":
    unittest.main()
