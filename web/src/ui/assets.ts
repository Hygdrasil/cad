import { api, type Asset } from "../api";
import { setIcon } from "./icons";

/** Sidebar section that lists / uploads / deletes fonts and images and offers code snippets for scripts. */
export class AssetPanel {
  private readonly list: HTMLElement;
  private readonly loadedFonts = new Set<string>();

  constructor(
    el: HTMLElement,
    private readonly handlers: {
      onInsert: (code: string) => void;
      onStatus: (msg: string, cls?: string) => void;
      onChanged: () => void;
    },
  ) {
    this.list = el.querySelector<HTMLElement>(".asset-list")!;
    const input = el.querySelector<HTMLInputElement>("input[type=file]")!;
    el.querySelector<HTMLElement>(".asset-upload")!.onclick = () => input.click();
    input.onchange = () => {
      void this.upload([...(input.files ?? [])]);
      input.value = "";
    };
    // drag & drop files anywhere on the sidebar
    const sidebar = el.closest<HTMLElement>("#sidebar") ?? el;
    sidebar.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        sidebar.classList.add("dropping");
      }
    });
    sidebar.addEventListener("dragleave", () => sidebar.classList.remove("dropping"));
    sidebar.addEventListener("drop", (e) => {
      sidebar.classList.remove("dropping");
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      void this.upload([...e.dataTransfer.files]);
    });
  }

  async refresh() {
    try {
      this.render(await api.assets());
    } catch (e) {
      this.list.textContent = (e as Error).message;
    }
  }

  private async upload(files: File[]) {
    if (!files.length) return;
    const errors: string[] = [];
    for (const f of files) {
      this.handlers.onStatus(`uploading ${f.name}…`);
      try {
        await api.uploadAsset(f);
        this.loadedFonts.delete(f.name); // re-load the preview of a replaced font
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    await this.refresh();
    if (errors.length) this.handlers.onStatus(errors.join("; "), "err");
    else this.handlers.onStatus(`uploaded ${files.length} file${files.length === 1 ? "" : "s"}`, "ok");
    this.handlers.onChanged();
  }

  private async copyOrRename(a: Asset, mode: "rename" | "duplicate") {
    const dot = a.name.lastIndexOf(".");
    const suggestion = mode === "duplicate" ? `${a.name.slice(0, dot)}_copy${a.name.slice(dot)}` : a.name;
    const input = window.prompt(mode === "duplicate" ? "Name of the copy:" : "Rename to:", suggestion);
    if (!input || input === a.name) return;
    try {
      await (mode === "duplicate" ? api.duplicateAsset(a.name, input) : api.renameAsset(a.name, input));
      this.loadedFonts.delete(a.name);
      await this.refresh();
      this.handlers.onChanged();
      this.handlers.onStatus(mode === "duplicate" ? `copied to ${input}` : `renamed to ${input}`, "ok");
    } catch (e) {
      this.handlers.onStatus((e as Error).message, "err");
    }
  }

  private snippet(a: Asset): string {
    const n = JSON.stringify(a.name);
    if (a.kind === "font") return `Text("Text", 10, font_path=asset(${n}))`;
    if (a.name.toLowerCase().endsWith(".svg")) return `import_svg(asset(${n}))`;
    return `from PIL import Image\nimg = Image.open(asset(${n}))`;
  }

  private render(items: Asset[]) {
    this.list.textContent = "";
    if (!items.length) {
      const d = document.createElement("div");
      d.className = "empty";
      d.textContent = "No fonts or images yet.";
      this.list.append(d);
      return;
    }
    for (const a of items) {
      const row = document.createElement("div");
      row.className = "asset";
      const prev = document.createElement("span");
      prev.className = "asset-prev";
      if (a.kind === "image") {
        const img = document.createElement("img");
        img.src = `${api.assetUrl(a.name)}?v=${a.size}`;
        img.alt = "";
        img.loading = "lazy";
        prev.append(img);
      } else {
        prev.textContent = "Aa";
        void this.loadFont(a, prev);
      }
      const name = document.createElement("span");
      name.className = "asset-name";
      name.textContent = a.name;
      name.title = `${a.name} · ${(a.size / 1024).toFixed(0)} kB`;
      const ins = document.createElement("button");
      ins.textContent = "Insert";
      ins.title = "Insert a code snippet at the cursor";
      ins.onclick = () => this.handlers.onInsert(this.snippet(a));
      const dup = document.createElement("button");
      dup.title = "Duplicate";
      setIcon(dup, "copy");
      dup.onclick = () => void this.copyOrRename(a, "duplicate");
      const ren = document.createElement("button");
      ren.title = "Rename";
      setIcon(ren, "rename");
      ren.onclick = () => void this.copyOrRename(a, "rename");
      const del = document.createElement("button");
      del.title = "Delete";
      setIcon(del, "trash");
      del.onclick = async () => {
        if (!window.confirm(`Delete ${a.name}?`)) return;
        try {
          await api.deleteAsset(a.name);
          this.loadedFonts.delete(a.name);
          await this.refresh();
          this.handlers.onChanged();
        } catch (e) {
          this.handlers.onStatus((e as Error).message, "err");
        }
      };
      row.append(prev, name, ins, dup, ren, del);
      this.list.append(row);
    }
  }

  /** Preview the font by loading it into the page as a FontFace. */
  private async loadFont(a: Asset, el: HTMLElement) {
    const family = `asset-${a.name}-${a.size}`;
    try {
      if (!this.loadedFonts.has(family)) {
        const face = new FontFace(family, `url(${JSON.stringify(api.assetUrl(a.name))})`);
        document.fonts.add(await face.load());
        this.loadedFonts.add(family);
      }
      el.style.fontFamily = `"${family}"`;
    } catch {
      /* .ttc or unsupported by the browser: keep the plain label */
    }
  }
}
