import { photoList } from "./count-strip";
import { capitalise, classPlural, regionLabel } from "./format";
import { standingPoint, type Move } from "./moves";
import type { SessionBoxes } from "./session-boxes";

/*
 * Where one class's boxes sat across a session's photos, as a density grid
 * over the first photo and as words. Only boxes the service returned are
 * used. With camera correction, boxes are the service's mapping into the first
 * photo's frame; photos it could not align are left out and counted, never
 * placed by guesswork.
 */

export type DensityMode = "areas" | "centres";

/** A box as fractions of the frame it is drawn in. */
export interface FramedBox {
  className: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FramedPhoto {
  /** Zero-based position in the session. */
  photoIndex: number;
  boxes: FramedBox[];
}

export interface Framing {
  /** Photos whose boxes are drawn, in the first photo's frame when `aligned`. */
  photos: FramedPhoto[];
  /** Photo indexes the camera correction could not align; they are left out. */
  notAligned: number[];
  /** Photo indexes the history has no size (and so no boxes) for. */
  sizeUnknown: number[];
  aligned: boolean;
  photoCount: number;
}

/** Splits the service's response into drawable photos and the ones left out. */
export function framePhotos(data: SessionBoxes): Framing {
  const photos: FramedPhoto[] = [];
  const notAligned: number[] = [];
  const sizeUnknown: number[] = [];
  for (const entry of data.photos) {
    if (entry.width_px === 0 || entry.height_px === 0) {
      sizeUnknown.push(entry.photo_index);
      continue;
    }
    if (data.aligned) {
      const mapped = entry.reference_boxes;
      if (entry.aligned !== true || mapped === null) {
        notAligned.push(entry.photo_index);
        continue;
      }
      photos.push({
        photoIndex: entry.photo_index,
        boxes: entry.objects.map((item, i) => ({
          className: item.class_name,
          ...mapped[i],
        })),
      });
    } else {
      photos.push({
        photoIndex: entry.photo_index,
        boxes: entry.objects.map((item) => ({
          className: item.class_name,
          ...item.box,
        })),
      });
    }
  }
  return {
    photos,
    notAligned,
    sizeUnknown,
    aligned: data.aligned,
    photoCount: data.photos.length,
  };
}

/** One recorded move drawn in the framing: from and to where the object stood. */
export interface FramedMove {
  key: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
  /** The recorded move, for its times and photos. */
  move: Move;
}

/**
 * One class's recorded moves in the framing's frame, oldest first (so they can
 * be numbered in time order), each from the standing point of the box it left
 * to that of the box it arrived as. A move whose
 * photos are not drawn (not aligned, size unknown) is left out and counted,
 * never placed by guesswork.
 */
export function framedMoves(
  framing: Framing,
  moves: readonly Move[],
  className: string,
): { paths: FramedMove[]; leftOut: number } {
  const byIndex = new Map(framing.photos.map((p) => [p.photoIndex, p]));
  const boxAt = (photoIndex: number, box: number) => {
    const found = byIndex.get(photoIndex)?.boxes[box];
    return found?.className === className ? found : undefined;
  };
  const paths: FramedMove[] = [];
  let leftOut = 0;
  for (const move of moves) {
    if (move.class_name !== className) continue;
    const from = boxAt(move.before.photo_index, move.before.box);
    const to = boxAt(move.after.photo_index, move.after.box);
    if (from === undefined || to === undefined) {
      leftOut += 1;
      continue;
    }
    paths.push({
      key: `${move.before.photo_index}:${move.before.box}→${move.after.photo_index}:${move.after.box}`,
      from: standingPoint(from),
      to: standingPoint(to),
      move,
    });
  }
  paths.sort(
    (a, b) =>
      a.move.after.photo_index - b.move.after.photo_index ||
      a.move.before.photo_index - b.move.before.photo_index,
  );
  return { paths, leftOut };
}

/** A map label's numbers: each this wide, this many to a row, in a ring this
 * thick, kept this far from the next label. Matches the badges' styling. */
export const LABEL_NUMBER_PX = 18;
export const LABEL_ROW_PX = 16;
export const LABELS_PER_ROW = 4;
export const LABEL_RING_PX = 4;
const LABEL_GAP_PX = 2;

/** A badge's size for `count` numbers, wrapping after LABELS_PER_ROW. */
export function labelSize(count: number): { width: number; height: number } {
  return {
    width: Math.min(count, LABELS_PER_ROW) * LABEL_NUMBER_PX + LABEL_RING_PX,
    height: Math.ceil(count / LABELS_PER_ROW) * LABEL_ROW_PX + LABEL_RING_PX,
  };
}

/** Labels drawn together as one badge, centred where the first would sit. */
export interface LabelCluster {
  x: number;
  y: number;
  /** Indexes into the points, in order. */
  members: number[];
}

/**
 * Groups numbered labels (points as fractions of a frame `frame.width` by
 * `frame.height` pixels) whose badges would cover each other, so several
 * moves from one spot read "1 3 5" instead of a pile. A merged badge grows,
 * so merging repeats until no two badges touch. Order-preserving: a badge
 * keeps its first label's spot and lists its numbers in order.
 */
export function clusterLabels(
  points: readonly { x: number; y: number }[],
  frame: { width: number; height: number },
): LabelCluster[] {
  let clusters: LabelCluster[] = points.map((point, index) => ({
    x: point.x,
    y: point.y,
    members: [index],
  }));
  const touch = (a: LabelCluster, b: LabelCluster) => {
    const sizeA = labelSize(a.members.length);
    const sizeB = labelSize(b.members.length);
    return (
      Math.abs(a.x - b.x) * frame.width <
        (sizeA.width + sizeB.width) / 2 + LABEL_GAP_PX &&
      Math.abs(a.y - b.y) * frame.height <
        (sizeA.height + sizeB.height) / 2 + LABEL_GAP_PX
    );
  };
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < clusters.length && !merged; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        if (!touch(clusters[i], clusters[j])) continue;
        const members = [...clusters[i].members, ...clusters[j].members].sort(
          (a, b) => a - b,
        );
        const first = points[members[0]];
        const joined = { x: first.x, y: first.y, members };
        clusters = clusters.flatMap((cluster, k) =>
          k === i ? [joined] : k === j ? [] : [cluster],
        );
        merged = true;
        break;
      }
    }
  }
  return clusters.sort((a, b) => a.members[0] - b.members[0]);
}

