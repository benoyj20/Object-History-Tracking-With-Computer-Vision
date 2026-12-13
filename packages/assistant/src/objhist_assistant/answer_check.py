"""Checks the times and counts an answer states against what its own lookups returned.

`check_answer` reads the answer text for three kinds of claim and looks for each one in the
JSON that the turn's tool calls returned (`ToolCall.result`, plus the times the model asked
about in `ToolCall.arguments`):

- an interval, "between 9:12 and 9:18 am" (also "from 9:00 to 9:24 am" and "9:12-9:18 am"),
  must have both endpoints of one returned interval: a change's `happened_after` and
  `happened_by`, a session's first and last photo, a photo and the next photo, the first and
  last photo a class's box was nearest another's, or the `start` and `end` the model asked
  about;
- a single time, "6:55 pm", must be a returned time: a photo time, an interval endpoint, or a
  time the model asked about (`requested_at`, an `at` argument);
- a count, "2 cups", must be a returned number for that class: a count, a change's count
  before or after, the size of a change, or the number of boxes of that class in a photo.

Times are compared as wall-clock times in the photo's own UTC offset, as the page shows them
(apps/web/lib/format.ts). A time written without seconds matches a returned time in that
minute, or one that rounds to it. A date next to the time ("10:15 am on October 18",
"9:12 am, Dec 1") must match too; a year is checked only when given.

The check is deliberately conservative: it annotates, never blocks or rewrites, and a false
alarm costs the reader's trust. Phrasing it cannot read reliably is ignored rather than
flagged: "a cup", "no cups", "both cups", ordinals, durations ("6 minutes"), relative times
("this morning"), dates without a time, bare hours without am/pm ("at 9"), and counts of a
word that is not a known class. A time without am/pm ("9:12") matches either reading, and an
interval's start without am/pm ("between 11:50 and 12:10 pm") may take either.
"""

import re
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    # Only for annotations: the agent imports this module to check answers before showing them.
    from objhist_assistant.agent import ToolCall

ClaimKind = Literal["time", "interval", "count"]
ClaimStatus = Literal["supported", "unsupported"]
CheckStatus = Literal["verified", "unverified", "no_claims"]


@dataclass(frozen=True)
class Claim:
    kind: ClaimKind
    text: str
    """The words of the answer the claim was read from, exactly as written."""
    start: int
    """Character offset of `text` in the answer."""
    status: ClaimStatus
    evidence_index: int | None
    """Which tool call (0-based, in the turn's order) returned the matching value."""
    field: str | None
    """Where in that call the value was, e.g. `result.as_of_photo.photo_at` or `arguments.at`;
    for an interval, the object holding both ends (`result.events[1]`)."""


@dataclass(frozen=True)
class AnswerCheck:
    status: CheckStatus
    """`verified` when every claim was found, `unverified` when any was not, and `no_claims`
    when the answer states no time or count the check can read."""
    claims: tuple[Claim, ...]
    """In the order they appear in the answer."""


def check_answer(
    text: str, tool_calls: "Sequence[ToolCall]", known_classes: Iterable[str] = ()
) -> AnswerCheck:
    """Check `text` against the results of `tool_calls`. `known_classes` adds class names
    (for example every class the history counted) to those named in the results, so a count
    of a class the turn never looked up is still read, and then reported as unsupported."""
    facts = _Facts.collect(tool_calls)
    vocabulary = _class_forms({*facts.class_names, *known_classes})
    # Spaces Intl and typographers use ("9:12 am") count as ordinary spaces. Each is one
    # character, so offsets into `normalized` are offsets into `text`.
    normalized = text.translate(_SPACES)

    claims: list[Claim] = []
    taken: list[tuple[int, int]] = []
    for found in _intervals(normalized):
        named = _classes_in_sentence(normalized, found.span, vocabulary)
        claims.append(_claim("interval", text, found.span, facts.find_interval(found, named)))
        taken.append(found.span)
    for found in _times(normalized, taken):
        claims.append(_claim("time", text, found.span, facts.find_time(found.time)))
        taken.append(found.span)
    for span, class_name, count in _counts(normalized, vocabulary, taken):
        claims.append(_claim("count", text, span, facts.find_count(class_name, count)))
    claims.sort(key=lambda claim: claim.start)

    if not claims:
        status: CheckStatus = "no_claims"
    elif all(claim.status == "supported" for claim in claims):
        status = "verified"
    else:
        status = "unverified"
    return AnswerCheck(status, tuple(claims))


