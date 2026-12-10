/*
 * The synthetic demo history's morning session (drawn photos, nothing real), exported
 * for the landing page by the history service's demo data: photo times, the detector's
 * boxes as fractions of the image, and the counter's confirmed changes. Regenerate it
 * from `python -m objhist_service.demo` output; never hand-edit the numbers.
 */

export interface DemoBox {
  className: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DemoPhoto {
  src: string;
  time: string;
  iso: string;
  boxes: DemoBox[];
}

export interface DemoChange {
  className: string;
  change: "added" | "removed";
  before: number;
  after: number;
  /** Last photo with the old count. */
  fromIndex: number;
  /** First photo with the new count. */
  toIndex: number;
}

export const DEMO_ASPECT = 1600 / 1200;

export const DEMO_PHOTOS: DemoPhoto[] = [
  {
    src: "/demo/counter-01.webp",
    time: "9:00 am",
    iso: "2026-12-01T09:00:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1375,
        y: 0.275,
        w: 0.1313,
        h: 0.1917,
      },
      {
        className: "cup",
        x: 0.3144,
        y: 0.2108,
        w: 0.125,
        h: 0.1808,
      },
      {
        className: "plate",
        x: 0.4756,
        y: 0.4342,
        w: 0.2625,
        h: 0.3158,
      },
      {
        className: "glass",
        x: 0.7775,
        y: 0.195,
        w: 0.0938,
        h: 0.2217,
      },
      {
        className: "fork",
        x: 0.2637,
        y: 0.585,
        w: 0.05,
        h: 0.2983,
      },
      {
        className: "knife",
        x: 0.35,
        y: 0.575,
        w: 0.0437,
        h: 0.325,
      },
    ],
  },
  {
    src: "/demo/counter-02.webp",
    time: "9:06 am",
    iso: "2026-12-01T09:06:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1388,
        y: 0.2767,
        w: 0.1313,
        h: 0.19,
      },
      {
        className: "cup",
        x: 0.3125,
        y: 0.2083,
        w: 0.125,
        h: 0.1833,
      },
      {
        className: "plate",
        x: 0.4769,
        y: 0.4358,
        w: 0.2625,
        h: 0.3142,
      },
      {
        className: "glass",
        x: 0.7756,
        y: 0.1925,
        w: 0.0938,
        h: 0.2242,
      },
      {
        className: "fork",
        x: 0.265,
        y: 0.5867,
        w: 0.05,
        h: 0.2967,
      },
      {
        className: "knife",
        x: 0.3513,
        y: 0.5767,
        w: 0.0437,
        h: 0.3233,
      },
    ],
  },
  {
    src: "/demo/counter-03.webp",
    time: "9:12 am",
    iso: "2026-12-01T09:12:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.14,
        y: 0.2783,
        w: 0.1313,
        h: 0.1883,
      },
      {
        className: "cup",
        x: 0.3137,
        y: 0.21,
        w: 0.125,
        h: 0.1817,
      },
      {
        className: "plate",
        x: 0.475,
        y: 0.4333,
        w: 0.2625,
        h: 0.3167,
      },
      {
        className: "glass",
        x: 0.7769,
        y: 0.1942,
        w: 0.0938,
        h: 0.2225,
      },
      {
        className: "fork",
        x: 0.2631,
        y: 0.5842,
        w: 0.05,
        h: 0.2992,
      },
      {
        className: "knife",
        x: 0.3525,
        y: 0.5783,
        w: 0.0437,
        h: 0.3217,
      },
    ],
  },
  {
    src: "/demo/counter-04.webp",
    time: "9:18 am",
    iso: "2026-12-01T09:18:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1381,
        y: 0.2758,
        w: 0.1313,
        h: 0.1908,
      },
      {
        className: "plate",
        x: 0.4775,
        y: 0.4367,
        w: 0.2625,
        h: 0.3133,
      },
      {
        className: "glass",
        x: 0.7762,
        y: 0.1933,
        w: 0.0938,
        h: 0.2233,
      },
      {
        className: "fork",
        x: 0.2625,
        y: 0.5833,
        w: 0.05,
        h: 0.3,
      },
      {
        className: "knife",
        x: 0.3519,
        y: 0.5775,
        w: 0.0437,
        h: 0.3225,
      },
    ],
  },
  {
    src: "/demo/counter-05.webp",
    time: "9:24 am",
    iso: "2026-12-01T09:24:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1394,
        y: 0.2775,
        w: 0.1313,
        h: 0.1892,
      },
      {
        className: "plate",
        x: 0.4756,
        y: 0.4342,
        w: 0.2625,
        h: 0.3158,
      },
      {
        className: "glass",
        x: 0.7775,
        y: 0.195,
        w: 0.0938,
        h: 0.2217,
      },
      {
        className: "fork",
        x: 0.2637,
        y: 0.585,
        w: 0.05,
        h: 0.2983,
      },
      {
        className: "knife",
        x: 0.35,
        y: 0.575,
        w: 0.0437,
        h: 0.325,
      },
    ],
  },
  {
    src: "/demo/counter-06.webp",
    time: "9:30 am",
    iso: "2026-12-01T09:30:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1375,
        y: 0.275,
        w: 0.1313,
        h: 0.1917,
      },
      {
        className: "plate",
        x: 0.4769,
        y: 0.4358,
        w: 0.2625,
        h: 0.3142,
      },
      {
        className: "glass",
        x: 0.7756,
        y: 0.1925,
        w: 0.0938,
        h: 0.2242,
      },
      {
        className: "fork",
        x: 0.265,
        y: 0.5867,
        w: 0.05,
        h: 0.2967,
      },
      {
        className: "knife",
        x: 0.3513,
        y: 0.5767,
        w: 0.0437,
        h: 0.3233,
      },
    ],
  },
  {
    src: "/demo/counter-07.webp",
    time: "9:36 am",
    iso: "2026-12-01T09:36:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1388,
        y: 0.2767,
        w: 0.1313,
        h: 0.19,
      },
      {
        className: "plate",
        x: 0.475,
        y: 0.4333,
        w: 0.2625,
        h: 0.3167,
      },
      {
        className: "glass",
        x: 0.7769,
        y: 0.1942,
        w: 0.0938,
        h: 0.2225,
      },
      {
        className: "fork",
        x: 0.2631,
        y: 0.5842,
        w: 0.05,
        h: 0.2992,
      },
      {
        className: "knife",
        x: 0.3525,
        y: 0.5783,
        w: 0.0437,
        h: 0.3217,
      },
      {
        className: "spoon",
        x: 0.8325,
        y: 0.535,
        w: 0.0563,
        h: 0.315,
      },
    ],
  },
  {
    src: "/demo/counter-08.webp",
    time: "9:42 am",
    iso: "2026-12-01T09:42:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.14,
        y: 0.2783,
        w: 0.1313,
        h: 0.1883,
      },
      {
        className: "plate",
        x: 0.4763,
        y: 0.435,
        w: 0.2625,
        h: 0.315,
      },
      {
        className: "glass",
        x: 0.775,
        y: 0.1917,
        w: 0.0938,
        h: 0.225,
      },
      {
        className: "fork",
        x: 0.2644,
        y: 0.5858,
        w: 0.05,
        h: 0.2975,
      },
      {
        className: "knife",
        x: 0.3506,
        y: 0.5758,
        w: 0.0437,
        h: 0.3242,
      },
      {
        className: "spoon",
        x: 0.8337,
        y: 0.5367,
        w: 0.0563,
        h: 0.3133,
      },
    ],
  },
  {
    src: "/demo/counter-09.webp",
    time: "9:48 am",
    iso: "2026-12-01T09:48:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1381,
        y: 0.2758,
        w: 0.1313,
        h: 0.1908,
      },
      {
        className: "plate",
        x: 0.4775,
        y: 0.4367,
        w: 0.2625,
        h: 0.3133,
      },
      {
        className: "glass",
        x: 0.7762,
        y: 0.1933,
        w: 0.0938,
        h: 0.2233,
      },
      {
        className: "fork",
        x: 0.2625,
        y: 0.5833,
        w: 0.05,
        h: 0.3,
      },
      {
        className: "spoon",
        x: 0.8331,
        y: 0.5358,
        w: 0.0563,
        h: 0.3142,
      },
    ],
  },
  {
    src: "/demo/counter-10.webp",
    time: "9:54 am",
    iso: "2026-12-01T09:54:00-05:00",
    boxes: [
      {
        className: "cup",
        x: 0.1394,
        y: 0.2775,
        w: 0.1313,
        h: 0.1892,
      },
      {
        className: "plate",
        x: 0.4756,
        y: 0.4342,
        w: 0.2625,
        h: 0.3158,
      },
      {
        className: "glass",
        x: 0.7775,
        y: 0.195,
        w: 0.0938,
        h: 0.2217,
      },
      {
        className: "fork",
        x: 0.2637,
        y: 0.585,
        w: 0.05,
        h: 0.2983,
      },
      {
        className: "spoon",
        x: 0.8313,
        y: 0.5333,
        w: 0.0563,
        h: 0.3167,
      },
    ],
  },
];

export const DEMO_CHANGES: DemoChange[] = [
  {
    className: "cup",
    change: "removed",
    before: 2,
    after: 1,
    fromIndex: 2,
    toIndex: 3,
  },
  {
    className: "spoon",
    change: "added",
    before: 0,
    after: 1,
    fromIndex: 5,
    toIndex: 6,
  },
  {
    className: "knife",
    change: "removed",
    before: 1,
    after: 0,
    fromIndex: 7,
    toIndex: 8,
  },
];
