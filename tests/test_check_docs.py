"""共通・固有の用語と、両プロジェクトへのリンクを架空の文書で検証する。"""

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from scripts import check_docs


class CheckDocsTests(unittest.TestCase):
    def setUp(self):
        self.root = Path("/fixture/gmail-notifier")
        self.governance = Path("/fixture/engineering-governance")
        self.checker = check_docs.load_checker(check_docs.GOVERNANCE)
        self.files = {
            (self.root, "docs/glossary.md"): self.glossary(
                "固有", "TERM-11", ["docs/glossary.md", "AGENTS.md"]
            ),
            (self.root, "AGENTS.md"): (
                "# 作業ルール\n\n固有標準・共通標準と `固有旧称` を確認。\n"
                "[固有用語集](docs/glossary.md#定義)\n"
                "[共通用語集](../engineering-governance/docs/glossary.md#定義)\n"
            ),
            (self.governance, "docs/glossary.md"): self.glossary(
                "共通", "TERM-01", ["docs/glossary.md"]
            ),
        }

    def glossary(self, prefix, rule_id, targets):
        config = json.dumps({"targets": targets, "allow": []})
        return (
            f"# 用語集\n\n## 定義\n\n| 用語 | 説明 |\n| --- | --- |\n"
            f"| {prefix}標準 | {prefix}旧称の例 |\n\n"
            "## 検出ルール\n\n| ルールID | 旧称 | 推奨 | 条件 |\n| --- | --- | --- | --- |\n"
            f"| {rule_id} | {prefix}旧称 | {prefix}標準 | 説明文 |\n\n"
            f"{self.checker.START}\n```json\n{config}\n```\n{self.checker.END}\n"
        )

    def read(self, root, name):
        if (root, name) not in self.files:
            raise FileNotFoundError
        return self.files[root, name]

    def run_check(self):
        output = io.StringIO()
        with (
            patch.object(check_docs, "GOVERNANCE_DOCUMENTS", ("docs/glossary.md",)),
            patch.object(check_docs, "load_checker", return_value=self.checker),
            patch.object(self.checker, "read", side_effect=self.read),
            redirect_stdout(output),
        ):
            code = check_docs.main(self.root, self.governance)
        return code, json.loads(output.getvalue())

    def test_reference_and_preferred_terms(self):
        code, result = self.run_check()
        self.assertEqual((code, result["files"], result["reference_files"]), (0, 2, 1))
        self.assertEqual(result["issues"], [])

    def test_old_terms_from_both_glossaries(self):
        self.files[self.root, "AGENTS.md"] += "\n固有旧称と共通旧称を検出する。\n"
        code, result = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual([issue["code"] for issue in result["issues"]], ["TERM-01", "TERM-11"])
        self.assertNotIn("固有旧称", json.dumps(result, ensure_ascii=False))

    def test_missing_governance_heading(self):
        self.files[self.root, "AGENTS.md"] += (
            "\n[欠落](../engineering-governance/docs/glossary.md#欠落)\n"
        )
        code, result = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(result["issues"][0]["code"], "invalid_heading_link")

    def test_duplicate_rule_id_is_unavailable(self):
        key = (self.root, "docs/glossary.md")
        self.files[key] = self.files[key].replace("TERM-11", "TERM-01")
        code, result = self.run_check()
        self.assertEqual(code, 2)
        self.assertEqual(result["code"], "check_unavailable")

    def test_missing_reference_is_unavailable(self):
        del self.files[self.governance, "docs/glossary.md"]
        code, result = self.run_check()
        self.assertEqual(code, 2)
        self.assertEqual(result, {
            "event": "documentation_check_failed",
            "code": "check_unavailable",
        })

    def add_runbook(self):
        name = "docs/runbooks/verify-forwarding.md"
        self.files[self.root, "docs/glossary.md"] = self.glossary(
            "固有", "TERM-11", ["docs/glossary.md", "AGENTS.md", name]
        )
        self.files[self.root, "AGENTS.md"] += "[手順](docs/runbooks/verify-forwarding.md#実行)\n"
        self.files[self.root / "docs/runbooks", "verify-forwarding.md"] = (
            "# 手順\n\n## 実行\n\n[用語集](../glossary.md#定義)\n"
        )

    def test_listed_runbook_and_links_are_checked(self):
        self.add_runbook()
        code, result = self.run_check()
        self.assertEqual((code, result["files"], result["issue_count"]), (0, 3, 0))

        key = (self.root / "docs/runbooks", "verify-forwarding.md")
        self.files[key] += "\n固有旧称を検出する。\n"
        code, result = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(result["issues"][0]["file"], "docs/runbooks/verify-forwarding.md")

    def test_reject_symlink_in_runbook_path(self):
        self.add_runbook()
        for path in (self.root / "docs", self.root / "docs/runbooks"):
            with self.subTest(path=path), patch.object(
                Path, "is_symlink", autospec=True, side_effect=lambda candidate: candidate == path
            ):
                code, result = self.run_check()
                self.assertEqual((code, result["code"]), (2, "check_unavailable"))
