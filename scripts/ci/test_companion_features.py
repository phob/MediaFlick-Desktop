import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import companion_features
from companion_features import changed_recordings, minimum_problems, problems, read_list, read_recordings, release_problems

MINIMUM, FEATURES = read_list()
RECORDINGS = read_recordings()
RELEASED = [recording["version"] for recording in RECORDINGS]
NEXT = "99.0.0"


class ListTests(unittest.TestCase):
    def found(self, features: list[dict], listed: list[str] | None = None, build: str = NEXT) -> list[str]:
        return problems(features, RECORDINGS, RELEASED if listed is None else listed, build)

    def released_only(self) -> list[dict]:
        released = {name for recording in RECORDINGS for row in recording["advertised"] for name in row["capabilities"]}
        return [copy.deepcopy(feature) for feature in FEATURES if feature["id"] in released]

    def changed(self, name: str, **fields: object) -> list[dict]:
        return [feature | (fields if feature["id"] == name else {}) for feature in self.released_only()]

    def test_the_released_entries_reproduce_every_recording(self) -> None:
        self.assertGreaterEqual(set(RELEASED), {"0.2.2.0", "0.2.3.0"})
        self.assertTrue(all(len(recording["advertised"]) == 64 for recording in RECORDINGS))
        self.assertEqual(self.found(self.released_only()), [])

    def test_a_released_entry_cannot_be_removed_renamed_or_changed(self) -> None:
        for change, features in {
            "removed": [feature for feature in self.released_only() if feature["id"] != "calendar"],
            "renamed": self.changed("calendar", id="calendar-v1"),
            "moved to an earlier version": self.changed("living-library-v1", since="0.2.2"),
            "moved to a later version": self.changed("calendar", since=NEXT),
            "needs another service": self.changed("calendar", needs=["sonarr"]),
            "needs a further service": self.changed("seerr", needs=["seerr", "tmdb"]),
            "withheld from limited accounts": self.changed("calendar", perAccount=True),
            "announced without its service": self.changed("ratings-v1", alwaysAdvertised=True),
        }.items():
            with self.subTest(change):
                self.assertTrue(self.found(features))

    def test_a_new_feature_belongs_to_the_next_version(self) -> None:
        new = {"id": "calendar-v2", "needs": ["sonarr|radarr"]}
        self.assertEqual(self.found([*self.released_only(), new | {"since": NEXT}]), [])
        for since, build in (("98.0.0", NEXT), ("0.2.3", NEXT), ("0.2.3", "0.2.3"), ("0.1.0", "0.1.0")):
            with self.subTest(since=since, build=build):
                self.assertTrue(self.found([*self.released_only(), new | {"since": since}], build=build))

    def test_a_published_companion_needs_a_recording(self) -> None:
        self.assertIn("record-companion.py 0.4.0.0", "".join(self.found(self.released_only(), [*RELEASED, "0.4.0.0"])))

    def test_a_malformed_entry_is_refused(self) -> None:
        good = {"id": "new-thing-v1", "since": NEXT, "needs": ["seerr"]}
        for bad in ({"id": "New_Thing"}, {"since": "1.0"}, {"needs": []}, {"needs": ["plex"]}, {"needs": ["sonarr|plex"]},
                    {"perAccount": False}, {"note": "x"}, {"id": "calendar"}):
            with self.subTest(bad):
                self.assertTrue(self.found([*self.released_only(), good | bad]))

    def test_the_minimum_is_a_released_companion_the_adr_names_last(self) -> None:
        table = "| Oldest | From |\n| --- | --- |\n| 0.2.2 | then |\n| 0.2.3 | now |\n"
        self.assertEqual(minimum_problems("0.2.3", RELEASED, table), [])
        for minimum in ("0.2.2", "0.4.0"):
            with self.subTest(minimum):
                self.assertTrue(minimum_problems(minimum, [*RELEASED, "0.4.0.0"], table))
        self.assertTrue(minimum_problems("0.4.0", RELEASED, f"{table}| 0.4.0 | later |\n"))
        self.assertTrue(minimum_problems("0.2.3", RELEASED, ""))

    def test_a_companion_release_matches_the_list(self) -> None:
        features = [{"id": "calendar", "since": "0.2.2"}, {"id": "calendar-v2", "since": "0.10.0"}]
        self.assertEqual(release_problems("0.10.0", features, ["0.2.3.0"], "0.10.0"), [])
        self.assertEqual(release_problems("0.10.0.0", features, ["0.2.3.0"], "0.10.0"), [])
        for version, released, build in (("0.9.0", ["0.2.3.0"], "0.9.0"), ("0.10.0", ["0.10.0.0"], "0.10.0"), ("0.10.0", ["0.2.3.0"], "0.11.0")):
            with self.subTest(version=version, released=released, build=build):
                self.assertTrue(release_problems(version, features, released, build))


class RecordingTests(unittest.TestCase):
    def test_a_released_recording_can_be_added_but_never_changed(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(companion_features, "ROOT", Path(directory)):
            released = Path(directory) / companion_features.RELEASED
            released.mkdir(parents=True)
            old = released / "0.2.3.0.json"
            old.write_text(json.dumps(RECORDINGS[0]))
            for command in (["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base"]):
                subprocess.run(["git", *command], cwd=directory, check=True)
            (released / "0.4.0.0.json").write_text("{}")
            self.assertEqual(changed_recordings("HEAD"), [])
            old.write_text(old.read_text().replace("calendar", "calendar-v9"))
            self.assertEqual(len(changed_recordings("HEAD")), 1)
            old.unlink()
            self.assertEqual(len(changed_recordings("HEAD")), 1)


if __name__ == "__main__":
    unittest.main()
