#!/usr/bin/env python3
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

SEMVER_RE = re.compile(r"^v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$")
UNRELEASED_HEADING_RE = re.compile(r"^## \[Unreleased\]\s*$", re.MULTILINE)
SECOND_LEVEL_HEADING_RE = re.compile(r"^## \[", re.MULTILINE)
PACKAGE_VERSION_RE = re.compile(r'(?m)^version\s*=\s*"([^"]+)"\s*$')
LOCK_VERSION_RE = re.compile(r'(\[\[package\]\]\s*\nname = "mediaflick-desktop"\s*\nversion = ")([^"]+)("\s*\n)')

RELEASE_FILE = "release.toml"
RELEASE_VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-rc\.([1-9]\d*))?$")
DEV_VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)-dev$")
CHANGELOG_FRAGMENTS_DIR = Path("changelog.d")

SCHEMA_SOURCE = Path("src/library/db/migrate.rs")
SCHEMA_VERSION_RE = re.compile(r"^pub const SCHEMA_VERSION: i32 = (\d+);$", re.MULTILINE)
RELEASED_SCHEMAS = Path("fixtures/library-db/released")

COMPANION_FEATURES = Path("companion/features.json")
COMPANION_MANIFEST = Path("website/public/companion/manifest.json")

HIGHLIGHTS_HEADING = "### Highlights"
NO_HIGHLIGHTS = "<!-- no highlights -->"
HIGHLIGHT_RE = re.compile(r"- \*\*([^*`<>\[\]\x00-\x1f\x7f-\x9f]{1,60})\.\*\* ([^*`<>\[\]\x00-\x1f\x7f-\x9f]{1,240})")
MAX_HIGHLIGHTS = 7

Channel = Literal["prerelease", "latest"]
Action = Literal["none", "prerelease", "latest"]


@dataclass(frozen=True)
class Release:

    version: str
    channel: Channel


RELEASE_FILE_HEADER = """\
# The Desktop version main is at, and the channel it is published on. Merging a
# change to this file releases it: a new version is built, tagged and published
# as a GitHub prerelease, which the in-app updater and flick.media do not offer.
# A later PR that changes only `channel` to "latest" makes that release Latest.
# `prepare-release.py --version` writes it; see BUILDING.md, "Release a version".
"""

EMPTY_UNRELEASED_SECTION = """## [Unreleased]

### Highlights

### Breaking Changes

### Added

### Changed

### Fixed

### Removed
"""


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Prepare changelog and version files for a release.")
    parser.add_argument("--version", help="Version to release, with or without a leading v.")
    parser.add_argument("--date", default=dt.date.today().isoformat(), help="Release date, defaulting to today.")
    parser.add_argument("--notes-out", help="Path where extracted release notes should be written.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--test-draft", action="store_true", help="Prepare a disposable prerelease without consuming the changelog.")
    mode.add_argument("--check", action="store_true", help="Verify that the checkout already holds this release and write its notes; change no release file.")
    mode.add_argument("--transition", metavar="BASE", help=f"Check the {RELEASE_FILE} change since BASE and print the release it asks for.")
    args = parser.parse_args()
    if args.transition is None and (args.version is None or args.notes_out is None):
        parser.error("--version and --notes-out are required unless --transition is given.")
    return args


def normalize_version(version: str) -> str:
    match = SEMVER_RE.match(version.strip())
    if not match:
        raise SystemExit("Version must look like 1.2.3, 1.2.3-beta.1, or v1.2.3.")
    return match.group(1)


def release_heading(changelog: str, version: str) -> re.Match[str] | None:
    return re.search(rf"^## \[{re.escape(version)}\](?:\s+-\s+\d{{4}}-\d{{2}}-\d{{2}})?\s*$", changelog, re.MULTILINE)


def section_end(changelog: str, heading: re.Match[str]) -> int:
    next_heading = SECOND_LEVEL_HEADING_RE.search(changelog, heading.end())
    return next_heading.start() if next_heading else len(changelog)


def has_entries(release_notes: str) -> bool:
    return any(line.lstrip().startswith("- ") for line in release_notes.splitlines())


def split_subsections(section: str) -> tuple[str, list[tuple[str, str]]]:
    parts = re.split(r"(?m)^(### .*)\s*$", section.strip())
    subsections = [(parts[index].strip(), parts[index + 1].strip() if index + 1 < len(parts) else "") for index in range(1, len(parts), 2)]
    return parts[0].strip(), subsections


def join_notes(preamble: str, subsections: list[tuple[str, str]]) -> str:
    kept = [preamble] if preamble else []
    kept.extend(f"{heading}\n\n{body}" for heading, body in subsections if body)
    return "\n\n".join(kept).strip()


