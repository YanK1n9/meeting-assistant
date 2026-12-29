import unittest
from argparse import Namespace
from unittest import mock

import lookup


class Lookup(unittest.TestCase):
    def test_what_may_be_sent(self):
        people = ["王小明", "李雷"]
        self.assertEqual(lookup.refuse("会议", "KDD 2027", people), "")
        self.assertEqual(lookup.refuse("论文", "Attention Is All You Need", people), "")
        for kind, name, why in (("机构", "王小明课题组", "attendee"), ("产品", "小明的知识库", "attendee"), ("项目", "x系统", "kind"),
                                ("机构", "服务器 10.0.0.1", "number"), ("机构", "a@b.cn", "address"), ("会议", "长" * 41, "length")):
            self.assertEqual(lookup.refuse(kind, name, people), why, name)

    def test_query_holds_only_name_and_fixed_words(self):
        self.assertEqual(lookup.make_query("会议", "KDD", 2027), "KDD 2027 conference call for papers important dates")
        self.assertEqual(lookup.make_query("会议", "KDD 2026", 2027), "KDD 2026 conference call for papers important dates")
        self.assertEqual(lookup.make_query("产品", "某应用", 2027), "某应用 官网")

    def test_results_of_another_query_are_ignored(self):
        xml = "<rss><channel><title>Bing: KDD 2027</title><item><title>t</title><link>https://k.org</link></item></channel></rss>"
        self.assertEqual(lookup.parse_results(xml, "kdd 2027")[0]["url"], "https://k.org")
        self.assertEqual(lookup.parse_results(xml, "IJCAI 2027"), [])
        self.assertEqual(lookup.parse_results("<html>blocked", "kdd 2027"), [])

    def test_inside_addresses_are_not_fetched(self):
        for url in ("http://127.0.0.1/", "http://10.1.2.3/x", "http://169.254.169.254/", "http://[::1]/", "file:///etc/passwd"):
            self.assertFalse(lookup.is_public(url), url)

    def test_passages(self):
        text = lookup.page_text("<script>deadline</script><p>Welcome</p><p>Abstract deadline: January 4</p><p>Hotels</p>")
        self.assertEqual(lookup.passages(text, "IJCAI", "会议"), "Abstract deadline: January 4")

    def test_conference_pages_with_the_right_year_come_first(self):
        s = [{"text": "KDD diesel parts"}, {"text": "KDD 2027 | San Jose"}, {"text": "KDD 2027\nPaper Deadline: January 25, 2027"}]
        self.assertEqual(lookup.rank(s, "会议", "KDD", "2027"), [s[2], s[1]])
        self.assertEqual(lookup.rank(s, "产品", "KDD", ""), s)

    def test_verdict_needs_a_real_quote(self):
        item, pages = {"claim": "截止 1 月 11 日"}, [{"url": "https://k.org", "text": "Paper deadline: January 11, 2027"}]
        for quote, want in (("Paper deadline: January 11", "一致"), ("Paper deadline: March 30, 2028", "查不到")):
            with mock.patch.object(lookup, "chat", lambda *_: {"verdict": "一致", "source": 0, "quote": quote, "note": ""}):
                self.assertEqual(lookup.judge(Namespace(), item, pages)["verdict"], want)


if __name__ == "__main__":
    unittest.main()
