import { describe as suite, expect, it } from "vitest";
import { Vector3 as V } from "three";
import { closestPoints, describe, fmt, measure, type Feature } from "./compute";

const pt = (x: number, y: number, z: number): Feature => ({ kind: "point", p: new V(x, y, z) });
const line = (a: [number, number, number], b: [number, number, number]): Feature => ({
  kind: "line",
  a: new V(...a),
  b: new V(...b),
});
const plane = (o: [number, number, number], n: [number, number, number]): Feature => ({
  kind: "plane",
  origin: new V(...o),
  normal: new V(...n).normalize(),
});
const circle = (c: [number, number, number], r: number): Feature => ({
  kind: "circle",
  center: new V(...c),
  radius: r,
  normal: new V(0, 0, 1),
});
const row = (m: ReturnType<typeof measure>, label: string) => m.rows.find((r) => r.label === label)?.value;

suite("fmt", () => {
  it("trims trailing zeros", () => {
    expect(fmt(10)).toBe("10");
    expect(fmt(1.5)).toBe("1.5");
    expect(fmt(110.1)).toBe("110.1");
  });
});

suite("single features", () => {
  it("edge length", () => {
    expect(describe(line([0, 0, 0], [10, 0, 0])).rows[0]).toEqual({ label: "Length", value: "10 mm" });
  });
  it("circle radius and diameter", () => {
    const m = describe(circle([0, 0, 0], 3));
    expect(row(m, "Radius")).toBe("3 mm");
    expect(row(m, "Diameter")).toBe("6 mm");
  });
});

suite("measure", () => {
  it("point - point", () => {
    const m = measure(pt(0, 0, 0), pt(3, 4, 0));
    expect(row(m, "Distance")).toBe("5 mm");
    expect(row(m, "ΔX")).toBe("3 mm");
    expect(row(m, "ΔY")).toBe("4 mm");
  });
  it("is independent of argument order", () => {
    const a = measure(plane([0, 0, 5], [0, 0, 1]), pt(1, 1, 0));
    const b = measure(pt(1, 1, 0), plane([0, 0, 5], [0, 0, 1]));
    expect(a).toEqual(b);
    expect(row(a, "Distance")).toBe("5 mm");
  });
  it("point - edge uses the perpendicular distance", () => {
    expect(row(measure(pt(5, 7, 0), line([0, 0, 0], [10, 0, 0])), "Distance")).toBe("7 mm");
  });
  it("angle between perpendicular edges is 90°", () => {
    const m = measure(line([0, 0, 0], [10, 0, 0]), line([0, 0, 0], [0, 10, 0]));
    expect(row(m, "Angle")).toBe("90°");
    expect(m.draw.some((d) => d.kind === "arc")).toBe(true);
  });
  it("skew edges report the shortest distance", () => {
    const m = measure(line([0, 0, 0], [10, 0, 0]), line([0, 0, 4], [0, 10, 4]));
    expect(row(m, "Shortest distance")).toBe("4 mm");
  });
  it("parallel edges report a distance", () => {
    expect(row(measure(line([0, 0, 0], [10, 0, 0]), line([0, 3, 0], [10, 3, 0])), "Distance")).toBe("3 mm");
  });
  it("adjacent box faces are 90° apart", () => {
    expect(row(measure(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 0], [1, 0, 0])), "Angle")).toBe("90°");
  });
  it("parallel planes report a distance", () => {
    const m = measure(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 12], [0, 0, -1]));
    expect(row(m, "Distance")).toBe("12 mm");
  });
  it("edge - plane angle", () => {
    expect(row(measure(line([0, 0, 0], [1, 0, 1]), plane([0, 0, 0], [0, 0, 1])), "Angle")).toBe("45°");
  });
  it("circle - circle center distance", () => {
    const m = measure(circle([0, 0, 0], 2), circle([10, 0, 0], 3));
    expect(row(m, "Distance")).toBe("10 mm");
    expect(row(m, "Axes")).toBe("parallel");
  });
});

suite("closestPoints", () => {
  it("finds the common perpendicular", () => {
    const [p, q] = closestPoints(new V(0, 0, 0), new V(1, 0, 0), new V(2, 0, 3), new V(0, 1, 0));
    expect(p.toArray()).toEqual([2, 0, 0]);
    expect(q.toArray()).toEqual([2, 0, 3]);
  });
});
