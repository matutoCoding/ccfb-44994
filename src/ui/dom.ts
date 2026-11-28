/** Tiny DOM helpers. No framework: this app is a set of canvases and panels. */

type Child = Node | string | number | null | undefined | false;

export interface ElProps {
  class?: string;
  id?: string;
  title?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  on?: Partial<Record<keyof HTMLElementEventMap, EventListener>>;
  text?: string;
  html?: string;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) applyProps(el, props);
  append(el, children);
  return el;
}

export function svg(tag: string, attrs: Record<string, string | number> = {}, ...children: Child[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, val] of Object.entries(attrs)) el.setAttribute(k, String(val));
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

function applyProps(el: HTMLElement, p: ElProps): void {
  if (p.class) el.className = p.class;
  if (p.id) el.id = p.id;
  if (p.title) el.title = p.title;
  if (p.style) {
    if (typeof p.style === 'string') el.setAttribute('style', p.style);
    else Object.assign(el.style, p.style);
  }
  if (p.dataset) for (const [k, v] of Object.entries(p.dataset)) el.dataset[k] = v;
  if (p.attrs) {
    for (const [k, v] of Object.entries(p.attrs)) {
      if (v === null || v === undefined || v === false) continue;
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  if (p.text !== undefined) el.textContent = p.text;
  if (p.html !== undefined) el.innerHTML = p.html;
  if (p.on) for (const [k, fn] of Object.entries(p.on)) el.addEventListener(k, fn as EventListener);
}

export function append(el: HTMLElement | SVGElement, children: Child[]): void {
  for (const c of children.flat(4)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function frag(...children: Child[]): DocumentFragment {
  const f = document.createDocumentFragment();
  append(f as unknown as HTMLElement, children);
  return f;
}

/** Button with an optional icon glyph. */
export function button(
  label: string,
  opts: { kind?: 'primary' | 'ghost' | 'danger' | 'subtle'; icon?: string; title?: string; disabled?: boolean } = {},
  onClick?: (ev: MouseEvent) => void,
): HTMLButtonElement {
  const b = h('button', {
    class: `btn ${opts.kind ? 'btn-' + opts.kind : ''}`,
    title: opts.title ?? label,
    attrs: opts.disabled ? { disabled: true } : undefined,
  });
  if (opts.icon) b.append(h('span', { class: 'ico', text: opts.icon }));
  b.append(h('span', { text: label }));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function iconButton(glyph: string, title: string, onClick?: (ev: MouseEvent) => void): HTMLButtonElement {
  const b = h('button', { class: 'icon-btn', title, text: glyph });
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export interface FieldOpts<T> {
  label?: string;
  hint?: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}

export function slider(label: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void, unit = ''): HTMLElement {
  const out = h('output', { class: 'field-val', text: fmt(value) + unit });
  const input = h('input', {
    attrs: { type: 'range', min, max, step, value },
    on: {
      input: () => {
        const v = parseFloat(input.value);
        out.textContent = fmt(v) + unit;
        onChange(v);
      },
    },
  });
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), input, out);
}

export function numberField(
  label: string,
  value: number,
  onChange: (v: number) => void,
  opts: { min?: number; max?: number; step?: number; unit?: string } = {},
): HTMLElement {
  const input = h('input', {
    class: 'input',
    attrs: { type: 'number', value, min: opts.min, max: opts.max, step: opts.step ?? 1 },
    on: {
      change: () => {
        const v = parseFloat(input.value);
        if (Number.isFinite(v)) onChange(v);
      },
    },
  });
  return h('label', { class: 'field field-inline' }, h('span', { class: 'field-label', text: label }), input, opts.unit ? h('span', { class: 'field-unit', text: opts.unit }) : null);
}

export function select<T extends string>(
  label: string,
  value: T,
  options: Array<{ value: T; label: string }>,
  onChange: (v: T) => void,
): HTMLElement {
  const sel = h('select', {
    class: 'input',
    on: { change: () => onChange(sel.value as T) },
  });
  for (const o of options) {
    const opt = h('option', { attrs: { value: o.value }, text: o.label });
    if (o.value === value) opt.selected = true;
    sel.append(opt);
  }
  return h('label', { class: 'field field-inline' }, h('span', { class: 'field-label', text: label }), sel);
}

export function toggle(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = h('input', { attrs: { type: 'checkbox' }, on: { change: () => onChange(input.checked) } });
  input.checked = value;
  return h('label', { class: 'field field-inline field-check' }, input, h('span', { text: label }));
}

export function colorField(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const input = h('input', { class: 'input-color', attrs: { type: 'color', value }, on: { input: () => onChange(input.value) } });
  return h('label', { class: 'field field-inline' }, h('span', { class: 'field-label', text: label }), input);
}

export function fmt(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

export function chip(text: string, tone: 'ok' | 'warn' | 'bad' | 'info' = 'info', title?: string): HTMLElement {
  return h('span', { class: `chip chip-${tone}`, title: title ?? text, text });
}

export function section(title: string, ...children: Child[]): HTMLElement {
  return h('section', { class: 'panel-section' }, h('h3', { class: 'panel-title', text: title }), ...children);
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): (...args: Parameters<T>) => void {
  let t: number | undefined;
  return (...args: Parameters<T>) => {
    if (t !== undefined) window.clearTimeout(t);
    t = window.setTimeout(() => fn(...args), ms);
  };
}

export function download(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { attrs: { href: url, download: filename } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function toast(msg: string, tone: 'ok' | 'warn' | 'bad' = 'ok'): void {
  const host = document.getElementById('toasts') ?? (() => {
    const t = h('div', { id: 'toasts' });
    document.body.append(t);
    return t;
  })();
  const el = h('div', { class: `toast toast-${tone}`, text: msg });
  host.append(el);
  setTimeout(() => el.classList.add('toast-out'), 2600);
  setTimeout(() => el.remove(), 3200);
}
