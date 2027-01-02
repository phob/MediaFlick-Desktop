import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "ci" / "check_changelog_fragment.py"
PREPARE = ROOT / "scripts" / "prepare-release.py"


def run_git(repo: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", *args],
        cwd=repo,
        check=True,
        capture_output=True,
    )


def write_files(repo: Path, files: dict[str, str]) -> None:
    for rel, content in files.items():
        path = repo / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")


BASE_FILES = {
    "companion/features.json": '{"features": [{"id": "calendar", "since": "0.2.2"}]}',
    "website/public/companion/manifest.json": '[{"versions": [{"version": "0.2.2.0"}]}]',
    "CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n### Highlights\n\n- **Big.** A big feature.\n\n### Added\n\n- A big feature.\n",
    "Cargo.toml": '[package]\nname = "mediaflick-desktop"\nversion = "0.2.2"\n',
    "Cargo.lock": '[[package]]\nname = "mediaflick-desktop"\nversion = "0.2.2"\n',
    "release.toml": 'version = "0.2.2"\nchannel = "latest"\n',
    "src/library/db/migrate.rs": "pub const SCHEMA_VERSION: i32 = 26;\n",
    "src/library/db/tests.rs": "const RELEASED_SCHEMAS: &[(i32, &str)] = &[];\n",
    "changelog.d/big-feature-a1b2c3.md": "### Added\n\n- A big feature.\n",
}


class CheckChangelogFragmentTests(unittest.TestCase):
    def run_check(self, repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=repo, capture_output=True, text=True)

    def setup_repo(self) -> Path:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        repo = Path(directory.name)
        write_files(repo, BASE_FILES)
        run_git(repo, "init", "-q")
        run_git(repo, "branch", "-M", "main")
        run_git(repo, "add", "-A")
        run_git(repo, "commit", "-q", "-m", "base")
        run_git(repo, "checkout", "-q", "-b", "pr")
        return repo

    def test_normal_pr_changing_src_without_fragment_fails(self) -> None:
        repo = self.setup_repo()
        (repo / "src/library/db/tests.rs").write_text("const RELEASED_SCHEMAS: &[(i32, &str)] = &[(26, \"abc\")];\n", encoding="utf-8")
        run_git(repo, "commit", "-q", "-am", "edit src without fragment")
        result = self.run_check(repo, "main")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("adds no changelog.d/*.md", result.stdout)

    def test_normal_pr_changing_src_with_fragment_passes(self) -> None:
        repo = self.setup_repo()
        write_files(
            repo,
            {
                "src/library/db/tests.rs": "const RELEASED_SCHEMAS: &[(i32, &str)] = &[(26, \"abc\")];\n",
                "changelog.d/fix-123456.md": "### Fixed\n\n- Fixed something.\n",
            },
        )
        run_git(repo, "add", "-A")
        run_git(repo, "commit", "-q", "-m", "edit src with fragment")
        result = self.run_check(repo, "main")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_desktop_release_pr_freezing_schema_waives_fragment(self) -> None:
        repo = self.setup_repo()
        (repo / "changelog.d/big-feature-a1b2c3.md").unlink()
        write_files(
            repo,
            {
                "fixtures/library-db/released/schema-26.sql": "CREATE TABLE credentials (id INTEGER PRIMARY KEY);\n",
                "src/library/db/tests.rs": "const RELEASED_SCHEMAS: &[(i32, &str)] = &[(26, \"abc\")];\n",
            },
        )
        prep = subprocess.run(
            [sys.executable, str(PREPARE), "--version", "0.3.0", "--date", "2027-01-02", "--notes-out", "notes.md"],
            cwd=repo,
            capture_output=True,
            text=True,
        )
        self.assertEqual(prep.returncode, 0, prep.stderr)
        (repo / "notes.md").unlink()
        run_git(repo, "add", "-A")
        run_git(repo, "commit", "-q", "-m", "release 0.3.0")
        result = self.run_check(repo, "main")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("waived for Desktop release PR", result.stdout)

    def test_invalid_release_pr_does_not_waive_fragment(self) -> None:
        repo = self.setup_repo()
        write_files(
            repo,
            {
                "release.toml": 'version = "0.3.0"\nchannel = "prerelease"\n',
                "src/library/db/tests.rs": "const RELEASED_SCHEMAS: &[(i32, &str)] = &[(26, \"abc\")];\n",
            },
        )
        run_git(repo, "commit", "-q", "-am", "broken release pr")
        result = self.run_check(repo, "main")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_promotion_pr_changing_src_without_fragment_fails(self) -> None:
        repo = self.setup_repo()
        (repo / "changelog.d/big-feature-a1b2c3.md").unlink()
        write_files(
            repo,
            {
                "fixtures/library-db/released/schema-26.sql": "CREATE TABLE credentials (id INTEGER PRIMARY KEY);\n",
                "release.toml": 'version = "0.3.0"\nchannel = "prerelease"\n',
                "Cargo.toml": '[package]\nname = "mediaflick-desktop"\nversion = "0.3.0"\n',
                "Cargo.lock": '[[package]]\nname = "mediaflick-desktop"\nversion = "0.3.0"\n',
            },
        )
        run_git(repo, "checkout", "-q", "main")
        write_files(
            repo,
            {
                "release.toml": 'version = "0.3.0"\nchannel = "prerelease"\n',
                "Cargo.toml": '[package]\nname = "mediaflick-desktop"\nversion = "0.3.0"\n',
                "Cargo.lock": '[[package]]\nname = "mediaflick-desktop"\nversion = "0.3.0"\n',
            },
        )
        run_git(repo, "commit", "-q", "-am", "prerelease on main")
        run_git(repo, "checkout", "-q", "-b", "promote")
        write_files(
            repo,
            {
                "release.toml": 'version = "0.3.0"\nchannel = "latest"\n',
                "src/library/db/tests.rs": "const RELEASED_SCHEMAS: &[(i32, &str)] = &[(26, \"abc\")];\n",
            },
        )
        run_git(repo, "commit", "-q", "-am", "promote plus sneaky src edit")
        result = self.run_check(repo, "main")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
