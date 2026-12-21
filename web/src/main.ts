import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";
import "highlight.js/styles/github-dark.css";
import * as THREE from "three";
import { api } from "./api";
import { fmt, type Measurement } from "./measure/compute";
import { MeasureTool, type MeasureState } from "./measure/tool";
import "./style.css";
import type { MeshObject, RenderResult } from "./types";
import { FileTree } from "./ui/tree";
import { Viewer } from "./viewer/scene";

hljs.registerLanguage("python", python);

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

const viewer = new Viewer($("#viewer"));
const tool = new MeasureTool(viewer);
const tree = new FileTree($("#tree"), (p) => void openFile(p));

let currentPath: string | null = null;
let lastRun: RenderResult | null = null;
let mtime = 0;
let rendering = false;

function setStatus(text: string, cls = "") {
  const s = $("#status");
  s.textContent = text;
  s.className = `status ${cls}`;
}

// ---------------------------------------------------------------- opening / rendering
async function openFile(path: string) {
  currentPath = path;
  location.hash = encodeURIComponent(path);
  $("#current-file").textContent = path;
  tree.setActive(path);
  viewer.resetCamera();
  await Promise.all([loadSource(path), render(false)]);
}

async function loadSource(path: string) {
  try {
    const f = await api.file(path);
    mtime = f.mtime;
    const code = $("#tab-source code");
    code.innerHTML = hljs.highlight(f.content, { language: "python" }).value;
  } catch (e) {
    $("#tab-source code").textContent = (e as Error).message;
  }
}

async function render(force: boolean) {
  if (!currentPath || rendering) return;
  rendering = true;
  const btn = $<HTMLButtonElement>("#btn-render");
  btn.disabled = true;
  const t0 = performance.now();
  const timer = setInterval(() => setStatus(`rendering… ${((performance.now() - t0) / 1000).toFixed(0)}s`), 500);
  setStatus("rendering…");
  try {
    const res = await api.render(currentPath, force);
    lastRun = res;
    viewer.setObjects(res.objects);
    tool.reset();
    $("#viewer-empty").hidden = res.objects.length > 0;
    if (!res.objects.length) $("#viewer-empty").textContent = res.ok ? "The script did not call show(...)." : "The script failed, see Output.";
    renderObjects(res.objects);
    renderOutput();
    renderDownloads();
    const n = res.objects.length;
    setStatus(
      `${res.ok ? "✓" : "✗"} ${res.cached ? "cached" : `${res.duration}s`} · ${n} object${n === 1 ? "" : "s"}`,
      res.ok ? "ok" : "err",
    );
    if (!res.ok) selectTab("output");
  } catch (e) {
    setStatus((e as Error).message, "err");
  } finally {
    clearInterval(timer);
    btn.disabled = false;
    rendering = false;
  }
}