/**
 * Classes with at least one drawn box, ordered by how many of the session's
 * photos saw them (then by name). The order counts every photo, drawn or not,
 * so it stays put when camera correction leaves some photos out.
 */
export function classesIn(framing: Framing, data: SessionBoxes): string[] {
  const drawn = new Set(
    framing.photos.flatMap((photo) => photo.boxes.map((box) => box.className)),
  );
  const photosWith = new Map<string, number>();
  for (const entry of data.photos) {
    for (const name of new Set(entry.objects.map((item) => item.class_name))) {
      if (drawn.has(name))
        photosWith.set(name, (photosWith.get(name) ?? 0) + 1);
    }
  }
  return [...photosWith.entries()]
    .sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
    .map(([name]) => name);
}

/** Density cells across the frame's width; rows follow the aspect ratio. */
export const GRID_COLUMNS = 48;
/** Gaussian blur, in cells, so a few boxes read as a soft patch, not a grid. */
export const BLUR_SIGMA_CELLS = 1.2;

export interface Grid {
  columns: number;
  rows: number;
}

/** A grid of roughly square cells for a frame of `aspect` (width / height). */
export function gridFor(aspect: number, columns = GRID_COLUMNS): Grid {
  const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
  return { columns, rows: Math.max(1, Math.round(columns / safe)) };
}

