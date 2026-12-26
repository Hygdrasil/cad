export type V3 = [number, number, number];

export interface FaceInfo {
  type: "PLANE" | "CYLINDER" | "CONE" | "SPHERE" | "TORUS" | "OTHER";
  normal?: V3;
  origin?: V3;
  radius?: number;
  center?: V3;
  axis?: V3;
}

export interface EdgeInfo {
  type: "LINE" | "CIRCLE" | "OTHER";
  /** flat xyz polyline */
  points: number[];
  radius?: number;
  center?: V3;
  axis?: V3;
}

export interface MeshObject {
  name: string;
  color: string | number[] | null;
  alpha: number | null;
  vertices: number[];
  triangles: number[];
  /** face index (into `faces`) of every triangle */
  face_ids: number[];
  faces: FaceInfo[];
  edges: EdgeInfo[];
  topo_vertices: number[];
  points: number[];
  bbox: { min: V3; max: V3 } | null;
  volume: number | null;
  area: number | null;
}

export interface FileEntry {
  size: number;
  name: string;
}

export interface RenderResult {
  run_id: string;
  path: string;
  ok: boolean;
  cached: boolean;
  /** the run used an unsaved editor buffer */
  unsaved?: boolean;
  returncode: number | null;
  duration: number;
  stdout: string;
  stderr: string;
  objects: MeshObject[];
  errors: string[];
  /** files the script wrote itself */
  artifacts: FileEntry[];
  /** all shown objects exported by the viewer */
  exports: FileEntry[];
}

export type RunStatus = "ok" | "failed" | "empty";

export interface TreeNode {
  type: "dir" | "file";
  name: string;
  path: string;
  mtime?: number;
  /** outcome of the last run: ok, failed, or empty (nothing shown or written) */
  status?: RunStatus;
  children?: TreeNode[];
}
