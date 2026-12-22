import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { ViewObject, Viewer } from "../viewer/scene";
import { isTyping } from "../ui/keys";
import { describe, measure, type Draw, type Feature, type Measurement } from "./compute";

const SNAP_POINT_PX = 10;
const SNAP_EDGE_PX = 7;
const HOVER_COLOR = 0x00e5ff;
const SELECT_COLORS = [0xffb300, 0xff4081];
const DIM_COLOR = 0xffffff;

/** A pickable feature plus the geometry that belongs to it (for highlighting). */
interface Pick {
  feature: Feature;
  obj?: ViewObject;
  faceId?: number;
  edgePoints?: number[];
  marker?: THREE.Vector3;
}

export interface MeasureState {
  enabled: boolean;
  selected: Feature[];
  singles: Measurement[];
  result: Measurement | null;
}

const v3 = (a: ArrayLike<number>) => new THREE.Vector3(a[0], a[1], a[2]);

export class MeasureTool {
  enabled = false;
  onChange: (s: MeasureState) => void = () => {};

  private selected: Pick[] = [];
  private hover: Pick | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly occluder = new THREE.Raycaster();
  private readonly highlights = new THREE.Group();
  private readonly dims = new THREE.Group();
  private readonly canvas: HTMLCanvasElement;
  private pending = false;
  private down: { x: number; y: number; touch: boolean } | null = null;
  private readonly pointers = new Set<number>();
  private multi = false; // a second finger is down: pinch / two-finger pan, not a pick
  private last: PointerEvent | null = null;

  constructor(private readonly viewer: Viewer) {
    this.canvas = viewer.renderer.domElement;
    viewer.overlay.add(this.highlights, this.dims);
    this.canvas.addEventListener("pointermove", (e) => this.onMove(e));
    this.canvas.addEventListener("pointerdown", (e) => this.onDown(e));
    this.canvas.addEventListener("pointerup", (e) => this.onUp(e));
    this.canvas.addEventListener("pointercancel", (e) => {
      this.pointers.delete(e.pointerId);
      if (!this.pointers.size) this.multi = false;
      this.down = null;
    });
    this.canvas.addEventListener("pointerleave", () => this.setHover(null));
    window.addEventListener("keydown", (e) => {
      if (isTyping(e)) return;
      if (e.key === "m" || e.key === "M") this.setEnabled(!this.enabled);
      if (e.key === "Escape") this.clear();
    });
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.canvas.style.cursor = on ? "crosshair" : "";
    if (!on) this.setHover(null);
    this.emit();
  }

  /** The scene was rebuilt: old picks reference disposed objects. */
  reset() {
    this.selected = [];
    this.hover = null;
    this.refresh();
  }

  clear() {
    this.selected = [];
    this.refresh();
  }

