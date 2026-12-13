import assert from "node:assert/strict";
import test from "node:test";
import {
  isLocalHost,
  isSameOriginRequest,
  addressSession,
  addressWithView,
  clampCompare,
  sameView,
  savedView,
  viewState,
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
      compare: null,
      stage: null,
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
    addressWithView(photo, "s1", {
      tab: "moves",
      moveClass: "cup",
      compare: null,
      stage: "detections",
    }),
    "/app?session=s1&photo=s1%2F000001.jpg&tab=moves&class=cup",
  );
  // Ask and no class are the defaults, so they leave the address.
  assert.equal(
    addressWithView(`${photo}&tab=moves&class=cup`, "s1", {
      tab: "ask",
      moveClass: null,
      compare: null,
      stage: "detections",
    }),
    photo,
  );
  // Other parameters stay; a class with a space is encoded.
  assert.equal(
    addressWithView(
      "/app?session=s1&at=2026-12-01T09%3A20%3A00-05%3A00&focus=cup",
      "s1",
      {
        tab: "where",
        moveClass: "wine glass",
        compare: null,
        stage: "detections",
      },
    ),
    "/app?session=s1&at=2026-12-01T09%3A20%3A00-05%3A00&focus=cup&tab=where&class=wine+glass",
  );
});

test("the address always names its session, and is never rewritten for another", () => {
  // The bare console opens the latest session: name it, so the address says
  // which session its tab and class belong to.
  assert.equal(
    addressWithView("/app?tab=where", "s2", {
      tab: "ask",
      moveClass: null,
      compare: null,
      stage: "detections",
    }),
    "/app?session=s2",
  );
  // Still showing s1 while a link to s2 loads: leave s2's address alone.
  assert.equal(
    addressWithView("/app?session=s2", "s1", {
      tab: "moves",
      moveClass: null,
      compare: null,
      stage: "detections",
    }),
    null,
  );
  assert.equal(
    addressWithView("/app?photo=s2%2F000001.jpg", "s1", {
      tab: "moves",
      moveClass: null,
      compare: null,
      stage: "detections",
    }),
    null,
  );
  assert.equal(addressSession("/app?photo=s2%2F000001.jpg"), "s2");
  assert.equal(addressSession("/app?session=s3&photo=s2%2F000001.jpg"), "s3");
  assert.equal(addressSession("/app"), null);
});

test("an address naming a session the page could not show gives way to the one shown", () => {
  const view = {
    tab: "moves" as const,
    moveClass: null,
    compare: null,
    stage: "detections" as const,
  };
  // An unknown session: the shown one replaces it, and a photo of it goes.
  assert.equal(
    addressWithView("/app?session=gone&photo=gone%2F1.jpg", "s1", view, "gone"),
    "/app?session=s1&tab=moves",
  );
  // Named only through its photo.
  assert.equal(
    addressWithView("/app?photo=gone%2F1.jpg", "s1", view, "gone"),
    "/app?session=s1&tab=moves",
  );
  // A link to another real session that is still loading is left alone.
  assert.equal(addressWithView("/app?session=s2", "s1", view, "gone"), null);
});

test("a view saved in a history entry is read back only when well formed", () => {
  const saved = viewState({
    tab: "where",
    moveClass: "cup",
    compare: null,
    stage: "detections",
  });
  assert.deepEqual(Object.keys(saved), ["consoleView"]);
  // As the router leaves it: its own fields beside ours.
  assert.deepEqual(savedView({ __NA: true, ...saved }), {
    tab: "where",
    moveClass: "cup",
    compare: null,
    stage: "detections",
  });
  assert.deepEqual(
    savedView(
      viewState({
        tab: "ask",
        moveClass: null,
        compare: null,
        stage: "detections",
      }),
    ),
    {
      tab: "ask",
      moveClass: null,
      compare: null,
      stage: "detections",
    },
  );
  for (const bad of [
    null,
    "x",
    {},
    { consoleView: { tab: "settings", moveClass: null, compare: null } },
    { consoleView: { tab: "moves", moveClass: "Cup", compare: null } },
    { consoleView: { tab: "moves" } },
  ])
    assert.equal(savedView(bad), null);
});

