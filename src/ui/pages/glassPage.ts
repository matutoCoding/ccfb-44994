/** 选玻璃页：玻璃库录入、点选玻璃块分配、修补模式比色 */
import { h } from '../dom';
import { currentProject, getState, refreshGlass, toast, updateProject } from '../../state/store';
import { ProjectCanvas } from '../ProjectCanvas';
import { hitPolygon } from '../viewport';
import { GlassType } from '../../model/types';
import { idb, uid } from '../../model/idb';
import { colorDistance, matchGlass } from '../../core/cutlist/colorMatch';
import { panelLabel } from '../../core/cutlist/cutlist';

class AssignCanvas extends ProjectCanvas {
  selectedFace: number | null = null;
  repairMode = false;
  onSelect: (faceIndex: number | null) => void = () => {};

  draw(): void {
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    const mesh = this.project.mesh;
    if (!mesh) {
      this.drawBoundary();
      return;
    }
    const lib = new Map(getState().glassLib.map((g) => [g.id, g]));
    this.fillFaces((fi) => {
      const gid = this.project.assignments[fi];
      const g = gid ? lib.get(gid) : undefined;
      if (g) return g.color;
      return 'rgba(154,160,166,0.25)';
    });
    this.drawLead();

    // 选中高亮 / 修补集高亮
    mesh.faces.forEach((_, fi) => {
      const isSel = fi === this.selectedFace;
      const isRepair = this.repairMode && this.project.repairFaces.includes(fi);
      if (!isSel && !isRepair) return;
      const poly = mesh.faces[fi].map((vi) => mesh.vertices[vi]);
      ctx.beginPath();
      poly.forEach((p, i) => {
        const s = { x: this.vp.ox + p.x * this.vp.scale, y: this.vp.oy + p.y * this.vp.scale };
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.strokeStyle = isSel ? '#e6e8ec' : '#d9a12b';
      ctx.lineWidth = isSel ? 3 : 2.5;
      ctx.setLineDash(isRepair ? [6, 4] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    });
    this.drawFaceLabels();
    this.drawBoundary('#c9a35c', 2.5);
  }

  pick(ev: MouseEvent): number | null {
    const mesh = this.project.mesh;
    if (!mesh) return null;
    const r = this.canvas.getBoundingClientRect();
    const sp = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    for (let fi = 0; fi < mesh.faces.length; fi++) {
      const poly = mesh.faces[fi].map((vi) => mesh.vertices[vi]);
      if (hitPolygon(sp, this.vp, poly)) return fi;
    }
    return null;
  }
}

export function renderGlassPage(stage: HTMLElement, sidebar: HTMLElement): void {
  const project = currentProject()!;
  if (!project) return;
  const cv = new AssignCanvas(project);
  cv.attach(stage);
  cv.repairMode = project.repairFaces.length > 0;

  const detailBox = h('div', {});
  const libBox = h('div', {});

  function paintDetail(): void {
    detailBox.replaceChildren();
    if (cv.selectedFace == null) {
      detailBox.append(h('p', { style: 'font-size:12px;color:var(--fg-dim)' }, '在画布上点选一块玻璃进行分配。'));
      return;
    }
    const fi = cv.selectedFace;
    const gid = project.assignments[fi];
    const glass = getState().glassLib.find((g) => g.id === gid);
    const area = project.mesh?.faceAreas[fi] ?? 0;
    const detailChildren: Node[] = [
      h('div', { class: 'kv' }, h('span', {}, '玻璃块编号'), h('b', {}, panelLabel(fi))),
      h('div', { class: 'kv' }, h('span', {}, '面积'), h('b', {}, `${(area / 1e6).toFixed(4)} m²`)),
      h('div', { class: 'kv' }, h('span', {}, '当前玻璃'), h('b', {}, glass ? glass.name : '未指定')),
    ];
    if (glass) {
      detailChildren.push(
        h('div', { style: 'margin:8px 0' },
          h('span', { class: 'swatch', style: `background:${glass.color}` }),
          h('span', { style: 'font-size:12px' }, `透光率 ${(glass.lightTransmission * 100).toFixed(0)}% · 厚度 ${glass.thickness.base}±${glass.thickness.variation}mm`),
        ),
      );
    }
    detailChildren.push(
      h('button', {
        class: 'btn danger', style: 'width:100%',
        onclick: async () => {
          delete project.assignments[fi];
          await updateProject(() => {});
          cv.draw();
          paintDetail();
        },
      }, '清除分配'),
    );
    detailBox.append(...detailChildren);
  }

  function paintLib(): void {
    libBox.replaceChildren();
    const grid = h('div', { class: 'glass-grid' });
    for (const g of getState().glassLib) {
      const sel = cv.selectedFace != null && project.assignments[cv.selectedFace] === g.id;
      grid.append(h('div', {
        class: `glass-cell ${sel ? 'sel' : ''}`,
        onclick: async () => {
          if (cv.selectedFace == null) {
            toast('请先在画布上点选一块玻璃');
            return;
          }
          await updateProject((p) => { p.assignments[cv.selectedFace!] = g.id; });
          cv.draw();
          paintDetail();
          paintLib();
          toast(`${panelLabel(cv.selectedFace)} → ${g.name}`);
        },
      },
        h('div', { style: `height:34px;border-radius:6px;background:${g.color};border:1px solid rgba(255,255,255,0.15)` }),
        h('div', { class: 'name' }, g.name),
        h('div', { class: 'sub' }, `透光 ${(g.lightTransmission * 100).toFixed(0)}% · ${g.texture}${g.hasBubbles ? ' · 气泡' : ''}`),
        h('div', { class: 'sub' }, `库存 ${g.stockM2.toFixed(1)} m² · ¥${g.costPerM2}/m²`),
      ));
    }
    libBox.append(grid);
  }

  cv.canvas.addEventListener('click', (ev) => {
    const fi = cv.pick(ev);
    cv.selectedFace = fi;
    if (fi != null && cv.repairMode) {
      if (!project.repairFaces.includes(fi)) project.repairFaces.push(fi);
    }
    cv.onSelect(fi);
    cv.draw();
    paintDetail();
    paintLib();
  });

  // ---------- 修补模式 ----------
  const repairBox = h('div', {});
  function paintRepair(): void {
    repairBox.replaceChildren();
    if (!cv.repairMode) {
      repairBox.append(
        h('p', { style: 'font-size:12px;color:var(--fg-dim);line-height:1.7' },
          '冰雹砸碎的几块可单独拎出，选一块旧玻璃做参照，系统按 Lab 色距 + 透光率 + 纹理推荐配色。'),
        h('button', {
          class: 'btn', style: 'width:100%',
          onclick: async () => {
            cv.repairMode = true;
            await updateProject((p) => { p.repairFaces = []; });
            cv.draw();
            paintRepair();
          },
        }, '进入修补模式'),
      );
      return;
    }
    const ref = getState().glassLib.find((g) => g.id === project.assignments[project.repairReferenceFace ?? -1]);
    const refSelect = h('select', {},
      h('option', { value: '' }, '选择旧玻璃参照…'),
      ...getState().glassLib.map((g) => h('option', { value: g.id, selected: ref?.id === g.id }, g.name)),
    ) as HTMLSelectElement;
    refSelect.addEventListener('change', () => {
      const g = getState().glassLib.find((x) => x.id === refSelect.value);
      if (!g) return;
      const matches = matchGlass(g, getState().glassLib, 5);
      matchBox.replaceChildren(...matches.map((m) =>
        h('div', { class: 'glass-cell', style: 'margin-bottom:6px', onclick: async () => {
          await updateProject((p) => {
            for (const fi of p.repairFaces) p.assignments[fi] = m.glass.id;
          });
          cv.draw();
          paintDetail();
          paintLib();
          toast(`已为 ${p_repairCount()} 块碎玻璃应用「${m.glass.name}」`);
        } },
          h('div', { class: 'row' },
            h('span', { class: 'swatch', style: `background:${m.glass.color};width:22px;height:22px` }),
            h('div', {},
              h('div', { class: 'name' }, m.glass.name),
              h('div', { class: 'sub' }, `匹配分 ${m.score.toFixed(1)} · 色距 ΔE ${m.colorDistance.toFixed(1)} · 透光差 ${m.transmissionDelta.toFixed(0)}`),
            ),
          ),
        ),
      ));
    });
    const matchBox = h('div', {});
    repairBox.append(
      h('div', { class: 'kv' }, h('span', {}, '已拎出碎块'), h('b', {}, String(project.repairFaces.map(panelLabel).join(' ') || '无（在画布点选）'))),
      h('div', { class: 'field', style: 'margin-top:8px' }, h('label', {}, '旧玻璃参照'), refSelect),
      matchBox,
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', {
          class: 'btn',
          onclick: async () => {
            cv.repairMode = false;
            await updateProject((p) => { p.repairFaces = []; p.repairReferenceFace = undefined; });
            cv.draw();
            paintRepair();
          },
        }, '退出修补'),
        h('button', {
          class: 'btn danger',
          onclick: async () => {
            await updateProject((p) => { p.repairFaces = []; });
            cv.draw();
            paintRepair();
          },
        }, '清空选择'),
      ),
    );
  }
  function p_repairCount(): number {
    return project.repairFaces.length;
  }

