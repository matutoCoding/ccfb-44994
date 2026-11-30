/**
 * 程序化生成「老照片」测试图：模拟黑白泛黄、颗粒、暗角与轻微透视畸变。
 * 输出 PNG Blob，可直接存入 IndexedDB 并在描图页加载。
 */

function addAging(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number): void {
  // 泛黄叠色
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, 'rgba(196,170,120,0.28)');
  grad.addColorStop(1, 'rgba(120,96,60,0.34)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // 颗粒噪点
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let s = seed;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  for (let i = 0; i < d.length; i += 4) {
    const n = (rnd() - 0.5) * 34;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n * 0.8));
  }
  ctx.putImageData(img, 0, 0);

  // 暗角
  ctx.save();
  const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.72);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(20,14,6,0.55)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // 划痕
  ctx.save();
  ctx.strokeStyle = 'rgba(230,220,190,0.25)';
  for (let i = 0; i < 18; i++) {
    ctx.beginPath();
    const x = rnd() * w;
    ctx.moveTo(x, rnd() * h * 0.2);
    ctx.lineTo(x + (rnd() - 0.5) * 14, h * (0.6 + rnd() * 0.4));
    ctx.lineWidth = 0.6 + rnd();
    ctx.stroke();
  }
  ctx.restore();
}

function drawLeadFrame(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>, close = true): void {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  if (close) ctx.closePath();
  ctx.strokeStyle = '#2b2620';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(90,82,70,0.8)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

export async function makeArchPhoto(): Promise<Blob> {
  const w = 640;
  const h = 960;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  // 砖墙背景
  ctx.fillStyle = '#6b5d4d';
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 34) {
    for (let x = (y / 34) % 2 ? -40 : 0; x < w; x += 80) {
      ctx.fillStyle = `rgb(${96 + ((x + y) % 30)},${84 + (y % 20)},${68 + (x % 18)})`;
      ctx.fillRect(x + 1, y + 1, 78, 32);
    }
  }

  // 窗洞（带轻微透视：底部略宽）
  const x0 = 52;
  const x1 = 588;
  const top = 66;
  const bottom = 916;
  const spring = 600;
  ctx.beginPath();
  ctx.moveTo(x0, bottom);
  ctx.lineTo(x0, spring);
  ctx.quadraticCurveTo(180, 200, w / 2, top);
  ctx.quadraticCurveTo(460, 200, x1, spring);
  ctx.lineTo(x1, bottom);
  ctx.closePath();
  const glassGrad = ctx.createLinearGradient(0, top, 0, bottom);
  glassGrad.addColorStop(0, '#3a4a5e');
  glassGrad.addColorStop(0.5, '#243040');
  glassGrad.addColorStop(1, '#1a222d');
  ctx.fillStyle = glassGrad;
  ctx.fill();

  // 铅条分格（简化对应模板）
  const cx = w / 2;
  ctx.strokeStyle = '#2b2620';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx, bottom);
  ctx.lineTo(cx, spring - 120);
  ctx.moveTo(x0, 300);
  ctx.lineTo(x1, 300);
  ctx.moveTo(x0, 520);
  ctx.lineTo(x1, 520);
  ctx.moveTo(x0 + 8, spring);
  ctx.lineTo(x1 - 8, spring);
  ctx.stroke();
  // 拱内辐射
  ctx.lineWidth = 4;
  const hub: [number, number] = [cx, spring + 40];
  for (const t of [
    [110, spring + 20],
    [530, spring + 20],
    [150, 460],
    [490, 460],
    [cx, 120],
  ] as Array<[number, number]>) {
    ctx.beginPath();
    ctx.moveTo(hub[0], hub[1]);
    ctx.lineTo(t[0], t[1]);
    ctx.stroke();
  }
  // 色块（暗淡的彩玻璃质感）
  const colors = ['#4a3340', '#33404a', '#4a4433', '#3a4a3a'];
  for (let i = 0; i < 16; i++) {
    ctx.fillStyle = colors[i % colors.length];
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x0 + 20 + (i % 2) * 260, 320 + Math.floor(i / 2) * 70, 200, 50);
  }
  ctx.globalAlpha = 1;
  drawLeadFrame(ctx, [
    [x0, bottom],
    [x0, spring],
    [cx, top],
    [x1, spring],
    [x1, bottom],
  ]);

  addAging(ctx, w, h, 7);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
}

export async function makeRosePhoto(): Promise<Blob> {
  const w = 720;
  const h = 720;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#67594a';
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 36) {
    for (let x = (y / 36) % 2 ? -44 : 0; x < w; x += 88) {
      ctx.fillStyle = `rgb(${100 + (x % 26)},${88 + (y % 18)},${72 + ((x + y) % 16)})`;
      ctx.fillRect(x + 1, y + 1, 86, 34);
    }
  }

  const c = w / 2;
  const R = 300;
  const grad = ctx.createRadialGradient(c, c, 40, c, c, R);
  grad.addColorStop(0, '#2f3c4e');
  grad.addColorStop(1, '#161d27');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.fill();

  // 12 瓣辐条 + 双环
  ctx.strokeStyle = '#2b2620';
  ctx.lineWidth = 6;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(c + 60 * Math.cos(a), c + 60 * Math.sin(a));
    ctx.lineTo(c + (R - 14) * Math.cos(a), c + (R - 14) * Math.sin(a));
    ctx.stroke();
  }
  ctx.lineWidth = 7;
  for (const r of [60, R * 0.62]) {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.stroke();

  // 暗色花瓣色块
  const colors = ['#4a3340', '#33404a', '#4a4433', '#3a4a3a'];
  for (let i = 0; i < 12; i++) {
    const a = ((i + 0.5) / 12) * Math.PI * 2;
    ctx.fillStyle = colors[i % colors.length];
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.ellipse(
      c + 180 * Math.cos(a),
      c + 180 * Math.sin(a),
      46,
      70,
      a,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  addAging(ctx, w, h, 23);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
}
