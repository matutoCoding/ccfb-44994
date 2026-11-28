// Interaction test: exercise drawing, solder dragging, glass assignment, repair.
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { mkdirSync } from 'node:fs';

const outDir = new URL('../artifacts/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(outDir, { recursive: true });
const PORT = 5600 + Math.floor(Math.random() * 300);
const server = await createServer({ server: { port: PORT, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

const shutdown = async (code = 0) => {
  try { await browser.close(); } catch {}
  try { await server.close(); } catch {}
  process.exit(code);
};
process.on('uncaughtException', (e) => { console.error('FAIL', e.message); void shutdown(1); });

await page.goto('http://localhost:' + PORT, { waitUntil: 'networkidle' });
await page.waitForTimeout(500);
await page.getByText('新建花窗', { exact: true }).click();
await page.waitForTimeout(300);
await page.getByText('尖拱窗（示例：圣米迦勒教堂北窗）').click();
await page.waitForTimeout(2500);

// --- 1. read the initial cell count ---
const info0 = await page.evaluate(() => {
  const s = window.__store;
  return { cells: s?.project?.cells.length ?? 0, strokes: s?.project?.strokes.length ?? 0 };
}).catch(() => ({}));
console.log('initial', JSON.stringify(info0));

// --- 2. draw a lead line across the canvas with the lead tool ---
await page.keyboard.press('l');
const box = await page.locator('.canvas-host canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx - box.width * 0.2, cy);
await page.mouse.down();
for (let i = 0; i <= 12; i++) await page.mouse.move(cx - box.width * 0.2 + (box.width * 0.4 * i) / 12, cy, { steps: 2 });
await page.mouse.up();
await page.waitForTimeout(2000);
const info1 = await page.evaluate(() => {
  const s = window.__store;
  return { cells: s?.project?.cells.length ?? 0, strokes: s?.project?.strokes.length ?? 0, verify: s?.lastVerifyOk };
}).catch(() => ({}));
console.log('after draw', JSON.stringify(info1));
await page.screenshot({ path: outDir + 'it-01-after-draw.png' });

// --- 3. click a cell to select it ---
await page.keyboard.press('v');
await page.mouse.click(cx + box.width * 0.1, cy + box.height * 0.26);
await page.waitForTimeout(500);
const sel = await page.evaluate(() => window.__store?.selectedCellId ?? null).catch(() => null);
console.log('selected', sel);
await page.screenshot({ path: outDir + 'it-02-selected.png' });

// --- 4. glass page: assign a glass to the selected cell ---
await page.getByText('选玻璃', { exact: true }).click();
await page.waitForTimeout(800);
// click second glass row
const rows = page.locator('.glass-row');
const nRows = await rows.count();
console.log('glass rows', nRows);
if (nRows > 3) await rows.nth(3).click();
await page.waitForTimeout(700);
const assignCount = await page.evaluate(() => Object.keys(window.__store?.project?.assignment ?? {}).length).catch(() => 0);
console.log('assignments', assignCount);
await page.screenshot({ path: outDir + 'it-03-glass-assign.png' });

// --- 5. repair: mark a piece broken ---
await page.getByText('修补', { exact: true }).click();
await page.waitForTimeout(700);
await page.mouse.click(cx + box.width * 0.2, cy - box.height * 0.3);
await page.waitForTimeout(600);
const broken = await page.evaluate(() => window.__store?.project?.cells.filter((c) => c.broken).length ?? 0).catch(() => 0);
console.log('broken', broken);
await page.screenshot({ path: outDir + 'it-04-repair-mark.png' });

// --- 6. order page reflects cells ---
await page.getByText('下料单', { exact: true }).click();
await page.waitForTimeout(800);
const orderText = await page.locator('.order-wrap').innerText();
console.log('order has 块:', /块/.test(orderText), 'has 校验:', /校验/.test(orderText));
await page.screenshot({ path: outDir + 'it-05-order.png' });

console.log('ERRORS:', errors.length ? errors : 'none');
await shutdown(0);
