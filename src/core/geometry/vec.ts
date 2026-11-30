/** 二维向量与精确几何谓词（设计坐标系，单位 mm） */
export interface Vec2 {
  x: number;
  y: number;
}

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const eq = (a: Vec2, b: Vec2, eps = 1e-9): boolean => dist(a, b) <= eps;

export function normalize(a: Vec2): Vec2 {
  const l = len(a);
  return l < 1e-12 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function centroid(poly: Vec2[]): Vec2 {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p.x;
    y += p.y;
  }
  return { x: x / poly.length, y: y / poly.length };
}

/** 有符号面积：CCW 为正 */
export function signedArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += cross(a, b);
  }
  return s / 2;
}

export function polygonArea(poly: Vec2[]): number {
  return Math.abs(signedArea(poly));
}

export function asCCW(poly: Vec2[]): Vec2[] {
  return signedArea(poly) > 0 ? poly : [...poly].reverse();
}

/** 线段 (a1,a2) × (b1,b2) 的方向谓词，>0 表示 b 相对 a 逆时针 */
export function orient(a1: Vec2, a2: Vec2, b: Vec2): number {
  return cross(sub(a2, a1), sub(b, a1));
}

export interface LineSeg {
  a: Vec2;
  b: Vec2;
}

/** 点 p 是否落在线段 ab 上（含端点），eps 为垂直/沿轴容差 */
export function pointOnSegment(p: Vec2, a: Vec2, b: Vec2, eps = 1e-7): boolean {
  if (Math.abs(orient(a, b, p)) > eps * Math.max(1, dist(a, b))) return false;
  return (
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

export interface SegmentIntersection {
  point: Vec2;
  /** 0=不相交, 1= proper 交叉, 2=T 接/端点相接, 3=共线重叠 */
  kind: 0 | 1 | 2 | 3;
  /** 共线重叠段（kind=3 时有效） */
  overlap?: LineSeg;
}

/**
 * 线段求交。使用方向谓词 + 共线分支，返回所有交点信息。
 * 这是 PSLG 拆分的唯一交点来源，保证交点全部被显式切开。
 */
export function segmentIntersection(s1: LineSeg, s2: LineSeg, eps = 1e-7): SegmentIntersection | null {
  const { a: p1, b: p2 } = s1;
  const { a: p3, b: p4 } = s2;
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  const tol = eps * Math.max(1, dist(p1, p2), dist(p3, p4));

  if ((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol)) {
    if ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol)) {
      // proper intersection，参数公式求点
      const denom = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
      const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / denom;
      return { point: { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) }, kind: 1 };
    }
  }

  // 端点在线上 / T 接
  const hits: Vec2[] = [];
  if (pointOnSegment(p1, p3, p4, eps)) hits.push(p1);
  if (pointOnSegment(p2, p3, p4, eps)) hits.push(p2);
  if (pointOnSegment(p3, p1, p2, eps)) hits.push(p3);
  if (pointOnSegment(p4, p1, p2, eps)) hits.push(p4);
  if (hits.length) {
    // 重合为同一点时只保留一个
    const uniq: Vec2[] = [];
    for (const h of hits) {
      if (!uniq.some((u) => dist(u, h) <= eps * 10)) uniq.push(h);
    }
    if (uniq.length === 1) return { point: uniq[0], kind: 2 };
    // 多个点：共线重叠
    return { point: uniq[0], kind: 3, overlap: { a: uniq[0], b: uniq[1] } };
  }
  return null;
}

/** 射线点在多边形内（ray casting），边界点算在内 */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (pointOnSegment(p, a, b)) return true;
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/** 多边形周长 */
export function perimeter(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) s += dist(poly[i], poly[(i + 1) % poly.length]);
  return s;
}
