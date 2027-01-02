#!/usr/bin/env python3
"""Choose the ci.yml jobs a change can affect, and check that exactly those ran.

`plan` maps the files a pull request changes to jobs. Anything it does not
recognize, a diff it cannot resolve and every push to main run all jobs but
`compatibility`: it proves a release and takes long, so only its rules choose it.
`gate` is the required `CI` check: a job may be skipped only if `plan` said so.
"""

import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
PREPARE_RELEASE = ROOT / "scripts" / "prepare-release.py"
LINUX = "ubuntu-24.04"
WINDOWS = "windows-latest"
FLAG_JOBS = ("source-quality", "ui", "clippy-cross", "plugin", "compatibility")
MATRIX_JOBS = ("clippy", "test")
COMPATIBILITY_SIDES = ("desktop", "companion", "both")

APP = {f"{job}@{runner}" for job in MATRIX_JOBS for runner in (LINUX, WINDOWS)}
RUST = APP | {"clippy-cross"}
LINUX_TEST = {f"test@{LINUX}"}
EVERYTHING = RUST | {"source-quality", "ui", "plugin"}

RULES: tuple[tuple[str, set[str]], ...] = (
    (r"\.github/(workflows/ci\.yml|actions/setup-(ui|app-build)/.*)", EVERYTHING),
    (r"release\.toml", set()),
    (r"\.github/workflows/companion-compatibility\.yml", {"compatibility"}),
    (r"scripts/e2e/companion-compatibility\.py|\.claude/skills/verify-mediaflick/drives/companion-compatibility\.mjs", {"compatibility"}),
    (r"scripts/e2e/(companion_.*|companion-jellyfin|record-companion)\.py", {"plugin", "compatibility"}),
    (r"\.github/(workflows/.*|actions/windows-libmpv/.*|renovate\.json|actionlint\.yaml)", set()),
    (r"scripts/ci/.*", EVERYTHING),
    (r"scripts/.*", set()),
    (r"website/public/companion/manifest\.json", LINUX_TEST),
    (r"(docs|website|changelog\.d|\.claude)/.*", set()),
    (r"CHANGELOG\.md", LINUX_TEST),
    (r"[^/]+\.md|LICENSE|bacon\.toml", set()),
    (r"justfile", {"clippy-cross"}),
    (r"(src|examples)/.*|Cargo\.(toml|lock)|build\.rs|clippy\.toml|rust-toolchain\.toml", RUST | {"source-quality", "ui"}),
    (r"ui/test/fixtures/.*", APP | {"ui"}),
    (r"ui/(test|lint)/.*|ui/(knip\.jsonc|\.oxlintrc\.json|vitest\.config\.ts|tsconfig\.test\.json)", {"ui"}),
    (r"ui/.*", LINUX_TEST | {"ui"}),
    (r"companion/.*", EVERYTHING),
    (r"plugin/src/Jellyfin\.Plugin\.MediaFlick/Jellyfin\.Plugin\.MediaFlick\.csproj", LINUX_TEST | {"plugin", "ui"}),
    (r"plugin/.*", {"plugin", "ui"}),
    (r"global\.json", {"plugin"}),
    (r"fixtures/collections/.*", APP | {"plugin"}),
    (r"fixtures/.*", APP),
    (r"distribution/libarchive-wasm/.*", LINUX_TEST | {"ui"}),
    (r"distribution/libmpv/linux/.*", {"source-quality"}),
    (r"distribution/(libmpv/windows|macos)/.*", set()),
    (r"distribution/(linux/.*|app-icon\.(png|svg))", RUST | {"source-quality", "ui"}),
    (r"distribution/windows/.*", {f"test@{LINUX}", f"test@{WINDOWS}"}),
)


def jobs_for(path: str) -> set[str]:
    for pattern, jobs in RULES:
        if re.fullmatch(pattern, path):
            return jobs
    return EVERYTHING


