"""Compare what a Companion answers now with what a released one answered.

An installed Desktop reads what its Companion answered when it was released, so
an answer may gain fields and nothing else: a field that is gone, renamed or has
another value is a problem. `exact` requests may not gain any either, because
Desktop 0.2 refuses fields it does not know there. Dates that move with the day
of the recording and the Companion's own version are compared by form.
"""

from __future__ import annotations

import datetime
from typing import Iterator

FIRST_RECORDING = "2026"
UNIX_2025 = 1_735_689_600


def request_id(request: dict) -> tuple:
    return request["method"], request["path"], repr(request.get("body"))


def _moves(value: object) -> str | None:
    """The form of a value that depends on the day it was recorded, or None."""
    if isinstance(value, int) and not isinstance(value, bool) and value > UNIX_2025:
        return "unix time"
    if not isinstance(value, str) or value[:4] < FIRST_RECORDING or len(value) < 10:
        return None
    try:
        datetime.datetime.fromisoformat(value)
    except ValueError:
        return None
    return "date" if len(value) == 10 else "time"


def lost(recorded: object, now: object, exact: bool = False, where: str = "") -> Iterator[str]:
    """Everything in `recorded` that `now` no longer says."""
    if isinstance(recorded, dict) and isinstance(now, dict):
        if exact:
            yield from (f"{where}.{name} is new, and Desktop 0.2 refuses it".lstrip(".") for name in now if name not in recorded)
        for name, value in recorded.items():
            field = f"{where}.{name}".lstrip(".")
            if name not in now:
                yield f"{field} is gone"
            elif name == "capabilities":
                yield from (f"{field} no longer has {entry}" for entry in value if entry not in now[name])
            elif name != "pluginVersion":
                yield from lost(value, now[name], exact, field)
    elif isinstance(recorded, list) and isinstance(now, list):
        if len(recorded) != len(now):
            yield f"{where} has {len(now)} entries, not {len(recorded)}"
        for index, (before, after) in enumerate(zip(recorded, now)):
            yield from lost(before, after, exact, f"{where}[{index}]")
    elif _moves(recorded) and _moves(recorded) == _moves(now):
        return
    elif isinstance(recorded, bool) != isinstance(now, bool) or recorded != now:
        yield f"{where} is {now!r}, not {recorded!r}"


def broken(recorded: list[dict], now: list[dict], requests: list[dict]) -> list[str]:
    """One line for each recorded answer the other list does not keep."""
    exact = {request_id(request) for request in requests if request.get("exact")}
    current = {request_id(answer): answer for answer in now}
    found = []
    for before in recorded:
        name = f"{before['method']} {before['path']}"
        after = current.get(request_id(before))
        if after is None:
            found.append(f"{name}: not asked")
        elif after["status"] != before["status"]:
            found.append(f"{name}: HTTP {after['status']}, not {before['status']}: {str(after['answer'])[:200]}")
        else:
            found.extend(f"{name}: {problem}" for problem in lost(before["answer"], after["answer"], request_id(before) in exact))
    return found
