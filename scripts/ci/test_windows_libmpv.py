import shutil
import tempfile
import unittest
from pathlib import Path

from windows_libmpv import INPUTS, OUTPUTS, RECIPE, ROOT, problems, seal, tag


class StoredBuildTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        shutil.copytree(ROOT / RECIPE, self.root / RECIPE)
        self.build = self.root / "build"
        self.build.mkdir()
        for name in OUTPUTS:
            (self.build / name).write_text(name, encoding="utf-8")
        seal(self.build, self.root)

    def test_accepts_the_build_it_sealed(self) -> None:
        self.assertEqual(problems(self.build, self.root), [])

    def test_rejects_a_changed_a_missing_and_an_added_file(self) -> None:
        for name in OUTPUTS:
            with self.subTest(name):
                (self.build / name).write_text("changed", encoding="utf-8")
                self.assertTrue(problems(self.build, self.root))
                (self.build / name).unlink()
                self.assertEqual(problems(self.build, self.root), [f"missing {name}"])
                (self.build / name).write_text(name, encoding="utf-8")
        (self.build / "extra.dll").write_text("", encoding="utf-8")
        self.assertEqual(problems(self.build, self.root), ["unexpected extra.dll"])

    def test_every_input_changes_the_tag_and_invalidates_the_stored_build(self) -> None:
        original = tag(self.root)
        for name in INPUTS:
            with self.subTest(name):
                path = self.root / RECIPE / name
                before = path.read_bytes()
                path.write_bytes(before + b"\n")
                self.assertNotEqual(tag(self.root), original)
                self.assertTrue(problems(self.build, self.root))
                path.write_bytes(before)


if __name__ == "__main__":
    unittest.main()
