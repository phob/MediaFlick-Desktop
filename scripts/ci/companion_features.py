#!/usr/bin/env python3
"""Keep Desktop and the Companion on the one feature list, companion/features.json.

  companion_features.py generate         Write the Rust and C# code made from the list.
  companion_features.py check BASE       Fail if the generated code, the list or a released recording is wrong.
  companion_features.py release VERSION  Fail if the Companion must not be released as VERSION.

An entry holds the feature's permanent `id`, the Companion version `since` which
it exists, and the services it `needs`: all entries of that list, where `a|b`
means either. `perAccount` features are withheld from accounts limited in what
they may see. `alwaysAdvertised` marks the two early features the Companion
announces before their service is set up. `minimum` is the oldest Companion
Desktop works with; raising it takes a row in docs/adr/0032 too.

companion/released/ holds what each released Companion really advertised
(scripts/e2e/record-companion.py). The list must reproduce every recording, so
a released entry cannot be renamed, dropped or changed. docs/adr/0031 has the rules.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

from companion_answers import request_id

ROOT = Path(__file__).resolve().parents[2]
FEATURES = "companion/features.json"
RELEASED = "companion/released"
ANSWERS = "companion/answers"
REQUESTS = "companion/requests.json"
PROPS = "plugin/Directory.Build.props"
MANIFEST = "website/public/companion/manifest.json"
RUST = "src/companion/features.rs"
MINIMUM_ADR = "docs/adr/0032-oldest-supported-companion.md"
CSHARP = "plugin/src/Jellyfin.Plugin.MediaFlick/Models/CompanionFeature.cs"

SERVICES = ("sonarr", "radarr", "seerr", "mdblist", "tmdb")
ID = re.compile(r"[a-z]+(-[a-z0-9]+)*")
SINCE = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
KEYS = {"id", "since", "needs"}
FLAGS = {"perAccount", "alwaysAdvertised"}
HEADER = "Generated from companion/features.json by `just companion-features`. Do not edit."


def version_key(version: str) -> tuple[int, ...]:
    parts = [int(part) for part in version.split(".")]
    return tuple(parts + [0] * (4 - len(parts)))


def entry_problems(features: list[dict]) -> list[str]:
    found = []
    seen = set()
    for feature in features:
        name = feature.get("id", "an entry without id")
        if not KEYS <= set(feature) <= KEYS | FLAGS:
            found.append(f"{name}: an entry has {', '.join(sorted(KEYS))} and optionally {', '.join(sorted(FLAGS))}")
            continue
        if not ID.fullmatch(name):
            found.append(f"{name}: an id is lower-case words joined by hyphens, such as calendar-v2")
        if name in seen:
            found.append(f"{name}: listed twice")
        seen.add(name)
        if not SINCE.fullmatch(feature["since"]):
            found.append(f"{name}: `since` is a Companion version such as 0.3.0")
        unknown = {service for need in feature["needs"] for service in need.split("|")} - set(SERVICES)
        if unknown or not feature["needs"]:
            found.append(f"{name}: `needs` names at least one of {', '.join(SERVICES)}")
        if any(feature.get(flag, True) is not True for flag in FLAGS):
            found.append(f"{name}: a flag is `true` or left out")
    return found


def advertised(feature: dict, services: list[str], restricted: bool) -> bool:
    configured = all(set(need.split("|")) & set(services) for need in feature["needs"])
    return (configured or "alwaysAdvertised" in feature) and not (restricted and "perAccount" in feature)


def recording_problems(features: list[dict], recording: dict) -> list[str]:
    version = recording["version"]
    present = [feature for feature in features if version_key(feature["since"]) <= version_key(version)]
    missing, extra = set(), set()
    for row in recording["advertised"]:
        expected = {feature["id"] for feature in present if advertised(feature, row["services"], row["restricted"])}
        missing |= set(row["capabilities"]) - expected
        extra |= expected - set(row["capabilities"])
    return [
        f"{name}: Companion {version} is released with it {how}. Restore the entry; a changed feature gets a new id"
        for names, how in ((missing, "where the list says it is not available"), (extra, "missing where the list says it is available"))
        for name in sorted(names)
    ]


def version_problems(features: list[dict], released: list[str], build: str) -> list[str]:
    newest = max(released, key=version_key)
    found = []
    for feature in features:
        since = feature["since"]
        if since in {".".join(version.split(".")[:3]) for version in released}:
            continue
        if version_key(since) != version_key(build) or version_key(build) <= version_key(newest):
            found.append(
                f"{feature['id']}: not released yet, so `since` must be the next Companion version. "
                f"{PROPS} is at {build} and {newest} is released"
            )
    return found


def minimum_problems(minimum: str, released: list[str], adr: str) -> list[str]:
    found = []
    if f"{minimum}.0" not in released:
        found.append(f"minimum {minimum}: not a released Companion")
    rows = re.findall(r"^\| (\d+\.\d+\.\d+) \|", adr, re.MULTILINE)
    if minimum != (rows[-1] if rows else None):
        found.append(
            f"minimum {minimum}: the last row of the table in {MINIMUM_ADR} says {rows[-1] if rows else 'nothing'}. "
            "Only the operator raises the minimum, and each change gets a row"
        )
    return found


def manifest_problems(listed: list[str], recorded: list[str]) -> list[str]:
    return [
        f"Companion {version} is published but not recorded. Run `python3 scripts/e2e/record-companion.py {version}`"
        for version in listed
        if version not in recorded
    ]


def problems(features: list[dict], recordings: list[dict], listed: list[str], build: str) -> list[str]:
    found = entry_problems(features)
    if found:
        return found
    recorded = [recording["version"] for recording in recordings]
    for recording in recordings:
        found += recording_problems(features, recording)
    return found + version_problems(features, recorded, build) + manifest_problems(listed, recorded)


def release_problems(version: str, features: list[dict], released: list[str], build: str) -> list[str]:
    found = []
    if version_key(version) != version_key(build):
        found.append(f"{PROPS} is at {build}, so this checkout is not Companion {version}")
    if any(version_key(version) <= version_key(other) for other in released):
        found.append(f"Companion {version} is not newer than every released one")
    found += [
        f"{feature['id']}: the list says Companion {feature['since']}, which is later than {version}"
        for feature in features
        if version_key(feature["since"]) > version_key(version)
    ]
    return found


def answer_problems(features: list[dict], requests: list[dict], answers: dict[str, list[dict]], released: list[str]) -> list[str]:
    asked = {request["feature"] for request in requests}
    known = {request_id(request) for request in requests}
    found = [f"{feature['id']}: {REQUESTS} has no request for it" for feature in features if feature["id"] not in asked]
    found += [f"{name}: {REQUESTS} asks for a feature that is not listed" for name in asked - {feature["id"] for feature in features} - {None}]
    found += [
        f"{version}: released without its answers. Run `python3 scripts/e2e/record-companion.py {version}`"
        for version in released if version not in answers
    ]
    found += [
        f"{answer['method']} {answer['path']}: Companion {version} answers it, so installed apps can ask it. Restore the request"
        for version, given in answers.items() for answer in given if request_id(answer) not in known
    ]
    return found


def variant(feature_id: str) -> str:
    return "".join(word.capitalize() for word in feature_id.split("-"))


def rust(minimum: str, features: list[dict]) -> str:
    variants = "".join(f'    #[serde(rename = "{feature["id"]}")]\n    {variant(feature["id"])},\n' for feature in features)
    entries = ""
    for feature in features:
        needs = ", ".join("&[" + ", ".join(f'"{service}"' for service in need.split("|")) + "]" for need in feature["needs"])
        entries += (
            "    ListedFeature {\n"
            f"        feature: CompanionFeature::{variant(feature['id'])},\n"
            f'        since: "{feature["since"]}",\n'
            f"        needs: &[{needs}],\n"
            f"        per_account: {str('perAccount' in feature).lower()},\n"
            "    },\n"
        )
    return (
        f"// {HEADER}\n\n"
        "use super::status::ListedFeature;\n\n"
        "#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize, ts_rs::TS)]\n"
        f"pub enum CompanionFeature {{\n{variants}}}\n\n"
        f'pub const MINIMUM_COMPANION: &str = "{minimum}";\n\n'
        f"pub const FEATURES: &[ListedFeature] = &[\n{entries}];\n"
    )


def csharp(features: list[dict]) -> str:
    members = "\n\n".join(f'    [JsonStringEnumMemberName("{feature["id"]}")]\n    {variant(feature["id"])}' + "," for feature in features)
    rules = ""
    for feature in features:
        needs = ", ".join("[" + ", ".join(f'"{service}"' for service in need.split("|")) + "]" for need in feature["needs"])
        flags = "".join(f", {flag[0].upper()}{flag[1:]}: true" for flag in ("alwaysAdvertised", "perAccount") if flag in feature)
        rules += f"        new(CompanionFeature.{variant(feature['id'])}, [{needs}]{flags}),\n"
    return (
        f"// {HEADER}\n"
        "using System.Text.Json.Serialization;\n\n"
        "namespace Jellyfin.Plugin.MediaFlick.Models;\n\n"
        "[JsonConverter(typeof(JsonStringEnumConverter<CompanionFeature>))]\n"
        f"public enum CompanionFeature\n{{\n{members}\n}}\n\n"
        "internal static class CompanionFeatures\n{\n"
        f"    internal static IReadOnlyList<CompanionFeatureRule> All {{ get; }} =\n    [\n{rules}    ];\n}}\n"
    )


def generated(minimum: str, features: list[dict]) -> dict[str, str]:
    return {RUST: rust(minimum, features), CSHARP: csharp(features)}


def read_json(path: str) -> dict | list:
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def read_list() -> tuple[str, list[dict]]:
    listed = read_json(FEATURES)
    return listed["minimum"], listed["features"]


def read_recordings() -> list[dict]:
    return [json.loads(path.read_text(encoding="utf-8")) for path in sorted((ROOT / RELEASED).glob("*.json"))]


def read_answers() -> dict[str, list[dict]]:
    recordings = [json.loads(path.read_text(encoding="utf-8")) for path in sorted((ROOT / ANSWERS).glob("*.json"))]
    return {recording["version"]: recording["answers"] for recording in recordings}


def listed_versions() -> list[str]:
    return [entry["version"] for plugin in read_json(MANIFEST) for entry in plugin["versions"]]


def build_version() -> str:
    match = re.search(r"<Version>([\d.]+)</Version>", (ROOT / PROPS).read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit(f"{PROPS} has no <Version>")
    return match.group(1)


def git(*args: str) -> bytes:
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True).stdout


def changed_recordings(base: str) -> list[str]:
    commit = git("merge-base", base, "HEAD").decode().strip()
    paths = git("ls-tree", "-r", "--name-only", commit, "--", RELEASED, ANSWERS).decode().splitlines()
    return [
        f"{path}: a recording of a released Companion never changes"
        for path in paths
        if not (ROOT / path).is_file() or (ROOT / path).read_bytes() != git("show", f"{commit}:{path}")
    ]


def main(argv: list[str]) -> int:
    minimum, features = read_list()
    match argv:
        case ["generate"]:
            found = entry_problems(features)
            if not found:
                for path, text in generated(minimum, features).items():
                    (ROOT / path).write_text(text, encoding="utf-8")
        case ["check", base]:
            found = problems(features, read_recordings(), listed_versions(), build_version()) + changed_recordings(base)
            found += minimum_problems(minimum, [recording["version"] for recording in read_recordings()], (ROOT / MINIMUM_ADR).read_text(encoding="utf-8"))
            found += answer_problems(features, read_json(REQUESTS), read_answers(), listed_versions())
            if not found:
                found = [
                    f"{path}: out of date; run `just companion-features`"
                    for path, text in generated(minimum, features).items()
                    if not (ROOT / path).is_file() or (ROOT / path).read_text(encoding="utf-8") != text
                ]
        case ["release", version]:
            found = release_problems(version, features, listed_versions(), build_version())
        case _:
            print(__doc__, file=sys.stderr)
            return 2
    print(*found, sep="\n", end="\n" if found else "")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
