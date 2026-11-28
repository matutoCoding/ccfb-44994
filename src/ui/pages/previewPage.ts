/**
 * Light preview page.
 *
 * Two linked views:
 *  - the window itself, rendered with WebGL2 (glass texture, lead, backlight)
 *  - the room, with the coloured patches thrown on the floor and walls
 *
 * Sky presets switch between clear / overcast / dusk; the sun's time and date
 * are real solar-position inputs, so the floor spot's position is the one the
 * sun would actually throw, and the readout states the bearing in compass terms.
 */
import { h, button, clear, fmt, section, slider, select, toggle } from '../dom';
import { store } from '../../store/store';
import type { Page, App } from '../app';
import type { SkyPreset } from '../../core/model';
import { glassForCell } from '../editorState';
import { WindowRenderer } from '../../render/windowRenderer';
import { LightPreview, type PreviewStats } from '../../render/lightPreview';
import { solarPosition, skyLight } from '../../core/solar';
import { computePatches } from '../../render/lightpatch';

export class PreviewPage implements Page {
  private glCanvas!: HTMLCanvasElement;
  private roomCanvas!: HTMLCanvasElement;
  private renderer: WindowRenderer | null = null;
  private room: LightPreview | null = null;
  private statsHost!: HTMLElement;
  private readoutHost!: HTMLElement;
  private dirty = true;
  private raf = 0;
  private resizeObs: ResizeObserver | null = null;

  constructor(_app: App) {
    void _app;
  }

  mount(host: HTMLElement): void {
    const p = store.project!;
    const page = h('div', { class: 'page page-split' });
    // left: room view (bigger); right: panel; window view floats bottom-left
    const roomHost = h('div', { class: 'canvas-host' });
    this.roomCanvas = h('canvas');
    roomHost.append(this.roomCanvas);

    const winHost = h('div', {
      style: {
        position: 'absolute',
        left: '12px',
        bottom: '12px',
        width: 'min(280px, 32%)',
        aspectRatio: String(p.widthMm / p.heightMm),
        borderRadius: '10px',
        overflow: 'hidden',
        border: '1px solid var(--line)',
        boxShadow: 'var(--shadow)',
        background: '#0b0d10',
        zIndex: '4',
      },
    });
    this.glCanvas = h('canvas', { style: { width: '100%', height: '100%', display: 'block' } });
    winHost.append(this.glCanvas);
    const winLabel = h('div', {
      style: { position: 'absolute', left: '6px', top: '5px', fontSize: '10px', color: 'rgba(255,255,255,0.7)', letterSpacing: '0.5px' },
      text: '花窗本体',
    });
    winHost.append(winLabel);
    roomHost.append(winHost);

    this.statsHost = h('div', { class: 'badge-host' });
    roomHost.append(this.statsHost);

    const panel = h('div', { class: 'panel' });
    this.readoutHost = h('div');
    this.buildPanel(panel);
    page.append(roomHost, panel);
    host.append(page);

    this.renderer = new WindowRenderer(this.glCanvas);
    this.room = new LightPreview(this.roomCanvas);
    this.resizeObs = new ResizeObserver(() => {
      this.dirty = true;
      this.schedule();
    });
    this.resizeObs.observe(roomHost);
    this.rebuild();
    const off = store.on('cells', () => {
      this.rebuild();
      this.buildReadout();
    });
    const prev = this.cleanup;
    this.cleanup = () => {
      prev?.();
      off();
    };
    this.buildReadout();
    this.schedule();
  }

  private cleanup: (() => void) | null = null;
  unmount(): void {
    this.cleanup?.();
    this.resizeObs?.disconnect();
    this.renderer?.dispose();
    this.renderer = null;
    cancelAnimationFrame(this.raf);
  }
  refresh(): void {
    this.rebuild();
    this.buildReadout();
  }

  private rebuild(): void {
    const p = store.project!;
    if (!this.renderer) return;
    if (!this.renderer.available && !this.renderer.init()) {
      // WebGL2 unavailable: fall back to the 2D window drawing is handled in preview
    }
    this.renderer.build({
      project: p,
      exposure: p.view.exposure,
      backlight: p.view.room.view === 'interior' ? 1 : 0.35,
      ambient: skyLight(p.view.sky, p.view.preset, 1).ambient[2],
      textureAmount: 1,
      showLead: true,
      showSolder: p.solders.length < 200,
      selectedCellId: store.selectedCellId,
      glassFor: (cell) => glassForCell(p, cell),
    });
    this.dirty = true;
    this.schedule();
  }

