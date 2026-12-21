"""Web backend: browse build123d scripts, render them and serve the results.

Read-only by default: the browser can list / read scripts and ask for a render of
a file that already exists on disk. With CAD_EDIT=1 it may also save scripts and
render an unsaved editor buffer (arbitrary code execution: trusted networks only).
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import tempfile
import time
import uuid
from collections import OrderedDict
from pathlib import Path

from fastapi import FastAPI, HTTPException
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
EDIT_ENABLED = os.environ.get("CAD_EDIT", "0").strip().lower() in ("1", "true", "yes", "on")
MAX_SOURCE = 2_000_000  # bytes accepted for a saved / rendered script
MAX_OUTPUT = 1_000_000  # characters of stdout/stderr returned to the browser
SKIP_DIRS = {".git", "__pycache__", ".venv", "venv", "node_modules", ".ipynb_checkpoints"}

RUNS_DIR = Path(tempfile.gettempdir()) / "cad-studio-runs"
RUNS_DIR.mkdir(exist_ok=True)

app = FastAPI(title="build123d web viewer")
_semaphore: asyncio.Semaphore | None = None
# (path, signature) -> render result; most recently used last
_cache: "OrderedDict[tuple[str, tuple], dict]" = OrderedDict()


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
            items.append({"type": "file", "name": child.name, "path": rel,
                          "mtime": child.stat().st_mtime})
    return items


@app.get("/api/config")
def config():
    return {"edit": EDIT_ENABLED}


def _require_edit() -> None:
    if not EDIT_ENABLED:
        raise HTTPException(403, "editing is disabled on this server (start it with CAD_EDIT=1)")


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
    _require_edit()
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


class RenderBody(BaseModel):
    path: str
    force: bool = False  # ignore the cache
    content: str | None = None  # unsaved editor buffer (needs CAD_EDIT=1)


def _clip(s: str) -> str:
    return s if len(s) <= MAX_OUTPUT else s[:MAX_OUTPUT] + "\n... [output truncated]\n"


def _signature(p: Path) -> tuple:
    """Changes when the script or any .py next to it (helper imports) changes."""
    sigs = [(f.name, f.stat().st_mtime_ns) for f in sorted(p.parent.glob("*.py"))]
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
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONPATH=str(REPO_DIR))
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


@app.post("/api/render")
async def render(body: RenderBody):
    global _semaphore
    if _semaphore is None:
        _semaphore = asyncio.Semaphore(MAX_PARALLEL)
    p = _resolve(body.path)
    if not p.is_file() or p.suffix != ".py":
        raise HTTPException(404, "file not found")

    if body.content is not None:
        _require_edit()
        if len(body.content.encode()) > MAX_SOURCE:
            raise HTTPException(413, "script too large")

    key = (body.path, _signature(p))
    if body.content is None and not body.force and key in _cache and (RUNS_DIR / _cache[key]["run_id"]).is_dir():
        _cache.move_to_end(key)
        return {**_cache[key], "cached": True}

    async with _semaphore:
        result = await _execute(p, body.content)
    result["cached"] = False
    result["unsaved"] = body.content is not None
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
        if full_path and DIST.resolve() in f.parents and f.is_file():
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
else:

    @app.get("/")
    def no_frontend():
        return {"error": "frontend not built: run `npm run build` in web/ (or use `npm run dev`)"}
