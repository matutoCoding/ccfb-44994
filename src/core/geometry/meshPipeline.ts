/** 网格构建流水线：描线 → PSLG → 面遍历 → 可切割校验 → 铅条网络。纯函数，可在 Worker 中运行 */
import { buildPlanarGraph, enumerateFaces, interiorFaces, RawEdge } from './planar';
import { validateFaces, CutRules, DEFAULT_CUT_RULES } from './validation';
import { buildLeadNetwork } from './lead';
import { FaceMeshData } from '../../model/types';
import { Vec2, pointOnSegment } from './vec';

export interface MeshRequest {
  requestId: number;
  boundary: Vec2[];
  edges: RawEdge[];
  cameWidth: number;
  rules?: Partial<CutRules>;
  tolerance?: number;
}

export interface MeshResponse {
  requestId: number;
  ok: boolean;
  data?: FaceMeshData;
  error?: string;
  stats?: { vertexCount: number; edgeCount: number; faceCount: number; buildMs: number };
}

export function runMeshPipeline(req: MeshRequest): { mesh: FaceMeshData; buildMs: number } {
  const rules: CutRules = { ...DEFAULT_CUT_RULES, ...(req.rules ?? {}) };
  const t0 = performance.now();
  const built = buildPlanarGraph(req.edges, req.boundary, req.tolerance ?? 0.25);
  const { graph } = built;
  const allFaces = interiorFaces(enumerateFaces(graph));
  const report = validateFaces(allFaces, graph.vertices, req.boundary, rules);

  // 边界顶点集合（落在窗洞边线上的图顶点）
  const boundarySet = new Set<number>();
  graph.vertices.forEach((p, i) => {
    for (let k = 0; k < req.boundary.length; k++) {
      const a = req.boundary[k];
      const b = req.boundary[(k + 1) % req.boundary.length];
      if (pointOnSegment(p, a, b, 0.5)) {
        boundarySet.add(i);
        break;
      }
    }
  });

  const lead = buildLeadNetwork(graph, boundarySet, {
    cameWidth: req.cameWidth,
    jointRadius: Math.max(3, req.cameWidth * 0.8),
    bendAngleDeg: 12,
  });

  const mesh: FaceMeshData = {
    vertices: graph.vertices,
    faces: allFaces.map((f) => f.verts),
    faceAreas: report.faces.map((f) => f.area),
    facePerimeters: report.faces.map((f) => f.perimeter),
    issues: report.issues,
    totalFaceArea: report.totalFaceArea,
    boundaryArea: report.boundaryArea,
    areaConservationError: report.areaConservationError,
    allCuttable: report.allCuttable,
    lead,
    builtAt: Date.now(),
  };
  return { mesh, buildMs: performance.now() - t0 };
}
