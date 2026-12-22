"""Executes a build123d script in an isolated process and captures show() calls.

Usage: python -m backend.runner <script_path> <result_json_path> <run_dir>  (source on stdin)

The script's source is read from stdin (so unsaved editor contents can be run)
but it is compiled with the real file path so tracebacks, __file__, relative
imports and relative file access behave as if the file itself was executed.

`ocp_vscode` (and `cq_editor`-style `show_object`) are replaced by stubs that
record the objects; after the script finishes they are tessellated and written
as JSON to <result_json_path>. stdout/stderr of the script are left untouched
so the parent process can capture them.
"""

from __future__ import annotations

import json
import math
import os
import sys
import traceback
import types

SHOWN: list[dict] = []


# --------------------------------------------------------------------------- #
# show() stubs
# --------------------------------------------------------------------------- #
def _as_list(value, n):
    if value is None:
        return [None] * n
    if isinstance(value, (list, tuple)) and not (
        # a single RGB(A) tuple is a colour, not a list of colours
        len(value) in (3, 4) and all(isinstance(v, (int, float)) for v in value)
    ):
        return list(value) + [None] * (n - len(value))
    return [value] * n


def show(*objs, names=None, colors=None, alphas=None, **_kwargs):
    # ocp_vscode allows show([a, b, c]) as well as show(a, b, c)
    if len(objs) == 1 and isinstance(objs[0], (list, tuple)):
        objs = tuple(objs[0])
    names_l = _as_list(names, len(objs))
    colors_l = _as_list(colors, len(objs))
    alphas_l = _as_list(alphas, len(objs))
    for i, obj in enumerate(objs):
        SHOWN.append(
            {"obj": obj, "name": names_l[i], "color": colors_l[i], "alpha": alphas_l[i]}
        )


def show_object(obj, name=None, options=None, **kwargs):
    options = options or {}
    SHOWN.append(
        {
            "obj": obj,
            "name": name,
            "color": kwargs.get("color", options.get("color")),
            "alpha": kwargs.get("alpha", options.get("alpha")),
        }
    )


def show_all(*_a, **_k):
    """ocp_vscode.show_all shows every CAD object in the caller's locals."""
    frame = sys._getframe(1)
    for name, value in frame.f_locals.items():
        if not name.startswith("_") and _is_cad(value):
            SHOWN.append({"obj": value, "name": name, "color": None, "alpha": None})


def _noop(*_a, **_k):
    return None


class _Anything:
    """Placeholder for enums / classes like Camera, Collapse used in kwargs."""

    def __getattr__(self, _name):
        return self

    def __call__(self, *_a, **_k):
        return self


def _install_asset_helper(builtins):
    """asset("name.ttf") -> absolute path of an uploaded font / image; ASSETS is the folder."""
    from pathlib import Path

    folder = Path(os.environ.get("CAD_ASSETS", "assets")).resolve()

    def asset(name: str) -> str:
        p = (folder / name).resolve()
        if folder not in p.parents or not p.is_file():
            have = sorted(f.name for f in folder.iterdir()) if folder.is_dir() else []
            raise FileNotFoundError(f"asset {name!r} not found; uploaded: {have}")
        return str(p)

    builtins.asset = asset
    builtins.ASSETS = folder


def _install_stubs():
    mod = types.ModuleType("ocp_vscode")
    mod.show = show
    mod.show_object = show_object
    mod.show_all = show_all
    for fn in ("set_port", "set_defaults", "reset_defaults", "show_clear",
               "set_viewer_config", "reset_show", "push_object", "status",
               "save_screenshot", "workspace_config", "get_port"):
        setattr(mod, fn, _noop)

    def _getattr(name):  # Camera, Collapse, Animation, ...
        return _Anything()

    mod.__getattr__ = _getattr
    mod.__all__ = ["show", "show_object", "show_all", "set_port", "set_defaults",
                   "reset_defaults", "show_clear", "Camera", "Collapse"]
    sys.modules["ocp_vscode"] = mod
    sys.modules["ocp_vscode.show"] = mod


