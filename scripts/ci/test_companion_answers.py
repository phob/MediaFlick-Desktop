import copy
import unittest

from companion_answers import broken, request_id
from companion_features import REQUESTS, answer_problems, read_answers, read_json, read_list

ASKED = {"method": "GET", "path": "/MediaFlick/thing"}
ANSWER = {
    "title": "The Matrix", "year": 1999, "poster": None, "owned": True, "score": 8.7,
    "day": "2026-12-30", "at": "2026-12-30T01:02:03+00:00", "checkedAt": 1798592535,
    "seasons": [{"number": 1}, {"number": 2}],
}


def exchange(answer: object, status: int = 200) -> dict:
    return {**ASKED, "status": status, "answer": answer}


class AnswerTests(unittest.TestCase):
    def found(self, change: object = None, exact: bool = False, **fields: object) -> list[str]:
        now = copy.deepcopy(ANSWER) | fields
        if callable(change):
            change(now)
        return broken([exchange(ANSWER)], [exchange(now)], [{**ASKED, "feature": "thing", "exact": exact}])

    def test_the_same_answer_on_another_day_holds(self) -> None:
        self.assertEqual(self.found(day="2031-01-02", at="2031-01-02T00:00:00+00:00", checkedAt=1925078400), [])

    def test_a_new_field_holds_unless_the_answer_is_exact(self) -> None:
        self.assertEqual(self.found(runtime=136), [])
        self.assertEqual(self.found(lambda now: now["seasons"][0].update(name="One")), [])
        self.assertEqual(len(self.found(runtime=136, exact=True)), 1)
        self.assertEqual(len(self.found(lambda now: now["seasons"][0].update(name="One"), exact=True)), 1)

    def test_every_other_change_is_found(self) -> None:
        for change in (
            {"title": "Matrix"}, {"title": None}, {"year": "1999"}, {"poster": "/poster.jpg"}, {"owned": 1}, {"score": 8.8},
            {"day": None}, {"day": "2026-12-30T00:00:00+00:00"}, {"at": 1798592535}, {"checkedAt": "2026-12-30"},
            {"seasons": [{"number": 1}]}, {"seasons": [{"number": 2}, {"number": 1}]}, {"seasons": {}},
        ):
            with self.subTest(change):
                self.assertTrue(self.found(**change))
        self.assertTrue(self.found(lambda now: now.pop("year")))
        self.assertTrue(self.found(lambda now: now["seasons"][1].pop("number")))

    def test_a_refused_or_unanswered_request_is_found(self) -> None:
        self.assertEqual(len(broken([exchange(ANSWER)], [exchange(ANSWER, 404)], [])), 1)
        self.assertEqual(len(broken([exchange(ANSWER)], [], [])), 1)

    def test_a_companion_may_offer_more_but_not_less(self) -> None:
        info = {"pluginVersion": "0.2.3", "capabilities": ["seerr", "calendar"]}
        more = {"pluginVersion": "0.3.0", "capabilities": ["calendar", "new-v1", "seerr"]}
        self.assertEqual(broken([exchange(info)], [exchange(more)], []), [])
        self.assertEqual(len(broken([exchange(more)], [exchange(info)], [])), 1)


class RequestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.features, self.requests, self.answers = read_list()[1], read_json(REQUESTS), read_answers()

    def found(self, requests: list[dict] | None = None, released: list[str] | None = None) -> list[str]:
        return answer_problems(self.features, self.requests if requests is None else requests, self.answers, released or list(self.answers))

    def test_every_feature_has_a_request_and_every_companion_its_answers(self) -> None:
        self.assertEqual(self.found(), [])
        self.assertEqual(len(self.found(released=["0.4.0.0"])), 1)

    def test_a_feature_without_a_request_is_found(self) -> None:
        self.features.append({"id": "calendar-v2"})
        self.assertEqual(len(self.found()), 1)

    def test_a_request_installed_apps_send_cannot_be_dropped(self) -> None:
        asked = {request_id(answer) for answer in self.answers["0.2.3.0"]}
        gone = next(request for request in self.requests if request_id(request) in asked and request["feature"] == "seerr")
        self.assertTrue(self.found([request for request in self.requests if request is not gone]))


if __name__ == "__main__":
    unittest.main()