def strip_empty_subsections(section: str) -> str:
    return join_notes(*split_subsections(section))


def merge_highlights(bodies: list[str]) -> str:
    entries = {line.split(".** ")[0]: line for body in bodies for line in body.splitlines() if line.strip()}
    if len(entries) > 1:
        entries.pop(NO_HIGHLIGHTS, None)
    return "\n".join(entries.values())


def merge_notes(sections: list[str]) -> str:
    preambles: list[str] = []
    bodies: dict[str, list[str]] = {heading: [] for heading in re.findall(r"(?m)^### .*$", EMPTY_UNRELEASED_SECTION)}
    for section in sections:
        preamble, subsections = split_subsections(section)
        if preamble:
            preambles.append(preamble)
        for heading, body in subsections:
            if body:
                bodies.setdefault(heading, []).append(body)
    highlights = dict(split_subsections(sections[-1])[1]).get(HIGHLIGHTS_HEADING) or merge_highlights(bodies[HIGHLIGHTS_HEADING])
    bodies[HIGHLIGHTS_HEADING] = [highlights]
    return join_notes("\n\n".join(preambles), [(heading, "\n".join(parts)) for heading, parts in bodies.items()])


def highlights_problem(release_notes: str) -> str | None:
    lines = [line.rstrip() for line in release_notes.split("\n")]
    if HIGHLIGHTS_HEADING not in lines:
        return f"there is no `{HIGHLIGHTS_HEADING}` section"
    body = lines[lines.index(HIGHLIGHTS_HEADING) + 1:]
    end = next((index for index, line in enumerate(body) if re.match(r"#+( |$)", line)), len(body))
    entries = [line for line in body[:end] if line]
    if entries == [NO_HIGHLIGHTS]:
        return None
    if not entries:
        return f"the `{HIGHLIGHTS_HEADING}` section is empty"
    for entry in entries:
        match = HIGHLIGHT_RE.fullmatch(entry)
        if not match or not all(part.strip() for part in match.groups()):
            return f"the app cannot show this line of `{HIGHLIGHTS_HEADING}`: {entry}"
    if len(entries) > MAX_HIGHLIGHTS:
        return f"`{HIGHLIGHTS_HEADING}` has {len(entries)} entries and the app shows {MAX_HIGHLIGHTS}"
    return None


def check_highlights(version: str, release_notes: str) -> None:
    problem = highlights_problem(release_notes)
    if problem:
        raise SystemExit(
            f"{version} cannot be released: {problem}.\n"
            f"Write 1 to {MAX_HIGHLIGHTS} lines such as `- **AI Discovery.** Describe what you feel like watching.` "
            f"under `{HIGHLIGHTS_HEADING}` in CHANGELOG.md: a name of up to 60 characters, a sentence of up to 240, no other markup.\n"
            f"If this release has nothing to highlight, write only `{NO_HIGHLIGHTS}` there. docs/releasing.md says how to draft them."
        )


def candidate_sections(changelog: str, version: str) -> list[tuple[int, int, int]]:
    if parse_version(version).rc is not None:
        return []
    headings = re.finditer(rf"^## \[{re.escape(version)}-rc\.([1-9]\d*)\](?:\s+-\s+\d{{4}}-\d{{2}}-\d{{2}})?\s*$", changelog, re.MULTILINE)
    return sorted((int(heading.group(1)), heading.start(), section_end(changelog, heading)) for heading in headings)


def check_no_changelog_fragments(version: str) -> None:
    if not CHANGELOG_FRAGMENTS_DIR.is_dir():
        return
    fragments = sorted(path.name for path in CHANGELOG_FRAGMENTS_DIR.glob("*.md") if path.is_file())
    if fragments:
        listed = ", ".join(fragments[:5])
        more = f" (+{len(fragments) - 5} more)" if len(fragments) > 5 else ""
        raise SystemExit(
            f"{version} cannot be released while {CHANGELOG_FRAGMENTS_DIR.as_posix()}/ still holds unconsolidated fragments: "
            f"{listed}{more}. Consolidate them into CHANGELOG.md [Unreleased] and remove them first (see docs/releasing.md)."
        )