// ---------------------------------------------------------------- panels
function selectTab(name: string) {
  document.querySelectorAll<HTMLElement>(".tabs [data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll<HTMLElement>(".tab-body").forEach((b) => (b.hidden = b.id !== `tab-${name}`));
}
document.querySelectorAll<HTMLElement>(".tabs [data-tab]").forEach((b) => (b.onclick = () => selectTab(b.dataset.tab!)));

function size(o: MeshObject): string {
  if (!o.bbox) return "";
  const [a, b] = [o.bbox.min, o.bbox.max];
  return `${fmt(b[0] - a[0], 2)} × ${fmt(b[1] - a[1], 2)} × ${fmt(b[2] - a[2], 2)} mm`;
}

function renderObjects(objs: MeshObject[]) {
  const box = $("#tab-objects");
  box.textContent = "";
  if (!objs.length) {
    box.innerHTML = '<div class="hint">Nothing shown. Scripts must call <code>show(...)</code> or <code>show_object(...)</code>.</div>';
    return;
  }
  objs.forEach((o, i) => {
    const vo = viewer.objects[i];
    const row = document.createElement("label");
    row.className = "obj";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.onchange = () => {
      vo.group.visible = cb.checked;
      tool.clear();
    };
    const sw = document.createElement("span");
    sw.className = "sw";
    sw.style.background = `#${vo.color.getHexString()}`;
    const name = document.createElement("span");
    name.textContent = o.name;
    const info = document.createElement("span");
    info.className = "info";
    const bits = [size(o)];
    if (o.volume != null) bits.push(`${fmt(o.volume / 1000, 2)} cm³`);
    if (o.area != null) bits.push(`${fmt(o.area / 100, 2)} cm²`);
    bits.push(o.triangles.length ? `${o.triangles.length / 3} tris` : o.edges.length ? `${o.edges.length} edges` : `${o.points.length / 3} pts`);
    info.textContent = bits.filter(Boolean).join(" · ");
    row.append(cb, sw, name, info);
    box.append(row);
  });
}

function renderOutput() {
  const out = $("#tab-output");
  out.textContent = "";
  const r = lastRun;
  if (!r) return;
  const add = (text: string, cls = "") => {
    if (!text) return;
    const s = document.createElement("span");
    s.className = cls;
    s.textContent = text;
    out.append(s);
  };
  add(r.stdout);
  add(r.stderr, "stderr");
  for (const e of r.errors) add(`viewer: ${e}\n`, "stderr");
  add(`\n[exit code ${r.returncode} · ${r.duration}s · ${r.objects.length} shown object(s)]\n`, r.ok ? "meta ok" : "meta");
  $("#err-badge").hidden = !r.stderr;
}

function renderDownloads() {
  const list = $("#downloads-list");
  list.textContent = "";
  const r = lastRun;
  const section = (title: string, items: { name: string; size: number }[], url: (n: string) => string, emptyText: string) => {
    const h = document.createElement("h4");
    h.textContent = title;
    list.append(h);
    if (!items.length) {
      const n = document.createElement("div");
      n.className = "none";
      n.textContent = emptyText;
      list.append(n);
    }
    for (const it of items) {
      const a = document.createElement("a");
      a.href = url(it.name);
      a.download = it.name.split("/").pop()!;
      const n = document.createElement("span");
      n.textContent = it.name;
      const s = document.createElement("span");
      s.className = "meta";
      s.textContent = `${fmt(it.size / 1024, 1)} kB`;
      a.append(n, s);
      list.append(a);
    }
  };
  if (!r) return;
  section("Generated by the script", r.artifacts, (n) => api.artifactUrl(r.run_id, n), "The script wrote no STL / 3MF / STEP file.");
  section("Shown objects (export)", r.exports, (n) => api.exportUrl(r.run_id, n), "Nothing to export.");
}

function renderMeasure(s: MeasureState) {
  $("#v-measure").classList.toggle("on", s.enabled);
  const box = $("#tab-measure");
  box.textContent = "";
  if (!s.enabled && !s.selected.length) {
    box.innerHTML = '<div class="hint">Press <b>M</b> or the <b>Measure</b> button, then click features in the model.</div>';
    return;
  }
  if (!s.selected.length) {
    box.innerHTML =
      '<div class="hint">Hover to highlight a <b>vertex</b>, <b>edge</b>, <b>circle</b> (edge or hole wall) or <b>plane</b>, ' +
      "click to select. Pick a second feature to get distance / angle. Click empty space or press <b>Esc</b> to clear.</div>";
    return;
  }
  const card = (m: Measurement, cls: string, title: string) => {
    const c = document.createElement("div");
    c.className = `card ${cls}`;
    const h = document.createElement("h4");
    h.textContent = title;
    const t = document.createElement("table");
    for (const r of m.rows) {
      const tr = t.insertRow();
      tr.insertCell().textContent = r.label;
      tr.insertCell().textContent = r.value;
    }
    c.append(h, t);
    box.append(c);
  };
  s.singles.forEach((m, i) => card(m, i === 0 ? "a" : "b", `${i + 1}. ${m.title}`));
  if (s.result) card(s.result, "result", s.result.title);
}
tool.onChange = renderMeasure;
renderMeasure({ enabled: false, selected: [], singles: [], result: null });

// ---------------------------------------------------------------- viewer toolbar
const toggle = (id: string, fn: (on: boolean) => void) => {
  const b = $(id);
  b.onclick = () => {
    b.classList.toggle("on");
    fn(b.classList.contains("on"));
  };
};
$("#v-fit").onclick = () => viewer.fit();
$("#v-iso").onclick = () => viewer.fit(new THREE.Vector3(1, -1, 0.8).normalize());
$("#v-top").onclick = () => viewer.look(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0));
$("#v-front").onclick = () => viewer.look(new THREE.Vector3(0, -1, 0));
toggle("#v-edges", (on) => viewer.setEdges(on));
toggle("#v-wire", (on) => viewer.setWireframe(on));
toggle("#v-grid", (on) => viewer.setGrid(on));
$("#v-measure").onclick = () => {
  tool.setEnabled(!tool.enabled);
  if (tool.enabled) selectTab("measure");
};
$("#btn-render").onclick = () => void render(true);
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey) void render(true);
  if (e.key === "m" || e.key === "M") selectTab("measure");
});

$("#search").addEventListener("input", (e) => tree.setFilter((e.target as HTMLInputElement).value));

// ---------------------------------------------------------------- splitters
document.querySelectorAll<HTMLElement>(".split").forEach((bar) => {
  bar.onpointerdown = (ev) => {
    const target = document.getElementById(bar.dataset.target!)!;
    const sign = bar.dataset.invert ? -1 : 1;
    const start = ev.clientX;
    const startSize = target.offsetWidth;
    bar.setPointerCapture(ev.pointerId);
    bar.onpointermove = (e) => {
      target.style.width = `${Math.max(120, startSize + (e.clientX - start) * sign)}px`;
    };
    bar.onpointerup = () => {
      bar.onpointermove = null;
    };
  };
});

// ---------------------------------------------------------------- auto reload
setInterval(async () => {
  if (!$<HTMLInputElement>("#auto").checked || !currentPath || rendering) return;
  try {
    const f = await api.file(currentPath);
    if (f.mtime !== mtime) {
      await loadSource(currentPath);
      await render(false);
    }
  } catch {
    /* server restarting or file removed: try again next tick */
  }
}, 2000);

// ---------------------------------------------------------------- start
async function start() {
  try {
    tree.setData(await api.files());
  } catch (e) {
    $("#tree").textContent = (e as Error).message;
    return;
  }
  const initial = decodeURIComponent(location.hash.slice(1));
  if (initial) await openFile(initial);
}
window.addEventListener("hashchange", () => {
  const p = decodeURIComponent(location.hash.slice(1));
  if (p && p !== currentPath) void openFile(p);
});
void start();

// handle for end-to-end tests / debugging in the browser console
(window as unknown as { __studio: unknown }).__studio = { viewer, tool };
