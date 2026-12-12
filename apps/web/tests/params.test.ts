import assert from "node:assert/strict";
import test from "node:test";
import {
  isLocalHost,
  isSameOriginRequest,
  addressWithView,
  photoUrl,
  readSelection,
  selectionHref,
  splitPhotoId,
  thumbnailSize,
} from "../lib/params";

test("photo IDs must be a session folder and a photo file", () => {
  assert.deepEqual(splitPhotoId("2026-12-01-0900/000001.jpg"), {
    session: "2026-12-01-0900",
    file: "000001.jpg",
  });
  for (const bad of [
    "../etc/passwd",
    "2026/../x.jpg",
    "a/b/c.jpg",
    "/abs.jpg",
    "s/file.txt",
    "s/",
    "",
    "s/..jpg",
  ]) {
    assert.equal(splitPhotoId(bad), null, bad);
  }
});

test("photo URLs go through this app, never the service", () => {
  assert.equal(
    photoUrl("2026-12-01-0900/000001.jpg", 640),
    "/api/photos/2026-12-01-0900/000001.jpg?size=640",
  );
  assert.equal(photoUrl("../x.jpg"), null);
  assert.equal(thumbnailSize(null), 1280);
  assert.equal(thumbnailSize("640"), 640);
  assert.equal(thumbnailSize("4000"), null);
  assert.equal(thumbnailSize("full"), "full");
  assert.equal(thumbnailSize("original"), null);
  assert.equal(
    photoUrl("2026-12-01-0900/000001.jpg", "full"),
    "/api/photos/2026-12-01-0900/000001.jpg?size=full",
  );
});

test("malformed URL state is dropped, not forwarded", () => {
  assert.deepEqual(
    readSelection({
      session: "../x",
      photo: "nope",
      at: "noon",
      focus: "<script>",
      tab: "settings",
      class: "Robert'); DROP",
    }),
    {
      session: null,
      photo: null,
      at: null,
      focus: null,
      tab: null,
      moveClass: null,
    },
  );
  const good = readSelection({
    session: "2026-12-01-0900",
    at: "2026-12-01T09:20:00-05:00",
  });
  assert.equal(good.session, "2026-12-01-0900");
  assert.equal(good.at, "2026-12-01T09:20:00-05:00");
  assert.equal(
    selectionHref(good),
    "/app?session=2026-12-01-0900&at=2026-12-01T09%3A20%3A00-05%3A00",
  );
  assert.equal(selectionHref({}), "/app");
});

test("a class to point at survives the URL, and only as a plain class name", () => {
  const pointed = readSelection({
    session: "2026-12-01-0900",
    at: "2026-12-01T09:20:00-05:00",
    focus: "cup",
  });
  assert.equal(pointed.focus, "cup");
  assert.equal(
    selectionHref(pointed),
    "/app?session=2026-12-01-0900&at=2026-12-01T09%3A20%3A00-05%3A00&focus=cup",
  );
  assert.equal(readSelection({ focus: "Cup" }).focus, null);
  assert.equal(readSelection({ focus: "a".repeat(41) }).focus, null);
});

test("the open side-panel tab survives the URL; Ask, the default, is left out", () => {
  const opened = readSelection({ session: "2026-12-01-0900", tab: "moves" });
  assert.equal(opened.tab, "moves");
  assert.equal(selectionHref(opened), "/app?session=2026-12-01-0900&tab=moves");
  assert.equal(
    selectionHref({ session: "2026-12-01-0900", tab: "ask" }),
    "/app?session=2026-12-01-0900",
  );
  assert.equal(readSelection({ tab: "Moves" }).tab, null);
  assert.equal(readSelection({ tab: ["where", "moves"] }).tab, "where");
});

test("a chosen class survives the URL as `class`", () => {
  const chosen = readSelection({
    session: "2026-12-01-0900",
    tab: "where",
    class: "cup",
  });
  assert.equal(chosen.moveClass, "cup");
  assert.equal(
    selectionHref(chosen),
    "/app?session=2026-12-01-0900&tab=where&class=cup",
  );
});

test("the open tab and chosen class are written into the address in place", () => {
  const photo = "/app?session=s1&photo=s1%2F000001.jpg";
  assert.equal(
    addressWithView(photo, { tab: "moves", moveClass: "cup" }),
    "/app?session=s1&photo=s1%2F000001.jpg&tab=moves&class=cup",
  );
  // Already right: nothing to replace.
  assert.equal(
    addressWithView(`${photo}&tab=moves&class=cup`, {
      tab: "moves",
      moveClass: "cup",
    }),
    null,
  );
  // Ask and no class are the defaults, so they leave the address.
  assert.equal(
    addressWithView(`${photo}&tab=moves&class=cup`, {
      tab: "ask",
      moveClass: null,
    }),
    photo,
  );
  assert.equal(
    addressWithView("/app?tab=where", { tab: "ask", moveClass: null }),
    "/app",
  );
});

test("only same-site browser requests may ask questions", () => {
  const url = "http://127.0.0.1:3000/api/ask";
  assert.equal(
    isSameOriginRequest(new Headers({ "sec-fetch-site": "same-origin" }), url),
    true,
  );
  assert.equal(
    isSameOriginRequest(new Headers({ "sec-fetch-site": "cross-site" }), url),
    false,
  );
  assert.equal(
    isSameOriginRequest(new Headers({ origin: "http://evil.example" }), url),
    false,
  );
  assert.equal(
    isSameOriginRequest(new Headers({ origin: "http://127.0.0.1:3000" }), url),
    true,
  );
  assert.equal(isSameOriginRequest(new Headers(), url), true);
});

test("only this machine's host names are local", () => {
  for (const host of [
    "127.0.0.1:3000",
    "localhost:3000",
    "LOCALHOST",
    "[::1]:3000",
  ])
    assert.equal(isLocalHost(host), true, host);
  for (const host of [
    "evil.test:3000",
    "127.0.0.1.evil.test",
    "localhost.evil.test:3000",
    "",
    null,
  ])
    assert.equal(isLocalHost(host), false, String(host));
});
