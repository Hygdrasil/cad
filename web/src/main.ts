import * as THREE from "three";
import { api } from "./api";
import { fmt, type Measurement } from "./measure/compute";
import { MeasureTool, type MeasureState } from "./measure/tool";
import "./style.css";
import type { MeshObject, RenderResult } from "./types";
import { AssetPanel } from "./ui/assets";
import { Editor } from "./ui/editor";
import { isTyping } from "./ui/keys";
import { FileTree } from "./ui/tree";
import { setIcon } from "./ui/icons";
import { Viewer } from "./viewer/scene";

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

const viewer = new Viewer($("#viewer"));
const tool = new MeasureTool(viewer);
const tree = new FileTree($("#tree"), (p) => void openFile(p));

const editor = new Editor($("#editor"), {
  onChange: () => setDirty(true),
  onSave: () => void save(),
  onRun: () => void render(true, editor.getDoc()),
});
const assets = new AssetPanel($("#assets"), {
  onInsert: (code) => {
    toggleCode(true);
    editor.insertText(code + "\n");
    setDirty(true);
    setView("code");
  },
  onStatus: (msg, cls) => setStatus(msg, cls),
  onChanged: () => {
    if (currentPath) void render(true);
  },
});
// phone layout: one view at a time (see the max-width media query in style.css)
const phone = window.matchMedia("(max-width: 800px)");
function setView(view: string) {
  $("main").dataset.view = view;
  document.querySelectorAll<HTMLElement>("#mobile-nav [data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  if (view === "code") {
    toggleCode(true);
    editor.refresh();
  }
  if (view === "viewer") window.dispatchEvent(new Event("resize"));
}
document.querySelectorAll<HTMLElement>("#mobile-nav [data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view!)));
let druckwerkUrl = ""; // where the Druckwerk slicer lives (from /api/config); empty hides the send buttons
let dirty = false;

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
function setDirty(on: boolean) {
  dirty = on;
  $("#dirty").hidden = !on;
}

async function openFile(path: string) {
  if (dirty && path !== currentPath && !window.confirm(`Discard unsaved changes to ${currentPath}?`)) {
    location.hash = encodeURIComponent(currentPath ?? "");
    return;
  }
  currentPath = path;
  location.hash = encodeURIComponent(path);
  $("#current-file").textContent = path;
  tree.setActive(path);
  viewer.resetCamera();
  if (phone.matches) setView("viewer");
  await Promise.all([loadSource(path), render(false)]);
}

async function loadSource(path: string) {
  try {
    const f = await api.file(path);
    mtime = f.mtime;
    editor.setDoc(f.content);
    setDirty(false);
  } catch (e) {
    setStatus((e as Error).message, "err");
  }
}

/** `content` renders an unsaved editor buffer instead of the file on disk. */
async function render(force: boolean, content?: string) {
  if (!currentPath || rendering) return;
  rendering = true;
  const btn = $<HTMLButtonElement>("#btn-render");
  btn.disabled = true;
  const t0 = performance.now();
  const timer = setInterval(() => setStatus(`rendering… ${((performance.now() - t0) / 1000).toFixed(0)}s`), 500);
  setStatus("rendering…");
  try {
    const res = await api.render(currentPath, force, content);
    lastRun = res;
    tree.setStatus(
      currentPath,
      !res.ok ? "failed" : res.objects.length || res.artifacts.length || res.exports.length ? "ok" : "empty",
    );
    viewer.setObjects(res.objects);
    tool.reset();
    $("#viewer-empty").hidden = res.objects.length > 0;
    if (!res.objects.length) $("#viewer-empty").textContent = res.ok ? "The script did not call show(...)." : "The script failed, see Output.";
    renderObjects(res.objects);
    renderOutput();
    renderDownloads();
    const n = res.objects.length;
    const nothing = res.ok && !res.objects.length && !res.artifacts.length && !res.exports.length;
    setStatus(
      `${res.ok ? (nothing ? "○" : "✓") : "✗"} ${res.cached ? "cached" : `${res.duration}s`} · ${n} object${n === 1 ? "" : "s"}${res.unsaved ? " · unsaved" : ""}`,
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

/** Hand a file to the Druckwerk slicer. Same origin behind the proxy (/cad/ -> /druckwerk/), so its login cookie is sent along. */
async function sendToDruckwerk(url: string, name: string, btn: HTMLButtonElement) {
  const base = druckwerkUrl.endsWith("/") ? druckwerkUrl : druckwerkUrl + "/";
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "…";
  try {
    const blob = await (await fetch(url)).blob();
    const r = await fetch(`${base}api/slicer/auftraege?name=${encodeURIComponent(name)}`, { method: "PUT", body: blob });
    if (r.status === 401) {
      window.open(base, "_blank");
      alert("Log in to Druckwerk in the new tab, then click again.");
    } else if (!r.ok) {
      throw new Error(`${r.status}: ${((await r.json().catch(() => null)) as { detail?: string } | null)?.detail ?? r.statusText}`);
    } else {
      window.open(`${base}#slicer`, "_blank");
    }
  } catch (e) {
    alert(`Could not send to Druckwerk: ${(e as Error).message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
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
      if (druckwerkUrl && /\.(stl|3mf|step|stp)$/i.test(it.name)) {
        const row = document.createElement("div");
        row.className = "dl-row";
        const b = document.createElement("button");
        b.textContent = "→ Druckwerk";
        b.title = "Upload to the Druckwerk slicer";
        b.onclick = () => void sendToDruckwerk(url(it.name), a.download, b);
        row.append(a, b);
        list.append(row);
      } else list.append(a);
    }
  };
  if (!r) return;
  section("Generated by the script", r.artifacts, (n) => api.artifactUrl(r.run_id, n), "The script wrote no STL / 3MF / STEP file.");
  section("Shown objects (export)", r.exports, (n) => api.exportUrl(r.run_id, n), "Nothing to export.");
}

function renderMeasure(s: MeasureState) {
  $("#v-measure").classList.toggle("on", s.enabled);
  $("#v-clear").hidden = !s.enabled || !s.selected.length;
  const box = $("#tab-measure");
  box.textContent = "";
  if (!s.enabled && !s.selected.length) {
    box.innerHTML = '<div class="hint">Press <b>M</b> or the <b>Measure</b> button, then click features in the model.</div>';
    return;
  }
  if (!s.selected.length) {
    box.innerHTML =
      '<div class="hint">Hover (mouse) or tap to highlight a <b>vertex</b>, <b>edge</b>, <b>circle</b> (edge or hole wall) or <b>plane</b>, ' +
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
$("#v-clear").onclick = () => tool.clear();
$("#v-measure").onclick = () => {
  tool.setEnabled(!tool.enabled);
  if (tool.enabled) selectTab("measure");
};
$("#btn-render").onclick = () => void render(true);
window.addEventListener("keydown", (e) => {
  if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "r" || e.key === "R") void render(true);
  if (e.key === "m" || e.key === "M") selectTab("measure");
  if (e.key === "e" || e.key === "E") toggleCode();
});

// ---------------------------------------------------------------- code pane / editing
function toggleCode(show = $("#editor-col").hidden) {
  $("#editor-col").hidden = !show;
  $("#editor-split").hidden = !show;
  $("#btn-code").classList.toggle("on", show);
  if (show) {
    editor.refresh();
    if (!phone.matches) editor.focus();
  }
}
$("#btn-code").onclick = () => toggleCode();

async function save(): Promise<boolean> {
  if (!currentPath) return false;
  try {
    const r = await api.save(currentPath, editor.getDoc());
    mtime = r.mtime; // so "auto" does not re-render our own save twice
    setDirty(false);
    setStatus("saved", "ok");
    return true;
  } catch (e) {
    setStatus((e as Error).message, "err");
    return false;
  }
}

// Template for new scripts: parameters first, model in try/except, optional 3MF export.
// The export file name comes from the script's own file name, so it is never typed in.
const NEW_TEMPLATE = `from build123d import *
from pathlib import Path
import time

# Algebra mode only (no "with BuildPart()" blocks): shapes are combined with + - & and moved with * and Pos/Rot.

def ts(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}")

# ---- parameters (mm) ----
export = False                 # True writes <script name>.3mf next to this script
name = Path(__file__).stem     # export file name = script name, never typed by hand

width, depth, height = 40, 30, 20
radius = 3

ts("start")
try:
    # ---- model ----
    ob = Box(width, depth, height)
    ob = fillet(ob.edges().filter_by(Axis.Z), radius)
    ts("model built")

    show_object(ob)

    # ---- export ----
    if export:
        exporter = Mesher()
        exporter.add_shape(ob)
        exporter.write(f"{name}.3mf")
        ts(f"exported {name}.3mf")

except Exception:
    import traceback
    ts("failed")
    traceback.print_exc()
    raise   # keeps the run marked as failed
`;

async function afterTreeChange(openPath: string | null) {
  tree.setData(await api.files());
  if (openPath) await openFile(openPath);
}

async function duplicateFile() {
  if (!currentPath) return;
  const dot = currentPath.lastIndexOf(".");
  const input = window.prompt("Name of the copy:", `${currentPath.slice(0, dot)}_copy.py`);
  if (!input || input === currentPath) return;
  const target = input.endsWith(".py") ? input : `${input}.py`;
  try {
    const r = await api.duplicate(currentPath, target);
    await afterTreeChange(r.path);
  } catch (e) {
    setStatus((e as Error).message, "err");
  }
}

async function renameFile() {
  if (!currentPath) return;
  const input = window.prompt("Rename script to:", currentPath);
  if (!input || input === currentPath) return;
  if (dirty && !window.confirm(`Discard unsaved changes to ${currentPath}?`)) return;
  const target = input.endsWith(".py") ? input : `${input}.py`;
  try {
    const r = await api.rename(currentPath, target);
    setDirty(false);
    await afterTreeChange(r.path);
  } catch (e) {
    setStatus((e as Error).message, "err");
  }
}

async function deleteFile() {
  if (!currentPath) return;
  if (!window.confirm(`Delete ${currentPath}? This cannot be undone.`)) return;
  try {
    await api.remove(currentPath);
    currentPath = null;
    setDirty(false);
    await afterTreeChange(null);
    $("#current-file").textContent = "no file open";
  } catch (e) {
    setStatus((e as Error).message, "err");
  }
}

async function newFile() {
  const dir = currentPath ? currentPath.split("/").slice(0, -1).join("/") : "projects";
  const input = window.prompt("New script path:", `${dir}/new_part.py`);
  if (!input) return;
  if (dirty && !window.confirm(`Discard unsaved changes to ${currentPath}?`)) return;
  const path = input.endsWith(".py") ? input : `${input}.py`;
  const template = NEW_TEMPLATE;
  try {
    await api.save(path, template);
    tree.setData(await api.files());
    setDirty(false);
    await openFile(path);
    toggleCode(true);
  } catch (e) {
    setStatus((e as Error).message, "err");
  }
}

$("#btn-save").onclick = () => void save();
$("#btn-run").onclick = () => void render(true, editor.getDoc());
for (const [id, icon] of [["new", "plus"], ["dup", "copy"], ["rename", "rename"], ["delete", "trash"]] as const) {
  setIcon($(`#btn-${id}`), icon);
}
$("#btn-new").onclick = () => void newFile();
$("#btn-dup").onclick = () => void duplicateFile();
$("#btn-rename").onclick = () => void renameFile();
$("#btn-delete").onclick = () => void deleteFile();
window.addEventListener("beforeunload", (e) => {
  if (dirty) e.preventDefault();
});

$("#search").addEventListener("input", (e) => tree.setFilter((e.target as HTMLInputElement).value));

// close the Download menu when tapping elsewhere
document.addEventListener("pointerdown", (e) => {
  const d = $<HTMLDetailsElement>("#downloads");
  if (d.open && !d.contains(e.target as Node)) d.open = false;
});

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
  if (!$<HTMLInputElement>("#auto").checked || !currentPath || rendering || dirty) return;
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
    druckwerkUrl = (await api.config()).druckwerk_url ?? "";
  } catch {
    druckwerkUrl = "";
  }
  editor.setEditable(true);
  void assets.refresh();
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
