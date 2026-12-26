import type { RunStatus, TreeNode } from "../types";
import { STATUS_ICONS } from "./icons";

const TITLE: Record<RunStatus, string> = {
  ok: "last run succeeded",
  failed: "last run failed",
  empty: "last run produced nothing (no show(...) and no file written)",
};

/** File tree with a text filter. Directories are <details> elements. */
export class FileTree {
  private roots: TreeNode[] = [];
  private active: string | null = null;
  private filter = "";
  private readonly status = new Map<string, RunStatus>();

  constructor(
    private readonly el: HTMLElement,
    private readonly onOpen: (path: string) => void,
  ) {}

  setData(roots: TreeNode[]) {
    this.roots = roots;
    const seed = (nodes: TreeNode[]) =>
      nodes.forEach((n) => (n.type === "dir" ? seed(n.children ?? []) : n.status && this.status.set(n.path, n.status)));
    this.status.clear();
    seed(roots);
    this.render();
  }

  /** update the run-status icon of one file without rebuilding the tree */
  setStatus(path: string, status: RunStatus) {
    this.status.set(path, status);
    this.el.querySelectorAll<HTMLElement>(".f").forEach((f) => {
      if (f.dataset.path === path) this.paintIcon(f, status);
    });
  }

  private paintIcon(f: HTMLElement, status?: RunStatus) {
    f.querySelector(".st")?.remove();
    if (!status) return;
    const i = document.createElement("span");
    i.className = `st st-${status}`;
    i.innerHTML = STATUS_ICONS[status]; // constant markup
    i.title = TITLE[status];
    i.setAttribute("role", "img");
    i.setAttribute("aria-label", TITLE[status]);
    f.prepend(i);
  }

  setFilter(text: string) {
    this.filter = text.trim().toLowerCase();
    this.render();
  }

  setActive(path: string | null) {
    this.active = path;
    this.el.querySelectorAll<HTMLElement>(".f").forEach((f) => f.classList.toggle("active", f.dataset.path === path));
    // reveal
    const el = this.el.querySelector<HTMLElement>(".f.active");
    for (let p = el?.parentElement; p && p !== this.el; p = p.parentElement) {
      if (p instanceof HTMLDetailsElement) p.open = true;
    }
    el?.scrollIntoView({ block: "nearest" });
  }

  /** files in tree order, for keyboard navigation */
  files(): string[] {
    const out: string[] = [];
    const walk = (nodes: TreeNode[]) => nodes.forEach((n) => (n.type === "dir" ? walk(n.children ?? []) : out.push(n.path)));
    walk(this.roots);
    return out;
  }

  private render() {
    this.el.textContent = "";
    const shown = this.build(this.roots, this.el);
    if (!shown) {
      const d = document.createElement("div");
      d.className = "empty";
      d.textContent = this.roots.length ? "no matching scripts" : "no script folders found";
      this.el.append(d);
    }
    this.setActive(this.active);
  }

  /** returns true when something was rendered */
  private build(nodes: TreeNode[], parent: HTMLElement): boolean {
    let any = false;
    for (const n of nodes) {
      if (n.type === "dir") {
        const box = document.createElement("div");
        const inner = document.createElement("div");
        inner.className = "children";
        if (!this.build(n.children ?? [], inner)) continue;
        const d = document.createElement("details");
        d.open = !!this.filter || n.path.split("/").length <= 1;
        const s = document.createElement("summary");
        s.textContent = n.name;
        d.append(s, inner);
        box.append(d);
        parent.append(box);
        any = true;
      } else if (!this.filter || n.path.toLowerCase().includes(this.filter)) {
        const f = document.createElement("div");
        f.className = "f";
        f.title = n.path;
        const label = document.createElement("span");
        label.className = "fname";
        label.textContent = n.name;
        f.append(label);
        f.dataset.path = n.path;
        this.paintIcon(f, this.status.get(n.path));
        f.onclick = () => this.onOpen(n.path);
        parent.append(f);
        any = true;
      }
    }
    return any;
  }
}
