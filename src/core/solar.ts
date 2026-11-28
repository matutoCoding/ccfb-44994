/**
 * Solar position, NOAA algorithm (accurate to ~0.01° for ordinary latitudes),
 * adapted for an architectural window.
 *
 * Conventions: world X = east, Y = up, Z = *south* would be a left-handed
 * nightmare, so instead we use the standard right-handed architectural frame:
 *   +X = east, +Y = up, +Z = south.
 * A window on a south wall therefore faces -Z... which is confusing when we
 * draw plans from above. Simplify: we use an "azimuth compass" frame where
 *   +X = east, +Y = north (plan), +ZUp = up.
 *
 * The renderer and the light-patch projection share ONE frame, defined here:
 *   x: east (metres)
 *   y: up (metres)
 *   z: south (metres)
 * So a north-facing window lies in the plane z = 0 with the room at z > 0
 * toward the south. A window's outward normal points -z for a north window and
 * rotates with `azimuth` (compass bearing the window faces, 0=N, 90=E, 180=S).
 */
import type { Vec2 } from './vec';
import type { SkyPreset, SkySettings } from './model';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export interface SunVector {
  /** Unit vector *from the window toward the sun* in world space. */
  toSun: [number, number, number];
  /** Unit vector *of light travel* (toSun negated). */
  lightDir: [number, number, number];
  /** Solar elevation above the horizon, degrees. */
  elevation: number;
  /** Solar azimuth from north, clockwise, degrees. */
  azimuth: number;
  /** Horizontal bearing of the *light* (where it comes from). */
  bearing: number;
  /** Direction of the sun in the window plane, in window-local coords. */
  intensity: number;
  isUp: boolean;
}

/**
 * Solar position for a given instant. Implements the NOAA solar calculator's
 * equations (the same ones used by most solar-position libraries), which agree
 * with full ephemeris data to well under a degree.
 */
export function solarPosition(sky: SkySettings): SunVector {
  const { latitude, longitude, dayOfYear, timeOfDay } = sky;
  // fractional year (radians)
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (timeOfDay - 12) / 24);

  // equation of time (minutes)
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  // solar declination (radians)
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  // true solar time (minutes). timeOfDay is local standard time at longitude;
  // we use the standard meridian from the time zone offset, approximated as
  // the nearest 15° multiple.
  const tzMeridian = Math.round(longitude / 15) * 15;
  const trueSolarTime = timeOfDay * 60 + eqTime + 4 * (longitude - tzMeridian);

  // hour angle (degrees, negative in the morning)
  let hourAngle = trueSolarTime / 4 - 180;
  if (hourAngle < -180) hourAngle += 360;

  const ha = hourAngle * DEG;
  const lat = latitude * DEG;

  // elevation via the cosine of the zenith angle
  const cosZenith =
    Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const zenith = Math.acos(Math.max(-1, Math.min(1, cosZenith)));
  const elevation = 90 - zenith * RAD;

  // Azimuth measured from north, clockwise (east = +90°). Meeus/NOAA form,
  // which is well-conditioned at the zenith where the sin/cos forms are not.
  const sinAz = -Math.sin(ha) * Math.cos(decl);
  const cosAz = Math.sin(decl) * Math.cos(lat) - Math.cos(decl) * Math.sin(lat) * Math.cos(ha);
  let azimuth = Math.atan2(sinAz, cosAz) * RAD;
  if (azimuth < 0) azimuth += 360;

  // World frame: x east, y up, z south.
  const el = elevation * DEG;
  const az = azimuth * DEG;
  // Compass: azimuth measured from north, clockwise. North = -z, East = +x.
  const toSun: [number, number, number] = [
    Math.cos(el) * Math.sin(az),
    Math.sin(el),
    -Math.cos(el) * Math.cos(az),
  ];

  return {
    toSun,
    lightDir: [-toSun[0], -toSun[1], -toSun[2]],
    elevation,
    azimuth,
    bearing: azimuth,
    intensity: Math.max(0, Math.sin(el)),
    isUp: elevation > 0,
  };
}