export interface Density {
  grid: Grid;
  /** Row-major, scaled so the densest cell is 1; all 0 when nothing was drawn. */
  values: number[];
  /** Boxes of the class that were drawn (at least partly inside the frame). */
  drawnBoxes: number;
  /** Boxes of the class lying wholly outside the frame (after camera correction). */
  outsideBoxes: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Accumulates one class's boxes over the photos: `areas` adds each box's
 * coverage of every cell (so a cell's value is how many boxes covered it),
 * `centres` adds 1 at each box centre. Then blurs and scales to 0–1.
 */
export function classDensity(
  framing: Framing,
  className: string,
  grid: Grid,
  mode: DensityMode = "areas",
  sigmaCells = BLUR_SIGMA_CELLS,
): Density {
  const { columns, rows } = grid;
  const raw = new Array<number>(columns * rows).fill(0);
  let drawnBoxes = 0;
  let outsideBoxes = 0;
  for (const photo of framing.photos) {
    for (const box of photo.boxes) {
      if (box.className !== className) continue;
      const centreX = (box.left + box.right) / 2;
      const centreY = (box.top + box.bottom) / 2;
      const centreInFrame = regionOf(centreX, centreY) !== null;
      const left = clamp01(box.left);
      const right = clamp01(box.right);
      const top = clamp01(box.top);
      const bottom = clamp01(box.bottom);
      if (mode === "areas" && right > left && bottom > top) {
        addArea(raw, grid, left, top, right, bottom);
      } else if (centreInFrame) {
        // Centres mode, or a box with no area: count it at its centre.
        addPoint(raw, grid, centreX, centreY);
      } else {
        outsideBoxes += 1;
        continue;
      }
      drawnBoxes += 1;
    }
  }
  const blurred = blur(raw, grid, sigmaCells);
  const max = Math.max(0, ...blurred);
  return {
    grid,
    values: max > 0 ? blurred.map((value) => value / max) : blurred,
    drawnBoxes,
    outsideBoxes,
  };
}

function addPoint(raw: number[], grid: Grid, x: number, y: number) {
  const column = Math.min(grid.columns - 1, Math.floor(x * grid.columns));
  const row = Math.min(grid.rows - 1, Math.floor(y * grid.rows));
  raw[row * grid.columns + column] += 1;
}

/** Adds the fraction of each cell the box covers. */
function addArea(
  raw: number[],
  grid: Grid,
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  const { columns, rows } = grid;
  const x0 = left * columns;
  const x1 = right * columns;
  const y0 = top * rows;
  const y1 = bottom * rows;
  for (let row = Math.floor(y0); row < Math.min(rows, Math.ceil(y1)); row++) {
    const coverY = Math.min(y1, row + 1) - Math.max(y0, row);
    for (
      let column = Math.floor(x0);
      column < Math.min(columns, Math.ceil(x1));
      column++
    ) {
      const coverX = Math.min(x1, column + 1) - Math.max(x0, column);
      raw[row * columns + column] += coverX * coverY;
    }
  }
}

function gaussianKernel(sigma: number): number[] {
  if (sigma <= 0) return [1];
  const radius = Math.ceil(sigma * 3);
  const weights = Array.from({ length: 2 * radius + 1 }, (_, i) =>
    Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)),
  );
  const total = weights.reduce((sum, w) => sum + w, 0);
  return weights.map((w) => w / total);
}

/**
 * Separable Gaussian blur. Cells past the edge count as empty, so density
 * near an edge fades rather than piling up.
 */
export function blur(
  values: number[],
  grid: Grid,
  sigmaCells: number,
): number[] {
  const { columns, rows } = grid;
  const kernel = gaussianKernel(sigmaCells);
  const radius = (kernel.length - 1) / 2;
  const across = new Array<number>(values.length).fill(0);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const c = column + k;
        if (c >= 0 && c < columns)
          sum += values[row * columns + c] * kernel[k + radius];
      }
      across[row * columns + column] = sum;
    }
  }
  const out = new Array<number>(values.length).fill(0);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const r = row + k;
        if (r >= 0 && r < rows)
          sum += across[r * columns + column] * kernel[k + radius];
      }
      out[row * columns + column] = sum;
    }
  }
  return out;
}

/*
 * Regions use the service's rule (objhist_assistant/spatial.py): the frame in
 * thirds across and down, named "<top|middle|bottom> <left|centre|right>"
 * from where a box's centre falls, in image directions.
 */
const VERTICAL = ["top", "middle", "bottom"] as const;
const HORIZONTAL = ["left", "centre", "right"] as const;
export const OUTSIDE_VIEW = "outside the first photo's view";

function third(fraction: number): 0 | 1 | 2 {
  if (fraction < 1 / 3) return 0;
  if (fraction < 2 / 3) return 1;
  return 2;
}

/** The region of a centre, or null when it lies outside the frame. */
/** A region in a sentence: "at middle left", but "at the centre". */
function placeName(region: string): string {
  const label = regionLabel(region);
  return label === "centre" ? "the centre" : label;
}

export function regionOf(x: number, y: number): string | null {
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return `${VERTICAL[third(y)]} ${HORIZONTAL[third(x)]}`;
}

/** Reading order (top left first), for breaking ties between regions. */
function regionOrder(region: string): number {
  if (region === OUTSIDE_VIEW) return 9;
  const [vertical, horizontal] = region.split(" ");
  return (
    VERTICAL.indexOf(vertical as (typeof VERTICAL)[number]) * 3 +
    HORIZONTAL.indexOf(horizontal as (typeof HORIZONTAL)[number])
  );
}

export interface RegionCount {
  region: string;
  /** Photos with at least one box of the class there. */
  photos: number;
}

