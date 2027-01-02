import importlib.util
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

E2E_DIR = Path(__file__).resolve().parent
SCRIPT = E2E_DIR / "companion-compatibility.py"


def load_module():
    if str(E2E_DIR) not in sys.path:
        sys.path.insert(0, str(E2E_DIR))
    spec = importlib.util.spec_from_file_location("companion_compatibility", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


SAMPLE_CHANGELOG = """# Changelog

## [Unreleased]

## [0.3.0] - 2027-01-02

## [0.3.0-rc.1] - 2027-01-01

## [0.2.3] - 2026-12-29

## [0.2.2] - 2026-11-29

## [0.2.1] - 2026-11-21

## [0.2.0] - 2026-11-17

## [0.1.6] - 2026-07-16
"""


class CompanionCompatibilityTests(unittest.TestCase):
    def test_released_desktops_skips_untagged_and_pre_0_2_0_versions(self) -> None:
        mod = load_module()
        tags = {"v0.1.6", "v0.2.0", "v0.2.1", "v0.2.2", "v0.2.3"}
        self.assertEqual(mod.released_desktops(SAMPLE_CHANGELOG, tags=tags), ["0.2.0", "0.2.1", "0.2.2", "0.2.3"])

    def test_released_desktops_includes_newly_tagged_version(self) -> None:
        mod = load_module()
        tags = {"v0.2.0", "v0.2.1", "v0.2.2", "v0.2.3", "v0.3.0"}
        self.assertEqual(mod.released_desktops(SAMPLE_CHANGELOG, tags=tags), ["0.2.0", "0.2.1", "0.2.2", "0.2.3", "0.3.0"])

    def test_released_desktops_fails_when_no_tags_match(self) -> None:
        mod = load_module()
        with self.assertRaises(RuntimeError):
            mod.released_desktops(SAMPLE_CHANGELOG, tags=set())

    def test_published_desktop_tags_reads_local_and_falls_back_to_remote(self) -> None:
        mod = load_module()

        def run_git(repo: Path, *args: str) -> None:
            subprocess.run(
                ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", *args],
                cwd=repo,
                check=True,
                capture_output=True,
            )

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            origin = root / "origin"
            origin.mkdir()
            run_git(origin, "init", "-q")
            (origin / "README.md").write_text("hi\n", encoding="utf-8")
            run_git(origin, "add", "README.md")
            run_git(origin, "commit", "-q", "-m", "init")
            run_git(origin, "tag", "v0.2.0")
            run_git(origin, "tag", "v0.2.3")
            run_git(origin, "tag", "companion-v0.2.3.0")

            self.assertEqual(mod.published_desktop_tags(origin), {"v0.2.0", "v0.2.3"})

            clone = root / "clone"
            run_git(root, "clone", "-q", "--no-tags", str(origin), str(clone))
            self.assertEqual(mod.published_desktop_tags(clone), {"v0.2.0", "v0.2.3"})

    def test_desktop_side_and_single_pair_never_call_released_desktops(self) -> None:
        mod = load_module()
        with mock.patch.object(mod, "released_desktops", side_effect=AssertionError("should not be called")):
            desktop_only = mod.pairs("desktop")
            self.assertTrue(desktop_only)
            self.assertTrue(all(app == mod.BUILD for app, _ in desktop_only))
            self.assertEqual(mod.selected_pairs("desktop", None, None), desktop_only)
            self.assertEqual(mod.selected_pairs(None, "0.2.1", "build"), [("0.2.1", "build")])
            self.assertEqual(mod.selected_pairs("companion", "build", "0.2.3.0"), [("build", "0.2.3.0")])

    def test_companion_side_evaluates_only_companion_pairs(self) -> None:
        mod = load_module()
        with (
            mock.patch.object(mod, "desktop_pairs", side_effect=AssertionError("should not be called")),
            mock.patch.object(mod, "released_desktops", return_value=["0.2.0", "0.2.3"]),
        ):
            self.assertEqual(mod.pairs("companion"), [("0.2.0", mod.BUILD), ("0.2.3", mod.BUILD)])


if __name__ == "__main__":
    unittest.main()
