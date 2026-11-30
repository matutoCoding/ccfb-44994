/**
 * WebGL2 透光预览渲染器。
 * 场景：竖直花窗（z=0）+ 室内地面（y=0）+ 后墙/侧墙，正交相机，室内/室外双视角。
 * 光斑原理：阳光方向向量 uniSun；片元着色器把地面点沿 -sun 反查到窗平面，
 * 命中哪块玻璃就乘上该玻璃的透射色与 Beer-Lambert 厚度衰减 ——
 * 因此光斑形状是窗格的投影，位置严格由太阳方位角/高度角决定。
 */

const VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aUv;
uniform mat4 uProj;
uniform mat4 uView;
out vec2 vUv;
out vec3 vWorld;
void main(){
  vUv = aUv;
  vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vWorld;
out vec4 outColor;

uniform int uMode;            // 0=地面 1=墙面 2=窗玻璃 3=铅条 4=天空背景
uniform vec3 uSunDir;         // 阳光传播方向（朝室内）
uniform float uSunAlt;        // 太阳高度角（度）
uniform int uSky;             // 0=晴 1=阴 2=傍晚
uniform int uInterior;        // 1=室内视角 0=室外视角
uniform float uTime;
uniform vec2 uWinSize;        // 窗外接尺寸 mm
uniform vec2 uWinOrigin;      // 窗平面设计坐标偏移（设计 y=0 对应世界 y）
uniform float uWindowBottom;  // 窗底边世界高度

// 玻璃库纹理：每格 8px，texel x 存 RGB 透射比、厚度等
uniform sampler2D uGlassLib;
uniform int uGlassCount;
// 窗格索引图：窗平面按网格离散，每像素存玻璃库索引（-1=铅条/空）
uniform sampler2D uPanelMap;
uniform int uPanelMapSize;

// 手吹玻璃噪声：值噪声 + fbm
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float vnoise(vec2 p){
  vec2 i=floor(p), f=fract(p);
  float a=hash(i), b=hash(i+vec2(1,0)), c=hash(i+vec2(0,1)), d=hash(i+vec2(1,1));
  vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p){
  float s=0.0, amp=0.5;
  for(int i=0;i<4;i++){ s+=amp*vnoise(p); p*=2.03; amp*=0.5; }
  return s;
}

vec3 glassTransmittance(int idx){
  if(idx < 0) return vec3(0.0);
  float x = (float(idx)+0.5)/float(uGlassCount);
  return texture(uGlassLib, vec2(x, 0.5)).rgb;
}
float glassThickness(int idx){
  if(idx < 0) return 3.0;
  float x = (float(idx)+0.5)/float(uGlassCount);
  return texture(uGlassLib, vec2(x, 0.5)).a * 6.0 + 1.0; // 1..7mm
}

// 把窗平面设计坐标映射到 panelMap。
// 约定：winXY.y 为相对窗底的设计高度（0..uWinSize.y），纹理 v 与之一致（原点左下）。
int samplePanel(vec2 winXY){
  vec2 uv = vec2(
    clamp((winXY.x - uWinOrigin.x) / uWinSize.x, 0.001, 0.999),
    clamp(winXY.y / uWinSize.y, 0.001, 0.999)
  );
  // panelMap 存 (index+0.5)/count，0 表示空
  float v = texture(uPanelMap, uv).r;
  if(v <= 0.001) return -1;
  return clamp(int(v * float(max(1,uGlassCount)) - 0.5), -1, max(1,uGlassCount)-1);
}

vec3 skyTint(){
  if(uSky == 1) return vec3(0.62, 0.66, 0.72);          // 阴：冷灰漫射
  if(uSky == 2) return vec3(1.0, 0.58, 0.34);           // 傍晚：暖橙
  return vec3(1.0, 0.97, 0.9);                          // 晴
}

vec3 floorColor(){
  // 石材地面底色
  vec3 base = mix(vec3(0.32,0.30,0.27), vec3(0.42,0.40,0.36), fbm(vWorld.xz*0.004));
  vec3 light = vec3(0.0);
  if(uSky == 1){
    // 阴天：无直射斑，只有靠近窗的柔和环境透色
    float nearWin = smoothstep(4000.0, 0.0, abs(vWorld.z));
    light = vec3(0.16,0.18,0.2) * nearWin;
  } else {
    // 沿阳光反查到窗平面：P + t*(-sunDir)，使 z=0
    if(uSunDir.z < -0.02){
      float t = vWorld.z / uSunDir.z;          // vWorld.z<0, sunDir.z<0 → t>0
      vec3 hit = vWorld - t * uSunDir;
      float designY = hit.y - uWindowBottom;    // 世界高度 → 相对窗底的设计 y
      float wx = hit.x;
      if(designY >= 0.0 && designY <= uWinSize.y &&
         wx >= uWinOrigin.x && wx <= uWinOrigin.x + uWinSize.x){
        int idx = samplePanel(vec2(wx, designY));
        if(idx >= 0){
          vec3 tr = glassTransmittance(idx);
          // Beer-Lambert：手吹厚薄不匀 → 厚度噪声
          float th = glassThickness(idx);
          float uneven = (fbm(hit.xz*0.02 + uTime*0.0) - 0.5) * th * 0.5;
          vec3 absorb = exp(-(vec3(0.12,0.1,0.09) * max(0.1, th + uneven)));
          float sunStrength = uSky == 2 ? 0.85 : 1.15;
          float altBoost = 0.6 + 0.6 * clamp(uSunAlt/70.0, 0.0, 1.0);
          // 半影：光斑边缘轻微柔化
          float penumbra = 0.85 + 0.15 * fbm(hit.xz*0.05);
          light = tr * absorb * sunStrength * altBoost * penumbra;
          if(uSky == 2) light *= vec3(1.15, 0.85, 0.62); // 傍晚暖调
        }
      }
    }
    // 环境补光
    light += vec3(0.05, 0.055, 0.06);
  }
  return base * 0.35 + light * skyTint();
}

vec3 wallColor(){
  vec3 base = vec3(0.5, 0.47, 0.42);
  vec3 light = vec3(0.04);
  if(uSky != 1 && uSunDir.z < -0.02){
    // 后墙：固定 z=-roomDepth，反查到窗
    float t = (vWorld.z) / uSunDir.z;
    vec3 hit = vWorld - t * uSunDir;
    float designY = hit.y - uWindowBottom;
    float wx = hit.x;
    if(designY >= 0.0 && designY <= uWinSize.y &&
       wx >= uWinOrigin.x && wx <= uWinOrigin.x + uWinSize.x){
      int idx = samplePanel(vec2(wx, designY));
      if(idx >= 0){
        vec3 tr = glassTransmittance(idx);
        float th = glassThickness(idx);
        vec3 absorb = exp(-(vec3(0.12,0.1,0.09) * th));
        light = tr * absorb * 0.7;
        if(uSky == 2) light *= vec3(1.15, 0.85, 0.62);
      }
    }
  }
  if(uSky == 1) light = vec3(0.1,0.11,0.13);
  return base * 0.4 + light * skyTint();
}

vec3 windowGlassColor(){
  // 窗玻璃片元：vWorld.x 为设计 x，vWorld.y 为世界高度 → 相对窗底的设计 y
  vec2 winXY = vec2(vWorld.x, vWorld.y - uWindowBottom);
  int idx = samplePanel(winXY);
  vec3 col;
  if(idx < 0){
    col = vec3(0.08,0.08,0.09); // 铅条/缝隙
  } else {
    vec3 tr = glassTransmittance(idx);
    float th = glassThickness(idx);
    // 纹理：手吹波纹/气泡造成的明度起伏
    float n = fbm(winXY * 0.015);
    float ripple = 0.8 + 0.4 * n;
    vec3 absorb = exp(-(vec3(0.1,0.09,0.08) * (th + (n-0.5)*th*0.4)));
    vec3 through;
    if(uSky == 1) through = tr * (0.5 + 0.3*n) * vec3(0.8,0.85,0.95);
    else if(uSky == 2) through = tr * ripple * vec3(1.1,0.8,0.55);
    else through = tr * ripple;
    // 室外视角看到的是反射面为主，透射减弱
    if(uInterior == 0) through = mix(through, vec3(0.25,0.28,0.32), 0.55);
    col = through * absorb + vec3(0.03);
    // 气泡高光
    float b = hash(floor(winXY*0.08));
    if(b > 0.93) col += 0.12 * smoothstep(0.0,1.0,n);
  }
  return col;
}

void main(){
  if(uMode == 0) outColor = vec4(floorColor(), 1.0);
  else if(uMode == 1) outColor = vec4(wallColor(), 1.0);
  else if(uMode == 2) outColor = vec4(windowGlassColor(), 1.0);
  else if(uMode == 3) outColor = vec4(0.12,0.11,0.1,1.0); // 铅条深灰
  else outColor = vec4(skyTint() * 0.85, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('着色器编译失败: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

function mat4Ortho(l: number, r: number, b: number, t: number, n: number, f: number): Float32Array {
  return new Float32Array([
    2 / (r - l), 0, 0, 0,
    0, 2 / (t - b), 0, 0,
    0, 0, -2 / (f - n), 0,
    -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1,
  ]);
}

function mat4LookAt(eye: number[], center: number[], up: number[]): Float32Array {
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (v: number[]) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const cross = (a: number[], b: number[]) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(eye, center));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

export interface PanelCell {
  glassIndex: number; // -1 = 铅条/空
}

export class LightRenderer {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private uni: Record<string, WebGLUniformLocation | null> = {};
  private glassTex: WebGLTexture;
  private panelTex: WebGLTexture;
  private panelMapSize = 256;
  private glassCount = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('链接失败: ' + gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    for (const name of [
      'uProj', 'uView', 'uMode', 'uSunDir', 'uSunAlt', 'uSky', 'uInterior', 'uTime',
      'uWinSize', 'uWinOrigin', 'uWindowBottom', 'uGlassLib', 'uGlassCount', 'uPanelMap', 'uPanelMapSize',
    ]) {
      this.uni[name] = gl.getUniformLocation(prog, name);
    }
    this.glassTex = gl.createTexture()!;
    this.panelTex = gl.createTexture()!;
  }

  /** 上传玻璃库：纹理 x 轴每种玻璃一列，RGBA = 透射RGB + 归一化厚度 */
  uploadGlassLibrary(lib: Array<{ transmittance: { r: number; g: number; b: number }; thickness: { base: number } }>): void {
    const gl = this.gl;
    this.glassCount = lib.length;
    const data = new Uint8Array(lib.length * 4);
    lib.forEach((g, i) => {
      data[i * 4] = Math.round(g.transmittance.r * 255);
      data[i * 4 + 1] = Math.round(g.transmittance.g * 255);
      data[i * 4 + 2] = Math.round(g.transmittance.b * 255);
      data[i * 4 + 3] = Math.round(Math.min(1, g.thickness.base / 7) * 255);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glassTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, lib.length, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /**
   * 上传窗格索引图：把每个玻璃块栅格化到 panelMap（R 通道存 (index+0.5)/count）。
   * polygons 为窗平面设计坐标（mm）。
   */
  uploadPanelMap(
    polygons: Array<{ poly: Array<{ x: number; y: number }>; glassIndex: number }>,
    winOrigin: { x: number; y: number },
    winSize: { x: number; y: number },
  ): void {
    const N = this.panelMapSize;
    const data = new Float32Array(N * N);
    for (const cell of polygons) {
      if (cell.glassIndex < 0) continue;
      const value = (cell.glassIndex + 0.5) / Math.max(1, this.glassCount);
      this.rasterizePolygon(data, N, cell.poly, winOrigin, winSize, value);
    }
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.panelTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, N, N, 0, gl.RED, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private rasterizePolygon(
    data: Float32Array,
    N: number,
    poly: Array<{ x: number; y: number }>,
    origin: { x: number; y: number },
    size: { x: number; y: number },
    value: number,
  ): void {
    let minU = 1;
    let minV = 1;
    let maxU = 0;
    let maxV = 0;
    const uv = poly.map((p) => {
      const u = (p.x - origin.x) / size.x;
      const v = (p.y - origin.y) / size.y;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
      return [u, v];
    });
    const x0 = Math.max(0, Math.floor(minU * N));
    const x1 = Math.min(N - 1, Math.ceil(maxU * N));
    const y0 = Math.max(0, Math.floor(minV * N));
    const y1 = Math.min(N - 1, Math.ceil(maxV * N));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        if (this.pointInPoly(px + 0.5, py + 0.5, N, uv)) data[py * N + px] = value;
      }
    }
  }

  private pointInPoly(px: number, py: number, N: number, uv: number[][]): boolean {
    const x = px / N;
    const y = py / N;
    let inside = false;
    for (let i = 0, j = uv.length - 1; i < uv.length; j = i++) {
      const [xi, yi] = uv[i];
      const [xj, yj] = uv[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  render(params: {
    sunDir: { x: number; y: number; z: number };
    sunAlt: number;
    sky: 0 | 1 | 2;
    interior: boolean;
    winOrigin: { x: number; y: number };
    winSize: { x: number; y: number };
    windowBottom: number;
    roomDepth: number;
    roomWidth: number;
  }): void {
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.08, 0.09, 0.1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);

    const { roomDepth, roomWidth, windowBottom } = params;
    const winTop = windowBottom + params.winSize.y;
    const camDist = Math.max(roomWidth, winTop) * 1.4;
    const eye = params.interior
      ? [params.winOrigin.x + params.winSize.x / 2, winTop * 0.9, -camDist]
      : [params.winOrigin.x + params.winSize.x / 2, winTop * 0.9, camDist];
    const center = [params.winOrigin.x + params.winSize.x / 2, winTop * 0.45, 0];
    const view = mat4LookAt(eye, center, [0, 1, 0]);
    const spanX = roomWidth * 1.4;
    const spanY = winTop * 1.6;
    const proj = mat4Ortho(-spanX / 2, spanX / 2, -200, spanY, -camDist * 3, camDist * 3);

    gl.uniformMatrix4fv(this.uni.uProj, false, proj);
    gl.uniformMatrix4fv(this.uni.uView, false, view);
    gl.uniform3f(this.uni.uSunDir, params.sunDir.x, params.sunDir.y, params.sunDir.z);
    gl.uniform1f(this.uni.uSunAlt, params.sunAlt);
    gl.uniform1i(this.uni.uSky, params.sky);
    gl.uniform1i(this.uni.uInterior, params.interior ? 1 : 0);
    gl.uniform1f(this.uni.uTime, 0);
    gl.uniform2f(this.uni.uWinSize, params.winSize.x, params.winSize.y);
    gl.uniform2f(this.uni.uWinOrigin, params.winOrigin.x, params.winOrigin.y);
    gl.uniform1f(this.uni.uWindowBottom, windowBottom);
    gl.uniform1i(this.uni.uGlassCount, this.glassCount);
    gl.uniform1i(this.uni.uPanelMapSize, this.panelMapSize);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glassTex);
    gl.uniform1i(this.uni.uGlassLib, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.panelTex);
    gl.uniform1i(this.uni.uPanelMap, 1);

    const cx = params.winOrigin.x + params.winSize.x / 2;
    const floorZ = params.interior ? -roomDepth : roomDepth;
    const meshes: Array<{ mode: number; verts: number[] }> = [
      // 地面
      {
        mode: 0,
        verts: quad(
          [cx - roomWidth / 2, 0, 0],
          [cx + roomWidth / 2, 0, 0],
          [cx + roomWidth / 2, 0, floorZ],
          [cx - roomWidth / 2, 0, floorZ],
        ),
      },
      // 后墙（室内视角：z=-roomDepth）/ 背景墙（室外）
      {
        mode: 1,
        verts: quad(
          [cx - roomWidth / 2, 0, floorZ],
          [cx + roomWidth / 2, 0, floorZ],
          [cx + roomWidth / 2, winTop * 1.4, floorZ],
          [cx - roomWidth / 2, winTop * 1.4, floorZ],
        ),
      },
      // 窗玻璃（z=0 平面）
      {
        mode: 2,
        verts: quad(
          [params.winOrigin.x, windowBottom, 0],
          [params.winOrigin.x + params.winSize.x, windowBottom, 0],
          [params.winOrigin.x + params.winSize.x, windowBottom + params.winSize.y, 0],
          [params.winOrigin.x, windowBottom + params.winSize.y, 0],
        ),
      },
    ];
    gl.bindVertexArray(this.vao);
    for (const m of meshes) {
      gl.uniform1i(this.uni.uMode, m.mode);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(m.verts), gl.STATIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, m.verts.length / 5);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.prog);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.glassTex);
    gl.deleteTexture(this.panelTex);
  }
}

function quad(a: number[], b: number[], c: number[], d: number[]): number[] {
  const v = (p: number[], u: number, w: number) => [...p, u, w];
  // 两个三角形，position(3) + uv(2)
  return [
    ...v(a, 0, 0), ...v(b, 1, 0), ...v(c, 1, 1),
    ...v(a, 0, 0), ...v(c, 1, 1), ...v(d, 0, 1),
  ];
}
