/** 两种窗型的参数化几何：尖拱窗、圆形玫瑰窗（设计坐标 mm） */
import { ProjectKind, ReferenceImage } from '../model/types';
import { Vec2 } from '../core/geometry/vec';
import { RawEdge } from '../core/geometry/planar';

export interface WindowTemplate {
  kind: ProjectKind;
  boundary: Vec2[];
  strokes: RawEdge[];
  reference: Omit<ReferenceImage, 'id'>;
}

/** 尖拱（lancet/gothic arch）：矩形墙身 + 两段圆弧拱顶 */
export function pointedArchWindow(width = 1200, height = 2400, springY = 1500): { boundary: Vec2[] } {
  void height;
  const r = width; // 尖拱两心拱：圆心在对侧拱脚，半径=窗宽
  const leftSpring: Vec2 = { x: 0, y: springY };
  const rightSpring: Vec2 = { x: width, y: springY };
  const apex: Vec2 = {
    x: width / 2,
    y: springY + Math.sqrt(r * r - (width / 2) * (width / 2)),
  };
  const arcSeg = 26;
  // 右弧（圆心=左拱脚）：从右拱脚（角 0）上溯到拱顶
  const rightAngle0 = 0;
  const rightAngle1 = Math.atan2(apex.y - leftSpring.y, apex.x - leftSpring.x);
  const rightArc: Vec2[] = [];
  for (let i = 1; i <= arcSeg; i++) {
    const a = rightAngle0 + (rightAngle1 - rightAngle0) * (i / arcSeg);
    rightArc.push({ x: leftSpring.x + r * Math.cos(a), y: leftSpring.y + r * Math.sin(a) });
  }
  // 左弧（圆心=右拱脚）：从拱顶下溯到左拱脚（角 π）
  const leftAngle0 = Math.atan2(apex.y - rightSpring.y, apex.x - rightSpring.x);
  const leftAngle1 = Math.PI;
  const leftArc: Vec2[] = [];
  for (let i = 1; i <= arcSeg; i++) {
    const a = leftAngle0 + (leftAngle1 - leftAngle0) * (i / arcSeg);
    leftArc.push({ x: rightSpring.x + r * Math.cos(a), y: rightSpring.y + r * Math.sin(a) });
  }
  // CCW：左下 → 右下 → 右拱脚 → 右弧到顶 → 左弧到左拱脚 → 闭合
  const boundary: Vec2[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    rightSpring,
    ...rightArc,
    ...leftArc,
  ];
  // 去重相邻点
  const clean: Vec2[] = [];
  for (const p of boundary) {
    if (!clean.length || Math.hypot(clean[clean.length - 1].x - p.x, clean[clean.length - 1].y - p.y) > 1e-6) {
      clean.push(p);
    }
  }
  return { boundary: clean };
}

/** 尖拱窗的经典分格描线：中梃、横档、拱内辐射线 */
export function pointedArchStrokes(width = 1200, height = 2400, springY = 1500): RawEdge[] {
  void height;
  const cx = width / 2;
  const edges: RawEdge[] = [
    // 中梃（一直延伸到拱顶附近，与辐射网络连通）
    { a: { x: cx, y: 0 }, b: { x: cx, y: springY + 700 } },
    // 两道横档（贯通两侧边界）
    { a: { x: 0, y: 620 }, b: { x: width, y: 620 } },
    { a: { x: 0, y: 1180 }, b: { x: width, y: 1180 } },
    // 拱肩横档（贯通到两侧边界，不留悬端）
    { a: { x: 0, y: springY }, b: { x: width, y: springY } },
  ];
  // 拱顶几何参数：两心拱半径=窗宽，拱顶高度
  const r = width;
  const apexY = springY + Math.sqrt(r * r - (width / 2) * (width / 2));
  // 拱顶采用「水平横档 + 竖梃」矩形分格：所有内角 90°，数学上保证可切。
  // 横档两端落在拱弧边界上（由 clipSegmentToPolygon 自动裁剪），最顶部形成三角收口。
  // 最高一道横档距拱顶至少留 220mm，避免顶部收口出现不可切的薄三角
  const archLevels = [springY + 200, springY + 400, apexY - 260];
  for (const y of archLevels) {
    edges.push({ a: { x: 0, y }, b: { x: width, y } });
  }
  // 拱顶竖梃：从拱肩横档到最高一道水平横档，三分格
  for (const x of [width * 0.25, cx, width * 0.75]) {
    edges.push({ a: { x, y: springY }, b: { x, y: archLevels[archLevels.length - 1] } });
  }
  // 装饰菱形：让菱形的四个尖点直接落在已有铅条（横档/竖梃）上，
  // 菱形成为网格的自然组成，无需引线，所有相邻块保持凸形。
  // 做法：在中梃两侧加副竖梃，菱形上下尖点落在横档上、左右尖点落在竖梃上。
  const subMullionL = 300;
  const subMullionR = 900;
  // 副竖梃（贯通两道横档之间，端点落在横档上）
  edges.push({ a: { x: subMullionL, y: 620 }, b: { x: subMullionL, y: 1180 } });
  edges.push({ a: { x: subMullionR, y: 620 }, b: { x: subMullionR, y: 1180 } });
  // 菱形：上下尖点在横档 y=620/1180 上，左右尖点在中梃(600)与副竖梃(300/900)上
  // 左格（300~600 之间）两个菱形，右格对称
  const diamond = (dcx: number, cy: number, halfW: number, halfH: number): RawEdge[] => {
    const pts: Vec2[] = [
      { x: dcx, y: cy - halfH }, // 上尖点（横档）
      { x: dcx + halfW, y: cy }, // 外/内尖点（竖梃）
      { x: dcx, y: cy + halfH }, // 下尖点（横档）
      { x: dcx - halfW, y: cy },
    ];
    return pts.map((p, i) => ({ a: p, b: pts[(i + 1) % 4] }));
  };
  // cy 取两横档中点 900，halfH=280 使尖点贴横档；halfW=150 使左右尖点贴竖梃
  edges.push(...diamond(450, 900, 150, 280));
  edges.push(...diamond(750, 900, 150, 280));
  return edges;
}

