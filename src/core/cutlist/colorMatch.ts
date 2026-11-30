/** 修补配色：为碎块在玻璃库中寻找与旧玻璃最接近的玻璃（颜色 + 透光率 + 纹理） */
import { GlassType } from '../../model/types';

export interface ColorMatch {
  glass: GlassType;
  score: number; // 0 最佳，越大越不匹配
  colorDistance: number;
  transmissionDelta: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** sRGB hex → Lab，人眼感知更均匀的色距 */
function hexToLab(hex: string): [number, number, number] {
  const [r8, g8, b8] = hexToRgb(hex);
  const srgb = [r8, g8, b8].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  // sRGB → XYZ (D65)
  const X = srgb[0] * 0.4124564 + srgb[1] * 0.3575761 + srgb[2] * 0.1804375;
  const Y = srgb[0] * 0.2126729 + srgb[1] * 0.7151522 + srgb[2] * 0.072175;
  const Z = srgb[0] * 0.0193339 + srgb[1] * 0.119192 + srgb[2] * 0.9503041;
  const ref = [0.95047, 1.0, 1.08883];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X / ref[0]);
  const fy = f(Y / ref[1]);
  const fz = f(Z / ref[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function colorDistance(a: string, b: string): number {
  const [L1, a1, b1] = hexToLab(a);
  const [L2, a2, b2] = hexToLab(b);
  return Math.hypot(L1 - L2, a1 - a2, b1 - b2);
}

const TEXTURE_PENALTY = 12;

export function matchGlass(reference: GlassType, library: GlassType[], limit = 5): ColorMatch[] {
  return library
    .filter((g) => g.id !== reference.id)
    .map((g) => {
      const colorDistanceVal = colorDistance(reference.color, g.color);
      const transmissionDelta = Math.abs(reference.lightTransmission - g.lightTransmission) * 100;
      const texturePenalty = g.texture === reference.texture ? 0 : TEXTURE_PENALTY;
      const bubblePenalty = g.hasBubbles === reference.hasBubbles ? 0 : 6;
      const thicknessPenalty = Math.min(
        10,
        Math.abs(g.thickness.base - reference.thickness.base) * 2 +
          Math.abs(g.thickness.variation - reference.thickness.variation) * 4,
      );
      const score = colorDistanceVal + transmissionDelta * 0.4 + texturePenalty + bubblePenalty + thicknessPenalty;
      return { glass: g, score, colorDistance: colorDistanceVal, transmissionDelta };
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, limit);
}

/** 修补建议：一组碎块各自的最佳匹配（同色碎块优先推荐同一种玻璃，保持补丁整体性） */
export function suggestRepairGlass(
  brokenFaceGlassIds: string[],
  reference: GlassType,
  library: GlassType[],
): Map<string, string> {
  const matches = matchGlass(reference, library, 3);
  const best = matches[0]?.glass.id;
  const out = new Map<string, string>();
  if (!best) return out;
  for (const id of brokenFaceGlassIds) out.set(id, best);
  return out;
}
