"""Web backend: browse build123d scripts, render them and serve the results.

The browser can list, read, save and render scripts (including unsaved editor buffers)
and upload images / fonts that scripts can use. This is arbitrary code execution for
anyone who can reach the server: run it on trusted networks only.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
import uuid
from collections import OrderedDict
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

REPO_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = Path(os.environ.get("CAD_ROOT", REPO_DIR)).resolve()
# top-level folders (relative to ROOT_DIR) that are exposed in the viewer
SCRIPT_DIRS = [d.strip() for d in os.environ.get("CAD_DIRS", "projects,examples").split(",") if d.strip()]
RUN_TIMEOUT = float(os.environ.get("CAD_RUN_TIMEOUT", "300"))
MAX_PARALLEL = int(os.environ.get("CAD_MAX_PARALLEL", "2"))
KEEP_RUNS = int(os.environ.get("CAD_KEEP_RUNS", "20"))
MAX_SOURCE = 2_000_000  # bytes accepted for a saved / rendered script
MAX_OUTPUT = 1_000_000  # characters of stdout/stderr returned to the browser
SKIP_DIRS = {".git", "__pycache__", ".venv", "venv", "node_modules", ".ipynb_checkpoints"}

RUNS_DIR = Path(tempfile.gettempdir()) / "cad-studio-runs"
RUNS_DIR.mkdir(exist_ok=True)
_STATUS_FILE = RUNS_DIR / f"status-{hashlib.sha1(str(ROOT_DIR).encode()).hexdigest()[:10]}.json"

app = FastAPI(title="build123d web viewer")
_semaphore: asyncio.Semaphore | None = None
# (path, signature) -> render result; most recently used last
_cache: "OrderedDict[tuple[str, tuple], dict]" = OrderedDict()
# script path -> outcome of its last run: "ok" | "failed" | "empty" (ran, but nothing shown or written)
_status: dict[str, str] = {}


def _load_status() -> None:
    try:
        data = json.loads(_STATUS_FILE.read_text())
        _status.update({k: v for k, v in data.items() if v in ("ok", "failed", "empty")})
    except (OSError, ValueError, AttributeError):
        pass


def _set_status(path: str, value: str | None) -> None:
    """Remember the outcome of a run; kept in the temp dir so the icons survive a restart."""
    if value is None:
        _status.pop(path, None)
    else:
        _status[path] = value
    try:
        tmp = _STATUS_FILE.with_name(_STATUS_FILE.name + ".tmp")
        tmp.write_text(json.dumps(_status))
        os.replace(tmp, _STATUS_FILE)
    except OSError:
        pass


_load_status()


def _resolve(rel: str) -> Path:
    """Map a path from the browser to a file inside one of the allowed dirs."""
    p = (ROOT_DIR / rel).resolve()
    for d in SCRIPT_DIRS:
        base = (ROOT_DIR / d).resolve()
        if p == base or base in p.parents:
            return p
    raise HTTPException(403, f"path outside of allowed folders: {rel}")


def _tree(path: Path) -> list[dict]:
    items = []
    for child in sorted(path.iterdir(), key=lambda c: (c.is_file(), c.name.lower())):
        if child.name in SKIP_DIRS or child.name.startswith("."):
            continue
        rel = child.relative_to(ROOT_DIR).as_posix()
        if child.is_dir():
            sub = _tree(child)
            if sub:
                items.append({"type": "dir", "name": child.name, "path": rel, "children": sub})
        elif child.suffix == ".py":
            node = {"type": "file", "name": child.name, "path": rel, "mtime": child.stat().st_mtime}
            if rel in _status:
                node["status"] = _status[rel]
            items.append(node)
    return items


# Where the Druckwerk slicer lives, relative to this page. Default fits the shared reverse proxy (/cad/ and /druckwerk/ on one host).
# Empty string hides the "send to Druckwerk" buttons.
DRUCKWERK_URL = os.environ.get("DRUCKWERK_URL", "../druckwerk/")


@app.get("/api/config")
def config():
    return {"edit": True, "druckwerk_url": DRUCKWERK_URL}


# --------------------------------------------------------------------------- #
# Uploaded assets (fonts / images) that scripts can use via asset("name")
# --------------------------------------------------------------------------- #
ASSETS_DIR = Path(os.environ.get("CAD_ASSETS", ROOT_DIR / "assets")).resolve()
MAX_ASSET = int(os.environ.get("CAD_MAX_ASSET", str(20_000_000)))  # bytes
FONT_EXT = {".ttf", ".otf", ".ttc"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".svg", ".webp", ".bmp"}
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,100}$")
_MAGIC = {
    ".ttf": (b"\x00\x01\x00\x00", b"true"),
    ".otf": (b"OTTO",),
    ".ttc": (b"ttcf",),
    ".png": (b"\x89PNG\r\n\x1a\n",),
    ".jpg": (b"\xff\xd8\xff",),
    ".jpeg": (b"\xff\xd8\xff",),
    ".webp": (b"RIFF",),
    ".bmp": (b"BM",),
}


def _asset_kind(name: str) -> str | None:
    ext = Path(name).suffix.lower()
    return "font" if ext in FONT_EXT else "image" if ext in IMAGE_EXT else None


def _asset_path(name: str) -> Path:
    """Validate a plain file name (no directories) and map it into ASSETS_DIR."""
    if not _NAME_RE.match(name) or ".." in name or _asset_kind(name) is None:
        raise HTTPException(400, "invalid file name (letters, digits, space . _ - ( ) +; "
                                 "extensions: ttf otf ttc png jpg jpeg svg webp bmp)")
    return ASSETS_DIR / name


@app.get("/api/assets")
def list_assets():
    items = []
    if ASSETS_DIR.is_dir():
        for f in sorted(ASSETS_DIR.iterdir(), key=lambda c: c.name.lower()):
            kind = _asset_kind(f.name)
            if f.is_file() and kind and _NAME_RE.match(f.name):
                items.append({"name": f.name, "kind": kind, "size": f.stat().st_size})
    return items


@app.put("/api/assets")
async def upload_asset(request: Request, name: str):
    p = _asset_path(name)
    ext = p.suffix.lower()
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_ASSET:
            raise HTTPException(413, f"file too large (max {MAX_ASSET // 1_000_000} MB)")
    if not data:
        raise HTTPException(400, "empty file")
    if ext == ".svg":
        head = bytes(data[:2000]).lower()
        if b"<svg" not in bytes(data[:100_000]).lower() and b"<svg" not in head:
            raise HTTPException(400, "not an SVG file")
    elif not bytes(data).startswith(_MAGIC[ext]):
        raise HTTPException(400, f"file content does not look like a {ext[1:]} file")
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(bytes(data))
    os.replace(tmp, p)
    return {"ok": True, "name": p.name, "kind": _asset_kind(p.name), "size": len(data)}


@app.get("/api/assets/{name}")
def get_asset(name: str):
    p = _asset_path(name)
    if not p.is_file():
        raise HTTPException(404, "file not found")
    return FileResponse(p, filename=p.name, headers={"X-Content-Type-Options": "nosniff",
                                                      "Content-Security-Policy": "sandbox"})


@app.delete("/api/assets/{name}")
def delete_asset(name: str):
    p = _asset_path(name)
    if not p.is_file():
        raise HTTPException(404, "file not found")
    p.unlink()
    return {"ok": True}


class AssetCopyBody(BaseModel):
    name: str
    new_name: str


def _asset_target(body: AssetCopyBody) -> tuple[Path, Path]:
    src, dst = _asset_path(body.name), _asset_path(body.new_name)
    if not src.is_file():
        raise HTTPException(404, "file not found")
    if src.suffix.lower() != dst.suffix.lower():
        raise HTTPException(400, "the file extension must stay the same")
    if dst.exists():
        raise HTTPException(409, "target already exists")
    return src, dst


@app.post("/api/assets/rename")
def rename_asset(body: AssetCopyBody):
    src, dst = _asset_target(body)
    os.replace(src, dst)
    _cache.clear()
    return {"ok": True, "name": dst.name}


@app.post("/api/assets/duplicate")
def duplicate_asset(body: AssetCopyBody):
    src, dst = _asset_target(body)
    shutil.copyfile(src, dst)
    return {"ok": True, "name": dst.name}


@app.get("/api/files")
def list_files():
    roots = []
    for d in SCRIPT_DIRS:
        p = ROOT_DIR / d
        if p.is_dir():
            roots.append({"type": "dir", "name": d, "path": d, "children": _tree(p)})
    return roots


@app.get("/api/file")
def read_file(path: str):
    p = _resolve(path)
    if not p.is_file():
        raise HTTPException(404, "file not found")
    return {"path": path, "mtime": p.stat().st_mtime,
            "content": p.read_text(encoding="utf-8", errors="replace")}


class SaveBody(BaseModel):
    path: str
    content: str


@app.put("/api/file")
def save_file(body: SaveBody):
    p = _resolve(body.path)
    if p.suffix != ".py":
        raise HTTPException(400, "only .py files can be written")
    if p.is_dir():
        raise HTTPException(400, "path is a directory")
    if len(body.content.encode()) > MAX_SOURCE:
        raise HTTPException(413, "script too large")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")  # write + rename: a crash never leaves half a script
    tmp.write_text(body.content, encoding="utf-8")
    os.replace(tmp, p)
    return {"ok": True, "mtime": p.stat().st_mtime}


def _py_file(rel: str, must_exist: bool = True) -> Path:
    p = _resolve(rel)
    if p.suffix != ".py":
        raise HTTPException(400, "only .py files can be changed")
    if must_exist and not p.is_file():
        raise HTTPException(404, "file not found")
    return p


class DeleteBody(BaseModel):
    path: str


@app.delete("/api/file")
def delete_file(body: DeleteBody):
    p = _py_file(body.path)
    p.unlink()
    _cache.clear()
    _set_status(body.path, None)
    return {"ok": True}


class RenameBody(BaseModel):
    path: str
    new_path: str


@app.post("/api/file/rename")
def rename_file(body: RenameBody):
    src = _py_file(body.path)
    dst = _py_file(body.new_path, must_exist=False)
    if dst.exists():
        raise HTTPException(409, "target already exists")
    dst.parent.mkdir(parents=True, exist_ok=True)
    os.replace(src, dst)
    _cache.clear()
    if body.path in _status:
        _set_status(body.new_path, _status[body.path])
        _set_status(body.path, None)
    return {"ok": True, "path": body.new_path}


class DuplicateBody(BaseModel):
    path: str
    new_path: str


@app.post("/api/file/duplicate")
def duplicate_file(body: DuplicateBody):
    src = _py_file(body.path)
    dst = _py_file(body.new_path, must_exist=False)
    if dst.exists():
        raise HTTPException(409, "target already exists")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
    return {"ok": True, "path": body.new_path}


class RenderBody(BaseModel):
    path: str
    force: bool = False  # ignore the cache
    content: str | None = None  # unsaved editor buffer


def _clip(s: str) -> str:
    return s if len(s) <= MAX_OUTPUT else s[:MAX_OUTPUT] + "\n... [output truncated]\n"


def _signature(p: Path) -> tuple:
    """Changes when the script or any .py next to it (helper imports) changes."""
    sigs = [(f.name, f.stat().st_mtime_ns) for f in sorted(p.parent.glob("*.py"))]
    if ASSETS_DIR.is_dir():  # replacing an uploaded font / image must invalidate the cache
        sigs += [(f.name, f.stat().st_mtime_ns) for f in sorted(ASSETS_DIR.iterdir()) if f.is_file()]
    return tuple(sigs)


def _prune_runs() -> None:
    runs = sorted((d for d in RUNS_DIR.iterdir() if d.is_dir()), key=lambda d: d.stat().st_mtime)
    for d in runs[: max(0, len(runs) - KEEP_RUNS)]:
        shutil.rmtree(d, ignore_errors=True)
    for key in [k for k, r in _cache.items() if not (RUNS_DIR / r["run_id"]).is_dir()]:
        del _cache[key]


async def _execute(p: Path, source: str | None = None) -> dict:
    run_id = uuid.uuid4().hex[:12]
    run_dir = RUNS_DIR / run_id
    run_dir.mkdir()
    result_path = run_dir / "result.json"
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONPATH=str(REPO_DIR), CAD_ASSETS=str(ASSETS_DIR))
    started = time.monotonic()
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "backend.runner", str(p), str(result_path), str(run_dir),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
        cwd=str(p.parent),
    )
    timed_out = False
    if source is None:
        source = p.read_text(encoding="utf-8", errors="replace")
    try:
        out, err = await asyncio.wait_for(proc.communicate(source.encode()), RUN_TIMEOUT)
    except asyncio.TimeoutError:
        timed_out = True
        proc.kill()
        out, err = await proc.communicate()

    result: dict = {"ok": False, "objects": [], "errors": [], "artifacts": [], "exports": []}
    try:
        text = result_path.read_text()
        if text:
            result = json.loads(text)
    except (OSError, ValueError):
        pass
    result_path.unlink(missing_ok=True)

    stderr = err.decode(errors="replace")
    if timed_out:
        stderr += f"\n[killed: run exceeded {RUN_TIMEOUT:.0f}s timeout]\n"
    return {
        "run_id": run_id,
        "path": p.relative_to(ROOT_DIR).as_posix(),
        "ok": bool(result.get("ok")) and proc.returncode == 0 and not timed_out,
        "returncode": proc.returncode,
        "duration": round(time.monotonic() - started, 2),
        "stdout": _clip(out.decode(errors="replace")),
        "stderr": _clip(stderr),
        "objects": result.get("objects", []),
        "errors": result.get("errors", []),
        "artifacts": result.get("artifacts", []),
        "exports": result.get("exports", []),
    }


def _outcome(result: dict) -> str:
    if not result["ok"]:
        return "failed"
    if not result["objects"] and not result["artifacts"] and not result["exports"]:
        return "empty"
    return "ok"


@app.post("/api/render")
async def render(body: RenderBody):
    global _semaphore
    if _semaphore is None:
        _semaphore = asyncio.Semaphore(MAX_PARALLEL)
    p = _resolve(body.path)
    if not p.is_file() or p.suffix != ".py":
        raise HTTPException(404, "file not found")

    if body.content is not None:
        if len(body.content.encode()) > MAX_SOURCE:
            raise HTTPException(413, "script too large")

    key = (body.path, _signature(p))
    if body.content is None and not body.force and key in _cache and (RUNS_DIR / _cache[key]["run_id"]).is_dir():
        _cache.move_to_end(key)
        _set_status(body.path, _outcome(_cache[key]))
        return {**_cache[key], "cached": True}

    async with _semaphore:
        result = await _execute(p, body.content)
    result["cached"] = False
    result["unsaved"] = body.content is not None
    _set_status(body.path, _outcome(result))
    if result["ok"] and body.content is None:  # failed / unsaved runs are not cached
        _cache[key] = result
    _prune_runs()
    return result


def _run_file(run_id: str, sub: str, name: str) -> Path:
    if not run_id.isalnum():
        raise HTTPException(404, "unknown run")
    base = (RUNS_DIR / run_id / sub).resolve()
    f = (base / name).resolve()
    if base not in f.parents or not f.is_file():
        raise HTTPException(404, "file not found")
    return f


@app.get("/api/artifacts/{run_id}/{name:path}")
def artifact(run_id: str, name: str):
    """A file the script wrote (STL / 3MF / STEP) during that run."""
    f = _run_file(run_id, "artifacts", name)
    return FileResponse(f, filename=f.name)


@app.get("/api/export/{run_id}/{name}")
def export(run_id: str, name: str):
    """All shown objects exported as one STL / 3MF."""
    f = _run_file(run_id, "export", name)
    return FileResponse(f, filename=f.name)


# --------------------------------------------------------------------------- #
# Static frontend (Vite build output)
# --------------------------------------------------------------------------- #
DIST = Path(os.environ.get("CAD_WEB_DIST", REPO_DIR / "web" / "dist"))


if DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        f = (DIST / full_path).resolve()
        # the page itself must always be revalidated, otherwise phones keep an old index.html
        # that still points at the old JS bundle (the hashed files under /assets may be cached)
        nocache = {"Cache-Control": "no-cache"}
        if full_path and DIST.resolve() in f.parents and f.is_file():
            return FileResponse(f, headers=nocache)
        return FileResponse(DIST / "index.html", headers=nocache)
else:

    @app.get("/")
    def no_frontend():
        return {"error": "frontend not built: run `npm run build` in web/ (or use `npm run dev`)"}