# --------------------------------------------------------------------------- #
# Conversion to mesh JSON
# --------------------------------------------------------------------------- #
def _is_cad(value) -> bool:
    try:
        import build123d as bd
    except Exception:  # pragma: no cover
        return False
    return isinstance(value, (bd.Shape, bd.Builder))


def _to_shapes(obj):
    """Yield (suffix, build123d Shape) pairs from whatever the user passed."""
    import build123d as bd

    if obj is None:
        return
    if isinstance(obj, bd.BuildPart):
        obj = obj.part
    elif isinstance(obj, bd.BuildSketch):
        obj = obj.sketch
    elif isinstance(obj, bd.BuildLine):
        obj = obj.line
    if isinstance(obj, (list, tuple, set)) or type(obj).__name__ == "ShapeList":
        for i, o in enumerate(obj):
            for suffix, s in _to_shapes(o):
                yield f"[{i}]{suffix}", s
        return
    if isinstance(obj, bd.Shape):
        yield "", obj
        return
    if isinstance(obj, bd.Location):
        yield "", bd.Vertex(*obj.position)
        return
    if isinstance(obj, bd.Vector):
        yield "", bd.Vertex(obj.X, obj.Y, obj.Z)
        return
    # CadQuery Workplane / other wrappers that expose wrapped OCP shapes
    wrapped = getattr(obj, "wrapped", None)
    if wrapped is not None:
        yield "", bd.Shape.cast(wrapped) if hasattr(bd.Shape, "cast") else bd.Compound(wrapped)
        return
    if hasattr(obj, "toCompound"):
        yield "", bd.Compound(obj.toCompound().wrapped)
        return
    raise TypeError(f"cannot display object of type {type(obj).__name__}")


def _color_of(entry, shape):
    c = entry.get("color")
    if c is None:
        c = getattr(shape, "color", None)
    if c is None:
        return None
    if isinstance(c, str):
        return c
    if hasattr(c, "to_tuple"):  # build123d Color
        r, g, b, a = c.to_tuple()
        return [r, g, b, a]
    if isinstance(c, (list, tuple)):
        vals = list(c)
        if any(v > 1 for v in vals[:3]):  # 0-255 range
            vals = [v / 255 for v in vals[:3]] + vals[3:]
        return vals
    return str(c)


def _geom_name(shape) -> str:
    """Upper-case geometry type of an edge/face ("LINE", "CIRCLE", "PLANE", ...)."""
    gt = shape.geom_type
    if callable(gt):
        gt = gt()
    return getattr(gt, "name", str(gt)).split(".")[-1].upper()


def _r(values):
    return [round(float(v), 5) for v in values]


def _xyz(p):
    """gp_Pnt / gp_Dir / build123d Vector -> [x, y, z]."""
    if hasattr(p, "X") and callable(p.X):  # OCP gp_*
        return _r((p.X(), p.Y(), p.Z()))
    return _r((p.X, p.Y, p.Z))


def _face_info(face) -> dict:
    """Analytic description of a face (used by the client's measuring tool).

    Only build123d's public API is used (no OCP / nanocct imports), so this works
    with every build123d release regardless of which OpenCascade binding it ships.
    """
    kind = _geom_name(face)
    info: dict = {"type": kind if kind in ("PLANE", "CYLINDER", "CONE", "SPHERE", "TORUS") else "OTHER"}
    try:
        if kind == "PLANE":
            info["normal"] = _xyz(face.normal_at())
            info["origin"] = _xyz(face.center())
        elif kind in ("CYLINDER", "CONE", "SPHERE"):
            axis = face.axis_of_rotation
            info["center"] = _xyz(axis.position)
            info["axis"] = _xyz(axis.direction)
            radius = getattr(face, "radius", None)
            if radius is not None:
                info["radius"] = round(float(radius), 5)
            elif kind != "CYLINDER":
                pass
            else:  # older build123d without Face.radius
                info["type"] = "OTHER"
    except Exception:
        info = {"type": "OTHER"}
    return info


