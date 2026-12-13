import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { z } from "zod";
import {
  askRequestSchema,
  askResponseSchema,
  eventsSchema,
  healthSchema,
  countsSchema,
  problemSchema,
  sessionDetectedCountsSchema,
  sessionListSchema,
  sessionPhotosSchema,
  sessionSchema,
  snapshotSchema,
} from "../lib/schemas";
import { moveTrailsSchema, sessionMovesSchema } from "../lib/moves";
import { spotSchema } from "../lib/spot";
import { sessionBoxesSchema } from "../lib/session-boxes";
import { changeConfidenceSchema } from "../lib/change-confidence";

/*
 * The fixtures are real service responses over the synthetic demo history,
 * written by `uv run python -m objhist_service.export_fixtures`. A service
 * test fails when they are stale, and this one fails when the zod schemas no
 * longer accept them, so the contract cannot drift silently.
 */

const FIXTURES = join(import.meta.dirname, "fixtures");

const SCHEMA_BY_PREFIX: [string, z.ZodType][] = [
  ["health-", healthSchema],
  ["sessions", sessionListSchema],
  ["session-named", sessionSchema],
  ["session-photos", sessionPhotosSchema],
  ["session-detected-counts", sessionDetectedCountsSchema],
  ["session-boxes", sessionBoxesSchema],
  ["session-moves", sessionMovesSchema],
  ["move-trails", moveTrailsSchema],
  ["change-confidence", changeConfidenceSchema],
  ["events-", eventsSchema],
  ["counts-", countsSchema],
  ["snapshot-", snapshotSchema],
  ["ask-", askResponseSchema],
  ["problem-", problemSchema],
  ["spot", spotSchema],
];

function load(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json"));

test("there are fixtures for every response kind", () => {
  for (const [prefix] of SCHEMA_BY_PREFIX) {
    assert.ok(
      files.some((name) => name.startsWith(prefix)),
      `no fixture starting with ${prefix}`,
    );
  }
});

for (const name of files) {
  test(`fixture ${name} matches its schema`, () => {
    const entry = SCHEMA_BY_PREFIX.find(([prefix]) => name.startsWith(prefix));
    assert.ok(entry, `no schema for ${name}`);
    const result = entry[1].safeParse(load(name));
    assert.ok(
      result.success,
      result.success ? "" : JSON.stringify(result.error.issues, null, 2),
    );
  });
}

test("an unexpected field is a mismatch, not ignored", () => {
  const health = load("health-ok.json") as Record<string, unknown>;
  assert.equal(
    healthSchema.safeParse({ ...health, surprise: true }).success,
    false,
  );
});

test("a time without an offset is rejected", () => {
  const snapshot = load("snapshot-photo.json") as {
    photo: Record<string, unknown>;
  };
  const broken = {
    ...snapshot,
    photo: { ...snapshot.photo, captured_at: "2026-12-01T09:36:00" },
  };
  assert.equal(snapshotSchema.safeParse(broken).success, false);
});

test("a question names the session it is about, as a plain session ID", () => {
  const ok = askRequestSchema.safeParse({
    question: "What is on the counter?",
    session_id: "video-2026-12-09-160330-r2",
  });
  assert.equal(ok.success, true);
  for (const session_id of ["../history", "", "a b"]) {
    assert.equal(
      askRequestSchema.safeParse({ question: "Hi?", session_id }).success,
      false,
      session_id,
    );
  }
});
