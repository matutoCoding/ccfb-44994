import { describe, expect, it } from 'vitest';
import {
  sunPosition,
  sunRay,
  projectPointToFloor,
  incidenceAngle,
  GeoLocation,
} from '../src/core/sun/astronomy';

// 北京附近一座教堂，东八区
const beijing: GeoLocation = { latitude: 39.9, longitude: 116.4, tzOffsetHours: 8 };

describe('太阳位置', () => {
  it('夏至正午太阳在正南附近、高度角接近最大值（北京时间正午含真太阳时偏移）', () => {
    const noon = new Date(2026, 5, 21, 12, 0, 0);
    const sun = sunPosition(noon, beijing);
    expect(sun.azimuth).toBeGreaterThan(165);
    expect(sun.azimuth).toBeLessThan(195);
    expect(sun.altitude).toBeGreaterThan(70); // 北京夏至正午高度 ≈ 73.5°
    expect(sun.altitude).toBeLessThan(78);
  });

  it('冬至正午高度角明显低于夏至', () => {
    const winter = new Date(2026, 11, 22, 12, 0, 0);
    const summer = new Date(2026, 5, 21, 12, 0, 0);
    expect(sunPosition(winter, beijing).altitude).toBeLessThan(
      sunPosition(summer, beijing).altitude - 45,
    );
  });

  it('上午太阳在东南、下午在西南', () => {
    const am = sunPosition(new Date(2026, 8, 23, 9, 0, 0), beijing);
    const pm = sunPosition(new Date(2026, 8, 23, 15, 0, 0), beijing);
    expect(am.azimuth).toBeGreaterThan(90);
    expect(am.azimuth).toBeLessThan(180);
    expect(pm.azimuth).toBeGreaterThan(180);
    expect(pm.azimuth).toBeLessThan(270);
  });

  it('朝正南的窗正午入射角最小', () => {
    const noon = new Date(2026, 8, 23, 12, 0, 0);
    const sun = sunPosition(noon, beijing);
    expect(incidenceAngle(sun, 180)).toBeLessThan(incidenceAngle(sun, 90));
  });
});

describe('光斑投射位置', () => {
  it('光斑地面位置与太阳方位一致：下午西晒时光斑投向室内东侧（立面右侧，x>0）', () => {
    // 朝南立面（facadeAzimuth=180），下午 15 点太阳在西南
    const sun = sunPosition(new Date(2026, 8, 23, 15, 0, 0), beijing);
    const ray = sunRay(sun, 180);
    expect(ray.dir.x).toBeGreaterThan(0); // 朝东 = 立面右侧
    const p = projectPointToFloor(0, 2000, ray);
    expect(p).not.toBeNull();
    expect(p!.x).toBeGreaterThan(0);
    expect(p!.z).toBeLessThan(0); // 投到室内
  });

  it('太阳高度角越低，光斑离墙越远（|z| 越大）', () => {
    const lowSun = sunPosition(new Date(2026, 8, 23, 16, 30, 0), beijing);
    const highSun = sunPosition(new Date(2026, 8, 23, 12, 30, 0), beijing);
    const pLow = projectPointToFloor(0, 2000, sunRay(lowSun, 180))!;
    const pHigh = projectPointToFloor(0, 2000, sunRay(highSun, 180))!;
    expect(Math.abs(pLow.z)).toBeGreaterThan(Math.abs(pHigh.z));
  });

  it('窗格左右位置不同，光斑左右也不同（保持窗格空间对应）', () => {
    const sun = sunPosition(new Date(2026, 8, 23, 14, 0, 0), beijing);
    const ray = sunRay(sun, 180);
    const left = projectPointToFloor(-800, 2000, ray)!;
    const right = projectPointToFloor(800, 2000, ray)!;
    expect(right.x - left.x).toBeCloseTo(1600, 3);
  });

  it('逆光（太阳在窗背后）射线朝室外，z 为正，无室内地面交点', () => {
    // 朝北的窗，正午太阳在南边 → 照不进北窗
    const sun = sunPosition(new Date(2026, 8, 23, 12, 0, 0), beijing);
    const ray = sunRay(sun, 0);
    expect(ray.dir.z).toBeGreaterThan(0);
    expect(projectPointToFloor(0, 2000, ray)).toBeNull();
  });
});
