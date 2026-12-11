"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "@/components/console/use-media-query";
import { TURNTABLE } from "@/lib/console-renders";
import {
  GHOST_BELOW_CONFIDENCE,
  SLAB_THICKNESS_M,
  fitView,
  placeObjects,
  project,
  spriteIndex,
  wrapDeg,
  type PlacedObject,
} from "@/lib/reconstruction";
import type { MoveTrail } from "@/lib/moves";
import type { CountChange, PhotoRef, SnapshotObject } from "@/lib/schemas";
import { sessionSnapshotCache } from "@/lib/snapshot-cache";
import {
  arrivalMs,
  planeTransform,
  wallOpacity,
  type Point2,
} from "@/lib/stage-3d";
import {
  LIFT_M,
  buildReplay,
  endCaption,
  goneAt,
  goneScene,
  goneText,
  missingText,
  orderedChanges,
  photoScene,
  photosFor,
  placeChange,
  replayMoment,
  replayPhotoIds,
  replayScene,
  replayStepScene,
  stepCaption,
  type Actor,
  type ActorTarget,
  type GonePlaced,
  type MissingReason,
  type ReplayPlan,
} from "@/lib/stage-history";

/*
 * One photo's detections on a rendered counter you can turn (lib/reconstruction.ts
 * places them). Drawn on a canvas from orthographic Blender sprites on the
 * hero's night stage: the counter top is one image mapped onto its tipped plane
 * under a warm pendant pool, a tiled wall with its cyan strip stands behind (cut
 * away when the view swings round), and each object is a frame of its class's
 * sheet, drawn back to front.
 *
 * On opening (and for each new photo), the objects drop in one by one as
 * holograms and turn solid; once, never looping, and not under reduced motion.
 * Pointing at an object lights it and names it; a class an assistant answer
 * pointed at is ringed. Drag, the arrow keys or the
 * buttons turn it. The canvas is decorative: the list beside the photo is its
 * text alternative.
 *
 * With the session's history (lib/stage-history.ts, which says which removals
 * show and how they are placed): what a confirmed change took away earlier
 * stands in amber where it was last seen, listed in words under the controls,
 * and choosing it (on the canvas or in the list) opens the photo that last
 * showed it. "Replay changes" plays the session's confirmed changes once, from
 * the first photo's detections; under reduced motion it is a stepper. An
 * object that moved here has a dashed ring where it stood and an arc along
 * the counter to where it stands, when the two photos lined up and the old
 * spot is in view (the caption under the stage says it in words). Other
 * photos' boxes are fetched only for these layers, once per session
 * (lib/snapshot-cache.ts), and cancelled when the view, the photo or the page
 * goes away.
 */

/** Degrees of turn per pixel dragged, and per arrow key or button press. */
const DRAG_DEG_PER_PX = 0.45;
const KEY_STEP_DEG = 15;
/** How far a press may move and still be a click, in pixels. */
const CLICK_SLOP_PX = 5;
/** How quickly the drawn turn catches up with where it was sent, in milliseconds. */
const EASE_MS = 140;
/** The one settling turn on opening. */
const INTRO_FROM_DEG = -40;
/** How long the gone holograms take to fade in, after the arrival. */
const GONE_FADE_MS = 500;
/** How long a move's arc takes to draw itself, after the arrival. */
const TRAIL_DRAW_MS = 900;
/** Points along a move's arc; enough for a smooth curve at any turn. */
const TRAIL_SAMPLES = 32;
/**
 * The largest radius a move's spot is drawn with, in metres: about a cup's,
 * so long cutlery and wide plates do not swamp the counter.
 */
const TRAIL_SPOT_MAX_M = 0.06;
/** The back wall: how tall it is drawn, and its subway tiles. */
const WALL_H_M = 0.3;
const TILE_M = { w: 0.15, h: 0.075 };
const WALL_PX_PER_M = 700;
const SIGNAL = "95 224 255";
/** The console's --warn, for what was taken away. */
const AMBER = "255 188 92";

const MOTION_QUERY = "(prefers-reduced-motion: no-preference)";
/** The stepper's forward button, an arrow named "Next step". */
const NEXT_STEP = "next-step";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`could not load ${src}`));
    image.src = src;
  });
}

function sheetKey(className: string, look: "solid" | "holo" | "amber"): string {
  return `${className}:${look}`;
}

/** The back wall's texture: subway tiles lit from the strip at their foot,
 * falling into the dark above (an illustration of the hero's wall). */
