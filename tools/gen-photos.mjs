// Generates two synthetic "old photograph" fixtures of the demo windows.
// Each elevation is drawn flat, then warped through a real projective transform
// (per-pixel inverse homography) so the import + perspective-correction step
// has genuine keystoning to undo.
import { writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const outDir = new URL('../src/data/photos/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(outDir, { recursive: true });

const browser = await chromium
  .launch({ channel: 'chrome', headless: true })
  .catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage();
await page.setContent('<html><body></body></html>');

const WARP = `
function warp(src, W2, H2, quad, bg) {
  const W = src.width, H = src.height;
  const out = document.createElement('canvas'); out.width = W2; out.height = H2;
  const o = out.getContext('2d');
  o.fillStyle = bg; o.fillRect(0, 0, W2, H2);
  const s = src.getContext('2d').getImageData(0, 0, W, H).data;
  const f = [[0,0],[W,0],[W,H],[0,H]];
  const A = [];
  for (let i = 0; i < 4; i++) {
    const fx = f[i][0], fy = f[i][1], X = quad[i][0], Y = quad[i][1];
    A.push([fx, fy, 1, 0, 0, 0, -X*fx, -X*fy, X]);
    A.push([0, 0, 0, fx, fy, 1, -Y*fx, -Y*fy, Y]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    const t = A[p]; A[p] = A[c]; A[c] = t;
    const pv = A[c][c];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = A[r][c] / pv;
      if (!k) continue;
      for (let q = c; q <= 8; q++) A[r][q] -= k * A[c][q];
    }
  }
  const sol = new Array(8).fill(0);
  for (let r = 0; r < 8; r++) {
    let col = -1;
    for (let c = 0; c < 8; c++) if (Math.abs(A[r][c]) > 0.5) { col = c; break; }
    if (col >= 0) sol[col] = A[r][8] / A[r][col];
  }
  // row-major 3x3; the same layout the inverse below expects
  const Hm = [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1];
  const det = Hm[0]*(Hm[4]*Hm[8]-Hm[5]*Hm[7]) - Hm[3]*(Hm[1]*Hm[8]-Hm[2]*Hm[7]) + Hm[6]*(Hm[1]*Hm[5]-Hm[2]*Hm[4]);
  const I = [
    (Hm[4]*Hm[8]-Hm[5]*Hm[7])/det, -(Hm[1]*Hm[8]-Hm[2]*Hm[7])/det, (Hm[1]*Hm[5]-Hm[2]*Hm[4])/det,
    -(Hm[3]*Hm[8]-Hm[5]*Hm[6])/det, (Hm[0]*Hm[8]-Hm[2]*Hm[6])/det, -(Hm[0]*Hm[5]-Hm[2]*Hm[3])/det,
    (Hm[3]*Hm[7]-Hm[4]*Hm[6])/det, -(Hm[0]*Hm[7]-Hm[1]*Hm[6])/det, (Hm[0]*Hm[4]-Hm[1]*Hm[3])/det,
  ];
  const img = o.getImageData(0, 0, W2, H2); const d = img.data;
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
    const w2 = I[6]*x + I[7]*y + I[8];
    const sx = (I[0]*x + I[1]*y + I[2]) / w2;
    const sy = (I[3]*x + I[4]*y + I[5]) / w2;
    if (sx < 0 || sy < 0 || sx >= W-1 || sy >= H-1) continue;
    const x0 = sx|0, y0 = sy|0, fx = sx-x0, fy = sy-y0;
    const i00 = (y0*W+x0)*4, i10 = i00+4, i01 = i00+W*4, i11 = i01+4;
    const di = (y*W2+x)*4;
    for (let k = 0; k < 3; k++) {
      d[di+k] = (s[i00+k]*(1-fx)*(1-fy) + s[i10+k]*fx*(1-fy) + s[i01+k]*(1-fx)*fy + s[i11+k]*fx*fy) | 0;
    }
    d[di+3] = 255;
  }
  o.putImageData(img, 0, 0);
  return out;
}
function grain(ctx, W, H, amt, vig) {
  const img = ctx.getImageData(0, 0, W, H); const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amt;
    d[i] += n*1.15; d[i+1] += n; d[i+2] += n*0.8;
  }
  ctx.putImageData(img, 0, 0);
  const v = ctx.createRadialGradient(W/2, H/2, H*0.22, W/2, H/2, H*0.78);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(25,18,10,' + vig + ')');
  ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
}
`;

const shoot = async (name, body) => {
  const fn = new Function('return (async () => {' + WARP + body + '})()');
  const dataUrl = await page.evaluate(fn);
  writeFileSync(outDir + name, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log('wrote', name, Math.round(dataUrl.length / 1024) + 'k');
};

await shoot('lancet-photo.jpg', `
  const W = 1100, H = 1500;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#6d6559'); bg.addColorStop(1, '#4d463f');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(30,25,20,0.45)'; g.lineWidth = 3;
  for (let y = 0; y < H; y += 140) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  for (let y = 0; y < H; y += 140) for (let x = (y/140%2?0:110); x < W; x += 220) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y+140); g.stroke(); }
  const cx = W/2, left = W*0.25, right = W*0.75, sill = H*0.86, spring = H*0.42, apex = H*0.11;
  const path = new Path2D();
  path.moveTo(left, sill); path.lineTo(left, spring);
  path.quadraticCurveTo(left, apex+50, cx, apex);
  path.quadraticCurveTo(right, apex+50, right, spring);
  path.lineTo(right, sill); path.closePath();
  g.fillStyle = '#2b2019'; g.fill(path);
  g.save(); g.clip(path);
  const cols = ['#8f1f1c','#c08a22','#1d3d84','#245f36','#5a2a79'];
  const lights = [0.25, 0.375, 0.5, 0.625, 0.75];
  g.strokeStyle = '#171210';
  for (let i = 1; i < lights.length - 1; i++) {
    g.lineWidth = 9;
    g.beginPath(); g.moveTo(W*lights[i], apex); g.lineTo(W*lights[i], sill); g.stroke();
  }
  g.lineWidth = 5;
  for (let y = spring-40; y < sill; y += 88) for (let x = left+40; x < right; x += 88) {
    g.beginPath(); g.moveTo(x, y-42); g.lineTo(x+42, y); g.lineTo(x, y+42); g.lineTo(x-42, y); g.closePath(); g.stroke();
    const ix = Math.round((x-left)/88), iy = Math.round((y-spring)/88);
    if ((ix+iy) % 7 === 0) {
      g.fillStyle = cols[((ix+iy) % cols.length + cols.length) % cols.length];
      g.globalAlpha = 0.5; g.fill(); g.globalAlpha = 1;
    }
  }
  const meds = [[0.5,0.60,76,'#8f1f1c'],[0.5,0.72,60,'#c08a22'],[0.315,0.60,44,'#1d3d84'],[0.685,0.60,44,'#1d3d84'],[0.5,0.27,46,'#245f36']];
  for (const m of meds) {
    const fx = m[0], fy = m[1], r = m[2], col = m[3];
    g.fillStyle = col; g.beginPath(); g.arc(W*fx, H*fy, r, 0, Math.PI*2); g.fill();
    g.strokeStyle = '#171210'; g.lineWidth = 7; g.stroke();
    g.strokeStyle = '#c9a24a'; g.lineWidth = 2; g.beginPath(); g.arc(W*fx, H*fy, r-8, 0, Math.PI*2); g.stroke();
  }
  g.restore();
  g.strokeStyle = '#171210'; g.lineWidth = 16; g.stroke(path);
  grain(g, W, H, 26, 0.6);
  g.fillStyle = 'rgba(120,90,50,0.10)'; g.fillRect(0, 0, W, H);
  return warp(c, 1200, 1400, [[250,130],[980,60],[1080,1330],[150,1400]], '#37312a').toDataURL('image/jpeg', 0.84);
`);

await shoot('rose-photo.jpg', `
  const W = 1300, H = 1300;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#57503f'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(30,25,20,0.4)'; g.lineWidth = 3;
  for (let y = 0; y < H; y += 130) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  const cx = W/2, cy = H/2, R = W*0.45;
  g.fillStyle = '#241a12'; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI*2); g.fill();
  g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI*2); g.clip();
  const petals = ['#8e1d1a','#b8861f','#1c3a80','#1f5c35','#5a2a79'];
  for (let k = 0; k < 24; k++) {
    const a0 = k/24*Math.PI*2, a1 = (k+1)/24*Math.PI*2;
    g.fillStyle = petals[k % petals.length]; g.globalAlpha = 0.42;
    g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, a0, a1); g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  g.strokeStyle = '#181008';
  const spoke = (n, r0, r1, lw, off) => {
    g.lineWidth = lw;
    for (let k = 0; k < n; k++) {
      const a = k/n*Math.PI*2 + off;
      g.beginPath(); g.moveTo(cx+Math.cos(a)*R*r0, cy+Math.sin(a)*R*r0);
      g.lineTo(cx+Math.cos(a)*R*r1, cy+Math.sin(a)*R*r1); g.stroke();
    }
  };
  spoke(24, 0.45, 1.0, 7, 0);
  spoke(12, 0.235, 0.45, 7, Math.PI/12);
  spoke(6, 0.13, 0.235, 6, 0);
  for (const r of [0.13, 0.235, 0.34, 0.45]) {
    g.lineWidth = 10; g.beginPath(); g.arc(cx, cy, R*r, 0, Math.PI*2); g.stroke();
  }
  for (let k = 0; k < 12; k++) {
    const a = k/12*Math.PI*2 + Math.PI/12;
    g.fillStyle = petals[k % petals.length];
    g.beginPath(); g.arc(cx+Math.cos(a)*R*0.39, cy+Math.sin(a)*R*0.39, R*0.055, 0, Math.PI*2); g.fill();
    g.strokeStyle = '#181008'; g.lineWidth = 5; g.stroke();
  }
  g.fillStyle = '#c08a22'; g.beginPath(); g.arc(cx, cy, R*0.095, 0, Math.PI*2); g.fill();
  g.strokeStyle = '#181008'; g.lineWidth = 7; g.stroke();
  g.restore();
  g.strokeStyle = '#6b6152'; g.lineWidth = 28; g.beginPath(); g.arc(cx, cy, R+4, 0, Math.PI*2); g.stroke();
  g.strokeStyle = '#181008'; g.lineWidth = 10; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI*2); g.stroke();
  grain(g, W, H, 30, 0.65);
  return warp(c, 1250, 1200, [[120,190],[1120,90],[1200,1120],[60,1010]], '#37312a').toDataURL('image/jpeg', 0.84);
`);

await browser.close();