def load_prepare_release():
    spec = importlib.util.spec_from_file_location("prepare_release", PREPARE_RELEASE)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {PREPARE_RELEASE}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def release_transition(repo: Path | None = None) -> str | None:
    """Return the release.toml transition between HEAD^1 and HEAD, or None if invalid/unreadable."""
    git_prefix = ["git", "-C", str(repo)] if repo is not None else ["git"]
    after_res = subprocess.run([*git_prefix, "show", "HEAD:release.toml"], capture_output=True, text=True)
    if after_res.returncode != 0:
        return None
    before_res = subprocess.run([*git_prefix, "show", "HEAD^1:release.toml"], capture_output=True, text=True)
    try:
        release_mod = load_prepare_release()
        before = release_mod.parse_release(before_res.stdout, "HEAD^1:release.toml") if before_res.returncode == 0 else None
        after = release_mod.parse_release(after_res.stdout, "HEAD:release.toml")
        return release_mod.transition(before, after)
    except SystemExit:
        return None


def plan(files: list[str] | None, linux_only: bool, release_action: str | None = None) -> dict[str, str]:
    """Job outputs for the changed files; `None` means they are unknown."""
    selected = set().union(*map(jobs_for, files)) if files else set(EVERYTHING)
    both_compat = "compatibility" in selected
    compat_side = "both" if both_compat else ""
    if files and "release.toml" in files:
        if release_action == "prerelease":
            selected.add("compatibility")
            companion_changed = any(path.startswith(("plugin/", "companion/")) for path in files)
            compat_side = "both" if (both_compat or companion_changed) else "desktop"
        elif release_action is None:
            selected.add("compatibility")
            compat_side = "both"
    runners = [LINUX] if linux_only else [LINUX, WINDOWS]
    outputs = {job: json.dumps(job in selected) for job in FLAG_JOBS}
    outputs["compatibility-side"] = compat_side
    for job in MATRIX_JOBS:
        outputs[job] = json.dumps([runner for runner in runners if f"{job}@{runner}" in selected])
    return outputs


def changed_files() -> list[str] | None:
    """Files the pull request changes: its merge commit against the base branch."""
    parents = subprocess.run(["git", "rev-parse", "--verify", "--quiet", "HEAD^2"], capture_output=True)
    if parents.returncode != 0:
        return None
    diff = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"], capture_output=True, text=True
    )
    if diff.returncode != 0:
        print(diff.stderr, file=sys.stderr)
        return None
    return [path for path in diff.stdout.split("\0") if path]


def gate(needs: dict[str, dict]) -> list[str]:
    """Reasons the required check must fail."""
    changes = needs.get("changes", {})
    if changes.get("result") != "success":
        return [f"changes: {changes.get('result', 'missing')}, so no skipped job can be trusted"]
    outputs = changes.get("outputs", {})
    found = []
    for job in (*FLAG_JOBS, *MATRIX_JOBS):
        result = needs.get(job, {}).get("result", "missing")
        planned = outputs.get(job, "")
        expected = "skipped" if planned == ("[]" if job in MATRIX_JOBS else "false") else "success"
        if result != expected:
            found.append(f"{job}: {result}, expected {expected} (planned: {planned or 'nothing'})")
    if outputs.get("compatibility") == "true" and outputs.get("compatibility-side") not in COMPATIBILITY_SIDES:
        found.append(f"compatibility-side: {outputs.get('compatibility-side') or 'missing'}, expected one of {', '.join(COMPATIBILITY_SIDES)}")
    known = {"changes", *FLAG_JOBS, *MATRIX_JOBS}
    found += [f"{job}: not in scripts/ci/ci_changes.py" for job in needs if job not in known]
    return found


def main() -> int:
    match sys.argv[1:]:
        case ["plan"]:
            files = changed_files() if os.environ["EVENT"] == "pull_request" else None
            action = release_transition() if files and "release.toml" in files else "none"
            print("Changed files:", *(files or ["unknown or a push; every job runs"]), sep="\n  ", file=sys.stderr)
            for job, value in plan(files, linux_only=os.environ["LINUX_ONLY"] == "true", release_action=action).items():
                print(f"{job}={value}")
            return 0
        case ["gate"]:
            needs = json.loads(os.environ["NEEDS"])
            print(json.dumps(needs, indent=2))
            found = gate(needs)
            print("\n".join(f"::error::{reason}" for reason in found))
            return 1 if found else 0
    print("usage: ci_changes.py plan | gate", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