def _claim(
    kind: ClaimKind, text: str, span: tuple[int, int], source: tuple[int, str] | None
) -> Claim:
    start, end = span
    if source is None:
        return Claim(kind, text[start:end], start, "unsupported", None, None)
    return Claim(kind, text[start:end], start, "supported", source[0], source[1])


# What the lookups returned ------------------------------------------------------------------


@dataclass(frozen=True)
class _Interval:
    start: datetime
    end: datetime
    evidence_index: int
    field: str
    class_name: str | None = None
    """The class of the change or span it bounds, when the result names one."""


@dataclass(frozen=True)
class _Count:
    class_name: str
    value: int
    evidence_index: int
    field: str


_INTERVAL_KEYS = (
    ("happened_after", "happened_by"),
    ("first_photo_at", "last_photo_at"),
)
"""A change's or move's interval, a session's span, and a photo pair where moves are unknown,
in the tools' results."""
_COUNT_MAPS = (
    "counts",
    "confirmed_counts",
    "detected_in_this_photo",
    "moved_counts",
    "added_counts",
    "removed_counts",
)
"""Per-class counts in the tools' results; a class left out of one has a count of 0."""


@dataclass(frozen=True)
class _Facts:
    moments: tuple[tuple[datetime, int, str], ...]
    intervals: tuple[_Interval, ...]
    counts: tuple[_Count, ...]
    class_names: frozenset[str]

    @classmethod
    def collect(cls, tool_calls: "Sequence[ToolCall]") -> "_Facts":
        moments: list[tuple[datetime, int, str]] = []
        intervals: list[_Interval] = []
        counts: list[_Count] = []
        class_names: set[str] = set()
        count_maps: list[tuple[str, frozenset[str], int]] = []
        for index, call in enumerate(tool_calls):
            # A rejected call returned only an error message, nothing from the history.
            if call.is_error:
                continue
            for path, node in _walk(call.result, "result"):
                moment = _moment(node)
                if moment is not None:
                    moments.append((moment, index, path))
                elif isinstance(node, dict):
                    intervals.extend(_node_intervals(node, index, path))
                    found = list(_node_counts(node, index, path))
                    counts.extend(found)
                    class_names.update(count.class_name for count in found)
                    class_names.update(_node_class_names(node))
                    count_maps.extend(_node_count_maps(node, index, path))
            # The times and ranges the model asked about.
            for path, node in _walk(call.arguments, "arguments"):
                moment = _moment(node)
                if moment is not None:
                    moments.append((moment, index, path))
                elif isinstance(node, dict):
                    pair = _pair(node, "start", "end")
                    if pair is not None:
                        intervals.append(_Interval(*pair, index, path))
        # A count map leaves out the classes with none: those are counts of 0.
        for path, listed, index in count_maps:
            counts.extend(_Count(name, 0, index, path) for name in sorted(class_names - listed))
        # A photo time names the evidence better than the time the model asked about, which
        # the results echo as `requested_at`; sorted() keeps the order within each group.
        moments.sort(key=lambda m: m[2].startswith("arguments") or m[2].endswith(".requested_at"))
        return cls(tuple(moments), tuple(intervals), tuple(counts), frozenset(class_names))

    def find_time(self, time: "_ClockTime") -> tuple[int, str] | None:
        for moment, index, path in self.moments:
            if time.matches(moment):
                return index, path
        return None

    def find_interval(
        self, found: "_FoundInterval", named: frozenset[str] = frozenset()
    ) -> tuple[int, str] | None:
        """The first returned interval with both ends; when several things changed between the
        same photos, the first one of a class `named` in the claim's sentence."""
        matching = [
            interval
            for interval in self.intervals
            if found.start.matches(interval.start, check_date=False)
            and found.end.matches(interval.end, check_date=False)
            and found.end.date_matches(interval.end)
        ]
        chosen = next((i for i in matching if i.class_name in named), None) or next(
            iter(matching), None
        )
        return None if chosen is None else (chosen.evidence_index, chosen.field)

    def find_count(self, class_name: str, value: int) -> tuple[int, str] | None:
        for count in self.counts:
            if count.class_name == class_name and count.value == value:
                return count.evidence_index, count.field
        return None


def _walk(value: object, path: str) -> Iterator[tuple[str, object]]:
    yield path, value
    if isinstance(value, dict):
        for key, item in value.items():
            yield from _walk(item, f"{path}.{key}")
    elif isinstance(value, list | tuple):
        for i, item in enumerate(value):
            yield from _walk(item, f"{path}[{i}]")


