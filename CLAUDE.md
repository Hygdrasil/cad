# build123d Studio: project rules

## Script template (new scripts and any script written for `projects/`)

* **Use build123d algebra mode only.** No `with BuildPart()` / `BuildSketch()` blocks. Build shapes as
  values and combine them with `+`, `-`, `&`, move them with `Pos(...) * shape` / `Rot(...) * shape`.
* **Add timestamps.** Print a `[HH:MM:SS]` line at the start, after the model is built, and on export/failure
  (`ts("...")` helper, see the template in `web/src/main.ts`, `NEW_TEMPLATE`).
* **Layout, in this order:** imports, `export` flag and `name`, parameters (mm), `try:` model + `show_object(...)`
  + export, `except` that prints the traceback and **re-raises** (so the file tree shows the run as failed).
* **Export is off by default** (`export = False`) and the default format is **3MF** via `Mesher`.
* **Never type the export file name.** Use `name = Path(__file__).stem`, so the file is `<script name>.3mf`.

## UI rules

* Everything must work on a **smartphone**: touch targets of at least 40 px (`@media (pointer: coarse)`),
  nothing that needs hover or a right click, layouts that wrap under 800 px width.
* The file tree shows the last run of each script: ✓ succeeded, ✗ failed, ○ nothing generated
  (no `show(...)` and no file written). The status lives in memory on the server and is reset on restart.

## File management

* Scripts: new (template above), duplicate (always asks for the name), rename, delete. Only `.py` files inside `CAD_DIRS`.
* Resources (fonts / images in `assets/`): upload, duplicate, rename (extension must stay), delete.
  Renaming a resource does not rewrite `asset("...")` references in scripts.

## Checks before finishing

* `cd web && npm run build` (typecheck + build) and `npm test`.
* Do not push without asking first.
