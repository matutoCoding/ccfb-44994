/**
 * 太阳位置（NOAA 太阳位置算法的精简实现，精度对建筑可视化足够，误差 <0.1°）。
 * 约定：
 * - 方位角 azimuth：从正北顺时针，0=N, 90=E, 180=S, 270=W；
 * - 高度角 altitude：地平线上为正；
 * - 花窗朝向：立面法线的水平朝向（同样以北=0 顺时针），例如朝东南的窗 = 135°。
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export interface GeoLocation {
  /** 纬度，度，北纬为正 */
  latitude: number;
  /** 经度，度，东经为正 */
  longitude: number;
  /** 时区偏移（小时），东八区 = 8 */
  tzOffsetHours: number;
}

export interface SunPosition {
  /** 高度角，度 */
  altitude: number;
  /** 方位角，度（北=0 顺时针） */
  azimuth: number;
  /** 是否在地平线上 */
  aboveHorizon: boolean;
  /** 儒略日 */
  julianDay: number;
}

function julianDay(year: number, month: number, day: number, hourDecimal: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return (
    Math.floor(365.25 * (y + 4716)) +
    Math.floor(30.6001 * (m + 1)) +
    day +
    B -
    1524.5 +
    hourDecimal / 24
  );
}

export function sunPosition(
  date: Date,
  loc: GeoLocation,
): SunPosition {
  const hourDecimal =
    date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600 - loc.tzOffsetHours;
  const jd = julianDay(date.getFullYear(), date.getMonth() + 1, date.getDate(), hourDecimal);
  const T = (jd - 2451545.0) / 36525;

  // 太阳平黄经与平近点角
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * RAD;

  // 中心差
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M) +
    0.000289 * Math.sin(3 * M);

  const trueLong = (L0 + C) * RAD;
  // 黄赤交角
  const epsilon =
    (23.439291 - 0.0130042 * T - 0.00000016 * T * T + 0.000000504 * T * T * T) * RAD;

  // 赤纬
  const declination = Math.asin(Math.sin(epsilon) * Math.sin(trueLong));

  // 格林尼治恒星时 → 时角
  const GMST =
    (280.46061837 +
      360.98564736629 * (jd - 2451545.0) +
      0.000387933 * T * T -
      (T * T * T) / 38710000) %
    360;
  const LST = (GMST + loc.longitude) * RAD;
  const H = LST - Math.atan2(
    Math.cos(epsilon) * Math.sin(trueLong),
    Math.cos(trueLong),
  );

  const lat = loc.latitude * RAD;
  const sinAlt =
    Math.sin(lat) * Math.sin(declination) +
    Math.cos(lat) * Math.cos(declination) * Math.cos(H);
  const altitude = Math.asin(Math.max(-1, Math.min(1, sinAlt))) * DEG;

  const cosAz = (Math.sin(declination) - Math.sin(lat) * sinAlt) / (Math.cos(lat) * Math.cos(altitude * RAD));
  let azimuth = Math.acos(Math.max(-1, Math.min(1, cosAz))) * DEG;
  if (Math.sin(H) > 0) azimuth = 360 - azimuth; // 下午方位在西侧

  return {
    altitude,
    azimuth,
    aboveHorizon: altitude > -0.833, // 含大气折射的日出日落阈值
    julianDay: jd,
  };
}

/** 太阳相对立面的入射角：0° = 垂直正射，90° = 平行 */
export function incidenceAngle(sun: SunPosition, facadeAzimuth: number): number {
  const alt = sun.altitude * RAD;
  const da = (sun.azimuth - facadeAzimuth) * RAD;
  // 立面法线水平，故入射角只与水平夹角和高度角有关
  const cosInc = Math.cos(alt) * Math.cos(da);
  return Math.acos(Math.max(-1, Math.min(1, cosInc))) * DEG;
}

/**
 * 光斑投射：窗平面上一点经阳光射线打到接收面（地面 y=0 或侧墙）的位置。
 * 坐标系：窗位于竖直平面，x 向右、y 向上、z 轴沿立面法线朝外（室外 z>0，室内 z<0）；
 * 窗平面 z=0。阳光从室外射入，射线方向（朝室内）由方位角与高度角推出。
 */
export interface LightRay {
  dir: { x: number; y: number; z: number };
}

export function sunRay(sun: SunPosition, facadeAzimuth: number): LightRay {
  const alt = sun.altitude * RAD;
  // 水平面上太阳来向（从地面指向太阳）
  const az = sun.azimuth * RAD;
  const horiz = Math.cos(alt);
  const sunDirWorld = {
    x: horiz * Math.sin(az), // 东向分量
    y: Math.sin(alt),
    z: horiz * Math.cos(az), // 北向分量
  };
  // 世界坐标 → 窗局部坐标：局部 x = 立面右向，局部 z = 立面法线（朝室内）
  const f = facadeAzimuth * RAD;
  // 立面朝室外方向（法线朝外）：
  const outward = { x: Math.sin(f), y: 0, z: Math.cos(f) };
  // 立面右向 = outward 绕 y 轴顺时针 90°
  const right = { x: -Math.cos(f), y: 0, z: Math.sin(f) };
  // 朝室内射线 = -sunDirWorld（太阳方向的反方向）
  const inward = { x: -sunDirWorld.x, y: -sunDirWorld.y, z: -sunDirWorld.z };
  // 局部坐标：right 朝立面右侧；局部 z 沿 outward（朝外为正）。
  // inward 是光实际传播方向（朝室内），其在 outward 上的投影：进窗为负、逆光为正。
  const local = {
    x: inward.x * right.x + inward.z * right.z,
    y: inward.y,
    z: inward.x * outward.x + inward.z * outward.z,
  };
  const L = Math.hypot(local.x, local.y, local.z) || 1;
  return { dir: { x: local.x / L, y: local.y / L, z: local.z / L } };
}

/**
 * 窗上点 (px, py)（z=0）沿射线投射到室内地面（y=0）的位置。
 * t = -py / dir.y（dir.y<0 时才有交点）。
 */
export function projectPointToFloor(
  px: number,
  py: number,
  ray: LightRay,
): { x: number; z: number } | null {
  // 射线朝下且朝室内（局部 z<0）才会在室内地面落斑
  if (ray.dir.y >= -1e-6 || ray.dir.z >= -1e-6) return null;
  const t = -py / ray.dir.y;
  return { x: px + ray.dir.x * t, z: ray.dir.z * t };
}

/** 一天的采样时刻（当地太阳时，含日出日落） */
export function sampleDay(
  date: Date,
  loc: GeoLocation,
  hourFrom = 6,
  hourTo = 18,
  stepHours = 0.5,
): Array<{ hour: number; sun: SunPosition }> {
  const out: Array<{ hour: number; sun: SunPosition }> = [];
  for (let h = hourFrom; h <= hourTo + 1e-9; h += stepHours) {
    const d = new Date(date);
    d.setHours(Math.floor(h), (h - Math.floor(h)) * 60, 0, 0);
    out.push({ hour: h, sun: sunPosition(d, loc) });
  }
  return out;
}
