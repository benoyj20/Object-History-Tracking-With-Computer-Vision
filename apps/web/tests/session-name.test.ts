import assert from "node:assert/strict";
import test from "node:test";
import {
  checkSessionName,
  groupByDay,
  findSessions,
  sessionMatches,
  MAX_SESSION_NAME_CHARACTERS,
  sessionHeading,
  sessionLabel,
} from "../lib/session-name";

test("names are trimmed, and an empty name clears it", () => {
  assert.deepEqual(checkSessionName("  Breakfast clean-up "), {
    ok: true,
    name: "Breakfast clean-up",
  });
  assert.deepEqual(checkSessionName(""), { ok: true, name: null });
  assert.deepEqual(checkSessionName(" \n\t "), { ok: true, name: null });
});

test("the limit counts characters, not UTF-16 units", () => {
  const emoji = "☕".repeat(MAX_SESSION_NAME_CHARACTERS);
  assert.equal(checkSessionName(emoji).ok, true);
  const astral = "🍳".repeat(MAX_SESSION_NAME_CHARACTERS);
  assert.equal(checkSessionName(astral).ok, true);
  const tooLong = checkSessionName("x".repeat(MAX_SESSION_NAME_CHARACTERS + 1));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.ok ? "" : tooLong.message, /at most 60 characters/);
});

test("control characters and lone surrogates are refused", () => {
  for (const name of ["a\nb", "a\tb", "a\u0000b", "a\u0085b", "a\ud800b"]) {
    assert.equal(checkSessionName(name).ok, false, JSON.stringify(name));
  }
});

test("a named session shows its name with the time beside it", () => {
  const title = "Dec 1, 9:00 am";
  assert.deepEqual(sessionHeading({ name: "Breakfast", title }), {
    primary: "Breakfast",
    secondary: title,
  });
  assert.deepEqual(sessionHeading({ name: null, title }), {
    primary: title,
    secondary: null,
  });
  assert.equal(
    sessionLabel({ name: "Breakfast", title }),
    "Breakfast (Dec 1, 9:00 am)",
  );
  assert.equal(sessionLabel({ name: null, title }), title);
});

test("sessions are grouped by day in the order given, a day only once per run", () => {
  const groups = groupByDay([
    { id: "c", day: "Oct 24" },
    { id: "b", day: "Oct 24" },
    { id: "a", day: "Oct 18" },
  ]);
  assert.deepEqual(
    groups.map((group) => [group.day, group.sessions.map((s) => s.id)]),
    [
      ["Oct 24", ["c", "b"]],
      ["Oct 18", ["a"]],
    ],
  );
  assert.deepEqual(groupByDay([]), []);
});

test("a session is found by the starts of words in its name, day or time", () => {
  const session = {
    name: "Breakfast clean-up",
    day: "Oct 18",
    // formatClock joins the time and am/pm with a no-break space.
    time: "10:55\u00a0am",
  };
  for (const query of [
    "",
    "  ",
    "breakfast",
    "CLEAN",
    "up",
    "oct 18",
    "oct 1",
    "10:55 am",
    "18 break",
  ])
    assert.equal(sessionMatches(session, query), true, query);
  // "12" and "8" start no word here, though digits like them appear inside.
  for (const query of ["dinner", "oct 12", "8", "fast", "breakfast dinner"])
    assert.equal(sessionMatches(session, query), false, query);
  assert.equal(sessionMatches({ ...session, name: null }, "breakfast"), false);
});

test("a typed day lists that day's sessions, not others whose time shares a number", () => {
  const at = (day: string, time: string, name: string | null = null) => ({
    name,
    day,
    time: time.replace(" ", "\u00a0"),
  });
  const sessions = [
    at("Oct 12", "4:18 pm"),
    at("Oct 12", "11:22 pm", "Dinner"),
    at("Oct 18", "10:55 am"),
    at("Oct 24", "12:07 am"),
  ];
  const days = (query: string) =>
    findSessions(sessions, query).map((s) => `${s.day} ${s.time}`);
  assert.deepEqual(days("oct 12"), [
    "Oct 12 4:18\u00a0pm",
    "Oct 12 11:22\u00a0pm",
  ]);
  assert.deepEqual(days("Oct 1"), [
    "Oct 12 4:18\u00a0pm",
    "Oct 12 11:22\u00a0pm",
    "Oct 18 10:55\u00a0am",
  ]);
  assert.deepEqual(days("12:07"), ["Oct 24 12:07\u00a0am"]);
  // Not a phrase anywhere: words, in any field.
  assert.deepEqual(days("dinner 11"), ["Oct 12 11:22\u00a0pm"]);
  assert.deepEqual(days("pm"), ["Oct 12 4:18\u00a0pm", "Oct 12 11:22\u00a0pm"]);
  assert.equal(findSessions(sessions, " ").length, 4);
  assert.deepEqual(findSessions(sessions, "breakfast"), []);
});

test("a phrase is found after any word break, not only a space", () => {
  const sessions = [
    { name: "Cleanup", day: "Oct 12", time: "4:18 pm" },
    { name: "Lunch-cleanup", day: "Oct 12", time: "1:05 pm" },
  ];
  assert.deepEqual(
    findSessions(sessions, "cleanup").map((s) => s.name),
    ["Cleanup", "Lunch-cleanup"],
  );
});

test("a session is found by its date written in other common ways", () => {
  const sessions = [
    { name: null, day: "Oct 24 (UTC−4)", time: "12:07\u00a0am" },
    { name: null, day: "Oct 18 (UTC−4)", time: "10:55\u00a0am" },
    { name: null, day: "Sep 4 (UTC−4)", time: "9:00\u00a0am" },
  ];
  const days = (query: string) =>
    findSessions(sessions, query).map((s) => s.day.slice(0, 6));
  for (const query of [
    "2026-10-24",
    "October 24",
    "october 24",
    "10/24",
    "Oct 24",
    "10/24/2026",
    "10/24/26",
    "2026/10/24",
    "Oct 24, 2026",
    "October 24 2026",
  ])
    assert.deepEqual(days(query), ["Oct 24"], query);
  assert.deepEqual(days("2026-09-04"), ["Sep 4 "]);
  assert.deepEqual(days("September"), ["Sep 4 "]);
  assert.deepEqual(days("9/4"), ["Sep 4 "]);
  assert.deepEqual(days("13/40"), []);
});
