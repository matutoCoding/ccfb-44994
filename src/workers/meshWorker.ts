/** 铅条切分 Web Worker：所有重计算（交点拆分、面遍历、校验）在后台线程 */
import { MeshRequest, MeshResponse, runMeshPipeline } from '../core/geometry/meshPipeline';

self.onmessage = (ev: MessageEvent<MeshRequest>) => {
  const req = ev.data;
  try {
    const { mesh, buildMs } = runMeshPipeline(req);
    const res: MeshResponse = {
      requestId: req.requestId,
      ok: true,
      data: mesh,
      stats: {
        vertexCount: mesh.vertices.length,
        edgeCount: mesh.lead.edges.length,
        faceCount: mesh.faces.length,
        buildMs,
      },
    };
    self.postMessage(res);
  } catch (err) {
    const res: MeshResponse = {
      requestId: req.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
};
