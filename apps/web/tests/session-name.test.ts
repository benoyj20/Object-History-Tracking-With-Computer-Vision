import assert from "node:assert/strict";
import test from "node:test";
import {
  checkSessionName,
  groupByDay,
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
