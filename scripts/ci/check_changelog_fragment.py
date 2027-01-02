#!/usr/bin/env python3
"""Fail a change that touches shipped code without a changelog.d fragment.

Usage: check_changelog_fragment.py BASE [HEAD]
Escape: MEDIAFLICK_NO_CHANGELOG=1, which CI sets only from the PR's `no-changelog` label.
"""

import os
from pathlib import Path
import re
import subprocess
import sys

CODE_PREFIXES = ("src/", "ui/src/", "plugin/")
DEPENDENCY_SUFFIXES = (".csproj", ".props", "packages.lock.json")
FRAGMENT = re.compile(r"^changelog\.d/[^/]+\.md$")
PREPARE_RELEASE = Path(__file__).resolve().parents[1] / "prepare-release.py"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def is_desktop_release_pr(base: str, head: str, changed: list[list[str]]) -> bool:
    if not any(path == "release.toml" for _, path in changed):
        return False
    if head != "HEAD" and git("rev-parse", head).strip() != git("rev-parse", "HEAD").strip():
        return False
    result = subprocess.run(
        [sys.executable, str(PREPARE_RELEASE), "--transition", base],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return False
    outputs = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    return outputs.get("action") == "prerelease"


def main(argv: list[str]) -> int:
    if len(argv) not in (2, 3):
        print(__doc__, file=sys.stderr)
        return 2
    base, head = argv[1], argv[2] if len(argv) == 3 else "HEAD"
    span = f"{git('merge-base', base, head).strip()}..{head}"

    changed = [line.split("\t") for line in git("diff", "--name-status", "--no-renames", span).splitlines()]
    code = [path for _, path in changed if path.startswith(CODE_PREFIXES) and not path.endswith(DEPENDENCY_SUFFIXES)]
    fragments = [path for status, path in changed if status in ("A", "M") and FRAGMENT.match(path)]
    if not code or fragments:
        return 0
    if is_desktop_release_pr(base, head, changed):
        print(f"changelog: {len(code)} code files changed, fragment waived for Desktop release PR")
        return 0
    if os.environ.get("MEDIAFLICK_NO_CHANGELOG") == "1":
        print(f"changelog: {len(code)} code files changed, fragment waived by the no-changelog label")
        return 0

    print(f"changelog: {span} changes {len(code)} files under src/, ui/src/ or plugin/ but adds no changelog.d/*.md")
    for path in code[:5]:
        print(f"  {path}")
    print(
        "Fix: add changelog.d/<topic>-<6 hex>.md describing what users see (AGENTS.md, 'Changelog and releases').\n"
        "No user-visible change? Label the PR `no-changelog`."
    )
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
