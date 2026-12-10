import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  describeSpot,
  loadSpot,
  parseBoxIndex,
  photoList,
  spotSchema,
  type Spot,
  type SpotPhoto,
  type SpotSide,
} from "../lib/spot";

/*
 * Wording of "how long has this been here?" answers. The base answer is the
 * recorded fixture (a cup present through the demo's morning session, photos
 * 6 minutes apart from 9:00 am at UTC−5); each test changes only what it needs.
 */

const fixture = spotSchema.parse(
  JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", "spot.json"), "utf8"),
  ),
);

/** Photo `index` (zero-based) of the fixture's session: 9:00 am plus 6 minutes each. */
function photo(index: number): SpotPhoto {
  const minutes = String(index * 6).padStart(2, "0");
  return {
    photo: {
      photo_id: `2026-12-01-0900/${String(index + 1).padStart(6, "0")}.jpg`,
      session_id: "2026-12-01-0900",
      captured_at: `2026-12-01T09:${minutes}:00-05:00`,
    },
    photo_index: index,
  };
}

function side(
  stop: SpotSide["stop"],
  checked: number,
  notDetected: number[] = [],
  lostAt: number | null = null,
): SpotSide {
  return {
    stop,
    checked_through: photo(checked),
    not_detected: notDetected.map(photo),
    lost_at: lostAt === null ? null : photo(lostAt),
  };
}

/** The time formatters keep "9:00 am" and "Dec 1" together with no-break spaces. */
function plain(text: { headline: string; details: string[] }) {
  const spaces = (value: string) => value.replace(/ /g, " ");
  return { headline: spaces(text.headline), details: text.details.map(spaces) };
}

function spot(changes: Partial<Spot>): Spot {
  return spotSchema.parse({ ...fixture, ...changes });
}

test("the fixture is a cup here for the whole session", () => {
  const text = plain(describeSpot(fixture));
  assert.equal(
    text.headline,
    "A cup has been at this spot since the session’s first photo at 9:00 am, Dec 1 (UTC−5).",
  );
  assert.deepEqual(text.details, [
    "Here from the session’s first photo (photo 1 of 10), so it was placed before that; the time is unknown.",
    "Still here in the session’s last photo (photo 10 of 10, 9:54 am).",
  ]);
});

test("a placement is an interval between two photos", () => {
  const text = plain(
    describeSpot(
      spot({
        first_seen: photo(3),
        before_first: photo(2),
        earlier: side("absent", 1, [2, 1]),
      }),
    ),
  );
  assert.equal(
    text.headline,
    "A cup has been at this spot since between 9:12 and 9:18 am, Dec 1 (UTC−5).",
  );
  assert.equal(
    text.details[0],
    "First seen here in photo 4 of 10; no cup was detected at this spot in photos 2 and 3.",
  );
});

test("an end is an interval too, and is not worded as removed", () => {
  const text = plain(
    describeSpot(
      spot({
        class_name: "knife",
        last_seen: photo(7),
        after_last: photo(8),
        later: side("absent", 9, [8, 9]),
      }),
    ),
  );
  assert.equal(
    text.headline,
    "A knife was at this spot from the session’s first photo at 9:00 am, Dec 1 (UTC−5) until between 9:42 and 9:48 am, Dec 1 (UTC−5).",
  );
  assert.equal(
    text.details[1],
    "Last seen here in photo 8 of 10; no knife was detected at this spot in photos 9 and 10.",
  );
  assert.doesNotMatch(text.headline + text.details.join(" "), /removed/);
});

test("a bridged miss is reported as a missed detection", () => {
  const text = plain(describeSpot(spot({ missed: [photo(4)] })));
  assert.equal(
    text.details[2],
    "The detector missed it in photo 5; a single missed photo between two sightings still counts as here.",
  );
});

test("a failed alignment says the history can't tell, not a time", () => {
  const text = plain(
    describeSpot(
      spot({
        first_seen: photo(3),
        before_first: photo(2),
        earlier: side("alignment_failed", 3, [], 2),
      }),
    ),
  );
  assert.equal(
    text.headline,
    "A cup has been at this spot since 9:18 am, Dec 1 (UTC−5) or earlier.",
  );
  assert.equal(
    text.details[0],
    "First seen here in photo 4 of 10. The photos could not be lined up to follow this spot before 9:18 am (photo 4): the camera moved too much, or too few objects matched. The history can’t tell when it was placed.",
  );
});

test("a spot carried out of view stops the later side", () => {
  const text = plain(
    describeSpot(
      spot({
        last_seen: photo(6),
        after_last: photo(7),
        later: side("out_of_view", 6, [], 7),
      }),
    ),
  );
  assert.match(text.headline, /^A cup has been at this spot since/);
  assert.equal(
    text.details[1],
    "Last seen here in photo 7 of 10. This spot was outside photo 8, so it could not be followed after 9:36 am (photo 7). The history can’t tell how long it stayed.",
  );
});

test("a miss in the session's last photo is not called gone", () => {
  const text = plain(
    describeSpot(
      spot({
        last_seen: photo(8),
        after_last: photo(9),
        later: side("session_edge", 9, [9]),
      }),
    ),
  );
  assert.match(text.headline, /has been at this spot/);
  assert.doesNotMatch(text.headline, /until/);
  assert.equal(
    text.details[1],
    "Last seen here in photo 9 of 10; no cup was detected at this spot in photo 10, at the end of the session. That alone does not show it was taken away.",
  );
});

test("a miss in the session's first photo leaves the start open", () => {
  const text = plain(
    describeSpot(
      spot({
        first_seen: photo(1),
        before_first: photo(0),
        earlier: side("session_edge", 0, [0]),
      }),
    ),
  );
  assert.equal(
    text.headline,
    "A cup has been at this spot since 9:06 am, Dec 1 (UTC−5) or earlier.",
  );
});

test("photo lists read naturally and in time order", () => {
  assert.equal(photoList([photo(4)]), "photo 5");
  assert.equal(photoList([photo(9), photo(8)]), "photos 9 and 10");
  assert.equal(photoList([photo(1), photo(2), photo(3)]), "photos 2, 3 and 4");
});

test("box indices from the URL must be plain small numbers", () => {
  assert.equal(parseBoxIndex("0"), 0);
  assert.equal(parseBoxIndex("12"), 12);
  for (const bad of [null, "", "-1", "1.5", "1e2", "abc", "1000", " 1"]) {
    assert.equal(parseBoxIndex(bad), null, String(bad));
  }
});

function respond(body: unknown, status = 200) {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

test("loadSpot accepts the answer for the box asked about", async () => {
  const result = await loadSpot(
    fixture.photo.photo.photo_id,
    fixture.box,
    new AbortController().signal,
    respond(fixture),
  );
  assert.equal(result.ok, true);
});

test("loadSpot rejects an answer for a different box", async () => {
  const result = await loadSpot(
    fixture.photo.photo.photo_id,
    fixture.box + 1,
    new AbortController().signal,
    respond(fixture),
  );
  assert.deepEqual(result, {
    ok: false,
    message: "The history service answered for a different box.",
  });
});

test("loadSpot shows a problem's detail", async () => {
  const result = await loadSpot(
    fixture.photo.photo.photo_id,
    9,
    new AbortController().signal,
    respond(
      {
        type: "not-found",
        title: "Box not found",
        status: 404,
        detail: "This photo has 6 boxes; box 9 is not one of them.",
      },
      404,
    ),
  );
  assert.deepEqual(result, {
    ok: false,
    message: "This photo has 6 boxes; box 9 is not one of them.",
  });
});
