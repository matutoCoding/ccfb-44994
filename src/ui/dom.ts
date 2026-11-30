/** 极简 DOM 构建辅助（无框架运行时依赖） */
export type ElChild = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener | null | undefined> = {},
  ...children: ElChild[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, val] of Object.entries(attrs)) {
    if (val == null || val === false) continue;
    if (k.startsWith('on') && typeof val === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), val as EventListener);
    } else if (k === 'class') {
      el.className = String(val);
    } else if (k === 'html') {
      el.innerHTML = String(val);
    } else {
      el.setAttribute(k, String(val));
    }
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

export function mount(root: HTMLElement, node: Node): void {
  root.replaceChildren(node);
}

export function fmtMm2(mm2: number): string {
  return (mm2 / 1e6).toFixed(3);
}

export function fmtPct(x: number): string {
  return (x * 100).toFixed(1) + '%';
}

export function download(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