export interface PlacementSummary {
  className: string;
  /** Photos drawn (aligned ones only, with camera correction). */
  photosConsidered: number;
  photosWithClass: number;
  /** Most photos first; ties in reading order. */
  regions: RegionCount[];
}

export function placementSummary(
  framing: Framing,
  className: string,
): PlacementSummary {
  const counts = new Map<string, number>();
  let photosWithClass = 0;
  for (const photo of framing.photos) {
    const regions = new Set<string>();
    for (const box of photo.boxes) {
      if (box.className !== className) continue;
      regions.add(
        regionOf((box.left + box.right) / 2, (box.top + box.bottom) / 2) ??
          OUTSIDE_VIEW,
      );
    }
    if (regions.size > 0) photosWithClass += 1;
    for (const region of regions) {
      counts.set(region, (counts.get(region) ?? 0) + 1);
    }
  }
  const regions = [...counts.entries()]
    .map(([region, photos]) => ({ region, photos }))
    .sort(
      (a, b) =>
        b.photos - a.photos || regionOrder(a.region) - regionOrder(b.region),
    );
  return {
    className,
    photosConsidered: framing.photos.length,
    photosWithClass,
    regions,
  };
}

/** Regions named in the sentence; the rest are summed up. */
export const REGIONS_NAMED = 3;

function photosText(count: number): string {
  return `${count} ${count === 1 ? "photo" : "photos"}`;
}

function listText(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * "Cups were seen at middle left in 9 of 10 photos and top centre in 3."
 * A photo with two cups in one region counts once for it, so the photo counts
 * can add up to more than the photos considered.
 */
export function describePlacement(summary: PlacementSummary): string {
  const name = capitalise(classPlural(summary.className));
  const total = summary.photosConsidered;
  if (total === 0)
    return `No photos to place ${classPlural(summary.className)} in.`;
  if (summary.photosWithClass === 0) {
    return `${name} were not detected in any of the ${photosText(total)}.`;
  }
  // Outside the first photo's view is not a place on the counter: said
  // apart, after the places.
  const places = summary.regions.filter((r) => r.region !== OUTSIDE_VIEW);
  const outside =
    summary.regions.find((r) => r.region === OUTSIDE_VIEW)?.photos ?? 0;
  const outsideText =
    outside > 0
      ? ` In ${outside} of ${photosText(total)} they were outside what the first photo shows.`
      : "";
  if (places.length === 0)
    return `${name} were seen only outside what the first photo shows, in ${outside} of ${photosText(total)}.`;
  // One place more than the named ones is named too: "1 other place" would
  // hide it to save no words.
  const named =
    places.length === REGIONS_NAMED + 1
      ? places
      : places.slice(0, REGIONS_NAMED);
  const rest = places.length - named.length;
  const allPhotos = summary.photosWithClass === total;
  const parts = named.map(({ region, photos }, i) =>
    i === 0 && allPhotos
      ? `${placeName(region)} in ${photos} of ${photosText(total)}`
      : `${placeName(region)} in ${photos}`,
  );
  if (rest > 0) parts.push(`${rest} other ${rest === 1 ? "place" : "places"}`);
  const where = `at ${listText(parts)}`;
  // Two of a class in different places put one photo under both, so the
  // numbers can add up to more than the photos: say so rather than let
  // them read as shares.
  const counted = summary.regions.reduce((sum, r) => sum + r.photos, 0);
  const overlap =
    counted > summary.photosWithClass
      ? ` A photo with ${classPlural(summary.className)} in more than one place counts for each.`
      : "";
  return allPhotos
    ? `${name} were seen ${where}.${outsideText}${overlap}`
    : `${name} were seen in ${summary.photosWithClass} of ${photosText(total)}: ${where}.${outsideText}${overlap}`;
}

/** What was left out of the drawing, in words; empty when nothing was. */
export function describeLeftOut(framing: Framing): string[] {
  const notes: string[] = [];
  if (framing.notAligned.length > 0) {
    const n = framing.notAligned.length;
    notes.push(
      `${photosText(n)} of ${framing.photoCount} could not be aligned with the first photo and ${n === 1 ? "is" : "are"} left out (${photoList(framing.notAligned)}).`,
    );
  }
  if (framing.sizeUnknown.length > 0) {
    const n = framing.sizeUnknown.length;
    notes.push(
      `${photosText(n)} ${n === 1 ? "has" : "have"} no recorded size and ${n === 1 ? "is" : "are"} left out (${photoList(framing.sizeUnknown)}).`,
    );
  }
  return notes;
}
