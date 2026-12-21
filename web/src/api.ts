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
  render: (path: string, force = false) =>
    request<RenderResult>("POST", "api/render", { path, force }),
  artifactUrl: (runId: string, name: string) =>
    `api/artifacts/${runId}/${name.split("/").map(encodeURIComponent).join("/")}`,
  exportUrl: (runId: string, name: string) => `api/export/${runId}/${encodeURIComponent(name)}`,
};
