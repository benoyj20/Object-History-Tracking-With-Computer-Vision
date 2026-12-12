import assert from "node:assert/strict";
import { test } from "node:test";
import { SnapshotCache, type FetchLike } from "../lib/snapshot-cache";
import type { Snapshot } from "../lib/schemas";

// A synthetic snapshot, as the relay would return it.
function snapshot(photoId: string): Snapshot {
  const photo = {
    photo_id: photoId,
    session_id: "s",
    captured_at: "2026-12-01T09:00:00-05:00",
  };
  return {
    status: "within_session",
    photo,
    previous_photo: null,
    next_photo: null,
    photo_index: 0,
    session_photo_count: 1,
    image: { width_px: 1600, height_px: 1200, available: true },
    objects: [
      {
        label: "cup",
        class_name: "cup",
        confidence: 0.9,
        box: { left: 0.1, top: 0.2, right: 0.2, bottom: 0.4 },
        region: "middle",
        nearest: [],
      },
    ],
    confirmed: {
      requested_at: null,
      status: "within_session",
      as_of: photo,
      counts: { cup: 1 },
      changes_in_progress: [],
      next_photo: null,
    },
  };
}

function stub(answer: (url: string) => { ok: boolean; body: unknown }) {
  const calls: string[] = [];
  const fetcher: FetchLike = async (url, { signal }) => {
    calls.push(url);
    await new Promise((resolve) => setTimeout(resolve, 1));
    signal.throwIfAborted();
    const { ok, body } = answer(url);
    return { ok, json: async () => body };
  };
  return { calls, fetcher };
}

const live = () => new AbortController().signal;

test("a photo is fetched once per session and then served from the cache", async () => {
  const { calls, fetcher } = stub((url) => ({
    ok: true,
    body: snapshot(decodeURIComponent(url.split("=")[1])),
  }));
  const cache = new SnapshotCache(fetcher);
  const [a, b] = await Promise.all([
    cache.load("s/1.jpg", live()),
    cache.load("s/1.jpg", live()),
  ]);
  assert.equal(a?.length, 1);
  assert.equal(a, b);
  await cache.load("s/1.jpg", live());
  assert.deepEqual(calls, ["/api/snapshot?photo=s%2F1.jpg"]);
});

test("a seeded photo is never fetched", async () => {
  const { calls, fetcher } = stub(() => ({ ok: true, body: {} }));
  const cache = new SnapshotCache(fetcher);
  cache.seed("s/1.jpg", []);
  assert.deepEqual(await cache.load("s/1.jpg", live()), []);
  assert.deepEqual(calls, []);
});

test("a failed or invalid answer is null and tried again later", async () => {
  let ok = false;
  const { calls, fetcher } = stub(() =>
    ok
      ? { ok: true, body: snapshot("s/1.jpg") }
      : { ok: false, body: { detail: "no" } },
  );
  const cache = new SnapshotCache(fetcher);
  assert.equal(await cache.load("s/1.jpg", live()), null);
  ok = true;
  assert.equal((await cache.load("s/1.jpg", live()))?.length, 1);
  assert.equal(calls.length, 2);
  const invalid = new SnapshotCache(
    stub(() => ({ ok: true, body: { objects: "x" } })).fetcher,
  );
  assert.equal(await invalid.load("s/2.jpg", live()), null);
});

test("cancelling rejects that caller only; another sharing the load still gets it", async () => {
  const { calls, fetcher } = stub(() => ({
    ok: true,
    body: snapshot("s/1.jpg"),
  }));
  const cache = new SnapshotCache(fetcher);
  const leaving = new AbortController();
  const first = cache.load("s/1.jpg", leaving.signal);
  const second = cache.load("s/1.jpg", live());
  leaving.abort();
  await assert.rejects(first);
  assert.equal((await second)?.length, 1);
  assert.equal(calls.length, 2, "the second started its own load");
  await assert.rejects(cache.load("s/1.jpg", leaving.signal));
});
