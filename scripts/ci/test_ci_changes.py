import json
import re
import unittest
from pathlib import Path

from ci_changes import FLAG_JOBS, LINUX, MATRIX_JOBS, WINDOWS, gate, plan

ROOT = Path(__file__).resolve().parents[2]
EVERY_JOB = {*FLAG_JOBS, *MATRIX_JOBS}
ALL_JOBS = EVERY_JOB - {"compatibility"}


def planned(*files: str, linux_only: bool = False) -> dict:
    return {job: json.loads(value) for job, value in plan(list(files), linux_only).items()}


def running(*files: str, linux_only: bool = False) -> set[str]:
    return {job for job, value in planned(*files, linux_only=linux_only).items() if value}


class PlanTests(unittest.TestCase):
    def test_a_ui_dependency_update_skips_every_windows_app_job(self) -> None:
        jobs = planned("ui/package.json", "ui/pnpm-lock.yaml")
        self.assertEqual(jobs["test"], [LINUX])
        self.assertEqual(jobs["clippy"], [])
        self.assertTrue(jobs["ui"])
        self.assertFalse(jobs["plugin"])

    def test_a_rust_change_builds_where_it_did_before(self) -> None:
        for path in ("src/main.rs", "Cargo.lock", "build.rs", "rust-toolchain.toml"):
            with self.subTest(path):
                self.assertEqual(planned(path)["test"], [LINUX, WINDOWS])
                self.assertEqual(planned(path)["clippy"], [LINUX, WINDOWS])
                self.assertEqual(planned(path, linux_only=True)["test"], [LINUX])
                self.assertTrue(planned(path, linux_only=True)["clippy-cross"])

    def test_one_rust_file_among_ui_files_still_builds_windows(self) -> None:
        self.assertEqual(planned("ui/src/main.tsx", "src/main.rs", "docs/releasing.md")["test"], [LINUX, WINDOWS])

    def test_documentation_runs_no_job(self) -> None:
        self.assertEqual(running("README.md", "docs/releasing.md", "changelog.d/x.md", "website/public/index.html"), set())

    def test_a_companion_change_skips_the_app(self) -> None:
        self.assertEqual(running("plugin/src/Jellyfin.Plugin.MediaFlick/Plugin.cs"), {"plugin", "ui"})

    def test_the_companion_feature_list_checks_both_sides(self) -> None:
        for path in ("companion/features.json", "companion/released/0.2.3.0.json"):
            with self.subTest(path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(running(path), ALL_JOBS)

    def test_a_release_runs_the_real_apps_against_the_real_companions(self) -> None:
        self.assertEqual(running("release.toml"), {"compatibility"})
        self.assertEqual(running("release.toml", "CHANGELOG.md", "Cargo.lock", linux_only=True), ALL_JOBS - {"plugin"} | {"compatibility"})
        for path in ("scripts/e2e/companion_upstreams.py", "scripts/e2e/record-companion.py"):
            with self.subTest(path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(running(path), {"plugin", "compatibility"})
        for path in (".github/workflows/companion-compatibility.yml", "scripts/e2e/companion-compatibility.py",
                     ".claude/skills/verify-mediaflick/drives/companion-compatibility.mjs"):
            with self.subTest(path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(running(path), {"compatibility"})

    def test_unrecognized_and_ci_files_run_everything(self) -> None:
        for path in ("new-directory/file.txt", ".gitattributes", ".github/workflows/ci.yml", "scripts/ci/ci_changes.py"):
            with self.subTest(path):
                self.assertEqual(running(path), ALL_JOBS)

    def test_an_unknown_or_empty_diff_runs_everything(self) -> None:
        for files in (None, []):
            jobs = {job: json.loads(value) for job, value in plan(files, linux_only=False).items()}
            self.assertEqual(jobs["test"], [LINUX, WINDOWS])
            self.assertEqual({job for job, value in jobs.items() if value}, ALL_JOBS)

    def test_every_file_rust_reads_outside_src_runs_the_rust_tests(self) -> None:
        read = set()
        for source in (ROOT / "src").rglob("*.rs"):
            text = source.read_text(encoding="utf-8")
            for name in re.findall(r'include_(?:str|bytes)!\(\s*"([^"]+)"', text):
                path = (source.parent / name).resolve().relative_to(ROOT)
                if path.parts[0] != "src":
                    read.add(path.as_posix())
        build_script = (ROOT / "build.rs").read_text(encoding="utf-8")
        read |= set(re.findall(r'"(distribution/[^"]+)"', build_script))
        self.assertGreater(len(read), 10)
        for path in sorted(read):
            with self.subTest(path):
                self.assertIn(LINUX, planned(path if (ROOT / path).is_file() else f"{path}/file")["test"])

    def test_every_file_the_ui_reads_outside_ui_runs_the_ui_job(self) -> None:
        sources = [ROOT / "ui/vite.config.ts", *(ROOT / "ui/src").rglob("*.ts*")]
        read = {
            name
            for source in sources
            for name in re.findall(r'"(?:\.\./)+(distribution/[^"]+)"', source.read_text(encoding="utf-8"))
        }
        self.assertGreater(len(read), 2)
        for path in sorted(read):
            with self.subTest(path):
                self.assertIn("ui", running(path if (ROOT / path).is_file() else f"{path}/file"))


class GateTests(unittest.TestCase):
    def needs(self, files: list[str] | None, **results: str) -> dict:
        outputs = plan(files, linux_only=True)
        needs = {"changes": {"result": "success", "outputs": outputs}}
        for job, value in outputs.items():
            result = "success" if json.loads(value) else "skipped"
            needs[job] = {"result": results.get(job.replace("-", "_"), result), "outputs": {}}
        return needs

    def test_accepts_a_planned_skip_and_a_full_run(self) -> None:
        self.assertEqual(gate(self.needs(["README.md"])), [])
        self.assertEqual(gate(self.needs(None)), [])

    def test_rejects_every_result_but_success_for_a_chosen_job(self) -> None:
        for result in ("skipped", "cancelled", "failure"):
            with self.subTest(result):
                self.assertTrue(gate(self.needs(None, test=result)))
                self.assertTrue(gate(self.needs(None, source_quality=result)))

    def test_rejects_skipped_jobs_when_detection_did_not_succeed(self) -> None:
        for result in ("failure", "cancelled", "skipped"):
            with self.subTest(result):
                needs = {job: {"result": "skipped", "outputs": {}} for job in EVERY_JOB}
                needs["changes"] = {"result": result, "outputs": {}}
                self.assertTrue(gate(needs))

    def test_rejects_a_skip_without_a_plan_and_a_missing_or_unknown_job(self) -> None:
        needs = self.needs(["README.md"])
        needs["changes"]["outputs"] = {}
        self.assertEqual(len(gate(needs)), len(EVERY_JOB))
        needs = self.needs(None)
        del needs["ui"]
        self.assertTrue(gate(needs))
        self.assertTrue(gate({**self.needs(None), "new-job": {"result": "success"}}))


if __name__ == "__main__":
    unittest.main()
