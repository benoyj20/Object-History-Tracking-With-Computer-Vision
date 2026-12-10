import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * The console palette's contrast, read straight from app/globals.css so a token
 * change that makes text unreadable fails here rather than in a browser check.
 * WCAG 2 contrast: 4.5:1 for text, 3:1 for UI lines and large text.
 */

const css = readFileSync(
  new URL("../app/globals.css", import.meta.url),
  "utf8",
);

function rootTokens(source: string): Map<string, string> {
  const block = /:root\s*\{([^}]*)\}/.exec(source);
  assert.ok(block, "globals.css has a :root block");
  const tokens = new Map<string, string>();
  for (const match of block[1].matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

type Rgb = [number, number, number];

function linearFromSrgb(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

/** Linear-light sRGB of an opaque `#rrggbb` or `oklch(L C h)` value. */
function linearRgb(value: string): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
      linearFromSrgb(c / 255),
    ) as Rgb;
  }
  const oklch = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  assert.ok(oklch, `opaque colour expected, got ${value}`);
  const [lightness, chroma, hueDeg] = oklch.slice(1).map(Number);
  const hue = (hueDeg * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (c: number) => Math.min(1, Math.max(0, c));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function luminance(value: string): number {
  const [r, g, b] = linearRgb(value);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [hi, lo] = [luminance(foreground), luminance(background)].sort(
    (x, y) => y - x,
  );
  return (hi + 0.05) / (lo + 0.05);
}

const tokens = rootTokens(css);
function token(name: string): string {
  const value = tokens.get(name);
  assert.ok(value, `--${name} is defined in :root`);
  return value;
}

const BACKGROUNDS = ["stone", "surface", "sunken"];
const TEXT = ["ink", "graphite", "signal", "warn", "danger"];
const CLASSES = ["cup", "glass", "plate", "fork", "knife", "spoon"];

test("the console is dark only", () => {
  assert.match(css, /color-scheme:\s*dark/);
  assert.doesNotMatch(css, /prefers-color-scheme/);
  assert.ok(luminance(token("stone")) < luminance(token("ink")));
});

test("text tokens read at 4.5:1 on every background", () => {
  for (const background of BACKGROUNDS) {
    for (const text of TEXT) {
      const ratio = contrast(token(text), token(background));
      assert.ok(ratio >= 4.5, `${text} on ${background}: ${ratio.toFixed(2)}`);
    }
  }
});

test("class colours read on the page and carry their glyph", () => {
  for (const name of CLASSES) {
    const colour = token(`class-${name}`);
    const onGlyph = contrast(token("glyph-ink"), colour);
    assert.ok(onGlyph >= 4.5, `glyph on ${name}: ${onGlyph.toFixed(2)}`);
    const onPage = contrast(colour, token("stone"));
    assert.ok(onPage >= 4.5, `${name} on stone: ${onPage.toFixed(2)}`);
  }
});

test("lines and focus stand out at 3:1", () => {
  for (const name of ["rule-strong", "focus"]) {
    const ratio = contrast(token(name), token("stone"));
    assert.ok(ratio >= 3, `${name} on stone: ${ratio.toFixed(2)}`);
  }
});
