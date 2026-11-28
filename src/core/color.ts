/** Colour maths for glass matching and spectral light transport. */
import type { Vec2 } from './vec';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '').trim();
  const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(s.slice(0, 6), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

const srgbToLinear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const linearToSrgb = (v: number): number => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return c * 255;
};

export function rgbToLinear(c: RGB): [number, number, number] {
  return [srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b)];
}

export function linearToRgb(l: [number, number, number]): RGB {
  return { r: linearToSrgb(l[0]), g: linearToSrgb(l[1]), b: linearToSrgb(l[2]) };
}

/** sRGB → CIELAB (D65). */
export function rgbToLab(c: RGB): [number, number, number] {
  const [r, g, b] = rgbToLinear(c);
  const x = r * 0.4124564 + g * 0.3575761 + b * 0.1804375;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = r * 0.0193339 + g * 0.119192 + b * 0.9503041;
  const wx = 0.95047;
  const wy = 1;
  const wz = 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x / wx);
  const fy = f(y / wy);
  const fz = f(z / wz);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 ΔE. Good enough for "which of these glasses reads closest". */
export function deltaE(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Perceived colour of a glass *in transmission*: a red glass looks red because
 * it absorbs green/blue. We model the transmitted colour as the product of the
 * light colour and the glass's transmittance tint, which we derive from its
 * body colour and its VLT.
 */
export function transmittedColor(bodyHex: string, vlt: number, light: RGB = { r: 255, g: 255, b: 255 }): RGB {
  const body = rgbToLinear(hexToRgb(bodyHex));
  const L = rgbToLinear(light);
  const bodyLum = 0.2126 * body[0] + 0.7152 * body[1] + 0.0722 * body[2];
  const norm = bodyLum > 1e-4 ? vlt / bodyLum : vlt;
  const out: [number, number, number] = [
    L[0] * Math.min(1, body[0] * norm),
    L[1] * Math.min(1, body[1] * norm),
    L[2] * Math.min(1, body[2] * norm),
  ];
  return linearToRgb(out);
}

/** Convert a 3D direction to a unit vector. */
export function normalize3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Rotate a 2D point (used for grain direction and patch projection). */
export function rot2(p: Vec2, a: number): Vec2 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}
