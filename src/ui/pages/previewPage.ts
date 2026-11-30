/** 透光预览页：WebGL2 渲染、太阳时刻滑块、三种天光、室内/室外切换 */
import { h } from '../dom';
import { currentProject, getState, setState, toast, updateProject } from '../../state/store';
import { LightRenderer } from '../../webgl/LightRenderer';
import { sunPosition, sunRay, projectPointToFloor, incidenceAngle } from '../../core/sun/astronomy';
import { SkyMode, ViewMode } from '../../model/types';
import { boundsOf } from '../viewport';

const SKY_INDEX: Record<SkyMode, 0 | 1 | 2> = { clear: 0, overcast: 1, sunset: 2 };

export function renderPreviewPage(stage: HTMLElement, sidebar: HTMLElement): void {
  const project = currentProject();
  if (!project) return;
  if (!project.mesh) {
    stage.replaceChildren(h('div', { class: 'empty' }, '请先在「铅条设计」页完成切分'));
    sidebar.replaceChildren();
    return;
  }

  const host = h('div', { class: 'gl-wrap' });
  const canvas = h('canvas', { style: 'width:100%;height:100%;display:block' }) as HTMLCanvasElement;
  host.append(canvas);
  stage.replaceChildren(host);

  let renderer: LightRenderer;
  try {
    renderer = new LightRenderer(canvas);
  } catch (e) {
    stage.replaceChildren(h('div', { class: 'empty' }, (e as Error).message));
    sidebar.replaceChildren();
    return;
  }

  // 玻璃库索引（未分配用中性灰玻璃占位）
  const lib = getState().glassLib;
  const fallback = {
    transmittance: { r: 0.45, g: 0.48, b: 0.52 },
    thickness: { base: 3 },
  };
  renderer.uploadGlassLibrary(lib.length ? lib : [fallback]);
  const glassIndexOf = (gid?: string): number => {
    if (!gid || !lib.length) return 0;
    const idx = lib.findIndex((g) => g.id === gid);
    return idx < 0 ? 0 : idx;
  };

  const b = boundsOf(project.boundary);
  const winOrigin = { x: b.minX, y: 0 };
  const winSize = { x: b.maxX - b.minX, y: b.maxY - b.minY };
  const polygons = project.mesh.faces.map((face, fi) => ({
    poly: face.map((vi) => project.mesh!.vertices[vi]),
    glassIndex: glassIndexOf(project.assignments[fi]),
  }));
  renderer.uploadPanelMap(polygons, winOrigin, winSize);

  const resize = () => {
    const dpr = window.devicePixelRatio || 1;
    const r = host.getBoundingClientRect();
    canvas.width = Math.floor(r.width * dpr);
    canvas.height = Math.floor(r.height * dpr);
    render();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  const hud = h('div', { class: 'hud' });
  host.append(hud);

  function render(): void {
    const st = getState();
    const [yy, mm, dd] = st.previewDate.split('-').map(Number);
    const hour = st.previewHour;
    const date = new Date(yy, mm - 1, dd, Math.floor(hour), (hour % 1) * 60, 0);
    const sun = sunPosition(date, project!.location);
    const ray = sunRay(sun, project!.facadeAzimuth);
    const inc = incidenceAngle(sun, project!.facadeAzimuth);
    const roomDepth = Math.max(4000, winSize.y * 2.2);
    const roomWidth = Math.max(winSize.x * 2.4, 3000);
    renderer.render({
      sunDir: ray.dir,
      sunAlt: sun.altitude,
      sky: SKY_INDEX[st.skyMode],
      interior: st.viewMode === 'interior',
      winOrigin,
      winSize,
      windowBottom: 600,
      roomDepth,
      roomWidth,
    });

    // HUD：太阳数据 + 用解析公式给出窗中心点光斑位置（与着色器同源，便于核对方位）
    const floorHit = projectPointToFloor(winOrigin.x + winSize.x / 2, winSize.y / 2 + 600, ray);
    const azText = `${sun.azimuth.toFixed(1)}° (${azCompass(sun.azimuth)})`;
    hud.innerHTML = `
      <div>太阳高度角 <b>${sun.altitude.toFixed(1)}°</b> · 方位角 <b>${azText}</b></div>
      <div>立面朝向 <b>${project!.facadeAzimuth}°</b> · 入射角 <b>${inc.toFixed(1)}°</b>${sun.aboveHorizon ? '' : ' · 太阳已落'}</div>
      <div>天光 <b>${skyLabel(st.skyMode)}</b> · 视角 <b>${st.viewMode === 'interior' ? '室内看向窗' : '室外看向窗'}</b></div>
      <div>窗中心光斑（地面）：${floorHit ? `<b>x=${floorHit.x.toFixed(0)}mm, 离墙 ${Math.abs(floorHit.z).toFixed(0)}mm</b>` : '<b>无直射（逆光/夜间）</b>'}</div>`;
  }

  // ---------- 侧栏控件 ----------
  const hourSlider = h('input', { type: 'range', min: '5', max: '19', step: '0.25', value: String(getState().previewHour) }) as HTMLInputElement;
  const hourLabel = h('span', {}, `时刻 ${formatHour(getState().previewHour)}`);
  hourSlider.addEventListener('input', () => {
    const h = Number(hourSlider.value);
    hourLabel.textContent = `时刻 ${formatHour(h)}`;
    setState({ previewHour: h });
    render();
  });
  const dateInput = h('input', { type: 'date', value: getState().previewDate }) as HTMLInputElement;
  dateInput.addEventListener('change', () => {
    setState({ previewDate: dateInput.value || '2026-09-23' });
    render();
  });

  const skySeg = h('div', { class: 'seg' },
    ...(['clear', 'overcast', 'sunset'] as SkyMode[]).map((m) =>
      h('button', {
        class: getState().skyMode === m ? 'on' : '',
        onclick: () => {
          setState({ skyMode: m });
          [...skySeg.children].forEach((c, i) => ((c as HTMLElement).className = (['clear', 'overcast', 'sunset'] as SkyMode[])[i] === m ? 'on' : ''));
          render();
        },
      }, skyLabel(m)),
    ),
  );

  const viewSeg = h('div', { class: 'seg' },
    ...(['interior', 'exterior'] as ViewMode[]).map((m) =>
      h('button', {
        class: getState().viewMode === m ? 'on' : '',
        onclick: () => {
          setState({ viewMode: m });
          [...viewSeg.children].forEach((c, i) => ((c as HTMLElement).className = (['interior', 'exterior'] as ViewMode[])[i] === m ? 'on' : ''));
          render();
        },
      }, m === 'interior' ? '室内视角' : '室外视角'),
    ),
  );

  // 一天轨迹快捷按钮
  const trackBtn = h('button', { class: 'btn', style: 'width:100%' }, '▶ 播放一天太阳轨迹');
  let timer: ReturnType<typeof setInterval> | null = null;
  trackBtn.addEventListener('click', () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
      trackBtn.textContent = '▶ 播放一天太阳轨迹';
      return;
    }
    trackBtn.textContent = '⏸ 停止';
    timer = setInterval(() => {
      let h = getState().previewHour + 0.25;
      if (h > 19) h = 5;
      hourSlider.value = String(h);
      hourLabel.textContent = `时刻 ${formatHour(h)}`;
      setState({ previewHour: h });
      render();
    }, 350);
  });

  sidebar.replaceChildren(
    h('div', { class: 'card' },
      h('h3', {}, '太阳位置'),
      h('div', { class: 'field' }, h('label', {}, hourLabel), hourSlider),
      h('div', { class: 'field' }, h('label', {}, '日期'), dateInput),
      h('div', { class: 'kv' }, h('span', {}, '纬度 / 经度'), h('b', {}, `${project.location.latitude}°, ${project.location.longitude}°`)),
      h('div', { class: 'field', style: 'margin-top:8px' }, h('label', {}, `立面朝向（北0°顺时针）${project.facadeAzimuth}°`),
        (() => {
          const s = h('input', { type: 'range', min: '0', max: '359', step: '1', value: String(project.facadeAzimuth) }) as HTMLInputElement;
          s.addEventListener('input', () => {
            project.facadeAzimuth = Number(s.value);
            (s.previousElementSibling as HTMLElement).textContent = `立面朝向（北0°顺时针）${s.value}°`;
            render();
          });
          s.addEventListener('change', () => void updateProject(() => {}));
          return s;
        })(),
      ),
      trackBtn,
    ),
    h('div', { class: 'card' }, h('h3', {}, '天光'), skySeg),
    h('div', { class: 'card' }, h('h3', {}, '观察位置'), viewSeg),
    h('div', { class: 'card' },
      h('h3', {}, '光斑校验说明'),
      h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7;margin:0' },
        '地面着色器把每个片元沿阳光反查到窗平面，命中玻璃块才着色，因此光斑形状=窗格投影、位置由方位角与高度角解析确定。HUD 中的光斑坐标与单测使用同一投射函数。'),
      h('button', {
        class: 'btn primary', style: 'width:100%;margin-top:10px',
        onclick: () => setState({ activePage: 'cutlist' }),
      }, '前往下料单 →'),
    ),
  );

  resize();
  toast('提示：阴天无直射光斑，切换晴天可看到彩色投影');
}

function formatHour(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function skyLabel(m: SkyMode): string {
  return { clear: '晴天', overcast: '阴天', sunset: '傍晚' }[m];
}

function azCompass(az: number): string {
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  return dirs[Math.round(az / 45) % 8];
}