/** 圆形玫瑰窗外圆 */
export function roseWindow(radius = 900, seg = 64): { boundary: Vec2[] } {
  const boundary: Vec2[] = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    boundary.push({ x: radius + radius * Math.cos(a), y: radius + radius * Math.sin(a) });
  }
  return { boundary };
}

/** 玫瑰窗描线：内外两轮花瓣辐条 + 同心圆环（圆环用短弦逼近） */
export function roseStrokes(radius = 900): RawEdge[] {
  const c: Vec2 = { x: radius, y: radius };
  const edges: RawEdge[] = [];
  const petals = 12;
  // 辐条：从中心圆一直延伸到外边界，保证整个线网连通、无孤岛面
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    edges.push({
      a: { x: c.x + 180 * Math.cos(a), y: c.y + 180 * Math.sin(a) },
      b: { x: c.x + radius * Math.cos(a), y: c.y + radius * Math.sin(a) },
    });
  }
  // 同心圆环（中心圆、中环），短弦逼近；辐条穿过时会在交点处自动切开
  const ring = (r: number, n: number): RawEdge[] => {
    const pts: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
    }
    return pts.map((p, i) => ({ a: p, b: pts[(i + 1) % n] }));
  };
  edges.push(...ring(180, 24));
  edges.push(...ring(radius * 0.62, 40));
  // 花瓣之间的斜撑（每隔一瓣），两端分别落在中心圆与中环上，确保连通
  for (let i = 0; i < petals; i += 2) {
    const a1 = ((i + 0.5) / petals) * Math.PI * 2;
    const a2 = ((i + 1.5) / petals) * Math.PI * 2;
    edges.push({
      a: { x: c.x + 180 * Math.cos(a1), y: c.y + 180 * Math.sin(a1) },
      b: { x: c.x + radius * 0.62 * Math.cos(a2), y: c.y + radius * 0.62 * Math.sin(a2) },
    });
  }
  return edges;
}

export function buildTemplate(kind: ProjectKind): WindowTemplate {
  if (kind === 'pointed-arch') {
    const { boundary } = pointedArchWindow();
    return {
      kind,
      boundary,
      strokes: pointedArchStrokes(),
      reference: {
        name: '老照片-尖拱窗.png',
        width: 640,
        height: 960,
        imageCorners: [
          { x: 46, y: 60 },
          { x: 594, y: 60 },
          { x: 594, y: 920 },
          { x: 46, y: 920 },
        ],
        designCorners: [
          { x: 0, y: 0 },
          { x: 1200, y: 0 },
          { x: 1200, y: 2400 },
          { x: 0, y: 2400 },
        ],
        opacity: 0.55,
      },
    };
  }
  const { boundary } = roseWindow();
  return {
    kind: 'rose',
    boundary,
    strokes: roseStrokes(),
    reference: {
      name: '老照片-玫瑰窗.png',
      width: 720,
      height: 720,
      imageCorners: [
        { x: 60, y: 60 },
        { x: 660, y: 60 },
        { x: 660, y: 660 },
        { x: 60, y: 660 },
      ],
      designCorners: [
        { x: 0, y: 0 },
        { x: 1800, y: 0 },
        { x: 1800, y: 1800 },
        { x: 0, y: 1800 },
      ],
      opacity: 0.55,
    },
  };
}