def _moment(value: object) -> datetime | None:
    """An ISO 8601 time with a UTC offset, as the tools write them; anything else is None."""
    if not isinstance(value, str) or "T" not in value:
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def _pair(node: dict[object, object], first: str, second: str) -> tuple[datetime, datetime] | None:
    start, end = _moment(node.get(first)), _moment(node.get(second))
    return None if start is None or end is None else (start, end)


def _photo_time(value: object) -> datetime | None:
    return _moment(value.get("photo_at")) if isinstance(value, dict) else None


def _node_intervals(node: dict[object, object], index: int, path: str) -> Iterator[_Interval]:
    for first, second in _INTERVAL_KEYS:
        pair = _pair(node, first, second)
        if pair is not None:
            yield _Interval(*pair, index, path, _class_of(node))
    # The first and last photo in which a class's box was nearest (class_neighbours).
    first, last = _photo_time(node.get("first_photo")), _photo_time(node.get("last_photo"))
    if first is not None and last is not None:
        yield _Interval(first, last, index, path, _class_of(node))
    # A lookup's photo and the next photo bound the time it was asked about.
    next_photo = _moment(node.get("next_photo_at"))
    for key in ("as_of_photo", "photo"):
        photo = _photo_time(node.get(key))
        if photo is not None and next_photo is not None:
            yield _Interval(photo, next_photo, index, path)


def _count_value(value: object) -> int | None:
    # bool is an int subclass; a flag is not a count.
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _node_counts(node: dict[object, object], index: int, path: str) -> Iterator[_Count]:
    for key in _COUNT_MAPS:
        mapping = node.get(key)
        if isinstance(mapping, dict):
            for name, value in mapping.items():
                count = _count_value(value)
                if isinstance(name, str) and count is not None:
                    yield _Count(name.lower(), count, index, f"{path}.{key}.{name}")
    name = node.get("class_name")
    before, after = _count_value(node.get("count_before")), _count_value(node.get("count_after"))
    if isinstance(name, str) and before is not None and after is not None:
        name = name.lower()
        yield _Count(name, before, index, f"{path}.count_before")
        yield _Count(name, after, index, f"{path}.count_after")
        # "2 cups were added" states the size of the change.
        yield _Count(name, abs(after - before), index, path)
    objects = node.get("objects")
    if isinstance(objects, list):
        boxes: dict[str, int] = {}
        for item in objects:
            if isinstance(item, dict) and isinstance(item.get("class_name"), str):
                key = str(item["class_name"]).lower()
                boxes[key] = boxes.get(key, 0) + 1
        for name, count in boxes.items():
            yield _Count(name, count, index, f"{path}.objects")


def _node_class_names(node: dict[object, object]) -> Iterator[str]:
    known = node.get("known_classes")
    if isinstance(known, list):
        yield from (name.lower() for name in known if isinstance(name, str))


def _node_count_maps(
    node: dict[object, object], index: int, path: str
) -> Iterator[tuple[str, frozenset[str], int]]:
    for key in _COUNT_MAPS:
        mapping = node.get(key)
        if isinstance(mapping, dict):
            yield f"{path}.{key}", frozenset(str(name).lower() for name in mapping), index


# Reading the answer -----------------------------------------------------------------------

_SPACES = str.maketrans(dict.fromkeys("     ", " "))

_MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
)
_MONTH_NUMBERS = {
    name: number
    for number, name in enumerate(
        ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"),
        start=1,
    )
}
_WEEKDAY = r"(?:mon|tues|wednes|thurs|fri|satur|sun)day"
_MONTH_DAY = (
    rf"(?:{_WEEKDAY},?\s+)?(?P<month>{_MONTH})\.?\s+(?P<day>\d{{1,2}})(?:st|nd|rd|th)?\b"
    r"(?:,?\s+(?P<year>\d{4})\b)?"
)
_DATE_AFTER = re.compile(rf"(?:\s*,\s*|\s+on\s+|\s+){_MONTH_DAY}", re.IGNORECASE)
_DATE_BEFORE = re.compile(rf"(?<![\w]){_MONTH_DAY},?\s+(?:at\s+)?$", re.IGNORECASE)
_DATE_BEFORE_WINDOW = 48
"""Characters before a time searched for its date ("Tuesday, December 1, 2026 at ")."""