def promote_changelog(version: str, release_date: str) -> str:
    check_no_changelog_fragments(version)
    changelog_path = Path("CHANGELOG.md")
    changelog = changelog_path.read_text(encoding="utf-8")

    if release_heading(changelog, version):
        raise SystemExit(f"CHANGELOG.md already contains a section for {version}.")

    unreleased_heading = UNRELEASED_HEADING_RE.search(changelog)
    if not unreleased_heading:
        raise SystemExit("CHANGELOG.md is missing a '## [Unreleased]' section.")
    unreleased_end = section_end(changelog, unreleased_heading)
    unreleased = changelog[unreleased_heading.end():unreleased_end]
    candidates = candidate_sections(changelog, version)
    if candidates:
        candidate_notes = [changelog[start:end].split("\n", 1)[-1] for _, start, end in candidates]
        release_notes = merge_notes([*candidate_notes, unreleased])
    else:
        release_notes = strip_empty_subsections(unreleased)

    if not has_entries(release_notes):
        rolled_up = f" or its {version}-rc.N sections" if candidates else ""
        raise SystemExit(
            f"CHANGELOG.md [Unreleased]{rolled_up} has no bullet entries to release. "
            "Consolidate changelog.d/ fragments into CHANGELOG.md [Unreleased] first (see docs/releasing.md)."
        )

    check_highlights(version, release_notes)

    replacement = f"{EMPTY_UNRELEASED_SECTION}\n\n## [{version}] - {release_date}\n\n{release_notes}\n"
    spans = sorted([(unreleased_heading.start(), unreleased_end, replacement), *((start, end, "") for _, start, end in candidates)])
    pieces: list[str] = []
    cursor = 0
    for start, end, text in spans:
        pieces.extend((changelog[cursor:start], text))
        cursor = end
    pieces.append(changelog[cursor:])
    changelog_path.write_text("".join(pieces), encoding="utf-8")
    return f"{release_notes}\n"


def package_version(cargo_toml: str) -> re.Match[str]:
    package_match = re.search(r"(?m)^\[package\]\s*$", cargo_toml)
    if not package_match:
        raise SystemExit("Cargo.toml is missing a [package] section.")

    next_section = re.compile(r"(?m)^\[").search(cargo_toml, package_match.end())
    version_match = PACKAGE_VERSION_RE.search(cargo_toml, package_match.end(), next_section.start() if next_section else len(cargo_toml))
    if not version_match:
        raise SystemExit("Cargo.toml [package] section is missing a version field.")
    return version_match


def lock_version(cargo_lock: str) -> re.Match[str]:
    match = LOCK_VERSION_RE.search(cargo_lock)
    if not match:
        raise SystemExit("Cargo.lock is missing the mediaflick-desktop package entry.")
    return match


def update_cargo_files(version: str) -> None:
    cargo_toml_path = Path("Cargo.toml")
    cargo_toml = cargo_toml_path.read_text(encoding="utf-8")
    toml_version = package_version(cargo_toml)
    cargo_toml_path.write_text(f'{cargo_toml[:toml_version.start()]}version = "{version}"{cargo_toml[toml_version.end():]}', encoding="utf-8")

    cargo_lock_path = Path("Cargo.lock")
    cargo_lock = cargo_lock_path.read_text(encoding="utf-8")
    locked = lock_version(cargo_lock)
    cargo_lock_path.write_text(f"{cargo_lock[:locked.start(2)]}{version}{cargo_lock[locked.end(2):]}", encoding="utf-8")


