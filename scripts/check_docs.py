"""列挙した Markdown の用語と参照先を確認する。"""

import importlib.util
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
GOVERNANCE = ROOT.parent / "engineering-governance"
GOVERNANCE_DOCUMENTS = (
    "AGENTS.md",
    "README.md",
    "collaboration.md",
    "decision-framework.md",
    "principles.md",
    "docs/chat-management.md",
    "docs/document-management.md",
    "docs/git-learning.md",
    "docs/glossary.md",
    "docs/terminology-validation.md",
    "policies/backup-and-recovery.md",
    "policies/security.md",
    "policies/service-quality.md",
    "policies/shared-infrastructure.md",
    "policies/terminology.md",
)


def load_checker(governance):
    source = governance / "scripts" / "check_terms.py"
    spec = importlib.util.spec_from_file_location("governance_check_terms", source)
    checker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(checker)
    return checker


def read_project_document(root, name, checker):
    if re.fullmatch(r"docs/runbooks/[a-z0-9]+(?:-[a-z0-9]+)*\.md", name):
        docs = root / "docs"
        runbooks = docs / "runbooks"
        if docs.is_symlink() or runbooks.is_symlink():
            raise checker.CheckError("symlink_refused")
        return checker.read(runbooks, Path(name).name)
    return checker.read(root, name)


def check(root, governance, checker):
    references = {
        name: checker.read(governance, name) for name in GOVERNANCE_DOCUMENTS
    }
    common_config, common_rules = checker.load(references[checker.GLOSSARY])
    local_glossary = checker.read(root, checker.GLOSSARY)
    local_config, local_rules = checker.load(local_glossary)
    rules = common_rules + local_rules
    if len({rule_id for rule_id, _, _ in rules}) != len(rules):
        raise checker.CheckError("duplicate_rule_id")
    allow = common_config["allow"] + local_config["allow"]

    documents = {
        name: read_project_document(root, name, checker) for name in local_config["targets"]
    }
    link_targets = {
        "engineering-governance/" + name: text for name, text in references.items()
    }
    link_targets.update({"gmail-notifier/" + name: text for name, text in documents.items()})

    issues = set()
    for name, text in documents.items():
        for line, code in checker.link_issues("gmail-notifier/" + name, text, link_targets):
            issues.add((name, line, code))
        if name != checker.GLOSSARY:
            for line, code in checker.term_issues(text, rules, allow):
                issues.add((name, line, code))
    return len(documents), len(references), sorted(issues)


def unavailable():
    print(json.dumps({"event": "documentation_check_failed", "code": "check_unavailable"}))
    return 2


def main(root=ROOT, governance=GOVERNANCE):
    try:
        checker = load_checker(governance)
    except (ImportError, OSError, SyntaxError):
        return unavailable()
    try:
        count, reference_count, issues = check(root, governance, checker)
    except (checker.CheckError, OSError, UnicodeError, ValueError, TypeError):
        return unavailable()
    print(json.dumps({
        "event": "documentation_check_completed",
        "files": count,
        "reference_files": reference_count,
        "issue_count": len(issues),
        "issues": [{"file": name, "line": line, "code": code} for name, line, code in issues],
    }, ensure_ascii=False))
    return 1 if issues else 0


if __name__ == "__main__":
    raise SystemExit(main())