def _clock(prefix: str) -> str:
    """One clock time: "9:12", "9:12:30 am", "9 pm", "9 a.m.", "noon"."""
    p = prefix
    return (
        rf"(?<![\w:.])(?:(?P<{p}word>noon|midnight)\b|(?P<{p}h>\d{{1,2}})"
        rf"(?::(?P<{p}m>[0-5]\d)(?::(?P<{p}s>[0-5]\d))?)?(?![\d:])"
        rf"(?:\s?(?P<{p}x>[ap])(?:m\b|\.\s?m\b\.?))?)"
    )


_TIME = re.compile(_clock(""), re.IGNORECASE)
_INTERVAL_PATTERNS = tuple(
    re.compile(pattern.format(a=_clock("a_"), b=_clock("b_")), re.IGNORECASE)
    for pattern in (
        r"\bbetween\s+{a}\s+and\s+{b}",
        r"(?:\bfrom\s+)?{a}\s+(?:to|until|till)\s+{b}",
        r"{a}\s*[-‐‑‒–—−]\s*{b}",
    )
)

_NUMBER_WORDS = {
    word: value
    for value, word in enumerate(
        (
            "zero",
            "one",
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
            "eleven",
            "twelve",
            "thirteen",
            "fourteen",
            "fifteen",
            "sixteen",
            "seventeen",
            "eighteen",
            "nineteen",
            "twenty",
        )
    )
}


@dataclass(frozen=True)
class _ClockTime:
    hours: frozenset[int]
    """Every 24-hour reading of the hour; two when am/pm is missing."""
    minute: int
    second: int | None
    """None when the answer gave no seconds."""
    date: tuple[int, int, int | None] | None = None
    """Month, day, and year if given."""

    def matches(self, moment: datetime, *, check_date: bool = True) -> bool:
        if self.second is not None:
            candidates = [moment.replace(microsecond=0)]
        else:
            floor = moment.replace(second=0, microsecond=0)
            nearest = (moment + timedelta(seconds=30)).replace(second=0, microsecond=0)
            candidates = [floor, nearest]
        return any(
            c.hour in self.hours
            and c.minute == self.minute
            and (self.second is None or c.second == self.second)
            and (not check_date or self.date_matches(c))
            for c in candidates
        )

    def date_matches(self, moment: datetime) -> bool:
        if self.date is None:
            return True
        month, day, year = self.date
        return moment.month == month and moment.day == day and year in (None, moment.year)


@dataclass(frozen=True)
class _FoundTime:
    span: tuple[int, int]
    time: _ClockTime


@dataclass(frozen=True)
class _FoundInterval:
    span: tuple[int, int]
    start: _ClockTime
    end: _ClockTime


def _hours(hour: int, suffix: str | None) -> frozenset[int] | None:
    if suffix is not None:
        if not 1 <= hour <= 12:
            return None
        return frozenset({hour % 12 + (12 if suffix.lower() == "p" else 0)})
    if hour > 23:
        return None
    if hour == 0 or hour > 12:
        return frozenset({hour})
    return frozenset({hour % 12, hour % 12 + 12})


def _parse_clock(match: re.Match[str], prefix: str, *, hour_only_ok: bool) -> _ClockTime | None:
    """The time in one `_clock` group, or None when it is not clearly a time: a bare number
    ("2") is a time only as an interval's start before a time with am/pm ("9 and 10 am")."""
    word = match.group(f"{prefix}word")
    if word is not None:
        return _ClockTime(frozenset({12 if word.lower() == "noon" else 0}), 0, None)
    minute, second = match.group(f"{prefix}m"), match.group(f"{prefix}s")
    suffix = match.group(f"{prefix}x")
    if minute is None and suffix is None and not hour_only_ok:
        return None
    hours = _hours(int(match.group(f"{prefix}h")), suffix)
    if hours is None:
        return None
    return _ClockTime(hours, int(minute or 0), None if second is None else int(second), date=None)


def _with_date(time: _ClockTime, date: tuple[int, int, int | None] | None) -> _ClockTime:
    return time if date is None else _ClockTime(time.hours, time.minute, time.second, date)


def _date(match: re.Match[str]) -> tuple[int, int, int | None]:
    year = match.group("year")
    return (
        _MONTH_NUMBERS[match.group("month")[:3].lower()],
        int(match.group("day")),
        None if year is None else int(year),
    )