def git(*args: str) -> str:
    result = subprocess.run(["git", *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


@dataclass(frozen=True)
class Version:

    major: int
    minor: int
    patch: int
    rc: int | None


def parse_version(version: str) -> Version:
    match = RELEASE_VERSION_RE.match(version)
    if not match:
        raise SystemExit(f"A release version looks like 1.2.3 or a release candidate 1.2.3-rc.1, not {version!r}.")
    major, minor, patch, rc = match.groups()
    return Version(int(major), int(minor), int(patch), None if rc is None else int(rc))


def version_key(version: str) -> tuple[int, int, int, int, int]:
    parsed = parse_version(version)
    return parsed.major, parsed.minor, parsed.patch, 2 if parsed.rc is None else 1, parsed.rc or 0


def dev_version_key(version: str) -> tuple[int, int, int, int, int] | None:
    match = DEV_VERSION_RE.match(version)
    if not match:
        return None
    major, minor, patch = (int(part) for part in match.groups())
    return major, minor, patch, 0, 0


def parse_release(text: str, source: str) -> Release:
    try:
        fields = tomllib.loads(text)
    except tomllib.TOMLDecodeError as error:
        raise SystemExit(f"{source} is not valid TOML: {error}") from error
    if set(fields) != {"version", "channel"}:
        raise SystemExit(f"{source} must hold exactly `version` and `channel`, not {sorted(fields)}.")
    version, channel = fields["version"], fields["channel"]
    if not isinstance(version, str):
        raise SystemExit(f"{source}: version must be a string such as \"0.2.0\".")
    version_key(version)
    if channel not in ("prerelease", "latest"):
        raise SystemExit(f'{source}: channel must be "prerelease" or "latest", not {channel!r}.')
    return Release(version=version, channel=channel)


def current_release() -> Release:
    path = Path(RELEASE_FILE)
    if not path.is_file():
        raise SystemExit(f"{RELEASE_FILE} is missing. It states the released version and its channel.")
    return parse_release(path.read_text(encoding="utf-8"), RELEASE_FILE)


def release_at(rev: str) -> Release | None:
    commit = git("rev-parse", "--verify", "--end-of-options", f"{rev}^{{commit}}").strip()
    if not git("ls-tree", "--name-only", commit, "--", RELEASE_FILE).strip():
        return None
    return parse_release(git("show", f"{commit}:{RELEASE_FILE}"), f"{RELEASE_FILE} at {rev}")


def write_release(release: Release) -> None:
    Path(RELEASE_FILE).write_text(f'{RELEASE_FILE_HEADER}version = "{release.version}"\nchannel = "{release.channel}"\n', encoding="utf-8")


def transition(before: Release | None, after: Release) -> Action:
    if parse_version(after.version).rc is not None and after.channel == "latest":
        raise SystemExit(f'{after.version} is a release candidate: it stays on channel = "prerelease", and only its final release becomes "latest".')
    if before is None or before == after:
        return "none"
    if version_key(after.version) > version_key(before.version):
        if after.channel != "prerelease":
            raise SystemExit(f'{after.version} is a new version: it ships first with channel = "prerelease", and a later PR makes it "latest".')
        return "prerelease"
    if after.version != before.version:
        raise SystemExit(f"{RELEASE_FILE} goes back from {before.version} to {after.version}; versions only move forward.")
    if before.channel == "latest":
        raise SystemExit(f"{after.version} is already the Latest release; it cannot become a prerelease again.")
    return "latest"


def plan_release(base: str) -> tuple[Action, Release]:
    after = current_release()
    cargo_version = package_version(Path("Cargo.toml").read_text(encoding="utf-8")).group(1)
    cargo_lock_version = lock_version(Path("Cargo.lock").read_text(encoding="utf-8")).group(2)
    if cargo_lock_version != cargo_version:
        raise SystemExit(
            f"Cargo.toml is at {cargo_version} but Cargo.lock is at {cargo_lock_version}. "
            "Update Cargo.lock so both hold the same version."
        )
    action = transition(release_at(git("merge-base", "--end-of-options", base, "HEAD").strip()), after)
    if action == "none":
        dev_key = dev_version_key(cargo_version)
        if cargo_version != after.version and not (dev_key is not None and dev_key > version_key(after.version)):
            raise SystemExit(
                f"{RELEASE_FILE} says {after.version} but Cargo.toml is at {cargo_version}. "
                f"When {RELEASE_FILE} is unchanged, Cargo.toml must match {after.version} or be a newer <X.Y.Z>-dev version."
            )
    else:
        if after.version != cargo_version:
            raise SystemExit(
                f"{RELEASE_FILE} says {after.version} but Cargo.toml is at {cargo_version}. "
                "`prepare-release.py --version` sets both."
            )
        if action == "prerelease":
            check_prepared(after.version)
    return action, after


def check_prepared(version: str) -> str:
    hint = f"Merge the release-notes PR that runs `prepare-release.py --version {version}` first."
    if not Path(RELEASE_FILE).is_file():
        raise SystemExit(f"{RELEASE_FILE} is missing, so it does not release {version}. {hint}")
    release = current_release()
    if release == Release(version=version, channel="latest"):
        raise SystemExit(f"{version} is already the Latest release, so there is nothing to build or publish.")
    if release != Release(version=version, channel="prerelease"):
        raise SystemExit(f'{RELEASE_FILE} says {release.version} on channel "{release.channel}", not {version} as a prerelease. {hint}')
    for name, found in (
        ("Cargo.toml", package_version(Path("Cargo.toml").read_text(encoding="utf-8")).group(1)),
        ("Cargo.lock", lock_version(Path("Cargo.lock").read_text(encoding="utf-8")).group(2)),
    ):
        if found != version:
            raise SystemExit(f"{name} is at {found}, not {version}. {hint}")

    check_no_changelog_fragments(version)
    check_schema_frozen(version)
    check_companion_published(version)

    changelog = Path("CHANGELOG.md").read_text(encoding="utf-8")
    heading = release_heading(changelog, version)
    if not heading:
        raise SystemExit(f"CHANGELOG.md has no section for {version}. {hint}")
    release_notes = strip_empty_subsections(changelog[heading.end():section_end(changelog, heading)])
    if not has_entries(release_notes):
        raise SystemExit(f"CHANGELOG.md's section for {version} has no bullet entries.")
    check_highlights(version, release_notes)
    return f"{release_notes}\n"


def check_schema_frozen(version: str) -> None:
    if not SCHEMA_SOURCE.is_file():
        raise SystemExit(f"{SCHEMA_SOURCE} is missing, so the library.db schema {version} creates is unknown.")
    match = SCHEMA_VERSION_RE.search(SCHEMA_SOURCE.read_text(encoding="utf-8"))
    if not match:
        raise SystemExit(f"{SCHEMA_SOURCE} has no `pub const SCHEMA_VERSION: i32 = N;`, so the library.db schema {version} creates is unknown.")
    frozen = RELEASED_SCHEMAS / f"schema-{match.group(1)}.sql"
    if not frozen.is_file():
        raise SystemExit(
            f"{version} would publish library.db schema {match.group(1)}, which has no frozen {frozen.as_posix()}. "
            "Freeze it in the release-notes PR: BUILDING.md, \"Release a version\", says how."
        )


def companion_version_key(version: str) -> tuple[int, ...]:
    parts = tuple(int(part) for part in version.split("."))
    return parts + (0,) * (4 - len(parts))


def check_companion_published(version: str) -> None:
    for path in (COMPANION_FEATURES, COMPANION_MANIFEST):
        if not path.is_file():
            raise SystemExit(f"{path.as_posix()} is missing, so the Companion {version} needs is unknown.")
    features = json.loads(COMPANION_FEATURES.read_text(encoding="utf-8"))["features"]
    manifest = json.loads(COMPANION_MANIFEST.read_text(encoding="utf-8"))
    published = [companion_version_key(entry["version"]) for plugin in manifest for entry in plugin["versions"]]
    ahead = [feature for feature in features if companion_version_key(feature["since"]) > max(published, default=())]
    if ahead:
        raise SystemExit(
            f"{version} uses Companion features nobody can install yet: "
            f"{', '.join(f'{feature["id"]} (Companion {feature["since"]})' for feature in ahead)}. "
            f"Publish that Companion and merge its {COMPANION_MANIFEST.as_posix()} pull request first."
        )


def main() -> None:
    args = parse_args()
    if args.transition is not None:
        action, release = plan_release(args.transition)
        print(f"action={action}\nversion={release.version}")
        return
    version = normalize_version(args.version)
    if args.check:
        Path(args.notes_out).write_text(check_prepared(version), encoding="utf-8")
        print(f"Checkout holds release v{version}")
        return
    if args.test_draft:
        if "-" not in version.split("+", 1)[0]:
            raise SystemExit("A test draft requires a prerelease version such as 0.2.0-test.1.")
        release_notes = (
            f"# MediaFlick Desktop {version} — test draft\n\n"
            "Disposable build for manual testing. Keep this release as a draft; "
            "it is not a MediaFlick Desktop release, and no version is published from it.\n\n"
            "The normal release changelog and source-branch version are unchanged. "
            "The bundled application reports the test version.\n\n"
            "## Manual checks\n\n"
            "- Fresh installation, launch, sign-in, and Quick Connect.\n"
            "- Upgrade an existing installation and verify the sign-in, library, settings, accounts, collections, and posters "
            "(on Linux, `just upgrade-e2e-0-2-0` proves the update from 0.2.0).\n"
            "- Movies and Series: browsing, search, details, and account switching.\n"
            "- Built-in libmpv and external mpv: start, pause, seek, resume, subtitles, "
            "segment skipping, next episode, and Jellyfin progress/watched state.\n"
            "- Settings Save, Reset, and Discard; restart and verify persistence.\n"
            "- Companion absent/present: discovery, calendar, requests, ratings, and collections.\n"
            "- Install and update Companion through its separate test repository, then restart Jellyfin.\n\n"
            "macOS requires external mpv and uses an ad-hoc signed app. "
            "Linux built-in playback requires X11 or XWayland.\n"
        )
    else:
        release = Release(version=version, channel="prerelease")
        if transition(current_release(), release) != "prerelease":
            raise SystemExit(f"{RELEASE_FILE} is already at {version}; a release moves to a newer version.")
        release_notes = promote_changelog(version, args.date)
        write_release(release)
    update_cargo_files(version)
    Path(args.notes_out).write_text(release_notes, encoding="utf-8")
    print(f"Prepared release v{version}")


if __name__ == "__main__":
    main()
