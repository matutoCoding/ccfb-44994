/** 项目创建与演示数据播种 */
import { Project, ProjectKind, GlassType } from '../model/types';
import { uid, idb } from '../model/idb';
import { buildTemplate } from './templates';
import { makeArchPhoto, makeRosePhoto } from './seedPhotos';

export function createProject(name: string, kind: ProjectKind, glassLib: GlassType[]): Project {
  const tpl = buildTemplate(kind);
  // 给描线块一个默认玻璃分配（按面索引轮转，仅在生成网格后生效）
  return {
    id: uid('proj'),
    name,
    kind,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    boundary: tpl.boundary,
    facadeAzimuth: kind === 'rose' ? 180 : 150, // 玫瑰窗正南，尖拱窗朝东南
    location: { latitude: 39.9, longitude: 116.4, tzOffsetHours: 8 },
    strokes: tpl.strokes,
    leadCameWidth: 5,
    reference: { id: uid('img'), ...tpl.reference },
    assignments: {},
    jointOffsets: {},
    repairFaces: [],
  };
}

/** 首次启动播种：玻璃库 + 两个示范项目（含生成的老照片 Blob） */
export async function seedIfEmpty(): Promise<void> {
  const existingGlass = await idb.listGlass();
  if (existingGlass.length === 0) {
    const { seedGlassLibrary } = await import('./seedGlass');
    for (const g of seedGlassLibrary()) await idb.putGlass(g);
  }
  const existing = await idb.listProjects();
  if (existing.length === 0) {
    const glassLib = await idb.listGlass();
    const arch = createProject('圣堂东厢·尖拱花窗（修缮）', 'pointed-arch', glassLib);
    const rose = createProject('唱诗班席·圆形玫瑰窗（修缮）', 'rose', glassLib);
    const [archBlob, roseBlob] = await Promise.all([makeArchPhoto(), makeRosePhoto()]);
    await idb.putImage(arch.reference!.id, archBlob, stripId(arch.reference!));
    await idb.putImage(rose.reference!.id, roseBlob, stripId(rose.reference!));
    await idb.putProject(arch);
    await idb.putProject(rose);
  }
}

function stripId(ref: NonNullable<Project['reference']>) {
  const { id: _id, ...meta } = ref;
  return meta;
}
