#!/usr/bin/env python3
raise SystemExit("negative control: change detection fails")
"""Choose the ci.yml jobs a change can affect, and check that exactly those ran.

`plan` maps the files a pull request changes to jobs. Anything it does not
recognize, a diff it cannot resolve and every push to main run all jobs.
`gate` is the required `CI` check: a job may be skipped only if `plan` said so.
"""

import json
import os
import re
import subprocess
import sys

LINUX = "ubuntu-24.04"
WINDOWS = "windows-latest"
FLAG_JOBS = ("source-quality", "ui", "clippy-cross", "plugin")
MATRIX_JOBS = ("clippy", "test")

APP = {f"{job}@{runner}" for job in MATRIX_JOBS for runner in (LINUX, WINDOWS)}
RUST = APP | {"clippy-cross"}
LINUX_TEST = {f"test@{LINUX}"}
EVERYTHING = RUST | {"source-quality", "ui", "plugin"}

# The first match wins. The UI job's clone check also reads src/ and plugin/.
RULES: tuple[tuple[str, set[str]], ...] = (
    (r"\.github/(workflows/ci\.yml|actions/setup-(ui|app-build)/.*)", EVERYTHING),
    (r"\.github/(workflows/.*|actions/windows-libmpv/.*|renovate\.json|actionlint\.yaml)", set()),
    (r"scripts/ci/.*", EVERYTHING),
    (r"scripts/.*", set()),
    (r"(docs|website|changelog\.d|\.claude)/.*", set()),
    (r"[^/]+\.md|LICENSE|release\.toml|bacon\.toml", set()),
    (r"justfile", {"clippy-cross"}),
    (r"(src|examples)/.*|Cargo\.(toml|lock)|build\.rs|clippy\.toml|rust-toolchain\.toml", RUST | {"source-quality", "ui"}),
    # Rust tests read these fixtures; every other test, lint and knip file stays in the UI job.
    (r"ui/test/fixtures/.*", APP | {"ui"}),
    (r"ui/(test|lint)/.*|ui/(knip\.jsonc|\.oxlintrc\.json|vitest\.config\.ts|tsconfig\.test\.json)", {"ui"}),
    # build.rs embeds the bundle and Rust checks the generated wire types. One
    # platform proves both, and pushes to main still build Windows.
    (r"ui/.*", LINUX_TEST | {"ui"}),
    # `minimum_server_is_the_jellyfin_the_plugin_builds_against` reads the project file.
    (r"plugin/src/Jellyfin\.Plugin\.MediaFlick/Jellyfin\.Plugin\.MediaFlick\.csproj", LINUX_TEST | {"plugin", "ui"}),
    (r"plugin/.*", {"plugin", "ui"}),
    (r"global\.json", {"plugin"}),
    (r"fixtures/collections/.*", APP | {"plugin"}),
    (r"fixtures/.*", APP),
    (r"distribution/libarchive-wasm/.*", LINUX_TEST | {"ui"}),
    (r"distribution/libmpv/linux/.*", {"source-quality"}),
    (r"distribution/(libmpv/windows|macos)/.*", set()),
    (r"distribution/(linux/.*|app-icon\.(png|svg))", RUST | {"source-quality", "ui"}),
    # build.rs embeds app.ico into the Windows executable.
    (r"distribution/windows/.*", {f"test@{LINUX}", f"test@{WINDOWS}"}),
)


def jobs_for(path: str) -> set[str]:
    for pattern, jobs in RULES:
        if re.fullmatch(pattern, path):
            return jobs
    return EVERYTHING


def plan(files: list[str] | None, linux_only: bool) -> dict[str, str]:
    """Job outputs for the changed files; `None` means they are unknown."""
    selected = set().union(*map(jobs_for, files)) if files else EVERYTHING
    runners = [LINUX] if linux_only else [LINUX, WINDOWS]
    outputs = {job: json.dumps(job in selected) for job in FLAG_JOBS}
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
    known = {"changes", *FLAG_JOBS, *MATRIX_JOBS}
    found += [f"{job}: not in scripts/ci/ci_changes.py" for job in needs if job not in known]
    return found


def main() -> int:
    match sys.argv[1:]:
        case ["plan"]:
            files = changed_files() if os.environ["EVENT"] == "pull_request" else None
            print("Changed files:", *(files or ["unknown or a push; every job runs"]), sep="\n  ", file=sys.stderr)
            for job, value in plan(files, linux_only=os.environ["LINUX_ONLY"] == "true").items():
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
