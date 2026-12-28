# build123d Studio

A web viewer (with an optional editor) for [build123d](https://github.com/gumyr/build123d) scripts, in the spirit of
[cq-server](https://github.com/CadQuery/cq-server): browse the scripts of the `projects/` submodule,
render one in the browser, measure it, and download the STL / 3MF files it produces.

```
backend/   FastAPI: file tree, source, render endpoint, downloads  (runner.py executes one script)
web/       Vite + TypeScript + three.js frontend
projects/  git submodule: Hygdrasil/3dprintProjects (private, optional)
examples/  demo script
```

## Using it

* Pick a script in the left tree (filter box on top). It is run on the server and everything passed
  to `show(...)` / `show_object(...)` appears in the viewer. `ocp_vscode` is stubbed, so existing scripts run unchanged.
* **Render** (R) forces a fresh run; results are cached until the script or a `.py` next to it changes.
  **auto** re-renders when the script file changes on disk.
* **Download** lists
  * *files the script wrote itself* (`.stl`, `.3mf`, `.step` created or changed during the run, e.g. via `Mesher().write(...)`), and
  * *an export of all shown objects* as one STL and one 3MF.
* **Measure** (M) works like PrusaSlicer's measure tool. Hover to highlight a feature, click to select it:

  | Feature            | Picked by                                   | Single result            |
  |--------------------|---------------------------------------------|--------------------------|
  | vertex / centre    | near a corner, or a circle's centre         | X, Y, Z                  |
  | edge               | straight edge                               | length, ΔX/ΔY/ΔZ         |
  | circle             | circular edge, or the wall of a cylinder    | radius, diameter, centre |
  | plane              | planar face                                 | normal                   |

  A second click gives the relation: distance (+ΔX/ΔY/ΔZ) between points, edges, circle centres and planes,
  the angle between edges / planes / edge and plane, and the shortest distance between skew edges.
  Click empty space or press Esc to start over.
* **Code** (E) opens the script in a side pane, read-only by default. **Output** shows stdout/stderr.

### Editor

The code pane is an editor (CodeMirror, Python highlighting):

* **Save** (Ctrl+S) writes the file; **▶ Run** (Ctrl+Enter) renders the editor contents *without* saving.
* **＋** creates a new script (default: next to the current one, from a small template).
* A ● next to the file name marks unsaved changes; switching files asks before discarding them,
  and **auto** re-render pauses while there are unsaved changes.
* Writes are limited to `.py` files inside `CAD_DIRS`, 2 MB at most.

**This is remote code execution for everyone who can reach the page** (including through the `/cad/` proxy
route, i.e. the whole LAN / tailnet). Only expose it on a trusted network.

### Fonts and images

The **Assets** section of the sidebar uploads fonts (`.ttf .otf .ttc`) and images (`.png .jpg .jpeg .svg .webp .bmp`,
20 MB max) into `CAD_ASSETS` (default `assets/`). Scripts get a built-in helper, no import needed:

```python
Text("Hello", 12, font_path=asset("MyFont.ttf"))
import_svg(asset("logo.svg"))
from PIL import Image; img = Image.open(asset("height.png"))
```

**Insert** puts the matching snippet into the editor. Replacing a file invalidates cached renders.

## Setup

```sh
git submodule update --init          # optional: fetches projects/, only with access to the private repo
```

The `projects/` submodule is **private and optional**. Without access, clone without `--recurse-submodules`
and skip the command above: `projects/` is then an empty folder for your own `.py` scripts, and
`examples/demo.py` works as a first test.

### Docker / Podman

```sh
docker compose up --build            # http://localhost:8000
```

### Local development

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.app:app --reload     # API on :8000

cd web && npm install
npm run dev                          # frontend on :5173, proxies /api to :8000
npm test                             # unit tests for the measuring maths
npm run build                        # production build into web/dist (served by uvicorn)
```

## Configuration (environment variables)

| Variable           | Default             | Meaning                                     |
|--------------------|---------------------|---------------------------------------------|
| `CAD_ROOT`         | repo root           | base directory                              |
| `CAD_DIRS`         | `projects,examples` | folders under `CAD_ROOT` shown in the tree  |
| `CAD_ASSETS`       | `assets`            | folder for uploaded fonts / images         |
| `CAD_MAX_ASSET`    | `20000000`          | max upload size in bytes                    |
| `CAD_RUN_TIMEOUT`  | `300`               | seconds before a run is killed              |
| `CAD_MAX_PARALLEL` | `2`                 | simultaneous script runs                    |
| `CAD_KEEP_RUNS`    | `20`                | rendered runs (and their downloads) kept    |
| `CAD_WEB_DIST`     | `web/dist`          | built frontend to serve                     |

## Notes

* Scripts run with their own folder as working directory (so `from helper import ...` and relative paths work).
  Files they write therefore land in `projects/` and show up in the submodule's `git status`;
  add `*.stl` / `*.3mf` to its `.gitignore` if you don't want to commit them.
* **Security:** the server executes the Python files found in `CAD_DIRS`. The browser can save and run any Python, so only bind it to localhost or a trusted network.
