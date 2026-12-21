/**
 * PrusaSlicer-style measurements between two picked features.
 * Pure functions on three.js vectors, so they can be unit-tested without a DOM.
 */
import { Vector3 } from "three";

export type Feature =
  | { kind: "point"; p: Vector3 }
  /** a straight edge (finite segment, measured as an infinite line) */
  | { kind: "line"; a: Vector3; b: Vector3 }
  /** circular edge / cylindrical face: center, radius and axis direction */
  | { kind: "circle"; center: Vector3; radius: number; normal: Vector3 }
  | { kind: "plane"; origin: Vector3; normal: Vector3 };

export interface Row {
  label: string;
  value: string;
}

/** Things the overlay should draw for a result. */
export type Draw =
  | { kind: "segment"; a: Vector3; b: Vector3; label?: string }
  | { kind: "arc"; center: Vector3; from: Vector3; to: Vector3; label: string };

export interface Measurement {
  title: string;
  rows: Row[];
  draw: Draw[];
}

const EPS = 1e-6;
const PARALLEL = 1e-4; // |sin| below this counts as parallel

export const fmt = (v: number, digits = 3): string => {
  const s = v.toFixed(digits);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};
const mm = (v: number) => `${fmt(v)} mm`;
const deg = (rad: number) => `${fmt((rad * 180) / Math.PI, 2)}°`;
const dir = (a: Vector3, b: Vector3) => b.clone().sub(a).normalize();

function acuteAngle(u: Vector3, v: Vector3): number {
  return Math.acos(Math.min(1, Math.abs(u.dot(v))));
}

function pointToLine(p: Vector3, a: Vector3, d: Vector3): Vector3 {
  const t = p.clone().sub(a).dot(d);
  return a.clone().addScaledVector(d, t);
}

function pointToPlane(p: Vector3, origin: Vector3, n: Vector3): Vector3 {
  const t = p.clone().sub(origin).dot(n);
  return p.clone().addScaledVector(n, -t);
}

/** Closest points between two infinite lines (a1,d1) and (a2,d2); d* unit, non-parallel. */
export function closestPoints(a1: Vector3, d1: Vector3, a2: Vector3, d2: Vector3): [Vector3, Vector3] {
  const r = a1.clone().sub(a2);
  const b = d1.dot(d2);
  const c = d1.dot(r);
  const f = d2.dot(r);
  const denom = 1 - b * b;
  const s = (b * f - c) / denom;
  const t = (f - b * c) / denom;
  return [a1.clone().addScaledVector(d1, s), a2.clone().addScaledVector(d2, t)];
}

function deltaRows(a: Vector3, b: Vector3): Row[] {
  return [
    { label: "ΔX", value: mm(Math.abs(b.x - a.x)) },
    { label: "ΔY", value: mm(Math.abs(b.y - a.y)) },
    { label: "ΔZ", value: mm(Math.abs(b.z - a.z)) },
  ];
}

function distance(title: string, a: Vector3, b: Vector3, extra: Row[] = []): Measurement {
  const d = a.distanceTo(b);
  return {
    title,
    rows: [{ label: "Distance", value: mm(d) }, ...deltaRows(a, b), ...extra],
    draw: d > EPS ? [{ kind: "segment", a, b, label: mm(d) }] : [],
  };
}

/** Describe one feature on its own. */
export function describe(f: Feature): Measurement {
  switch (f.kind) {
    case "point":
      return {
        title: "Point",
        rows: [
          { label: "X", value: mm(f.p.x) },
          { label: "Y", value: mm(f.p.y) },
          { label: "Z", value: mm(f.p.z) },
        ],
        draw: [],
      };
    case "line": {
      const len = f.a.distanceTo(f.b);
      return {
        title: "Edge",
        rows: [
          { label: "Length", value: mm(len) },
          ...deltaRows(f.a, f.b),
        ],
        draw: [{ kind: "segment", a: f.a, b: f.b, label: mm(len) }],
      };
    }
    case "circle":
      return {
        title: "Circle",
        rows: [
          { label: "Radius", value: mm(f.radius) },
          { label: "Diameter", value: mm(f.radius * 2) },
          { label: "Center X", value: mm(f.center.x) },
          { label: "Center Y", value: mm(f.center.y) },
          { label: "Center Z", value: mm(f.center.z) },
        ],
        draw: [],
      };
    case "plane":
      return {
        title: "Plane",
        rows: [
          { label: "Normal", value: `${fmt(f.normal.x)}, ${fmt(f.normal.y)}, ${fmt(f.normal.z)}` },
        ],
        draw: [],
      };
  }
}

const ORDER: Feature["kind"][] = ["point", "line", "circle", "plane"];

