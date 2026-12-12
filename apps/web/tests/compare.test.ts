import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  boxesOfClass,
  describeBox,
  detectorSawText,
  loadSnapshot,
  photoAspect,
} from "../lib/compare";
import { snapshotSchema } from "../lib/schemas";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const snapshotBody = fixture("snapshot-photo.json");
const snapshot = snapshotSchema.parse(snapshotBody);
const photoId = "2026-12-01-0900/000007.jpg";

function stubFetch(status: number, body: unknown) {
  const urls: string[] = [];
  const impl = async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { impl, urls };
}

test("loads a photo's snapshot through the relay", async () => {
  const { impl, urls } = stubFetch(200, snapshotBody);
  const result = await loadSnapshot(
    photoId,
    new AbortController().signal,
    impl,
  );
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.snapshot.photo?.photo_id, photoId);
  assert.deepEqual(urls, ["/api/snapshot?photo=2026-12-01-0900%2F000007.jpg"]);
});

test("a snapshot for another photo is an error, not shown", async () => {
  const { impl } = stubFetch(200, snapshotBody);
  const result = await loadSnapshot(
    "2026-12-01-0900/000006.jpg",
    new AbortController().signal,
    impl,
  );
  assert.deepEqual(result, {
    ok: false,
    message: "The history service answered for a different photo.",
  });
});

test("a problem response shows the service's detail", async () => {
  const { impl } = stubFetch(404, fixture("problem-not-found.json"));
  const result = await loadSnapshot(
    photoId,
    new AbortController().signal,
    impl,
  );
  assert.deepEqual(result, { ok: false, message: "No such photo here." });
});

test("a malformed success body is an error, not an empty photo", async () => {
  const { impl } = stubFetch(200, { objects: [] });
  const result = await loadSnapshot(
    photoId,
    new AbortController().signal,
    impl,
  );
  assert.deepEqual(result, {
    ok: false,
    message: "The photo could not be loaded.",
  });
});

test("a network failure says the service could not be reached", async () => {
  const result = await loadSnapshot(
    photoId,
    new AbortController().signal,
    async () => {
      throw new TypeError("fetch failed");
    },
  );
  assert.deepEqual(result, {
    ok: false,
    message: "The history service could not be reached.",
  });
});

test("an aborted load rejects instead of reporting a failure", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    loadSnapshot(photoId, controller.signal, async (_url, init) => {
      init.signal.throwIfAborted();
      throw new Error("unreachable");
    }),
    { name: "AbortError" },
  );
});

test("boxesOfClass keeps each box's position in the full object list", () => {
  const boxes = boxesOfClass(snapshot.objects, "knife");
  assert.deepEqual(
    boxes.map((box) => box.index),
    snapshot.objects.flatMap((o, i) => (o.class_name === "knife" ? [i] : [])),
  );
  assert.ok(boxes.length > 0);
  assert.deepEqual(boxesOfClass(snapshot.objects, "teapot"), []);
});

test("describes what the detector saw in words", () => {
  assert.equal(detectorSawText(2, "cup"), "Detector saw 2 cups");
  assert.equal(detectorSawText(1, "knife"), "Detector saw 1 knife");
  assert.equal(detectorSawText(0, "glass"), "Detector saw no glasses");
  assert.equal(
    describeBox({
      label: "cup 1",
      class_name: "cup",
      confidence: 0.856,
      box: { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 },
      region: "middle left",
      nearest: [],
    }),
    "cup 1, middle left, 86%",
  );
});

test("photoAspect falls back to 4:3 when the size is unknown", () => {
  assert.equal(
    photoAspect({ width_px: 1600, height_px: 1200, available: true }),
    "1600 / 1200",
  );
  assert.equal(
    photoAspect({ width_px: 0, height_px: 0, available: false }),
    "4 / 3",
  );
  assert.equal(photoAspect(null), "4 / 3");
});
