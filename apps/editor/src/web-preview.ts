import type { BodyProxy, DocumentParameter, ParameterTable, Parts, Scene, SolidMaterial, TimelineStatus } from "@pamatcad/sdk";

type Body = { proxy: BodyProxy; material?: SolidMaterial; name?: string | null };
export type Preview = {
  parts: Parts;
  bodies: Body[];
  branch: string;
  branches: {id: string; name: string}[];
  parameters: Pick<DocumentParameter, "id" | "name" | "unit">[];
  presentation: string | null;
  tessellated: string[];
};

export async function scenePreview(scene: Scene, {table, timeline}: {table: ParameterTable; timeline: TimelineStatus},
  presentation: string | null): Promise<Preview> {
  const bodies: Body[] = [];
  const [revisions, parts] = await Promise.all([scene.bodies.revisions(), scene.parts.list()]);
  for (let i = 0; i < revisions.length; i += 16) {
    bodies.push(...await Promise.all(revisions.slice(i, i + 16).map(async ({body, revision, material}) => ({
      proxy: await scene.getProxyFor(body, {revision}), material, name: timeline.metadata[body.id]?.name,
    }))));
  }
  return {
    parts, bodies, presentation, branch: timeline.branch,
    branches: timeline.branches.map(({id, name}) => ({id, name})),
    parameters: table.parameters.map(({id, name, unit}) => ({id, name, unit})),
    tessellated: timeline.tessellatedSources ?? [],
  };
}

// Four aligned 32-bit arrays per body, then UTF-8 metadata and its little-endian byte length.
// The CLI writes the same layout in web_export.rs. No topology or modeling commands are needed.
export function encodePreview({bodies, ...scene}: Preview): Blob {
  const buffers: BlobPart[] = [];
  const records = bodies.map(({proxy, material, name}) => {
    const arrays = [proxy.positions, proxy.normals, proxy.triangles, proxy.edgePoints];
    for (const array of arrays) buffers.push(array as ArrayBufferView<ArrayBuffer>);
    return {
      id: proxy.body.id, kind: proxy.kind, bodyNumber: proxy.bodyNumber, meshName: proxy.meshName, material, name,
      lengths: arrays.map(a => a.length),
      edges: proxy.edges.map(e => [e.firstPoint, e.pointCount, e.closed]),
    };
  });
  const metadata = new TextEncoder().encode(JSON.stringify({version: 1, ...scene, bodies: records}));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, metadata.length, true);
  return new Blob([...buffers, metadata, size]);
}

type RecordBody = Omit<Body, "proxy"> & {
  id: string; kind?: BodyProxy["kind"]; bodyNumber?: number; meshName?: string | null; lengths: number[]; edges: [number, number, boolean][];
};

export async function decodePreview(blob: Blob): Promise<Preview> {
  const bytes = await blob.arrayBuffer();
  const end = bytes.byteLength - 4;
  const start = end - new DataView(bytes).getUint32(end, true);
  const metadata: Omit<Preview, "bodies"> & {version: number; bodies: RecordBody[]} =
    JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, start, end - start)));
  if (metadata.version !== 1) throw new Error("Unsupported viewer preview");
  let offset = 0;
  const bodies = metadata.bodies.map(({id, kind, bodyNumber, meshName, material, name, lengths, edges}) => {
    const [positions, normals, triangles, edgePoints] = lengths;
    if (lengths.length !== 4 || !lengths.every(n => Number.isSafeInteger(n) && n >= 0 && n % 3 === 0)) {
      throw new Error("Invalid preview arrays");
    }
    const sceneId = "preview", revision = "preview";
    const proxy: BodyProxy = {
      body: {sceneId, id}, revision, bodyNumber, kind: kind ?? (meshName == null ? "solid" : "mesh"), meshName: meshName ?? undefined, faces: [], vertices: [],
      positions: new Float32Array(bytes, offset, positions),
      normals: new Float32Array(bytes, offset += positions * 4, normals),
      triangles: new Uint32Array(bytes, offset += normals * 4, triangles),
      edgePoints: new Float32Array(bytes, offset += triangles * 4, edgePoints),
      edges: edges.map(([firstPoint, pointCount, closed], edgeId) => ({
        firstPoint, pointCount, closed, edge: {sceneId, revision, bodyId: id, edgeId},
      })),
    };
    offset += edgePoints * 4;
    return {proxy, material, name};
  });
  if (offset !== start) throw new Error("Invalid preview size");
  return {...metadata, bodies};
}