test("the Compare tab's photos survive the URL as 1-based `from` and `to`", () => {
  const both = readSelection({
    session: "s1",
    tab: "compare",
    from: "3",
    to: "60",
  });
  assert.deepEqual(both.compare, { from: 2, to: 59 });
  assert.equal(selectionHref(both), "/app?session=s1&tab=compare&from=3&to=60");
  // `to` left out follows the photo on screen.
  const fromOnly = readSelection({ from: "5" });
  assert.deepEqual(fromOnly.compare, { from: 4, to: null });
  assert.equal(selectionHref(fromOnly), "/app?from=5");
  // `from` left out is the first photo.
  assert.deepEqual(readSelection({ to: "2" }).compare, { from: 0, to: 1 });
  assert.equal(readSelection({}).compare, null);
  for (const bad of ["0", "-1", "1.5", "01", "x", "123456"])
    assert.equal(readSelection({ from: bad, to: bad }).compare, null);
});

test("the Compare tab's photos are written into the address and history entry", () => {
  const view = {
    tab: "compare" as const,
    moveClass: null,
    compare: { from: 0, to: 9 },
    stage: "detections" as const,
  };
  assert.equal(
    addressWithView("/app?session=s1", "s1", view),
    "/app?session=s1&tab=compare&from=1&to=10",
  );
  assert.equal(
    addressWithView("/app?session=s1&tab=compare&from=1&to=10", "s1", {
      ...view,
      compare: null,
      stage: "detections",
    }),
    "/app?session=s1&tab=compare",
  );
  assert.deepEqual(savedView(viewState(view)), view);
  // An entry saved before the photos were kept still reads, with none.
  assert.deepEqual(
    savedView({ consoleView: { tab: "moves", moveClass: null } }),
    { tab: "moves", moveClass: null, compare: null, stage: "detections" },
  );
  for (const compare of [
    { from: -1, to: null },
    { from: 1.5, to: 2 },
    { from: 0 },
  ])
    assert.equal(
      savedView({ consoleView: { tab: "compare", moveClass: null, compare } }),
      null,
    );
  assert.equal(sameView(view, { ...view, compare: { from: 0, to: 9 } }), true);
  assert.equal(
    sameView(view, { ...view, compare: { from: 0, to: null } }),
    false,
  );
  assert.equal(sameView(view, null), false);
  assert.equal(sameView(null, null), true);
});

test("the 3D view survives the address, history entries and other sessions' links", () => {
  assert.equal(readSelection({ stage: "3d" }).stage, "3d");
  assert.equal(readSelection({ stage: "detections" }).stage, "detections");
  for (const bad of ["3D", "map", ""])
    assert.equal(readSelection({ stage: bad }).stage, null);
  assert.equal(
    selectionHref({ session: "s2", tab: "moves", stage: "3d" }),
    "/app?session=s2&tab=moves&stage=3d",
  );
  // The photo is the default, so it leaves the address.
  assert.equal(
    selectionHref({ session: "s2", stage: "detections" }),
    "/app?session=s2",
  );
  const view = {
    tab: "photo" as const,
    moveClass: null,
    compare: null,
    stage: "3d" as const,
  };
  assert.equal(
    addressWithView("/app?session=s1", "s1", view),
    "/app?session=s1&tab=photo&stage=3d",
  );
  assert.equal(
    addressWithView("/app?session=s1&tab=photo&stage=3d", "s1", {
      ...view,
      stage: "detections",
    }),
    "/app?session=s1&tab=photo",
  );
  assert.deepEqual(savedView(viewState(view)), view);
  assert.equal(sameView(view, { ...view, stage: "detections" }), false);
  // Entries saved before the view was kept show the photo; a bad one is refused.
  assert.equal(
    savedView({ consoleView: { tab: "photo", moveClass: null } })?.stage,
    "detections",
  );
  assert.equal(
    savedView({
      consoleView: { tab: "photo", moveClass: null, stage: "map" },
    }),
    null,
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

test("Compare photos past the session's end become its last photo", () => {
  assert.deepEqual(clampCompare({ from: 49, to: null }, 20), {
    from: 19,
    to: null,
  });
  assert.deepEqual(clampCompare({ from: 2, to: 99 }, 20), { from: 2, to: 19 });
  assert.deepEqual(clampCompare({ from: 2, to: 5 }, 20), { from: 2, to: 5 });
  // Only one photo: both ends are photo 1, which is the default.
  assert.equal(clampCompare({ from: 5, to: null }, 1), null);
  assert.equal(clampCompare(null, 20), null);
  assert.equal(clampCompare({ from: 3, to: 4 }, 0), null);
});
