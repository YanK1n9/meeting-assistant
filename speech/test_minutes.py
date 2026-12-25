import unittest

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