def _edge_info(edge, tol) -> dict | None:
    """Polyline + analytic description of an edge."""
    kind = _geom_name(edge)
    try:
        if kind == "LINE":
            pts = [edge.position_at(0), edge.position_at(1)]
        else:
            n = max(8, min(128, int(math.ceil(edge.length / max(tol * 10, 1e-3)))))
            pts = [edge.position_at(i / n) for i in range(n + 1)]
    except Exception:
        return None
    info: dict = {"type": "LINE" if kind == "LINE" else "OTHER",
                  "points": _r(c for p in pts for c in (p.X, p.Y, p.Z))}
    if kind == "CIRCLE":
        try:
            info.update(radius=round(float(edge.radius), 5), center=_xyz(edge.arc_center),
                        axis=_xyz(edge.normal()), type="CIRCLE")
        except Exception:
            pass  # stays a plain polyline
    return info


def _mesh(shape, tol, ang_tol):
    """Tessellate a shape, keeping the face / edge / vertex topology.

    `triangles` index into `vertices`; `face_ids[i]` is the index in `faces` of
    triangle i. Faces are tessellated one by one so vertices are not shared
    between faces (gives crisp CAD shading and a trivial triangle -> face map).
    """
    vertices, triangles, face_ids, faces = [], [], [], []
    for face in shape.faces():
        try:
            verts, tris = face.tessellate(tol, ang_tol)
        except Exception:
            continue
        if not tris:
            continue
        base = len(vertices) // 3
        vertices.extend(c for v in verts for c in (v.X, v.Y, v.Z))
        triangles.extend(base + i for t in tris for i in t)
        face_ids.extend([len(faces)] * len(tris))
        faces.append(_face_info(face))
    vertices = _r(vertices)

    edges = [e for e in (_edge_info(e, tol) for e in shape.edges()) if e]
    topo_vertices = _r(c for v in shape.vertices() for c in (v.X, v.Y, v.Z))
    points = topo_vertices if not faces and not edges else []

    bbox = None
    try:
        bb = shape.bounding_box()
        bbox = {"min": [bb.min.X, bb.min.Y, bb.min.Z], "max": [bb.max.X, bb.max.Y, bb.max.Z]}
    except Exception:
        pass
    volume = area = None
    try:
        if faces:
            area = round(shape.area, 4)
            if shape.solids():
                volume = round(shape.volume, 4)
    except Exception:
        pass

    return {"vertices": vertices, "triangles": triangles, "face_ids": face_ids,
            "faces": faces, "edges": edges, "topo_vertices": topo_vertices,
            "points": points, "bbox": bbox, "volume": volume, "area": area}


def _convert(entries, tol=0.05, ang_tol=0.2):
    out, errors, shapes = [], [], []
    for idx, entry in enumerate(entries):
        base = entry.get("name") or f"object_{idx}"
        try:
            for suffix, shape in _to_shapes(entry["obj"]):
                name = base + suffix
                label = getattr(shape, "label", "") or ""
                if label and not entry.get("name"):
                    name = label
                # scale tessellation tolerance with the object size
                try:
                    diag = shape.bounding_box().diagonal
                    t = max(tol, diag / 2000) if diag else tol
                except Exception:
                    t = tol
                m = _mesh(shape, t, ang_tol)
                m.update({"name": name, "color": _color_of(entry, shape),
                          "alpha": entry.get("alpha")})
                out.append(m)
                if m["faces"]:
                    shapes.append(shape)
        except Exception as exc:  # keep going with the other objects
            errors.append(f"{base}: {exc}")
    return out, errors, shapes


# --------------------------------------------------------------------------- #
# Files written by the script / export of the shown objects
# --------------------------------------------------------------------------- #
ARTIFACT_SUFFIXES = {".stl", ".3mf", ".step", ".stp"}