def _attached_date(
    text: str, start: int, end: int
) -> tuple[int, int, tuple[int, int, int | None] | None]:
    """A date written right after the time, else right before it; widens the span to it."""
    after = _DATE_AFTER.match(text, end)
    if after is not None:
        return start, after.end(), _date(after)
    window_start = max(0, start - _DATE_BEFORE_WINDOW)
    before = _DATE_BEFORE.search(text[window_start:start])
    if before is not None:
        return window_start + before.start(), end, _date(before)
    return start, end, None


def _overlaps(span: tuple[int, int], taken: Iterable[tuple[int, int]]) -> bool:
    return any(span[0] < end and start < span[1] for start, end in taken)


def _intervals(text: str) -> list[_FoundInterval]:
    found: list[_FoundInterval] = []
    matches = sorted(
        (m for pattern in _INTERVAL_PATTERNS for m in pattern.finditer(text)),
        key=lambda m: (m.start(), -m.end()),
    )
    for match in matches:
        if _overlaps(match.span(), (f.span for f in found)):
            continue
        end_time = _parse_clock(match, "b_", hour_only_ok=False)
        if end_time is None:
            continue
        # A start without am/pm keeps both readings, so "between 11:50 and 12:10 pm" may
        # start before noon.
        start_time = _parse_clock(match, "a_", hour_only_ok=match.group("b_x") is not None)
        if start_time is None:
            continue
        start, end, date = _attached_date(text, match.start(), match.end())
        found.append(
            _FoundInterval((start, end), _with_date(start_time, date), _with_date(end_time, date))
        )
    return found


def _times(text: str, taken: list[tuple[int, int]]) -> list[_FoundTime]:
    found: list[_FoundTime] = []
    for match in _TIME.finditer(text):
        if _overlaps(match.span(), taken):
            continue
        time = _parse_clock(match, "", hour_only_ok=False)
        if time is None:
            continue
        start, end, date = _attached_date(text, match.start(), match.end())
        found.append(_FoundTime((start, end), _with_date(time, date)))
    return found


def _plural(name: str) -> str:
    """The plural the page uses (apps/web/lib/format.ts `classPlural`)."""
    if name == "knife":
        return "knives"
    if re.search(r"(s|sh|ch|x)$", name):
        return f"{name}es"
    return f"{name}s"


def _class_of(node: dict[object, object]) -> str | None:
    name = node.get("class_name")
    return name.lower() if isinstance(name, str) else None


_SENTENCE_END = re.compile(r"[.!?](?=\s|$)|\n")


def _classes_in_sentence(
    text: str, span: tuple[int, int], vocabulary: dict[str, str]
) -> frozenset[str]:
    """The classes named in the sentence holding `span`, to tell apart changes of different
    classes between the same two photos."""
    start, end = span
    before = [m.end() for m in _SENTENCE_END.finditer(text, 0, start)]
    after = _SENTENCE_END.search(text, end)
    sentence = text[before[-1] if before else 0 : after.start() if after else len(text)].lower()
    return frozenset(
        name
        for form, name in vocabulary.items()
        if re.search(rf"\b{re.escape(form).replace(r'\ ', r'\s+')}\b", sentence)
    )


def _class_forms(class_names: Iterable[str]) -> dict[str, str]:
    """Each way the answer may write a class ("cup", "cups", "wine glass") -> its name."""
    forms: dict[str, str] = {}
    for name in class_names:
        name = name.strip().lower()
        if not name:
            continue
        written = name.replace("_", " ")
        for form in (written, _plural(written)):
            forms.setdefault(form, name)
    return forms


def _counts(
    text: str, vocabulary: dict[str, str], taken: list[tuple[int, int]]
) -> Iterator[tuple[tuple[int, int], str, int]]:
    if not vocabulary:
        return
    classes = "|".join(
        re.escape(form).replace(r"\ ", r"\s+") for form in sorted(vocabulary, key=len, reverse=True)
    )
    numbers = "|".join(_NUMBER_WORDS)
    pattern = re.compile(
        rf"(?<![\w.,:\-])(?P<n>\d{{1,3}}|{numbers})\s+(?P<cls>{classes})\b", re.IGNORECASE
    )
    for match in pattern.finditer(text):
        if _overlaps(match.span(), taken):
            continue
        number = match.group("n").lower()
        value = _NUMBER_WORDS[number] if number in _NUMBER_WORDS else int(number)
        written = re.sub(r"\s+", " ", match.group("cls").lower())
        yield match.span(), vocabulary[written], value
