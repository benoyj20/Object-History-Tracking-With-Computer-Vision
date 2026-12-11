import "react";

/*
 * Custom properties the components set inline. `--order` staggers entrance
 * animations (see `.enter-lane` and friends in app/globals.css);
 * `--draw-delay` and `--write-delay` stagger the landing page's marks
 * (app/landing.css). The console's (app/console.css): `--reveal-delay`
 * staggers scroll reveals, `--chars` and `--type-delay` pace a readout typing
 * in, `--line` orders the boot lines, `--scan-ms` and `--scan-delay` time the
 * hero scan, and `--at` is a box's share of the stage the beam must cross
 * before it appears. The journey's (app/journey.css): `--void` is the
 * assembly's rendered background colour, and `--sweep-ms` how long the
 * video section's playhead takes to cross its minute. `--spot-class` is the
 * class colour a "How long here?" strip fills with, and `--stage-ratio` the
 * photo's width over height, for fitting it to the console, and
 * `--meter-colour` a confidence meter's fill (app/console-layout.css).
 * `--move-ink` is the class colour of an object that moved (app/renders.css).
 */
declare module "react" {
  interface CSSProperties {
    "--order"?: number;
    "--draw-delay"?: string;
    "--write-delay"?: string;
    "--reveal-delay"?: string;
    "--chars"?: number;
    "--type-delay"?: string;
    "--line"?: number;
    "--scan-ms"?: string;
    "--scan-delay"?: string;
    "--at"?: number;
    "--void"?: string;
    "--sweep-ms"?: string;
    "--spot-class"?: string;
    "--stage-ratio"?: number;
    "--meter-colour"?: string;
    "--move-ink"?: string;
  }
}
