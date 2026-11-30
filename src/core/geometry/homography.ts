/**
 * 单应矩阵（homography）：老照片四点 → 设计平面四点的透视校正。
 * 直接解 8 参数线性方程组（DLT 归一化简化版，四点足够且我们的对应点由用户精确指定）。
 */
import { Vec2 } from './vec';

export type Mat3 = number[]; // 长度 9，行优先

/** 求 3x3 逆矩阵 */
function inv3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error('homography: 退化矩阵，四点共线或重合');
  const invDet = 1 / det;
  return [
    A * invDet,
    (c * h - b * i) * invDet,
    (b * f - c * e) * invDet,
    B * invDet,
    (a * i - c * g) * invDet,
    (c * d - a * f) * invDet,
    C * invDet,
    (b * g - a * h) * invDet,
    (a * e - b * d) * invDet,
  ];
}

/**
 * 由 4 对对应点求 H，使 H · src = dst（齐次坐标）。
 * src/dst 顺序需一致（顺时针四角）。
 */
export function findHomography(src: Vec2[], dst: Vec2[]): Mat3 {
  if (src.length !== 4 || dst.length !== 4) throw new Error('homography: 需要恰好 4 对对应点');
  // 构造 8x8 线性方程组 A·h = b
  const A: number[][] = [];
  const b: number[] = [];
  for (let k = 0; k < 4; k++) {
    const { x, y } = src[k];
    const { x: X, y: Y } = dst[k];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]);
    b.push(Y);
  }
  // 高斯消元（8x8，固定规模）
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const pv = M[col][col];
    if (Math.abs(pv) < 1e-12) throw new Error('homography: 方程奇异');
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = M[r][col] / pv;
      for (let c = col; c <= 8; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const h = M.map((row, i) => row[8] / row[i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyH(H: Mat3, p: Vec2): Vec2 {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / w,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / w,
  };
}

/** 返回反向映射（dst → src），用于在画布上采样校正后的图像 */
export function inverseHomography(src: Vec2[], dst: Vec2[]): Mat3 {
  return inv3(findHomography(src, dst));
}

/**
 * 把任意四边形校正为矩形的 Canvas 绘制工具：
 * 用细网格双线性/投影映射把源图画到目标矩形。
 */
export function warpQuadToRect(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  srcW: number,
  srcH: number,
  Hinv: Mat3,
  dstRect: { x: number; y: number; w: number; h: number },
  grid = 24,
): void {
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const x0 = dstRect.x + (gx * dstRect.w) / grid;
      const y0 = dstRect.y + (gy * dstRect.h) / grid;
      const x1 = dstRect.x + ((gx + 1) * dstRect.w) / grid;
      const y1 = dstRect.y + ((gy + 1) * dstRect.h) / grid;
      const corners = [
        applyH(Hinv, { x: x0, y: y0 }),
        applyH(Hinv, { x: x1, y: y0 }),
        applyH(Hinv, { x: x1, y: y1 }),
        applyH(Hinv, { x: x0, y: y1 }),
      ];
      drawTexturedTri(ctx, image, srcW, srcH, [corners[0], corners[1], corners[2]], [x0, y0, x1, y0, x1, y1]);
      drawTexturedTri(ctx, image, srcW, srcH, [corners[0], corners[2], corners[3]], [x0, y0, x1, y1, x0, y1]);
    }
  }
}

function drawTexturedTri(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  imgW: number,
  imgH: number,
  src: Vec2[],
  dst: number[],
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(dst[0], dst[1]);
  ctx.lineTo(dst[2], dst[3]);
  ctx.lineTo(dst[4], dst[5]);
  ctx.closePath();
  ctx.clip();
  // 仿射近似：由目标三角形反推源图的仿射变换
  const s = src;
  const denom = (s[1].y - s[2].y) * (s[0].x - s[2].x) + (s[2].x - s[1].x) * (s[0].y - s[2].y);
  if (Math.abs(denom) < 1e-9) {
    ctx.restore();
    return;
  }
  const m11 = ((s[1].y - s[2].y) * (dst[0] - dst[4]) + (s[2].x - s[1].x) * (dst[1] - dst[5])) / denom;
  const m12 = ((s[2].y - s[0].y) * (dst[0] - dst[4]) + (s[0].x - s[2].x) * (dst[1] - dst[5])) / denom;
  const m21 = ((s[1].y - s[2].y) * (dst[2] - dst[4]) + (s[2].x - s[1].x) * (dst[3] - dst[5])) / denom;
  const m22 = ((s[2].y - s[0].y) * (dst[2] - dst[4]) + (s[0].x - s[2].x) * (dst[3] - dst[5])) / denom;
  const dx = dst[4] - m11 * s[2].x - m12 * s[2].y;
  const dy = dst[5] - m21 * s[2].x - m22 * s[2].y;
  ctx.transform(m11, m21, m12, m22, dx, dy);
  ctx.drawImage(img, 0, 0, imgW, imgH, 0, 0, imgW, imgH);
  ctx.restore();
}
