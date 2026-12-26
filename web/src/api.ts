import type { RenderResult, TreeNode } from "./types";

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = (await r.json()).detail || msg;
    } catch {
      /* keep statusText */
    }
    throw new Error(`${r.status}: ${msg}`);
  }
  return (await r.json()) as T;
}

export const api = {
  files: () => request<TreeNode[]>("GET", "api/files"),
  file: (path: string) =>
    request<{ path: string; mtime: number; content: string }>(
      "GET",
      `api/file?path=${encodeURIComponent(path)}`,
    ),
  config: () => request<{ edit: boolean; druckwerk_url?: string }>("GET", "api/config"),
  save: (path: string, content: string) =>
    request<{ ok: boolean; mtime: number }>("PUT", "api/file", { path, content }),
  remove: (path: string) => request<{ ok: boolean }>("DELETE", "api/file", { path }),
  rename: (path: string, newPath: string) =>
    request<{ ok: boolean; path: string }>("POST", "api/file/rename", { path, new_path: newPath }),
  duplicate: (path: string, newPath: string) =>
    request<{ ok: boolean; path: string }>("POST", "api/file/duplicate", { path, new_path: newPath }),
  /** `content` renders an unsaved editor buffer instead of the file on disk */
  render: (path: string, force = false, content?: string) =>
    request<RenderResult>("POST", "api/render", { path, force, content }),
  artifactUrl: (runId: string, name: string) =>
    `api/artifacts/${runId}/${name.split("/").map(encodeURIComponent).join("/")}`,
  exportUrl: (runId: string, name: string) => `api/export/${runId}/${encodeURIComponent(name)}`,
  assets: () => request<Asset[]>("GET", "api/assets"),
  /** raw file body, the server validates name, type and size */
  uploadAsset: async (file: File) => {
    const r = await fetch(`api/assets?name=${encodeURIComponent(file.name)}`, { method: "PUT", body: file });
    if (!r.ok) {
      let msg = r.statusText;
      try {
        msg = (await r.json()).detail || msg;
      } catch {
        /* keep statusText */
      }
      throw new Error(`${file.name}: ${msg}`);
    }
  },
  renameAsset: (name: string, newName: string) =>
    request<{ ok: boolean; name: string }>("POST", "api/assets/rename", { name, new_name: newName }),
  duplicateAsset: (name: string, newName: string) =>
    request<{ ok: boolean; name: string }>("POST", "api/assets/duplicate", { name, new_name: newName }),
  deleteAsset: (name: string) => request<{ ok: boolean }>("DELETE", `api/assets/${encodeURIComponent(name)}`),
  assetUrl: (name: string) => `api/assets/${encodeURIComponent(name)}`,
};

export interface Asset {
  name: string;
  kind: "font" | "image";
  size: number;
}