  private buildPanel(panel: HTMLElement): void {
    clear(panel);
    // Re-create the readout host each rebuild; the old node is detached by the
    // clear above, so keeping a stale reference would silently drop the readout.
    this.readoutHost = h('div');
    const p = store.project!;
    const presets: Array<{ value: SkyPreset; label: string }> = [
      { value: 'clear', label: '晴天' },
      { value: 'overcast', label: '阴天' },
      { value: 'dusk', label: '傍晚' },
    ];
    panel.append(
      section(
        '天光',
        h(
          'div',
          { class: 'row' },
          ...presets.map((pr) =>
            {
              const b = button(pr.label, { kind: p.view.preset === pr.value ? 'primary' : 'subtle' }, () => {
                p.view.preset = pr.value;
                // Each preset also suggests a time that actually demonstrates it:
                // "dusk" jumps to the latest hour at which this window still
                // receives direct low sun, so the floor patch is long and warm
                // instead of absent.
                if (pr.value === 'dusk') {
                  const t = bestDuskHour(p.view.sky, (hour) => this.probeFloorArea(hour));
                  if (t !== null) p.view.sky.timeOfDay = t;
                }
                if (pr.value === 'clear' && p.view.sky.timeOfDay > 17.5) p.view.sky.timeOfDay = 12;
                if (pr.value === 'overcast') {
                  const t = bestDuskHour(p.view.sky, (hour) => this.probeFloorArea(hour));
                  if (t !== null && (p.view.sky.timeOfDay < 8 || p.view.sky.timeOfDay > 17)) p.view.sky.timeOfDay = Math.max(10, (t ?? 14) - 2);
                }
                this.buildPanel(panel);
                this.rebuild();
                this.buildReadout();
              });
              return b;
            },
          ),
        ),
        slider('时刻', p.view.sky.timeOfDay, 5, 21, 0.05, (v) => {
          p.view.sky.timeOfDay = v;
          this.rebuild();
          this.buildReadout();
        }, ' 时'),
        slider('日期（一年中的第几天）', p.view.sky.dayOfYear, 1, 365, 1, (v) => {
          p.view.sky.dayOfYear = v;
          this.rebuild();
          this.buildReadout();
        }),
        slider('纬度', p.view.sky.latitude, -60, 70, 0.1, (v) => {
          p.view.sky.latitude = v;
          this.rebuild();
          this.buildReadout();
        }),
        slider('窗朝向（方位角）', p.view.sky.azimuth, 0, 359, 1, (v) => {
          p.view.sky.azimuth = v;
          this.rebuild();
          this.buildReadout();
        }, '°'),
        slider('曝光', p.view.exposure, 0.3, 2.5, 0.01, (v) => {
          p.view.exposure = v;
          this.rebuild();
        }),
      ),
      section(
        '室内 / 室外',
        h(
          'div',
          { class: 'row' },
          button('室内看', { kind: p.view.room.view === 'interior' ? 'primary' : 'subtle' }, () => {
            p.view.room.view = 'interior';
            this.buildPanel(panel);
            this.rebuild();
          }),
          button('室外看', { kind: p.view.room.view === 'exterior' ? 'primary' : 'subtle' }, () => {
            p.view.room.view = 'exterior';
            this.buildPanel(panel);
            this.rebuild();
          }),
        ),
        toggle('显示光斑', p.view.showPatches, (v) => {
          p.view.showPatches = v;
          this.rebuild();
        }),
      ),
      section(
        '房间',
        slider('进深（m）', p.view.room.depth, 2, 16, 0.1, (v) => {
          p.view.room.depth = v;
          this.rebuild();
        }),
        slider('开间（m）', p.view.room.width, 2, 12, 0.1, (v) => {
          p.view.room.width = v;
          this.rebuild();
        }),
        slider('窗台高（m）', p.view.room.sillHeight, 0, 3, 0.05, (v) => {
          p.view.room.sillHeight = v;
          this.rebuild();
        }),
      ),
      this.readoutHost,
    );
  }

  /**
   * Total patch area (floor + walls, m²) for a hypothetical hour, used by the
   * preset chooser. Counting every surface matters: at dusk the light rides up
   * the side wall, so a floor-only probe would wrongly reject the best hour.
   */
  private probeFloorArea(hour: number): number {
    const p = store.project;
    if (!p) return 0;
    const cells = p.cells;
    if (!cells.length) return 0;
    const res = computePatches({
      cells,
      sky: { ...p.view.sky, timeOfDay: hour },
      room: p.view.room,
      preset: 'clear',
      exposure: p.view.exposure,
      glassColor: () => ({ hex: '#ffffff', transmission: 0.5 }),
      minAreaMm2: 1500,
    });
    let a = 0;
    for (const f of res.polygons) {
      let s2 = 0;
      for (let i = 0; i < f.poly.length; i++) {
        const q = f.poly[i];
        const r = f.poly[(i + 1) % f.poly.length];
        s2 += q.x * r.y - r.x * q.y;
      }
      a += Math.abs(s2 / 2);
    }
    return a;
  }