/** Measure the relation between two features (order of the arguments does not matter). */
export function measure(a: Feature, b: Feature): Measurement {
  if (ORDER.indexOf(a.kind) > ORDER.indexOf(b.kind)) [a, b] = [b, a];

  if (a.kind === "point" && b.kind === "point") return distance("Point – Point", a.p, b.p);

  if (a.kind === "point" && b.kind === "line") {
    const foot = pointToLine(a.p, b.a, dir(b.a, b.b));
    return distance("Point – Edge", a.p, foot);
  }
  if (a.kind === "point" && b.kind === "circle") return distance("Point – Circle center", a.p, b.center);
  if (a.kind === "point" && b.kind === "plane") {
    return distance("Point – Plane", a.p, pointToPlane(a.p, b.origin, b.normal));
  }

  if (a.kind === "line" && b.kind === "line") return lineLine(a, b);

  if (a.kind === "line" && b.kind === "circle") {
    const foot = pointToLine(b.center, a.a, dir(a.a, a.b));
    return distance("Edge – Circle center", b.center, foot, [
      { label: "Radius", value: mm(b.radius) },
    ]);
  }
  if (a.kind === "line" && b.kind === "plane") {
    const d = dir(a.a, a.b);
    const s = Math.abs(d.dot(b.normal));
    if (s < PARALLEL) {
      const m = a.a.clone().add(a.b).multiplyScalar(0.5);
      return distance("Edge – Plane (parallel)", m, pointToPlane(m, b.origin, b.normal));
    }
    const ang = Math.asin(Math.min(1, s));
    return { title: "Edge – Plane", rows: [{ label: "Angle", value: deg(ang) }], draw: [] };
  }

  if (a.kind === "circle" && b.kind === "circle") {
    const m = distance("Circle – Circle", a.center, b.center, [
      { label: "Radius 1", value: mm(a.radius) },
      { label: "Radius 2", value: mm(b.radius) },
    ]);
    if (a.normal.clone().cross(b.normal).length() < PARALLEL) {
      m.rows.push({ label: "Axes", value: "parallel" });
    }
    return m;
  }
  if (a.kind === "circle" && b.kind === "plane") {
    return distance("Circle center – Plane", a.center, pointToPlane(a.center, b.origin, b.normal), [
      { label: "Radius", value: mm(a.radius) },
    ]);
  }

  if (a.kind === "plane" && b.kind === "plane") {
    const cross = a.normal.clone().cross(b.normal);
    if (cross.length() < PARALLEL) {
      const d = Math.abs(b.origin.clone().sub(a.origin).dot(a.normal));
      const foot = pointToPlane(b.origin, a.origin, a.normal);
      return {
        title: "Plane – Plane (parallel)",
        rows: [{ label: "Distance", value: mm(d) }],
        draw: d > EPS ? [{ kind: "segment", a: b.origin, b: foot, label: mm(d) }] : [],
      };
    }
    const ang = acuteAngle(a.normal, b.normal);
    return {
      title: "Plane – Plane",
      rows: [
        { label: "Angle", value: deg(ang) },
        { label: "Supplement", value: deg(Math.PI - ang) },
      ],
      draw: [],
    };
  }
  throw new Error(`unsupported pair ${a.kind} / ${b.kind}`);
}

function lineLine(a: Extract<Feature, { kind: "line" }>, b: Extract<Feature, { kind: "line" }>): Measurement {
  const d1 = dir(a.a, a.b);
  const d2 = dir(b.a, b.b);
  if (d1.clone().cross(d2).length() < PARALLEL) {
    const foot = pointToLine(b.a, a.a, d1);
    return distance("Edge – Edge (parallel)", b.a, foot);
  }
  const [p, q] = closestPoints(a.a, d1, b.a, d2);
  const gap = p.distanceTo(q);
  const ang = acuteAngle(d1, d2);
  const rows: Row[] = [{ label: "Angle", value: deg(ang) }, { label: "Supplement", value: deg(Math.PI - ang) }];
  const draw: Draw[] = [];
  if (gap > EPS) {
    rows.push({ label: "Shortest distance", value: mm(gap) });
    draw.push({ kind: "segment", a: p, b: q, label: mm(gap) });
  }
  // arc on the acute side, centred where the lines pass closest to each other
  const from = d1.clone();
  const to = d2.dot(d1) >= 0 ? d2.clone() : d2.clone().negate();
  const reach = Math.max(a.a.distanceTo(a.b), b.a.distanceTo(b.b)) * 0.3;
  draw.push({
    kind: "arc",
    center: p,
    from: from.multiplyScalar(reach),
    to: to.multiplyScalar(reach),
    label: deg(ang),
  });
  return { title: "Edge – Edge", rows, draw };
}