  // ---------------------------------------------------------------- events
  private onMove(e: PointerEvent) {
    if (!this.enabled || e.buttons || e.pointerType === "touch") return; // no hover on touch screens
    this.last = e;
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.last && this.enabled) this.setHover(this.pick(this.last));
    });
  }

  private onDown(e: PointerEvent) {
    this.pointers.add(e.pointerId);
    if (this.pointers.size > 1) this.multi = true;
    this.down = this.multi ? null : { x: e.clientX, y: e.clientY, touch: e.pointerType === "touch" };
  }

  private onUp(e: PointerEvent) {
    const d = this.down;
    this.down = null;
    this.pointers.delete(e.pointerId);
    const wasMulti = this.multi;
    if (!this.pointers.size) this.multi = false;
    if (wasMulti || !this.enabled || e.button !== 0 || !d) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > (d.touch ? 10 : 4)) return; // it was an orbit drag
    const p = this.pick(e);
    if (!p) {
      this.clear();
      return;
    }
    this.selected = this.selected.length >= 2 ? [p] : [...this.selected, p];
    this.refresh();
  }

  private setHover(p: Pick | null) {
    this.hover = p;
    this.drawHighlights();
  }

  // ---------------------------------------------------------------- picking
  private pick(e: PointerEvent): Pick | null {
    const v = this.viewer;
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const snap = e.pointerType === "touch" ? 2.4 : 1; // fingers are less precise than a mouse
    const objs = v.objects.filter((o) => o.group.visible);
    const meshes = objs.flatMap((o) => (o.mesh ? [o.mesh] : []));

    this.raycaster.setFromCamera(new THREE.Vector2((mx / rect.width) * 2 - 1, -(my / rect.height) * 2 + 1), v.camera);
    const hit = this.raycaster.intersectObjects(meshes, false)[0];

    const toScreen = (p: THREE.Vector3): [number, number] | null => {
      const s = p.clone().project(v.camera);
      if (s.z > 1) return null;
      return [((s.x + 1) / 2) * rect.width, ((1 - s.y) / 2) * rect.height];
    };
    const visible = (p: THREE.Vector3): boolean => {
      const origin = v.camera.position;
      const dir = p.clone().sub(origin);
      const dist = dir.length();
      this.occluder.set(origin, dir.normalize());
      this.occluder.far = dist;
      const first = this.occluder.intersectObjects(meshes, false)[0];
      return !first || first.distance >= dist - v.pixelSize(p) * 3 - 1e-4 * dist;
    };

    // 1. vertices and circle centres
    let best: { pick: Pick; d: number } | null = null;
    const consider = (pick: Pick, p: THREE.Vector3, bias: number, needVisible: boolean) => {
      const s = toScreen(p);
      if (!s) return;
      const d = Math.hypot(s[0] - mx, s[1] - my) + bias;
      if (d > SNAP_POINT_PX * snap || (best && d >= best.d)) return;
      if (needVisible && !visible(p)) return;
      best = { pick, d };
    };
    for (const o of objs) {
      const tv = o.data.topo_vertices;
      for (let i = 0; i + 2 < tv.length; i += 3) {
        const p = v3([tv[i], tv[i + 1], tv[i + 2]]);
        consider({ feature: { kind: "point", p }, obj: o, marker: p }, p, -2, true);
      }
      for (const edge of o.data.edges) {
        if (edge.type !== "CIRCLE" || !edge.center) continue;
        const p = v3(edge.center);
        consider({ feature: { kind: "point", p }, obj: o, marker: p }, p, 0, false);
      }
    }
    if (best) return (best as { pick: Pick }).pick;

    // 2. straight and circular edges
    let bestEdge: { pick: Pick; d: number } | null = null;
    for (const o of objs) {
      for (const edge of o.data.edges) {
        if (edge.type === "OTHER") continue;
        const pts = edge.points;
        for (let k = 0; k + 5 < pts.length; k += 3) {
          const a = toScreen(v3([pts[k], pts[k + 1], pts[k + 2]]));
          const b = toScreen(v3([pts[k + 3], pts[k + 4], pts[k + 5]]));
          if (!a || !b) continue;
          const { d, t } = segmentDistance(mx, my, a, b);
          if (d > SNAP_EDGE_PX * snap || (bestEdge && d >= bestEdge.d)) continue;
          const A = v3([pts[k], pts[k + 1], pts[k + 2]]);
          const B = v3([pts[k + 3], pts[k + 4], pts[k + 5]]);
          if (!visible(A.clone().lerp(B, t))) continue;
          const feature: Feature =
            edge.type === "LINE"
              ? { kind: "line", a: v3(pts.slice(0, 3)), b: v3(pts.slice(-3)) }
              : { kind: "circle", center: v3(edge.center!), radius: edge.radius!, normal: v3(edge.axis!).normalize() };
          bestEdge = { d, pick: { feature, obj: o, edgePoints: pts, marker: edge.center ? v3(edge.center) : undefined } };
        }
      }
    }
    if (bestEdge) return (bestEdge as { pick: Pick }).pick;

    // 3. faces
    if (!hit || hit.faceIndex == null) return null;
    const o = objs.find((x) => x.mesh === hit.object);
    if (!o) return null;
    const faceId = o.data.face_ids[hit.faceIndex];
    const info = o.data.faces[faceId];
    if (!info) return null;
    if (info.type === "PLANE" && info.normal && info.origin) {
      return {
        feature: { kind: "plane", origin: v3(info.origin), normal: v3(info.normal).normalize() },
        obj: o,
        faceId,
      };
    }
    if (info.type === "CYLINDER" && info.center && info.axis && info.radius != null) {
      const axis = v3(info.axis).normalize();
      const base = v3(info.center);
      const center = base.clone().addScaledVector(axis, hit.point.clone().sub(base).dot(axis));
      return { feature: { kind: "circle", center, radius: info.radius, normal: axis }, obj: o, faceId, marker: center };
    }
    return null;
  }

  // ---------------------------------------------------------------- drawing
  private refresh() {
    this.drawHighlights();
    this.drawDimensions();
    this.emit();
  }

  private emit() {
    const feats = this.selected.map((s) => s.feature);
    this.onChange({
      enabled: this.enabled,
      selected: feats,
      singles: feats.map(describe),
      result: feats.length === 2 ? measure(feats[0], feats[1]) : null,
    });
  }

  private drawHighlights() {
    this.dispose(this.highlights);
    this.selected.forEach((p, i) => this.highlights.add(this.highlight(p, SELECT_COLORS[i])));
    if (this.hover) this.highlights.add(this.highlight(this.hover, HOVER_COLOR));
  }

  private highlight(p: Pick, color: number): THREE.Group {
    const g = new THREE.Group();
    const mat = { color, depthTest: false, transparent: true };
    const pointAt = (pos: THREE.Vector3) => {
      const geo = new THREE.BufferGeometry().setFromPoints([pos]);
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ ...mat, size: 11, sizeAttenuation: false }));
      pts.renderOrder = 10;
      g.add(pts);
    };
    const f = p.feature;
    if (f.kind === "point") pointAt(f.p);
    if (p.marker) pointAt(p.marker);
    if (p.edgePoints) {
      const segs: number[] = [];
      for (let k = 0; k + 5 < p.edgePoints.length; k += 3) segs.push(...p.edgePoints.slice(k, k + 6));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
      const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial(mat));
      lines.renderOrder = 10;
      g.add(lines);
    }
    if (p.obj?.mesh && p.faceId != null) {
      const src = p.obj.mesh.geometry;
      const pos = src.getAttribute("position");
      const index = src.getIndex()!;
      const out: number[] = [];
      for (let k = p.obj.faceStart[p.faceId] * 3; k < p.obj.faceStart[p.faceId + 1] * 3; k++) {
        const vi = index.getX(k);
        out.push(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color,
          opacity: 0.45,
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      mesh.renderOrder = 9;
      g.add(mesh);
    }
    return g;
  }

  private drawDimensions() {
    this.dispose(this.dims);
    if (this.selected.length !== 2) return;
    const m = measure(this.selected[0].feature, this.selected[1].feature);
    for (const d of m.draw) this.drawItem(d);
  }

  private drawItem(d: Draw) {
    const mat = new THREE.LineBasicMaterial({ color: DIM_COLOR, depthTest: false, transparent: true });
    if (d.kind === "segment") {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([d.a, d.b]), mat);
      line.renderOrder = 11;
      this.dims.add(line);
      for (const p of [d.a, d.b]) {
        const pts = new THREE.Points(
          new THREE.BufferGeometry().setFromPoints([p]),
          new THREE.PointsMaterial({ color: DIM_COLOR, size: 7, sizeAttenuation: false, depthTest: false }),
        );
        pts.renderOrder = 11;
        this.dims.add(pts);
      }
      if (d.label) this.label(d.label, d.a.clone().lerp(d.b, 0.5));
      return;
    }
    // arc between two direction vectors around a centre
    const q = new THREE.Quaternion().setFromUnitVectors(d.from.clone().normalize(), d.to.clone().normalize());
    const pts: THREE.Vector3[] = [];
    const steps = 32;
    for (let i = 0; i <= steps; i++) {
      const part = new THREE.Quaternion().identity().slerp(q, i / steps);
      pts.push(d.center.clone().add(d.from.clone().applyQuaternion(part)));
    }
    const arc = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
    arc.renderOrder = 11;
    this.dims.add(arc);
    const mid = new THREE.Quaternion().identity().slerp(q, 0.5);
    this.label(d.label, d.center.clone().add(d.from.clone().applyQuaternion(mid).multiplyScalar(1.15)));
  }

  private label(text: string, at: THREE.Vector3) {
    const el = document.createElement("div");
    el.className = "dim-label";
    el.textContent = text;
    const obj = new CSS2DObject(el);
    obj.position.copy(at);
    this.dims.add(obj);
  }

  private dispose(group: THREE.Group) {
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
      if (o instanceof CSS2DObject) o.element.remove();
    });
    group.clear();
  }
}

/** Distance from (px,py) to the segment a-b in screen space, and the parameter of the closest point. */
function segmentDistance(px: number, py: number, a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2)) : 0;
  return { d: Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy)), t };
}
