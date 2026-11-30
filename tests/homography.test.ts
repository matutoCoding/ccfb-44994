import { describe, expect, it } from 'vitest';
import { findHomography, applyH, inverseHomography } from '../src/core/geometry/homography';
import { Vec2 } from '../src/core/geometry/vec';

describe('透视校正 homography', () => {
  const src: Vec2[] = [
    { x: 46, y: 60 },
    { x: 594, y: 60 },
    { x: 594, y: 920 },
    { x: 46, y: 920 },
  ];
  const dst: Vec2[] = [
    { x: 0, y: 0 },
    { x: 1200, y: 0 },
    { x: 1200, y: 2400 },
    { x: 0, y: 2400 },
  ];

  it('四个角点精确映射到目标角点', () => {
    const H = findHomography(src, dst);
    for (let i = 0; i < 4; i++) {
      const p = applyH(H, src[i]);
      expect(p.x).toBeCloseTo(dst[i].x, 6);
      expect(p.y).toBeCloseTo(dst[i].y, 6);
    }
  });

  it('带透视畸变的四边形仍能正确映射（非仿射）', () => {
    const distorted: Vec2[] = [
      { x: 60, y: 80 },
      { x: 580, y: 50 },
      { x: 610, y: 930 },
      { x: 40, y: 900 },
    ];
    const H = findHomography(distorted, dst);
    for (let i = 0; i < 4; i++) {
      const p = applyH(H, distorted[i]);
      expect(p.x).toBeCloseTo(dst[i].x, 5);
      expect(p.y).toBeCloseTo(dst[i].y, 5);
    }
  });

  it('逆映射把目标点还原回源点', () => {
    const Hinv = inverseHomography(src, dst);
    for (let i = 0; i < 4; i++) {
      const p = applyH(Hinv, dst[i]);
      expect(p.x).toBeCloseTo(src[i].x, 5);
      expect(p.y).toBeCloseTo(src[i].y, 5);
    }
  });

  it('退化（共线）输入抛错而非产生 NaN', () => {
    const bad: Vec2[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 30, y: 0 },
    ];
    expect(() => findHomography(bad, dst)).toThrow();
  });
});