/** Direct sun irradiance on a plane facing `windowAzimuth` (compass deg). */
export function sunOnWindow(sun: SunVector, windowAzimuth: number, tiltDeg: number): number {
  if (!sun.isUp) return 0;
  const n = windowNormal(windowAzimuth, tiltDeg);
  const d = dot3(n, sun.toSun);
  return Math.max(0, d);
}

/** Outward normal of the window plane, in the world frame. */
export function windowNormal(windowAzimuth: number, tiltDeg = 0): [number, number, number] {
  const az = windowAzimuth * DEG;
  const tilt = tiltDeg * DEG;
  // a vertical window with azimuth az faces (sin az, 0, -cos az)
  const hx = Math.sin(az);
  const hz = -Math.cos(az);
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  return [hx * c, s, hz * c];
}

export function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Direction light travels *inside the room*, in a room-local frame where
 *   x = across the window (to the right seen from inside),
 *   y = up,
 *   z = into the room (away from the glazing).
 * The window plane is z = 0; the room occupies z > 0. This one frame is shared
 * by the patch projection, the renderer and the UI readouts, so the floor spot
 * always agrees with the compass bearing shown next to it.
 */
export function lightInWindowFrame(
  sun: SunVector,
  windowAzimuth: number,
  tiltDeg: number,
): [number, number, number] {
  const basis = roomBasis(windowAzimuth, tiltDeg);
  const d = sun.lightDir;
  return [dot3(d, basis.u), dot3(d, basis.v), dot3(d, basis.w)];
}

/**
 * Orthonormal basis of the room frame in world space (x east, y up, z south).
 * w points *into* the room, i.e. opposite the window's outward normal.
 */
export function roomBasis(
  windowAzimuth: number,
  tiltDeg: number,
): { u: [number, number, number]; v: [number, number, number]; w: [number, number, number] } {
  const n = windowNormal(windowAzimuth, tiltDeg); // outward
  const w: [number, number, number] = [-n[0], -n[1], -n[2]]; // into the room
  // u horizontal, along the window's face
  const az = windowAzimuth * DEG;
  const u: [number, number, number] = [Math.cos(az), 0, Math.sin(az)];
  // v completes a right-handed frame: u × v = w
  const v: [number, number, number] = cross3(w, u);
  return { u, v, w };
}

