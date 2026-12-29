#!/usr/bin/env python3
"""Tie a stored Windows libmpv build to the files that produced it.

Usage: windows_libmpv.py tag | seal DIR | verify DIR
`tag` names the stored build for this checkout's inputs. `seal` records those
inputs and a checksum of every file beside a fresh build. `verify` accepts a
stored build only if it is complete, unchanged and made from the same inputs.
Who built it is for `gh attestation verify` to prove, on SHA256SUMS.
"""

import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RECIPE = Path("distribution/libmpv/windows")
INPUTS = (
    "THIRD-PARTY-NOTICES.md",
    "build.sh",
    "mpv-vapoursynth-runtime.patch",
    "mpv-winbuild-cmake.patch",
    "ubuntu-packages.txt",
)
OUTPUTS = (
    "Copyright.mpv",
    "LICENSE.mpv-GPL",
    "LICENSE.mpv-LGPL",
    "SOURCE-REVISIONS.txt",
    "THIRD-PARTY-NOTICES.md",
    "libmpv-2.dll",
    "libmpv-2.dll.sha256",
    "mediaflick-libmpv-sources.tar.zst",
)
RECORD = "BUILD-INPUTS.txt"
CHECKSUMS = "SHA256SUMS"


def sha256(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def build_inputs(root: Path = ROOT) -> str:
    return "".join(f"{sha256(root / RECIPE / name)}  {(RECIPE / name).as_posix()}\n" for name in INPUTS)


def tag(root: Path = ROOT) -> str:
    return f"libmpv-windows-x64-{hashlib.sha256(build_inputs(root).encode()).hexdigest()[:16]}"


def checksums(directory: Path) -> str:
    return "".join(f"{sha256(directory / name)}  {name}\n" for name in (*OUTPUTS, RECORD))


def seal(directory: Path, root: Path = ROOT) -> None:
    (directory / RECORD).write_text(build_inputs(root), encoding="utf-8")
    (directory / CHECKSUMS).write_text(checksums(directory), encoding="utf-8")


def problems(directory: Path, root: Path = ROOT) -> list[str]:
    present = {path.name for path in directory.iterdir()}
    expected = {*OUTPUTS, RECORD, CHECKSUMS}
    if present != expected:
        return [f"missing {name}" for name in sorted(expected - present)] + [
            f"unexpected {name}" for name in sorted(present - expected)
        ]
    found = []
    if (directory / CHECKSUMS).read_text(encoding="utf-8") != checksums(directory):
        found.append(f"a file does not match {CHECKSUMS}")
    if (directory / RECORD).read_text(encoding="utf-8") != build_inputs(root):
        found.append(f"{RECORD} is not this checkout's build recipe")
    return found


def main() -> int:
    match sys.argv[1:]:
        case ["tag"]:
            print(tag())
            return 0
        case ["seal", directory]:
            seal(Path(directory))
            return 0
        case ["verify", directory]:
            found = problems(Path(directory))
            print("\n".join(found) or f"{tag()}: complete, unchanged and built from this recipe")
            return 1 if found else 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