  private buildReadout(): void {
    const host = this.readoutHost;
    if (!host || !this.room) return;
    clear(host);
    const p = store.project!;
    const sun = solarPosition(p.view.sky);
    const sk = skyLight(p.view.sky, p.view.preset, p.view.exposure);
    const stats: PreviewStats | null = this.room.lastStats;
    const dirName = (az: number): string => {
      const names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
      return names[Math.round(((az % 360) / 45)) % 8];
    };
    host.append(
      section(
        '读数',
        h('div', { class: 'muted', text: sk.label }),
        h(
          'div',
          { class: 'stack', style: { marginTop: '6px' } },
          kv('太阳高度角', `${fmt(sun.elevation)}°`),
          kv('太阳方位角', `${fmt(sun.azimuth)}°（${dirName(sun.azimuth)}）`),
          kv('直射照度', sun.isUp ? `${fmt(relativeIlluminance(sk.direct))}` : '无（太阳在地平线下）'),
          stats ? kv('地面光斑', `${fmt(stats.floorArea)} m²`) : null,
          stats ? kv('墙面光斑', `${fmt(stats.wallArea)} m²`) : null,
          stats ? kv('入室', stats.lightInside ? '光进入室内' : '阳光未直射入室') : null,
        ),
        h('p', { class: 'muted', style: { marginTop: '10px' }, text: '光斑位置按平行投影从窗格逐块计算；地面上的每一片颜色都对应一块玻璃。' }),
      ),
    );
  }

  private schedule(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.frame());
  }

  private frame(): void {
    const p = store.project;
    if (!p) return;
    if (this.renderer && this.dirty) {
      this.renderer.render();
    }
    if (this.room) {
      const stats = this.room.render({
        project: p,
        glassFor: (cell) => glassForCell(p, cell),
        exposure: p.view.exposure,
        showPatches: p.view.showPatches,
        showCompass: true,
      });
      this.updateStats(stats);
    }
    this.dirty = false;
  }

  private updateStats(stats: PreviewStats): void {
    clear(this.statsHost);
    this.statsHost.append(
      h('div', { class: 'badge', text: `太阳 ${fmt(stats.sunElevation)}° / ${fmt(stats.sunAzimuth)}°` }),
      h(
        'div',
        { class: 'badge ' + (stats.patches ? 'ok' : '') },
        stats.patches ? `${stats.patches} 片光斑` : '无直射光斑',
      ),
    );
    this.buildReadout();
  }
}

function kv(k: string, v: string): HTMLElement {
  return h(
    'div',
    { class: 'row', style: { justifyContent: 'space-between', fontSize: '12px' } },
    h('span', { class: 'muted', text: k }),
    h('span', { class: 'mono', text: v }),
  );
}

/** Relativise the linear direct luminance to a human-facing 0–100 index. */
function relativeIlluminance(direct: [number, number, number]): number {
  const lum = 0.2126 * direct[0] + 0.7152 * direct[1] + 0.0722 * direct[2];
  return Math.round(lum * 100);
}

export { select };

/**
 * Pick the hour that best shows "dusk" for this window: late in the day with
 * the sun low, but still throwing a real patch into the room. We score by the
 * actual projected floor area, so the preset can never claim dusk and show an
 * empty floor. If the window's facade has already lost the sun by then, we fall
 * back to the latest low-sun hour and the readout says the light is ambient.
 */
export function bestDuskHour(
  sky: { latitude: number; longitude: number; dayOfYear: number; azimuth: number; tilt: number },
  areaAt?: (hour: number) => number,
): number | null {
  let best: number | null = null;
  let bestScore = -Infinity;
  for (let t = 13; t <= 21; t += 0.1) {
    const s = solarPosition({ ...sky, timeOfDay: t });
    if (s.elevation < 4 || s.elevation > 32) continue;
    const on = sunOnWindowSoft(s, sky.azimuth, sky.tilt);
    if (on <= 0.1) continue;
    // Prefer low sun, but require a patch of real size; score = area × lowness.
    const area = areaAt ? areaAt(t) : 1;
    if (area <= 0) continue;
    const score = Math.sqrt(area) * (1.0 + (32 - s.elevation) / 32);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function sunOnWindowSoft(s: { toSun: [number, number, number] }, az: number, tilt: number): number {
  const a = (az * Math.PI) / 180;
  const ti = (tilt * Math.PI) / 180;
  const n: [number, number, number] = [Math.sin(a) * Math.cos(ti), Math.sin(ti), -Math.cos(a) * Math.cos(ti)];
  return Math.max(0, n[0] * s.toSun[0] + n[1] * s.toSun[1] + n[2] * s.toSun[2]);
}