def _snapshot(directory: str) -> dict:
    """{path: (mtime_ns, size)} of exportable files in a folder and its sub-folders (1 level)."""
    found = {}
    try:
        for entry in os.scandir(directory):
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith((".", "__")):
                try:
                    children = list(os.scandir(entry.path))
                except OSError:
                    continue
            elif entry.is_file():
                children = [entry]
            else:
                continue
            for child in children:
                if child.is_file() and os.path.splitext(child.name)[1].lower() in ARTIFACT_SUFFIXES:
                    st = child.stat()
                    found[child.path] = (st.st_mtime_ns, st.st_size)
    except OSError:
        pass
    return found


def _collect_artifacts(before: dict, script_dir: str, run_dir: str) -> list[dict]:
    """Copy files the script created/changed into <run_dir>/artifacts."""
    import shutil

    artifacts = []
    for path, sig in sorted(_snapshot(script_dir).items()):
        if before.get(path) == sig:
            continue
        rel = os.path.relpath(path, script_dir).replace(os.sep, "/")
        dest = os.path.join(run_dir, "artifacts", rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copy2(path, dest)
        artifacts.append({"name": rel, "size": sig[1]})
    return artifacts


def _export_shown(shapes, run_dir: str) -> list[dict]:
    """Write all shown solids as one STL and one 3MF file."""
    import build123d as bd

    out = []
    if not shapes:
        return out
    os.makedirs(os.path.join(run_dir, "export"), exist_ok=True)
    compound = bd.Compound(shapes) if len(shapes) > 1 else shapes[0]
    try:
        path = os.path.join(run_dir, "export", "shown.stl")
        bd.export_stl(compound, path)
        out.append({"name": "shown.stl", "size": os.path.getsize(path)})
    except Exception as exc:
        print(f"[studio] STL export of shown objects failed: {exc}", file=sys.stderr)
    try:
        path = os.path.join(run_dir, "export", "shown.3mf")
        mesher = bd.Mesher()
        for s in shapes:
            mesher.add_shape(s)
        mesher.write(path)
        out.append({"name": "shown.3mf", "size": os.path.getsize(path)})
    except Exception as exc:
        print(f"[studio] 3MF export of shown objects failed: {exc}", file=sys.stderr)
    return out


# --------------------------------------------------------------------------- #
def main():
    script_path, result_path, run_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    source = sys.stdin.read()

    script_dir = os.path.dirname(os.path.abspath(script_path))
    os.chdir(script_dir)
    sys.path.insert(0, script_dir)
    sys.argv = [script_path]

    _install_stubs()
    import builtins
    builtins.show_object = show_object  # CQ-editor style scripts
    builtins.show = show
    _install_asset_helper(builtins)

    before = _snapshot(script_dir)
    result = {"ok": True, "objects": [], "errors": [], "artifacts": [], "exports": []}
    glb = {"__name__": "__main__", "__file__": os.path.abspath(script_path),
           "__builtins__": builtins}
    try:
        import linecache
        abs_path = os.path.abspath(script_path)
        # make tracebacks show the (possibly unsaved) source lines
        linecache.cache[abs_path] = (len(source), None, source.splitlines(True), abs_path)
        code = compile(source, abs_path, "exec")
        exec(code, glb)
    except SystemExit as exc:
        if exc.code not in (None, 0):
            result["ok"] = False
    except BaseException:
        result["ok"] = False
        # hide the runner frame from the traceback
        etype, value, tb = sys.exc_info()
        traceback.print_exception(etype, value, tb.tb_next)
    finally:
        sys.stdout.flush()
        sys.stderr.flush()

    try:
        result["artifacts"] = _collect_artifacts(before, script_dir, run_dir)
    except Exception as exc:
        result["errors"].append(f"collecting generated files failed: {exc}")

    try:
        objects, errors, shapes = _convert(SHOWN)
        result["objects"] = objects
        result["errors"] += errors
        result["exports"] = _export_shown(shapes, run_dir)
    except Exception as exc:
        result["errors"].append(f"conversion failed: {exc}")

    with open(result_path, "w") as fh:
        json.dump(result, fh)
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