function wallTexture(wM: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(wM * WALL_PX_PER_M);
  canvas.height = Math.round(WALL_H_M * WALL_PX_PER_M);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const tw = TILE_M.w * WALL_PX_PER_M;
  const th = TILE_M.h * WALL_PX_PER_M;
  const rows = Math.ceil(canvas.height / th);
  for (let row = 0; row < rows; row += 1) {
    const offset = row % 2 ? tw / 2 : 0;
    for (let x = -offset; x < canvas.width; x += tw) {
      const y = canvas.height - (row + 1) * th;
      const shade = 0.82 + ((row * 7 + Math.round(x / tw) * 3) % 5) * 0.025;
      ctx.fillStyle = `rgb(${Math.round(196 * shade)} ${Math.round(206 * shade)} ${Math.round(214 * shade)})`;
      ctx.fillRect(x + 1.5, y + 1.5, tw - 3, th - 3);
    }
  }
  // Lit from below by the strip, dark above; then faded out at the top.
  ctx.globalCompositeOperation = "multiply";
  const light = ctx.createLinearGradient(0, canvas.height, 0, 0);
  light.addColorStop(0, "rgb(190 240 255)");
  light.addColorStop(0.35, "rgb(90 110 140)");
  light.addColorStop(1, "rgb(20 28 44)");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = "destination-in";
  const fade = ctx.createLinearGradient(0, canvas.height, 0, 0);
  fade.addColorStop(0, "rgb(0 0 0 / 1)");
  fade.addColorStop(0.55, "rgb(0 0 0 / 0.85)");
  fade.addColorStop(1, "rgb(0 0 0 / 0)");
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Its ends fade too, so it reads as the counter's wall, not a board behind it.
  const ends = ctx.createLinearGradient(0, 0, canvas.width, 0);
  ends.addColorStop(0, "rgb(0 0 0 / 0)");
  ends.addColorStop(0.12, "rgb(0 0 0 / 1)");
  ends.addColorStop(0.88, "rgb(0 0 0 / 1)");
  ends.addColorStop(1, "rgb(0 0 0 / 0)");
  ctx.fillStyle = ends;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

function setAffine(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  [a, b, c, d, e, f]: number[],
) {
  ctx.setTransform(dpr * a, dpr * b, dpr * c, dpr * d, dpr * e, dpr * f);
}

/**
 * The night stage at a turn: the counter's shadow, the tiled wall behind (cut
 * away as the view swings round), the oak sides and the lit top. Returns the
 * projection the objects are drawn with.
 */
/**
 * A move on the counter: a dashed ring where the object stood, and an arc
 * bowed to the left of travel that draws itself (`progress` 0–1) up to the
 * edge of the object now standing at the end, with an arrowhead there.
 * `spotPx` is the object's drawn radius.
 */
function drawMoveTrail(
  ctx: CanvasRenderingContext2D,
  at: (x: number, y: number, z: number) => Point2,
  from: { x: number; y: number },
  to: { x: number; y: number },
  progress: number,
  spotPx: number,
) {
  const lift = 0.002;
  const start = at(from.x, from.y, lift);
  const end = at(to.x, to.y, lift);
  const flatten = Math.sin((TURNTABLE.elevationDeg * Math.PI) / 180);
  const alpha = Math.min(1, progress * 3);

  ctx.save();
  // The old spot, flat on the counter.
  ctx.translate(start.x, start.y);
  ctx.scale(1, flatten);
  ctx.beginPath();
  ctx.arc(0, 0, spotPx, 0, Math.PI * 2);
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = `rgb(${SIGNAL} / ${0.85 * alpha})`;
  ctx.fillStyle = `rgb(${SIGNAL} / ${0.1 * alpha})`;
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // The arc, in counter metres so it turns with the counter.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const bow = 0.18;
  const cx = (from.x + to.x) / 2 - dy * bow;
  const cy = (from.y + to.y) / 2 + dx * bow;
  const points: Point2[] = [];
  for (let i = 0; i <= TRAIL_SAMPLES; i += 1) {
    const t = (i / TRAIL_SAMPLES) * progress;
    const u = 1 - t;
    const point = at(
      u * u * from.x + 2 * u * t * cx + t * t * to.x,
      u * u * from.y + 2 * u * t * cy + t * t * to.y,
      lift,
    );
    // Stop at the object's edge, so the arrowhead is not hidden under it.
    if (Math.hypot(point.x - end.x, point.y - end.y) < spotPx * 0.8) break;
    points.push(point);
  }
  if (points.length < 2) return;
  const stroke = (width: number, colour: string) => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.lineWidth = width;
    ctx.strokeStyle = colour;
    ctx.stroke();
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  stroke(6, `rgb(8 15 28 / ${0.55 * alpha})`);
  ctx.shadowColor = `rgb(${SIGNAL})`;
  ctx.shadowBlur = 8;
  stroke(2.5, `rgb(${SIGNAL} / ${0.95 * alpha})`);
  // The arrowhead, along the arc's last step.
  const tip = points[points.length - 1];
  const back = points[Math.max(0, points.length - 3)];
  const angle = Math.atan2(tip.y - back.y, tip.x - back.x);
  const head = 9;
  ctx.beginPath();
  ctx.moveTo(tip.x + Math.cos(angle) * 2, tip.y + Math.sin(angle) * 2);
  ctx.lineTo(
    tip.x - Math.cos(angle - 0.5) * head,
    tip.y - Math.sin(angle - 0.5) * head,
  );
  ctx.lineTo(
    tip.x - Math.cos(angle + 0.5) * head,
    tip.y - Math.sin(angle + 0.5) * head,
  );
  ctx.closePath();
  ctx.fillStyle = `rgb(${SIGNAL} / ${alpha})`;
  ctx.fill();
  ctx.restore();
}

function drawStage(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  width: number,
  height: number,
  azimuthDeg: number,
  wall: HTMLCanvasElement,
  topImage: HTMLImageElement | undefined,
): { at: (x: number, y: number, z: number) => Point2; scale: number } {
  const view = { azimuthDeg, elevationDeg: TURNTABLE.elevationDeg };
  const fit = fitView(width, height, TURNTABLE.slab, view.elevationDeg);
  const at = (x: number, y: number, z: number): Point2 => {
    const p = project({ x, y, z }, view);
    return {
      x: fit.originX + p.sx * fit.scale,
      y: fit.originY + p.sy * fit.scale,
    };
  };
  const { wM: w, dM: d } = TURNTABLE.slab;
  const az = (azimuthDeg * Math.PI) / 180;
  const wallAlpha = wallOpacity(azimuthDeg);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // The counter's shadow on the dark below it.
  const under = at(0, 0, -SLAB_THICKNESS_M - 0.06);
  ctx.save();
  ctx.translate(under.x, under.y);
  ctx.scale(1, 0.28);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.62 * fit.scale);
  shadow.addColorStop(0, "rgb(0 2 8 / 0.75)");
  shadow.addColorStop(1, "rgb(0 2 8 / 0)");
  ctx.fillStyle = shadow;
  ctx.fillRect(
    -w * fit.scale,
    -w * fit.scale,
    2 * w * fit.scale,
    2 * w * fit.scale,
  );
  ctx.restore();

  // The tiled wall behind, cut away as the view swings round.
  if (wallAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = wallAlpha;
    setAffine(
      ctx,
      dpr,
      planeTransform(
        at(-w / 2, d / 2, WALL_H_M),
        at(w / 2, d / 2, WALL_H_M),
        at(-w / 2, d / 2, 0),
        wall.width,
        wall.height,
      ),
    );
    ctx.drawImage(wall, 0, 0);
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // The sides facing the camera, darker oak.
  const sides: [[number, number], [number, number], [number, number]][] = [
    [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [0, -1],
    ],
    [
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [1, 0],
    ],
    [
      [w / 2, d / 2],
      [-w / 2, d / 2],
      [0, 1],
    ],
    [
      [-w / 2, d / 2],
      [-w / 2, -d / 2],
      [-1, 0],
    ],
  ];
  for (const [a, b, [nx, ny]] of sides) {
    const facing = nx * Math.sin(az) - ny * Math.cos(az);
    if (facing <= 0) continue;
    const quad = [
      at(a[0], a[1], 0),
      at(b[0], b[1], 0),
      at(b[0], b[1], -SLAB_THICKNESS_M),
      at(a[0], a[1], -SLAB_THICKNESS_M),
    ];
    ctx.beginPath();
    quad.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    const shade = 0.22 + 0.32 * facing;
    ctx.fillStyle = `rgb(${Math.round(92 * shade)} ${Math.round(62 * shade)} ${Math.round(38 * shade)})`;
    ctx.fill();
  }

  // The top, then its light: a warm pendant pool, the strip's cyan spill
  // from the back, and the edges falling into the dark.
  const rim = [
    at(-w / 2, -d / 2, 0),
    at(w / 2, -d / 2, 0),
    at(w / 2, d / 2, 0),
    at(-w / 2, d / 2, 0),
  ];
  const rimPath = () => {
    ctx.beginPath();
    rim.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };
  const top = topImage;
  if (top) {
    setAffine(
      ctx,
      dpr,
      planeTransform(
        at(-w / 2, d / 2, 0),
        at(w / 2, d / 2, 0),
        at(-w / 2, -d / 2, 0),
        top.naturalWidth,
        top.naturalHeight,
      ),
    );
    ctx.drawImage(top, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  ctx.save();
  rimPath();
  ctx.clip();
  const centre = at(0, -0.02, 0);
  const reach = w * 0.62 * fit.scale;
  ctx.globalCompositeOperation = "multiply";
  const dark = ctx.createRadialGradient(
    centre.x,
    centre.y,
    reach * 0.15,
    centre.x,
    centre.y,
    reach,
  );
  dark.addColorStop(0, "rgb(255 250 240)");
  dark.addColorStop(0.55, "rgb(150 140 135)");
  dark.addColorStop(1, "rgb(40 44 60)");
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = "lighter";
  const pool = ctx.createRadialGradient(
    centre.x,
    centre.y,
    0,
    centre.x,
    centre.y,
    reach * 0.6,
  );
  pool.addColorStop(0, "rgb(255 190 120 / 0.16)");
  pool.addColorStop(1, "rgb(255 190 120 / 0)");
  ctx.fillStyle = pool;
  ctx.fillRect(0, 0, width, height);
  if (wallAlpha > 0) {
    const back = at(0, d / 2, 0);
    const front = at(0, d / 2 - 0.16, 0);
    const spill = ctx.createLinearGradient(back.x, back.y, front.x, front.y);
    spill.addColorStop(0, `rgb(${SIGNAL} / ${0.22 * wallAlpha})`);
    spill.addColorStop(1, `rgb(${SIGNAL} / 0)`);
    ctx.fillStyle = spill;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();

  // The top's edge, lit like the console's lines, and the strip at the wall's foot.
  rimPath();
  ctx.strokeStyle = `rgb(${SIGNAL} / 0.4)`;
  ctx.lineWidth = 1;
  ctx.shadowColor = `rgb(${SIGNAL} / 0.7)`;
  ctx.shadowBlur = 8;
  ctx.stroke();
  if (wallAlpha > 0) {
    const left = at(-w / 2, d / 2, 0.004);
    const right = at(w / 2, d / 2, 0.004);
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.strokeStyle = `rgb(200 246 255 / ${wallAlpha})`;
    ctx.lineWidth = 2;
    ctx.shadowBlur = 16;
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  return { at, scale: fit.scale };
}

/** A taken-away object's hologram in amber: the cyan sheet's light, recoloured. */
function amberSheet(holo: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = holo.naturalWidth;
  canvas.height = holo.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(holo, 0, 0);
  ctx.globalCompositeOperation = "color";
  ctx.fillStyle = `rgb(${AMBER})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Keep the sheet's own transparency.
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(holo, 0, 0);
  return canvas;
}

function planClasses(plan: ReplayPlan): Set<string> {
  const names = new Set(plan.startItems.map((item) => item.object.class_name));
  for (const step of plan.steps)
    for (const item of [...step.arrived, ...step.lifted])
      names.add(item.object.class_name);
  return names;
}

interface HitBox {
  key: string;
  target: ActorTarget;
  /** What the tooltip says. */
  tip: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The session around the photo, for the 3D view's history layers. */
export interface StageHistory {
  photos: PhotoRef[];
  /** The service's confirmed count changes for the session. */
  changes: CountChange[];
  /** The photo on screen. */
  photoId: string;
  /** Opens one of the session's photos, by its index. */
  onSelectPhoto: (index: number) => void;
  /** The trails of the moves into this photo, once loaded (lib/moves.ts). */
  trails?: readonly MoveTrail[] | null;
}

/** A move drawn on the counter: the old spot as a box of this photo, and the object now. */
interface TrailEntry {
  key: string;
  from: SnapshotObject;
  to: SnapshotObject;
}

interface GoneEntry extends GonePlaced {
  /** The photo that last showed it: the change's `happened_after`. */
  afterIndex: number;
  reason: MissingReason | null;
}

type ReplayOn = {
  status: "on";
  plan: ReplayPlan;
  step: number;
  /** Played as an animation (false: stepped, under reduced motion). */
  animated: boolean;
  playing: boolean;
  done: boolean;
};

type ReplayView =
  | { status: "off" }
  | { status: "loading" }
  | { status: "failed"; message: string }
  | ReplayOn;

/** The replay's clock: paused time is kept in `offset`. */
interface Clock {
  anchor: number | null;
  offset: number;
  paused: boolean;
}

interface SceneInputs {
  gone: GoneEntry[];
  trails: TrailEntry[];
  replay: ReplayOn | null;
  /** A gone entry the list under the view points at. */
  listPoint: string | null;
  focusClass: string | null;
}

export function Counter3D({
  objects,
  image: imageProp,
  focusClass = null,
  history = null,
}: {
  objects: SnapshotObject[];
  image: { width: number; height: number };
  /** A class an assistant answer pointed at: its objects are ringed. */
  focusClass?: string | null;
  /** The session around the photo; without it, the photo's detections alone. */
  history?: StageHistory | null;
}) {
  // By value: the parent passes a new object each render, and the drawing
  // (and its arrival) should restart only for a different photo size.
  const { width: imageWidth, height: imageHeight } = imageProp;
  const image = useMemo(
    () => ({ width: imageWidth, height: imageHeight }),
    [imageWidth, imageHeight],
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const motion = useMediaQuery(MOTION_QUERY);
  const [target, setTarget] = useState(0);
  const [failed, setFailed] = useState(false);
  const failedRef = useRef(false);
  const [hovered, setHovered] = useState<HitBox | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const hits = useRef<HitBox[]>([]);
  const targetRef = useRef(0);
  const drawn = useRef<number | null>(null);
  const images = useRef(new Map<string, HTMLImageElement>());
  const tints = useRef(new Map<string, HTMLCanvasElement>());
  const redraw = useRef<() => void>(() => {});
  const clock = useRef<Clock>({ anchor: null, offset: 0, paused: false });
  const replayAbort = useRef<AbortController | null>(null);
  const [replay, setReplay] = useState<ReplayView>({ status: "off" });
  const [plan, setPlan] = useState<ReplayPlan | null>(null);
  const [listPoint, setListPoint] = useState<string | null>(null);

  const photos = history?.photos ?? null;
  const changes = history?.changes ?? null;
  const photoId = history?.photoId ?? null;
  const onSelectPhoto = history?.onSelectPhoto;
  const trailList = history?.trails ?? null;
  const sessionId = photos?.[0]?.session_id ?? null;
  const photoIndex =
    photos && photoId
      ? photos.findIndex((photo) => photo.photo_id === photoId)
      : -1;
  const hasChanges = useMemo(
    () =>
      photos !== null &&
      changes !== null &&
      orderedChanges(changes, photos).length > 0,
    [photos, changes],
  );

  // What a confirmed change took away earlier: which ones, and the boxes of
  // their two photos to place them by (fetched once per session).
  const goneList = useMemo(
    () =>
      photos && changes && photoIndex >= 0
        ? goneAt(changes, photos, photoIndex)
        : [],
    [photos, changes, photoIndex],
  );
  const needed = useMemo(() => photosFor(goneList), [goneList]);
  const neededKey = needed.join("\n");
  const [loaded, setLoaded] = useState<{
    key: string;
    objects: Map<string, SnapshotObject[] | null>;
  } | null>(null);
  useEffect(() => {
    if (!sessionId || !photoId || needed.length === 0) return;
    const controller = new AbortController();
    const cache = sessionSnapshotCache(sessionId);
    cache.seed(photoId, objects);
    Promise.all(
      needed.map(
        async (id) => [id, await cache.load(id, controller.signal)] as const,
      ),
    )
      .then((entries) =>
        setLoaded({ key: neededKey, objects: new Map(entries) }),
      )
      // Rejected only when cancelled: the view, the photo or the page went away.
      .catch(() => {});
    return () => controller.abort();
  }, [sessionId, photoId, objects, needed, neededKey]);
  const goneReady = needed.length === 0 || loaded?.key === neededKey;
  const gone = useMemo<GoneEntry[]>(() => {
    if (!goneReady) return [];
    const boxes = loaded?.objects ?? new Map<string, SnapshotObject[] | null>();
    return goneList.map((entry) => {
      const placement = placeChange(entry.change, boxes, image);
      return {
        id: `${entry.change.class_name}-${entry.byIndex}`,
        change: entry.change,
        objects: placement.objects,
        afterIndex: entry.afterIndex,
        reason: placement.reason,
      };
    });
  }, [goneReady, loaded, goneList, image]);

  // Moves into this photo that can be drawn honestly: lined up, the old spot
  // inside the photo's view (placing it would otherwise pin it to the
  // counter's edge), and the box it arrived as still in this photo's list.
  const trails = useMemo<TrailEntry[]>(
    () =>
      (trailList ?? []).flatMap((trail) => {
        const box = trail.from_box;
        const now = objects[trail.move.after.box];
        if (box === null || now?.class_name !== trail.move.class_name)
          return [];
        const centreX = (box.left + box.right) / 2;
        if (centreX < 0 || centreX > 1 || box.bottom < 0 || box.bottom > 1)
          return [];
        return [
          {
            key: `${trail.move.before.photo.photo_id}:${trail.move.before.box}→${trail.move.after.box}`,
            from: { ...now, box },
            to: now,
          },
        ];
      }),
    [trailList, objects],
  );

  // The drawing loop reads the latest layers from here.
  const replayOn = replay.status === "on" ? replay : null;
  const inputs = useRef<SceneInputs>({
    gone: [],
    trails: [],
    replay: null,
    listPoint: null,
    focusClass,
  });
  useEffect(() => {
    inputs.current = { gone, trails, replay: replayOn, listPoint, focusClass };
    redraw.current();
  });
  // Leaving the view, the photo or the page cancels a replay's pending loads.
  useEffect(() => () => replayAbort.current?.abort(), []);

  const footprints = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(TURNTABLE.classes).map(([name, c]) => [
          name,
          c.footprintM,
        ]),
      ),
    [],
  );

  // Load the counter top and only the sheets these layers need.
  const classesKey = useMemo(() => {
    const names = new Set(objects.map((object) => object.class_name));
    for (const entry of gone)
      for (const object of entry.objects) names.add(object.class_name);
    if (plan) for (const name of planClasses(plan)) names.add(name);
    return [...names].sort().join(",");
  }, [objects, gone, plan]);
  useEffect(() => {
    let cancelled = false;
    const wanted = new Map<string, string>([["top", TURNTABLE.slab.top]]);
    for (const name of classesKey.split(",")) {
      const spec = TURNTABLE.classes[name];
      if (!spec) continue;
      // Every object arrives as a hologram, so both of its sheets are wanted.
      wanted.set(sheetKey(name, "holo"), spec.holo);
      wanted.set(sheetKey(name, "solid"), spec.solid);
    }
    for (const [key, src] of wanted) {
      if (images.current.has(key)) continue;
      loadImage(src)
        .then((loadedImage) => {
          if (cancelled) return;
          images.current.set(key, loadedImage);
          if (key.endsWith(":holo"))
            tints.current.set(
              key.replace(/:holo$/, ":amber"),
              amberSheet(loadedImage),
            );
          redraw.current();
        })
        .catch(() => {
          if (cancelled) return;
          failedRef.current = true;
          setFailed(true);
          redraw.current();
        });
    }
    return () => {
      cancelled = true;
    };
  }, [classesKey]);

  // Drawing, sizing, easing, the arrival and the replay's clock.
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const context = canvas.getContext("2d");
    if (!context) {
      setFailed(true);
      return;
    }
    const ctx = context;
    const wall = wallTexture(TURNTABLE.slab.wM);
    const placedCache = new WeakMap<SnapshotObject, PlacedObject>();
    const place = (object: SnapshotObject): PlacedObject => {
      let placed = placedCache.get(object);
      if (!placed) {
        placed = placeObjects([object], image, TURNTABLE.slab, footprints)[0];
        placedCache.set(object, placed);
      }
      return placed;
    };
    let frame = 0;
    let last = 0;
    // The arrival starts once every sheet it needs is in, so nothing pops in late.
    let arrivalStart: number | null = motion ? null : -Infinity;
    let goneStart: number | null = null;
    let trailStart: number | null = null;
    let reported: { step: number; done: boolean } | null = null;
    if (drawn.current === null)
      drawn.current = motion ? INTRO_FROM_DEG : targetRef.current;

    function sheetsReady(names: Iterable<string>): boolean {
      if (!images.current.has("top")) return false;
      for (const name of names) {
        if (!TURNTABLE.classes[name]) continue;
        if (
          !images.current.has(sheetKey(name, "holo")) ||
          !images.current.has(sheetKey(name, "solid"))
        )
          return false;
      }
      return true;
    }

    /** What stands on the counter at `now`, and whether anything still moves. */
    function scene(now: number): { actors: Actor[]; moving: boolean } {
      const { gone: goneNow, replay: replayNow } = inputs.current;
      if (replayNow) {
        if (!(motion && replayNow.animated))
          return {
            actors: replayStepScene(replayNow.plan, replayNow.step),
            moving: false,
          };
        const c = clock.current;
        if (
          !c.paused &&
          c.anchor === null &&
          (sheetsReady(planClasses(replayNow.plan)) || failedRef.current)
        )
          c.anchor = now;
        const elapsed = c.offset + (c.anchor === null ? 0 : now - c.anchor);
        const moment = replayMoment(replayNow.plan, elapsed);
        if (reported?.step !== moment.step || reported?.done !== moment.done) {
          reported = { step: moment.step, done: moment.done };
          const { step, done } = moment;
          setReplay((view) =>
            view.status === "on" && view.plan === replayNow.plan
              ? { ...view, step, done, playing: view.playing && !done }
              : view,
          );
        }
        return {
          actors: replayScene(replayNow.plan, elapsed),
          moving: !moment.done && !c.paused,
        };
      }
      reported = null;
      if (
        arrivalStart === null &&
        (sheetsReady(objects.map((object) => object.class_name)) ||
          failedRef.current)
      )
        arrivalStart = now;
      const elapsed = arrivalStart === null ? -1 : now - arrivalStart;
      const arrivalEnd = arrivalMs(objects.length);
      const actors = photoScene(objects, elapsed);
      let moving = arrivalStart === null ? motion : elapsed < arrivalEnd + 40;
      if (goneNow.length > 0 && arrivalStart !== null) {
        // After the photo's own objects have landed.
        goneStart ??= Math.max(now, arrivalStart + arrivalEnd);
        const fade = motion ? (now - goneStart) / GONE_FADE_MS : 1;
        if (fade < 1) moving = true;
        actors.push(...goneScene(goneNow, fade));
      }
      return { actors, moving };
    }

    function tipFor(actor: Actor): string {
      const name = actor.object.class_name;
      if (actor.target.kind === "detection")
        return `${actor.number} · ${name} ${Math.round(actor.object.confidence * 100)}%`;
      if (actor.target.kind === "gone") {
        const id = actor.target.id;
        const entry = inputs.current.gone.find((g) => g.id === id);
        return entry
          ? `Last seen in photo ${entry.afterIndex + 1} · click to open it`
          : name;
      }
      if (actor.amber > 0.5) return `${name} · taken away`;
      return actor.ring ? `${name} · put down` : name;
    }

    function draw(azimuthDeg: number, now: number): boolean {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas!.width / dpr;
      const height = canvas!.height / dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas!.width, canvas!.height);
      const { at, scale } = drawStage(
        ctx,
        dpr,
        width,
        height,
        azimuthDeg,
        wall,
        images.current.get("top"),
      );

      // The objects, back to front.
      const { actors, moving: settling } = scene(now);
      let moving = settling;
      const view = { azimuthDeg, elevationDeg: TURNTABLE.elevationDeg };
      const depth = (p: PlacedObject) =>
        project({ x: p.x, y: p.y, z: 0 }, view).depth;
      const ordered = actors
        .map((actor) => ({ actor, p: place(actor.object) }))
        .sort((a, b) => depth(a.p) - depth(b.p));
      const spritePx = (TURNTABLE.framePx * scale) / TURNTABLE.pxPerM;
      const size = TURNTABLE.framePx;
      const lit = hoveredRef.current;
      const { listPoint: listed, focusClass: focus } = inputs.current;
      const found: HitBox[] = [];
      const tags: {
        text: string;
        x: number;
        y: number;
        alpha: number;
        hit: HitBox | null;
        lit: boolean;
      }[] = [];
      let litSeen = false;
      for (const { actor, p } of ordered) {
        const spec = TURNTABLE.classes[p.className];
        const base = at(p.x, p.y, 0);
        const foot = spec?.footprintM ?? { w: 0.06, d: 0.06, h: 0.05 };
        const reachPx = (Math.max(foot.w, foot.d) / 2) * scale;
        const landed = 1 - Math.min(1, actor.liftM / LIFT_M);
        const pointed =
          lit === actor.key ||
          (actor.target.kind === "gone" && actor.target.id === listed);
        const tone = actor.amber > 0.5 ? AMBER : SIGNAL;

        // A contact shadow, tightening as it lands (faint under a hologram);
        // a ring when pointed at, put down at this replay step, or asked about.
        ctx.save();
        ctx.translate(base.x, base.y);
        ctx.scale(1, Math.sin((TURNTABLE.elevationDeg * Math.PI) / 180));
        const contact = ctx.createRadialGradient(
          0,
          0,
          0,
          0,
          0,
          reachPx * (1.1 + actor.liftM * 4),
        );
        contact.addColorStop(
          0,
          `rgb(0 0 0 / ${0.45 * landed * actor.alpha * (1 - 0.7 * actor.amber)})`,
        );
        contact.addColorStop(1, "rgb(0 0 0 / 0)");
        ctx.fillStyle = contact;
        ctx.fillRect(-reachPx * 3, -reachPx * 3, reachPx * 6, reachPx * 6);
        if (
          (actor.ring || pointed || p.className === focus) &&
          actor.alpha > 0.05
        ) {
          ctx.beginPath();
          ctx.arc(0, 0, reachPx * 1.25, 0, Math.PI * 2);
          ctx.strokeStyle = `rgb(${tone} / ${0.95 * actor.alpha})`;
          ctx.lineWidth = 1.5;
          ctx.shadowColor = `rgb(${tone})`;
          ctx.shadowBlur = 10;
          ctx.stroke();
        }
        ctx.restore();

        const anchor = at(p.x, p.y, actor.liftM);
        if (spec) {
          const index = spriteIndex(spec.steps, azimuthDeg, p.yawDeg);
          const sx = (index % spec.columns) * size;
          const sy = Math.floor(index / spec.columns) * size;
          const blit = (
            sheet: CanvasImageSource | undefined,
            alpha: number,
            mode: GlobalCompositeOperation,
          ) => {
            if (!sheet || alpha <= 0) return;
            ctx.globalCompositeOperation = mode;
            ctx.globalAlpha = Math.min(1, alpha);
            ctx.drawImage(
              sheet,
              sx,
              sy,
              size,
              size,
              anchor.x - spritePx / 2,
              anchor.y - spritePx / 2,
              spritePx,
              spritePx,
            );
          };
          const holo = images.current.get(sheetKey(p.className, "holo"));
          const solidSheet = images.current.get(sheetKey(p.className, "solid"));
          const amber = tints.current.get(sheetKey(p.className, "amber"));
          const rest = actor.alpha * (1 - actor.amber);
          blit(holo, rest * (1 - actor.solid), "lighter");
          // Amber over the light counter top: laid on, not added, or it turns white.
          blit(amber, 0.85 * actor.alpha * actor.amber, "source-over");
          blit(solidSheet, rest * actor.solid, "source-over");
          if (pointed) {
            // Lifted a touch in light, as the console marks what you point at.
            blit(
              actor.amber > 0.5 ? amber : actor.solid > 0 ? solidSheet : holo,
              0.28 * actor.alpha,
              "lighter",
            );
          }
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = "source-over";
        } else {
          // A class with no model: a plain marker where it stands.
          ctx.beginPath();
          ctx.arc(anchor.x, anchor.y, 6, 0, Math.PI * 2);
          ctx.fillStyle =
            actor.amber > 0.5 ? `rgb(${AMBER})` : "rgb(180 190 205)";
          ctx.globalAlpha = actor.alpha;
          ctx.fill();
          ctx.globalAlpha = 1;
        }

        const topAt = at(p.x, p.y, actor.liftM + foot.h + 0.035);
        const hit: HitBox | null =
          actor.alpha > 0.3
            ? {
                key: actor.key,
                target: actor.target,
                tip: tipFor(actor),
                left: base.x - reachPx * 1.3,
                right: base.x + reachPx * 1.3,
                top: topAt.y - 10,
                bottom: base.y + reachPx * 0.6,
              }
            : null;
        if (hit) found.push(hit);

        // Its number, as in the photo's list.
        if (actor.number !== null) {
          ctx.font = "600 11px ui-monospace, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.globalAlpha = landed * actor.alpha;
          ctx.beginPath();
          ctx.arc(topAt.x, topAt.y, 9, 0, Math.PI * 2);
          ctx.fillStyle = p.ghost
            ? "rgb(8 15 28 / 0.6)"
            : "rgb(8 15 28 / 0.85)";
          ctx.fill();
          ctx.strokeStyle =
            p.ghost || pointed || p.className === focus
              ? `rgb(${SIGNAL} / 0.95)`
              : "rgb(230 240 250 / 0.8)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "rgb(240 246 252)";
          ctx.fillText(String(actor.number), topAt.x, topAt.y + 0.5);
          ctx.globalAlpha = 1;
        }
        if (actor.tag && actor.alpha > 0.05)
          tags.push({
            text: actor.tag,
            x: topAt.x,
            y: topAt.y,
            alpha: actor.alpha,
            hit,
            lit: pointed,
          });

        if (lit === actor.key && tipRef.current) {
          litSeen = true;
          tipRef.current.style.transform = `translate(${topAt.x}px, ${topAt.y - 16}px) translate(-50%, -100%)`;
        }
      }

      // What moved here, drawn over the objects so one on its path cannot hide it.
      const { trails: trailsNow, replay: replaying } = inputs.current;
      if (trailsNow.length > 0 && !replaying && arrivalStart !== null) {
        trailStart ??= Math.max(now, arrivalStart + arrivalMs(objects.length));
        const progress = motion ? (now - trailStart) / TRAIL_DRAW_MS : 1;
        if (progress < 1) moving = true;
        for (const trail of trailsNow) {
          const from = place(trail.from);
          const to = place(trail.to);
          const foot = TURNTABLE.classes[to.className]?.footprintM ?? {
            w: 0.06,
            d: 0.06,
          };
          drawMoveTrail(
            ctx,
            at,
            from,
            to,
            Math.max(0, Math.min(1, progress)),
            Math.min(Math.max(foot.w, foot.d) / 2, TRAIL_SPOT_MAX_M) * scale,
          );
        }
      }
      // The gone holograms' labels, over everything, kept inside the stage.
      ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      for (const tag of tags) {
        const w = ctx.measureText(tag.text).width + 12;
        const h = 18;
        const left = Math.max(4, Math.min(width - w - 4, tag.x - w / 2));
        const top = Math.max(4, tag.y - h - 4);
        ctx.globalAlpha = tag.alpha;
        ctx.fillStyle = "rgb(12 16 26 / 0.86)";
        ctx.fillRect(left, top, w, h);
        ctx.strokeStyle = `rgb(${AMBER} / ${tag.lit ? 1 : 0.8})`;
        ctx.lineWidth = tag.lit ? 1.5 : 1;
        ctx.strokeRect(left + 0.5, top + 0.5, w - 1, h - 1);
        ctx.fillStyle = `rgb(${AMBER})`;
        ctx.fillText(tag.text, left + 6, top + h / 2 + 0.5);
        ctx.globalAlpha = 1;
        if (tag.hit) {
          tag.hit.left = Math.min(tag.hit.left, left);
          tag.hit.right = Math.max(tag.hit.right, left + w);
          tag.hit.top = Math.min(tag.hit.top, top);
        }
      }
      hits.current = found;
      if (tipRef.current)
        tipRef.current.style.visibility = litSeen ? "" : "hidden";
      return moving;
    }

    function tick(now: number) {
      const dt = last ? now - last : 16;
      last = now;
      const goal = targetRef.current;
      const current = drawn.current ?? goal;
      const next = motion
        ? current + (goal - current) * (1 - Math.exp(-dt / EASE_MS))
        : goal;
      const settled = Math.abs(goal - next) < 0.05;
      drawn.current = settled ? goal : next;
      const moving = draw(drawn.current, now);
      const busy = !settled || moving;
      frame = busy ? requestAnimationFrame(tick) : 0;
      if (!busy) last = 0;
    }

    function request() {
      if (!frame) frame = requestAnimationFrame(tick);
    }
    redraw.current = request;

    const resize = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(wrap.clientWidth * dpr);
      canvas.height = Math.round(wrap.clientHeight * dpr);
      request();
    });
    resize.observe(wrap);
    request();
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      redraw.current = () => {};
    };
  }, [objects, image, footprints, motion]);

  function turnTo(deg: number) {
    targetRef.current = deg;
    setTarget(deg);
    redraw.current();
  }

  function point(hit: HitBox | null) {
    const key = hit?.key ?? null;
    if (hoveredRef.current === key) return;
    hoveredRef.current = key;
    setHovered(hit);
    redraw.current();
  }

  /** The object under a point in the stage, nearest the camera first. */
  function hitAt(x: number, y: number): HitBox | null {
    for (let i = hits.current.length - 1; i >= 0; i -= 1) {
      const hit = hits.current[i];
      if (x >= hit.left && x <= hit.right && y >= hit.top && y <= hit.bottom)
        return hit;
    }
    return null;
  }

  function openGone(id: string) {
    const entry = gone.find((g) => g.id === id);
    if (entry && onSelectPhoto) onSelectPhoto(entry.afterIndex);
  }

  // The replay: fetched on the first press only, then kept for this photo.
  function begin(next: ReplayPlan) {
    clock.current = { anchor: null, offset: 0, paused: false };
    setReplay({
      status: "on",
      plan: next,
      step: 0,
      animated: motion,
      playing: motion,
      done: false,
    });
  }

  async function startReplay() {
    if (!photos || !changes || !sessionId || !photoId) return;
    if (plan) {
      begin(plan);
      return;
    }
    replayAbort.current?.abort();
    const controller = new AbortController();
    replayAbort.current = controller;
    setReplay({ status: "loading" });
    const cache = sessionSnapshotCache(sessionId);
    cache.seed(photoId, objects);
    let entries: (readonly [string, SnapshotObject[] | null])[];
    try {
      entries = await Promise.all(
        replayPhotoIds(changes, photos).map(
          async (id) => [id, await cache.load(id, controller.signal)] as const,
        ),
      );
    } catch {
      // Cancelled: stopped, or the view went away.
      return;
    }
    const built = buildReplay(changes, photos, new Map(entries), image);
    if (!built) {
      setReplay({
        status: "failed",
        message:
          "The first photo's boxes could not be loaded, so the replay cannot start. Try again.",
      });
      return;
    }
    setPlan(built);
    begin(built);
  }

  function pause() {
    const c = clock.current;
    if (c.anchor !== null) c.offset += performance.now() - c.anchor;
    c.anchor = null;
    c.paused = true;
    setReplay((view) =>
      view.status === "on" ? { ...view, playing: false } : view,
    );
  }

  function resume() {
    clock.current.paused = false;
    clock.current.anchor = null;
    setReplay((view) =>
      view.status === "on" ? { ...view, playing: true } : view,
    );
    redraw.current();
  }

  function stop() {
    replayAbort.current?.abort();
    replayAbort.current = null;
    setReplay({ status: "off" });
    // The button that pressed this goes; the replay button stays.
    primaryRef.current?.focus();
  }

  function stepBy(delta: number) {
    setReplay((view) => {
      if (view.status !== "on") return view;
      const step = Math.max(
        0,
        Math.min(view.plan.steps.length, view.step + delta),
      );
      return { ...view, step, done: step === view.plan.steps.length };
    });
  }

  const drag = useRef<{
    x: number;
    y: number;
    from: number;
    moved: boolean;
  } | null>(null);
  const shown = Math.round(wrapDeg(target));
  const ghosts = objects.filter(
    (object) => object.confidence < GHOST_BELOW_CONFIDENCE,
  ).length;
  const stepping = replayOn !== null && !(replayOn.animated && motion);
  const lastStep = replayOn ? replayOn.plan.steps.length : 0;

  let primaryLabel = "▶ Replay changes";
  let primaryAction: () => void = () => void startReplay();
  if (replay.status === "loading") {
    primaryLabel = "Loading replay…";
    primaryAction = () => {};
  } else if (
    replayOn &&
    (stepping ? replayOn.step === lastStep : replayOn.done)
  ) {
    primaryLabel = "↻ Replay again";
    primaryAction = () => begin(replayOn.plan);
  } else if (replayOn && stepping) {
    primaryLabel = NEXT_STEP;
    primaryAction = () => stepBy(1);
  } else if (replayOn) {
    primaryLabel = replayOn.playing ? "❚❚ Pause" : "▶ Resume";
    primaryAction = replayOn.playing ? pause : resume;
  }
  const replayCaption = replayOn
    ? replayOn.step >= lastStep && (replayOn.done || stepping)
      ? `${stepCaption(replayOn.plan, lastStep)} ${endCaption(replayOn.plan)}`
      : stepCaption(replayOn.plan, replayOn.step)
    : replay.status === "loading"
      ? "Loading the boxes of the session's change photos…"
      : "";

  return (
    <figure className="stage-frame stage-frame-3d grid gap-2">
      <div className="stage-3d-box relative aspect-[16/10] w-full overflow-hidden rounded-[2px] border border-rule-strong">
        <div
          ref={wrapRef}
          role="slider"
          tabIndex={0}
          aria-label="Turn the 3D view"
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={shown}
          aria-valuetext={
            shown === 0
              ? "From the front, as the photo was taken"
              : `Turned ${shown} degrees from the photo's view`
          }
          className={`counter-3d absolute inset-0 touch-pan-y select-none ${
            hovered?.target.kind === "gone"
              ? "cursor-pointer"
              : "cursor-grab active:cursor-grabbing"
          }`}
          onPointerDown={(event) => {
            drag.current = {
              x: event.clientX,
              y: event.clientY,
              from: targetRef.current,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const held = drag.current;
            if (held) {
              const dx = event.clientX - held.x;
              const dy = event.clientY - held.y;
              if (!held.moved && Math.hypot(dx, dy) < CLICK_SLOP_PX) return;
              held.moved = true;
              turnTo(held.from + dx * DRAG_DEG_PER_PX);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            point(hitAt(event.clientX - rect.left, event.clientY - rect.top));
          }}
          onPointerUp={(event) => {
            const held = drag.current;
            drag.current = null;
            if (!held || held.moved) return;
            // A click, not a turn: a gone hologram opens where it was last seen.
            const rect = event.currentTarget.getBoundingClientRect();
            const hit = hitAt(
              event.clientX - rect.left,
              event.clientY - rect.top,
            );
            if (hit?.target.kind === "gone") openGone(hit.target.id);
          }}
          onPointerCancel={() => (drag.current = null)}
          onPointerLeave={() => point(null)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? KEY_STEP_DEG * 3 : KEY_STEP_DEG;
            if (event.key === "ArrowLeft" || event.key === "ArrowDown")
              turnTo(targetRef.current - step);
            else if (event.key === "ArrowRight" || event.key === "ArrowUp")
              turnTo(targetRef.current + step);
            else if (event.key === "Home") turnTo(0);
            else return;
            event.preventDefault();
          }}
        >
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="absolute inset-0 size-full"
          />
          {failed ? (
            <p className="absolute inset-x-0 bottom-3 text-center text-sm text-[oklch(0.8_0.02_240)]">
              The 3D view could not be drawn here. The list below still has
              every object.
            </p>
          ) : null}
          <p
            aria-hidden="true"
            className="console-label stage-3d-label pointer-events-none absolute top-2 left-3 tabular"
          >
            3D · {shown === 0 ? "photo's view" : `${shown}°`}
          </p>
          {replayOn ? (
            <p
              aria-hidden="true"
              className="console-label stage-3d-label pointer-events-none absolute top-7 left-3 tabular sm:top-2 sm:right-3 sm:left-auto"
            >
              Replay ·{" "}
              {replayOn.step === 0
                ? "start"
                : `change ${replayOn.step} of ${lastStep}`}
            </p>
          ) : null}
        </div>
        <div
          ref={tipRef}
          aria-hidden="true"
          className="stage-3d-tip pointer-events-none absolute top-0 left-0 tabular"
          hidden={hovered === null}
        >
          {hovered?.tip}
        </div>
      </div>
      {/* Under the stage on phones; from lg, over its dark foot, so the
          figure keeps its height (app/renders.css). */}
      <div className="stage-3d-dock flex flex-col items-start gap-2">
        <p aria-live="polite" className="stage-3d-caption text-sm empty:hidden">
          {replayCaption}
        </p>
        {replay.status === "failed" ? (
          <p role="alert" className="stage-3d-caption text-sm">
            {replay.message}
          </p>
        ) : null}
        {!replayOn && goneList.length > 0 ? (
          <div className="stage-3d-gone-list flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {goneReady ? (
              <>
                <span className="stage-3d-caption font-medium">
                  Taken away earlier:
                </span>
                <ul className="flex flex-wrap gap-2">
                  {gone.map((entry) => (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className="stage-3d-gone"
                        title={`${goneText(entry.change)}. Open the photo where it was last seen.`}
                        onClick={() => onSelectPhoto?.(entry.afterIndex)}
                        onFocus={() => setListPoint(entry.id)}
                        onBlur={() => setListPoint(null)}
                        onPointerEnter={() => setListPoint(entry.id)}
                        onPointerLeave={() => setListPoint(null)}
                      >
                        <span
                          aria-hidden="true"
                          className="stage-3d-gone-mark"
                        />
                        {entry.reason ? (
                          // Not on the stage, so the whole sentence is shown.
                          <span>
                            {goneText(entry.change)} (
                            {missingText(entry.reason, entry.change.class_name)}
                            )
                          </span>
                        ) : (
                          // On the stage with its interval label, so the
                          // chip names it; the sentence is still read out.
                          <span>
                            <span aria-hidden="true">
                              {entry.change.class_name}
                            </span>
                            <span className="sr-only">
                              {goneText(entry.change)}
                            </span>
                          </span>
                        )}
                        <span className="stage-3d-gone-photo tabular whitespace-nowrap">
                          <span className="sr-only">
                            . Open the photo where it was last seen,
                          </span>{" "}
                          <span aria-hidden="true">· </span>photo{" "}
                          {entry.afterIndex + 1}
                          <span aria-hidden="true"> ↗</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <span aria-live="polite" className="stage-3d-caption">
                Finding where what was taken away earlier was last seen…
              </span>
            )}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="view-turn"
          onClick={() => turnTo(targetRef.current - 45)}
        >
          ↺ Turn left
        </button>
        <button
          type="button"
          className="view-turn"
          onClick={() => turnTo(targetRef.current + 45)}
        >
          Turn right ↻
        </button>
        <button
          type="button"
          className="view-turn"
          disabled={shown === 0}
          onClick={() => turnTo(Math.round(targetRef.current / 360) * 360)}
        >
          Photo&apos;s view
        </button>
        {hasChanges ? (
          <div
            role="group"
            aria-label="Replay the session's changes"
            className="flex flex-wrap items-center gap-2 sm:ml-auto"
          >
            {stepping && replayOn ? (
              <button
                key="previous"
                type="button"
                className="view-turn view-step"
                aria-label="Previous step"
                title="Previous step"
                aria-disabled={replayOn.step === 0}
                onClick={() => {
                  if (replayOn.step > 0) stepBy(-1);
                }}
              >
                <span aria-hidden="true">←</span>
              </button>
            ) : null}
            <button
              key="primary"
              ref={primaryRef}
              type="button"
              className={`view-turn view-replay${primaryLabel === NEXT_STEP ? " view-step" : ""}`}
              aria-label={primaryLabel === NEXT_STEP ? "Next step" : undefined}
              title={primaryLabel === NEXT_STEP ? "Next step" : undefined}
              aria-disabled={replay.status === "loading"}
              onClick={primaryAction}
            >
              {primaryLabel === NEXT_STEP ? (
                <span aria-hidden="true">→</span>
              ) : (
                primaryLabel
              )}
            </button>
            {replayOn || replay.status === "loading" ? (
              <button
                key="stop"
                type="button"
                className="view-turn"
                onClick={stop}
              >
                {replayOn && (replayOn.done || stepping)
                  ? "✕ End replay"
                  : "■ Stop"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <figcaption className="text-xs text-graphite">
        Rendered models on an illustrated counter, not the photo: choose
        Detections to see the photo itself.
        {replayOn
          ? " Replay: the first photo's detections, then each confirmed change in order, placed by the boxes of its two photos (ringed: put down; amber: taken away), so places are approximate; a change the boxes cannot place is told, not drawn."
          : ` Each object stands where its box sits in the photo, so places are approximate and turns are not known${
              ghosts > 0
                ? `; the ${ghosts === 1 ? "cyan hologram is a detection" : `${ghosts} cyan holograms are detections`} under ${Math.round(GHOST_BELOW_CONFIDENCE * 100)}%`
                : ""
            }.${
              gone.some((entry) => entry.objects.length > 0)
                ? " Amber: taken away earlier by a confirmed change, where last seen; what is only not detected here is not drawn."
                : ""
            } Point at an object to name it; numbers match the list.`}
      </figcaption>
    </figure>
  );
}
