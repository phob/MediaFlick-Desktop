import random
import unittest

from keep_desktop_latest import Keep, NoCandidate, Release, Restore, decide, is_desktop_tag


def release(tag: str, *, id: int = 0, draft: bool = False, prerelease: bool = False) -> Release:
    return Release(id=id, tag=tag, draft=draft, prerelease=prerelease)


DESKTOP = [release("v0.1.5", id=5), release("v0.1.6", id=6)]


class DesktopTagTests(unittest.TestCase):
    def test_desktop_tags(self):
        for tag in ("v0.1.6", "v0.2.0", "v1.0.0", "v10.20.30", "v0.10.0"):
            self.assertTrue(is_desktop_tag(tag), tag)

    def test_everything_else_is_not_a_desktop_tag(self):
        for tag in (
            "companion-v0.2.2.0",
            "companion-v0.2.2",
            "v0.2.0-rc.1",
            "v0.2.3-rc.1",
            "v1.0.0-rc.2",
            "v0.2.0-test.2",
            "v0.2.0+build",
            "v0.2",
            "v0.2.0.0",
            "0.2.0",
            "V0.2.0",
            "v0.2.0 ",
            "v0.2.0\n",
            " v0.2.0",
            "v０.2.0",
            "v0.٢.0",
            "",
        ):
            self.assertFalse(is_desktop_tag(tag), repr(tag))


class DecisionTests(unittest.TestCase):
    def test_desktop_latest_is_kept(self):
        self.assertEqual(decide("v0.1.6", DESKTOP), Keep("v0.1.6"))

    def test_an_older_desktop_latest_is_kept(self):
        releases = [*DESKTOP, release("v0.2.0", id=20)]
        self.assertEqual(decide("v0.1.6", releases), Keep("v0.1.6"))

    def test_companion_latest_is_restored_to_the_newest_desktop_release(self):
        releases = [release("companion-v0.2.2.0", id=99), *DESKTOP]
        self.assertEqual(decide("companion-v0.2.2.0", releases), Restore("companion-v0.2.2.0", DESKTOP[1]))

    def test_suffixed_desktop_latest_is_restored(self):
        releases = [release("v0.2.0-rc.1", id=30), *DESKTOP]
        self.assertEqual(decide("v0.2.0-rc.1", releases), Restore("v0.2.0-rc.1", DESKTOP[1]))

    def test_release_candidates_never_take_or_keep_latest(self):
        stable = release("v0.2.2", id=22)
        candidates = [release("v0.2.3-rc.1", id=31), release("v1.0.0-rc.2", id=102)]
        releases = [*candidates, stable]
        for latest in (None, "companion-v0.2.3.0", "v0.2.3-rc.1", "v1.0.0-rc.2"):
            with self.subTest(latest=latest):
                self.assertEqual(decide(latest, releases), Restore(latest, stable))
        self.assertEqual(decide("v1.0.0-rc.2", candidates), NoCandidate("v1.0.0-rc.2"))

    def test_no_latest_is_restored(self):
        self.assertEqual(decide(None, DESKTOP), Restore(None, DESKTOP[1]))

    def test_candidates_skip_drafts_prereleases_and_other_tags(self):
        releases = [
            release("v9.0.0", id=1, draft=True),
            release("v8.0.0", id=2, prerelease=True),
            release("v7.0.0-rc.1", id=3),
            release("companion-v6.0.0", id=4),
            release("v6.0.0.1", id=5),
            release("v0.3.0", id=6),
        ]
        self.assertEqual(decide("companion-v6.0.0", releases), Restore("companion-v6.0.0", releases[5]))

    def test_newest_compares_numbers_not_text_or_order(self):
        older = release("v0.9.9", id=1)
        newer = release("v0.10.0", id=2)
        hotfix = release("v0.1.7", id=3)
        for order in ([older, newer, hotfix], [hotfix, newer, older], [newer, hotfix, older]):
            self.assertEqual(decide("companion-v1.0.0", order), Restore("companion-v1.0.0", newer))

    def test_no_candidate(self):
        releases = [release("companion-v0.2.2.0", id=1), release("v0.2.0", id=2, prerelease=True)]
        self.assertEqual(decide("companion-v0.2.2.0", releases), NoCandidate("companion-v0.2.2.0"))
        self.assertEqual(decide(None, []), NoCandidate(None))

    def test_restore_target_is_always_the_highest_stable_desktop_release(self):
        generator = random.Random(20261115)
        for _ in range(500):
            releases = []
            for index in range(generator.randint(0, 12)):
                numbers = [generator.randint(0, 12) for _ in range(3)]
                tag = generator.choice(["v{}.{}.{}", "companion-v{}.{}.{}.0", "v{}.{}.{}-rc.1"]).format(*numbers)
                releases.append(release(tag, id=index, draft=generator.random() < 0.2, prerelease=generator.random() < 0.2))
            stable = [
                (tuple(int(part) for part in r.tag[1:].split(".")), r)
                for r in releases
                if r.tag.startswith("v") and "-" not in r.tag and not r.draft and not r.prerelease
            ]
            best = max(stable, key=lambda pair: pair[0])[1] if stable else None
            latest = generator.choice([None, *(r.tag for r in releases)])
            decision = decide(latest, releases)
            if latest is not None and latest.startswith("v") and "-" not in latest:
                self.assertEqual(decision, Keep(latest))
            elif best is None:
                self.assertEqual(decision, NoCandidate(latest))
            else:
                self.assertIsInstance(decision, Restore)
                assert isinstance(decision, Restore)
                self.assertEqual(decision.target.tag, best.tag)


if __name__ == "__main__":
    unittest.main()