export function cross3(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Sky colour and intensity for the three presets. */
export interface SkyLight {
  /** Linear RGB of the direct sun, already scaled by intensity. */
  direct: [number, number, number];
  /** Linear RGB of the sky dome contribution. */
  ambient: [number, number, number];
  /** Direction the light travels inside the room, in window frame. */
  dir: [number, number, number];
  /** 0..1 how hard the shadows are (an overcast sky has none). */
  sunDisc: number;
  elevationDeg: number;
  label: string;
}

/**
 * Physical underpinning: a clear noon sun is ~ 90 klx with a colour temperature
 * near 5500 K; late evening is ~ 400 lx and strongly orange (1900 K); an
 * overcast sky is a big area source at ~ 5000-9000 lx and nearly neutral.
 */
export function skyLight(sky: SkySettings, preset: SkyPreset, exposure = 1): SkyLight {
  const sun = solarPosition(sky);
  const el = Math.max(0, sun.elevation);
  // air mass (Kasten & Young) — thickens near the horizon and reddens the sun
  const am = 1 / (Math.sin((el + 0.50572 * Math.pow(el + 6.07995, -1.6364)) * DEG) + 1e-6);

  let direct: [number, number, number];
  let ambient: [number, number, number];
  let sunDisc: number;
  let label: string;

  if (preset === 'overcast') {
    // overcast: no sun disc, cool neutral-blue diffuse, ~ 1/20 of clear-sky peak
    const k = 0.06 * exposure;
    direct = [0, 0, 0];
    ambient = [0.55 * k, 0.6 * k, 0.68 * k];
    sunDisc = 0;
    label = '阴天';
  } else if (preset === 'dusk') {
    // low sun: strong reddening, weak direct, violet-blue sky fill
    const low = Math.max(0, 1 - el / 12);
    const k = (0.35 + 0.15 * low) * exposure;
    direct = [k * 1.25, k * 0.62, k * 0.36];
    ambient = [0.05 * k * 0.7, 0.055 * k * 0.8, 0.11 * k];
    sunDisc = sun.isUp ? 1 : 0;
    label = '傍晚';
  } else {
    // clear sky: direct normal irradiance with atmospheric extinction
    const turbidity = 2.2;
    const ext = Math.exp(-0.08 * Math.pow(am, turbidity * 0.15));
    const k = 1.0 * Math.max(0, Math.sin(el * DEG)) * ext * exposure;
    direct = [k * 1.0, k * 0.96, k * 0.88];
    ambient = [0.09 * k, 0.12 * k, 0.2 * k];
    sunDisc = sun.isUp ? 1 : 0;
    label = '晴天';
  }

  return {
    direct,
    ambient,
    dir: lightInWindowFrame(sun, sky.azimuth, sky.tilt),
    sunDisc,
    elevationDeg: sun.elevation,
    label,
  };
}

/**
 * Where a window point lands on the floor or a wall, in metres, inside the
 * room. The window is the plane z = 0, room extends to z > 0, floor y = 0,
 * ceiling y = headHeight, back wall z = depth, side walls x = ±width/2.
 *
 * `p` is in window-local millimetres (x right, y up from sill).
 */
export interface PatchHit {
  /** 0 = floor, 1 = back wall, 2 = left wall, 3 = right wall, 4 = ceiling. */
  surface: number;
  /** Position on that surface, metres, world frame. */
  pos: [number, number, number];
  /** Distance travelled from the window, metres. */
  dist: number;
}

export function projectWindowPoint(
  p: Vec2,
  windowSill: number,
  lightDir: [number, number, number],
  room: { depth: number; width: number; headHeight: number },
): PatchHit | null {
  // window-local room frame: x right (seen from inside), y up from sill,
  // z into the room. `p` is millimetres in the same x/y.
  const o: [number, number, number] = [p.x / 1000, windowSill + p.y / 1000, 0];
  const d = lightDir;
  // light must travel into the room to cast anything
  if (d[2] <= 1e-6) return null;

  let tBest = Infinity;
  let surface = -1;

  // floor y = 0
  if (d[1] < -1e-6) {
    const t = -o[1] / d[1];
    if (t > 0) {
      const z = o[2] + d[2] * t;
      const x = o[0] + d[0] * t;
      if (z <= room.depth && z >= 0 && Math.abs(x) <= room.width / 2) {
        if (t < tBest) {
          tBest = t;
          surface = 0;
        }
      }
    }
  }
  // back wall z = depth
  if (d[2] > 1e-6) {
    const t = (room.depth - o[2]) / d[2];
    if (t > 0) {
      const y = o[1] + d[1] * t;
      const x = o[0] + d[0] * t;
      if (y >= 0 && y <= room.headHeight && Math.abs(x) <= room.width / 2) {
        if (t < tBest) {
          tBest = t;
          surface = 1;
        }
      }
    }
  }
  // side walls
  for (const [wx, surf] of [
    [-room.width / 2, 2],
    [room.width / 2, 3],
  ] as Array<[number, number]>) {
    if (Math.abs(d[0]) < 1e-6) continue;
    const t = (wx - o[0]) / d[0];
    if (t <= 0) continue;
    const y = o[1] + d[1] * t;
    const z = o[2] + d[2] * t;
    if (y >= 0 && y <= room.headHeight && z >= 0 && z <= room.depth) {
      if (t < tBest) {
        tBest = t;
        surface = surf;
      }
    }
  }

  // ceiling y = headHeight (light going up, e.g. a low sun through a tall window)
  if (d[1] > 1e-6) {
    const t = (room.headHeight - o[1]) / d[1];
    if (t > 0) {
      const z = o[2] + d[2] * t;
      const x = o[0] + d[0] * t;
      if (z >= 0 && z <= room.depth && Math.abs(x) <= room.width / 2 && t < tBest) {
        tBest = t;
        surface = 4;
      }
    }
  }

  if (surface < 0) return null;
  return {
    surface,
    pos: [o[0] + d[0] * tBest, o[1] + d[1] * tBest, o[2] + d[2] * tBest],
    dist: tBest,
  };
}

export { DEG, RAD };