  // ---------- 玻璃库录入 ----------
  const editor = glassEditor(async () => {
    await refreshGlass();
    paintLib();
  });

  sidebar.replaceChildren(
    h('div', { class: 'card' }, h('h3', {}, '选中玻璃块'), detailBox),
    h('div', { class: 'card' }, h('h3', {}, '玻璃库（点选分配给当前块）'), libBox),
    h('div', { class: 'card' }, h('h3', {}, '修补模式'), repairBox),
    h('div', { class: 'card' }, h('h3', {}, '玻璃库录入'), editor),
  );
  paintDetail();
  paintLib();
  paintRepair();
}

function glassEditor(onSaved: () => void): HTMLElement {
  const name = h('input', { placeholder: '玻璃名称，如 宝蓝手吹' }) as HTMLInputElement;
  const color = h('input', { type: 'color', value: '#3366aa' }) as HTMLInputElement;
  const transmission = h('input', { type: 'range', min: '0.05', max: '0.95', step: '0.01', value: '0.4' }) as HTMLInputElement;
  const tLabel = h('span', {}, '透光率 40%');
  transmission.addEventListener('input', () => (tLabel.textContent = `透光率 ${Math.round(Number(transmission.value) * 100)}%`));
  const thickness = h('input', { type: 'number', value: '3', min: '1', max: '8', step: '0.1' }) as HTMLInputElement;
  const variation = h('input', { type: 'number', value: '0.5', min: '0', max: '2', step: '0.05' }) as HTMLInputElement;
  const bubbles = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const texture = h('select', {},
    ...['smooth', 'ripple', 'seedy', 'cathedral', 'opalescent'].map((t) => h('option', { value: t }, textureLabel(t))),
  ) as HTMLSelectElement;
  const cost = h('input', { type: 'number', value: '600', min: '0' }) as HTMLInputElement;
  const stock = h('input', { type: 'number', value: '3', min: '0', step: '0.1' }) as HTMLInputElement;

  return h('div', {},
    h('div', { class: 'field' }, h('label', {}, '名称'), name),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', {}, '本色'), color),
      h('div', { class: 'field' }, h('label', {}, tLabel), transmission),
    ),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', {}, '标称厚度 mm'), thickness),
      h('div', { class: 'field' }, h('label', {}, '厚薄不匀 mm'), variation),
    ),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', {}, '纹理'), texture),
      h('div', { class: 'field' }, h('label', {}, '含气泡'), bubbles),
    ),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', {}, '单价 元/m²'), cost),
      h('div', { class: 'field' }, h('label', {}, '库存 m²'), stock),
    ),
    h('button', {
      class: 'btn primary', style: 'width:100%',
      onclick: async () => {
        if (!name.value.trim()) {
          toast('请填写玻璃名称');
          return;
        }
        const t = Number(transmission.value);
        const rgb = hexToRgbNorm(color.value);
        const g: GlassType = {
          id: uid('glass'),
          name: name.value.trim(),
          color: color.value,
          transmittance: { r: rgb[0] * t * 2.2, g: rgb[1] * t * 2.2, b: rgb[2] * t * 2.2 },
          lightTransmission: t,
          hasBubbles: bubbles.checked,
          texture: texture.value as GlassType['texture'],
          thickness: { base: Number(thickness.value), variation: Number(variation.value) },
          costPerM2: Number(cost.value),
          stockM2: Number(stock.value),
        };
        // 透射比钳制
        g.transmittance.r = Math.min(1, g.transmittance.r);
        g.transmittance.g = Math.min(1, g.transmittance.g);
        g.transmittance.b = Math.min(1, g.transmittance.b);
        await idb.putGlass(g);
        name.value = '';
        onSaved();
        toast(`玻璃「${g.name}」已入库`);
      },
    }, '录入玻璃库'),
    h('p', { style: 'font-size:11px;color:var(--fg-dim);margin-top:8px;line-height:1.6' },
      `手吹玻璃的厚薄不匀填 variation，透光预览会据此产生波纹与明暗；色距算法用 CIE Lab（ΔE=${colorDistance('#ffffff', '#000000').toFixed(0)} 黑白参考）。`),
  );
}

function textureLabel(t: string): string {
  return { smooth: '光面 smooth', ripple: '波纹 ripple', seedy: '气泡籽 seedy', cathedral: '教堂压花 cathedral', opalescent: '乳浊 opalescent' }[t] ?? t;
}

function hexToRgbNorm(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
