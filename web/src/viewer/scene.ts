import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import type { MeshObject } from "../types";

THREE.Object3D.DEFAULT_UP.set(0, 0, 1); // CAD convention: Z up

const PALETTE = ["#e8b024", "#4c8dff", "#5fd38d", "#ff6b6b", "#c678dd", "#56b6c2", "#d19a66"];

export interface ViewObject {
  data: MeshObject;
  group: THREE.Group;
  mesh?: THREE.Mesh;
  edges?: THREE.LineSegments;
  /** first triangle of every face, plus a final sentinel (faces.length + 1 entries) */
  faceStart: number[];
  color: THREE.Color;
}

function toColor(c: MeshObject["color"], i: number): THREE.Color {
  if (Array.isArray(c)) return new THREE.Color(c[0], c[1], c[2]);
  if (typeof c === "string") {
    try {
      return new THREE.Color(c.toLowerCase());
    } catch {
      /* fall through to palette */
    }
  }
  return new THREE.Color(PALETTE[i % PALETTE.length]);
}

export class Viewer {
  readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  readonly labels = new CSS2DRenderer();
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e6);
  readonly controls: OrbitControls;
  readonly model = new THREE.Group();
  /** helper geometry that is never picked (measure overlays) */
  readonly overlay = new THREE.Group();
  objects: ViewObject[] = [];

  private grid: THREE.GridHelper | null = null;
  private readonly axes = new THREE.AxesHelper(10);
  private showEdges = true;
  private wireframe = false;
  private showGrid = true;
  private hasFitted = false;
  private frameHooks: Array<() => void> = [];

  constructor(readonly el: HTMLElement) {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.append(this.renderer.domElement);
    this.labels.domElement.className = "labels";
    el.append(this.labels.domElement);

    this.scene.background = new THREE.Color(0x2a2c31);
    this.camera.position.set(100, -100, 80);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.screenSpacePanning = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6));
    const head = new THREE.DirectionalLight(0xffffff, 1.6);
    head.position.set(1, 1, 2);
    this.camera.add(head);
    this.scene.add(this.camera, this.axes, this.model, this.overlay);

    new ResizeObserver(() => this.resize()).observe(el);
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      for (const h of this.frameHooks) h();
      this.renderer.render(this.scene, this.camera);
      this.labels.render(this.scene, this.camera);
    });
    this.updateGrid();
  }

  onFrame(fn: () => void) {
    this.frameHooks.push(fn);
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.el;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------ objects
  setObjects(objs: MeshObject[]) {
    this.clearObjects();
    objs.forEach((o, i) => this.objects.push(this.build(o, i)));
    for (const vo of this.objects) this.model.add(vo.group);
    this.updateGrid();
    if (objs.length && !this.hasFitted) this.fit();
    this.hasFitted = this.hasFitted || objs.length > 0; // later renders keep the camera
  }

  resetCamera() {
    this.hasFitted = false;
  }

  private clearObjects() {
    this.model.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    this.model.clear();
    this.objects = [];
  }

  private build(o: MeshObject, i: number): ViewObject {
    const group = new THREE.Group();
    group.name = o.name;
    const color = toColor(o.color, i);
    const alpha = o.alpha ?? (Array.isArray(o.color) && o.color.length > 3 ? (o.color[3] as number) : 1);
    const vo: ViewObject = { data: o, group, faceStart: [], color };

    if (o.triangles.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(o.vertices, 3));
      geo.setIndex(o.triangles);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color,
        metalness: 0.1,
        roughness: 0.6,
        side: THREE.DoubleSide,
        transparent: alpha < 1,
        opacity: alpha,
        wireframe: this.wireframe,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      vo.mesh = new THREE.Mesh(geo, mat);
      group.add(vo.mesh);

      const starts = new Array<number>(o.faces.length + 1).fill(o.face_ids.length);
      for (let t = o.face_ids.length - 1; t >= 0; t--) starts[o.face_ids[t]] = t;
      vo.faceStart = starts;
    }

    if (o.edges.length) {
      const segs: number[] = [];
      for (const e of o.edges)
        for (let k = 0; k + 5 < e.points.length; k += 3) segs.push(...e.points.slice(k, k + 6));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
      const faceless = !o.triangles.length;
      vo.edges = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: faceless ? color : 0x111111 }));
      vo.edges.visible = faceless || this.showEdges;
      vo.edges.userData.faceless = faceless;
      group.add(vo.edges);
    }

    if (o.points.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(o.points, 3));
      group.add(new THREE.Points(geo, new THREE.PointsMaterial({ color, size: 6, sizeAttenuation: false })));
    }
    return vo;
  }

  // ------------------------------------------------------------ view
  bounds(): THREE.Box3 {
    const box = new THREE.Box3().setFromObject(this.model);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(50, 50, 50));
    return box;
  }

  private updateGrid() {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as THREE.Material).dispose();
    }
    const box = this.bounds();
    const size = box.getSize(new THREE.Vector3());
    const extent = Math.max(size.x, size.y, 10) * 2;
    const step = 10 ** Math.floor(Math.log10(extent / 10));
    const n = Math.ceil(extent / step / 2) * 2;
    this.grid = new THREE.GridHelper(n * step, n, 0x55585f, 0x3a3c42);
    this.grid.rotation.x = Math.PI / 2; // XY plane
    this.grid.position.z = Math.min(0, box.min.z);
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
    this.axes.scale.setScalar(step * 2);
  }

  fit(dir?: THREE.Vector3) {
    const box = this.bounds();
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 10;
    const d = dir ?? this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.1;
    this.camera.position.copy(center).addScaledVector(d, dist);
    this.camera.near = dist / 1000;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
  }

  /** Look along a direction; `up` is used for the top view where Z up is degenerate. */
  look(dir: THREE.Vector3, up = new THREE.Vector3(0, 0, 1)) {
    this.camera.up.copy(up);
    this.fit(dir);
    this.camera.up.set(0, 0, 1);
  }

  setEdges(on: boolean) {
    this.showEdges = on;
    for (const o of this.objects) if (o.edges && !o.edges.userData.faceless) o.edges.visible = on;
  }

  setWireframe(on: boolean) {
    this.wireframe = on;
    for (const o of this.objects) if (o.mesh) (o.mesh.material as THREE.MeshStandardMaterial).wireframe = on;
  }

  setGrid(on: boolean) {
    this.showGrid = on;
    if (this.grid) this.grid.visible = on;
    this.axes.visible = on;
  }

  /** world size of one screen pixel at a point (for snapping and marker sizes) */
  pixelSize(at: THREE.Vector3): number {
    const dist = this.camera.position.distanceTo(at);
    const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    return h / Math.max(1, this.el.clientHeight);
  }
}
