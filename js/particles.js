import * as THREE from 'three';

/**
 * 会「树 <-> 星云」变形的粒子层。
 *
 * 每个粒子同时拥有树上的位置和星云里的位置，过渡由 uniform uScatter 驱动，
 * 并按 aDelay 逐颗延迟出发，形成从树心向外扩散（或回收）的流动感。
 *
 * 两种混合模式（对应 r4 的两类图层）：
 *  - 预乘 over（uPremult=1，树体针叶 / 挂球）：树形态用「前亮后暗 + 背面剔除」的
 *    遮挡式混合（ONE, ONE_MINUS_SRC_ALPHA），粒子叠得越密越实；同一份几何体再用
 *    一份加法材质画星云形态（uPass=1），随 uScatter 交叉淡入淡出。
 *  - 加法（uPremult=0，霜花 / 灯串 / 金丝带 / 金尘）：树与星云共用一份材质，
 *    颜色按 e 混合；uFace/uFaceMin 让背向镜头的一侧变暗（r4 的 depth 项）。
 * 倒影复用同一份几何体，只是把 uMirror 置 1，在着色器里沿水面翻转。
 */

const VERT = /* glsl */ `
uniform float uTime;
uniform float uScatter;
uniform float uPixelRatio;
uniform float uSizeScale;
uniform float uOpacity;
uniform float uMirror;
uniform float uWaterY;
uniform float uPremult;
uniform float uPass;
uniform vec2 uFace;
uniform float uFaceMin;
uniform float uDepthMul;
uniform float uTwAmp;
uniform float uNebula;
uniform mat3 uHueMat;
uniform vec3 uTint;

attribute vec3 aScatter;
attribute vec3 aColor;
attribute vec3 aScatterColor;
attribute float aSize;
attribute float aDelay;
attribute float aBurst;
attribute float aTwinkle;
attribute float aOrbit;
attribute float aSpin;
attribute float aOccl;

varying vec3 vColor;
varying float vAlpha;
varying float vWorldY;

void main() {
  // ---- 1. 树上的位置（金粉绕树底缓慢公转 + 极轻微的呼吸摆动）----
  vec3 tp = position;
  if (aOrbit != 0.0) {
    float ang = uTime * aOrbit;
    float c = cos(ang), s = sin(ang);
    tp.xz = mat2(c, -s, s, c) * tp.xz;
    tp.y += sin(uTime * 1.6 + aDelay * 41.0) * 0.07;
  }
  float treeMix = 1.0 - clamp(uScatter * 1.6, 0.0, 1.0);
  tp.x += sin(uTime * 0.65 + tp.y * 0.42 + aDelay * 6.0) * 0.02 * treeMix;

  // ---- 2. 星云里的位置（星系较差自转：越靠外转得越慢）----
  vec3 sp = aScatter;
  float rad = length(sp.xz);
  float rot = uTime * (0.42 / (1.0 + rad * 0.16)) * aSpin;
  float cr = cos(rot), sr = sin(rot);
  sp.xz = mat2(cr, -sr, sr, cr) * sp.xz;

  // ---- 3. 逐颗延迟的过渡 + 向外抛出的弧线 ----
  float t = clamp((uScatter - aDelay * 0.42) / 0.58, 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);
  vec3 pos = mix(tp, sp, e);

  float arc = sin(3.14159265 * t);
  vec2 radial = normalize(tp.xz + vec2(1e-4, 1e-4));
  pos.xz += radial * arc * aBurst;
  pos.y += arc * (aBurst * 0.42 + 0.25) * (0.6 + 0.4 * sin(aDelay * 23.0));

  // ---- 4. 水面倒影：沿 y=uWaterY 翻转，越深越淡、越晃 ----
  float alphaM = 1.0;
  if (uMirror > 0.5) {
    float depth = max(0.0, pos.y);
    pos.y = 2.0 * uWaterY - pos.y;
    float w1 = sin(pos.y * 5.4 + uTime * 2.2 + pos.x * 0.55);
    float w2 = sin(pos.y * 2.4 - uTime * 1.5 + pos.z * 0.6);
    pos.x += (w1 * 0.10 + w2 * 0.085) * depth;
    pos.z += w2 * 0.06 * depth;
    alphaM = exp(-depth * 0.085) * 0.95;
  }

  // ---- 5. 朝向：树径向在视图空间的 z 分量（+1 正对镜头，-1 正背对）----
  vec4 radV = modelViewMatrix * vec4(tp.x, 0.0, tp.z, 0.0);
  float rl = length(radV.xyz);
  float facing = rl > 1e-4 ? radV.z / rl : 1.0;
  float faceCut = smoothstep(uFace.x, uFace.y, facing);
  float depthF = mix(0.06, 0.81, smoothstep(-0.44, 0.82, facing));
  float faceMul = mix(uFaceMin, 1.0, smoothstep(uFace.x, uFace.y, facing));

  vec4 mv = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;

  float tw = (1.0 - uTwAmp) + uTwAmp * sin(uTime * (1.1 + aTwinkle * 2.8) + aDelay * 47.0);
  float size = aSize * uSizeScale * (uMirror > 0.5 ? 1.25 : 1.0);
  gl_PointSize = size * uPixelRatio * (300.0 / max(1.0, -mv.z));

  if (uPremult > 0.5) {
    if (uPass < 0.5) {
      // 树形态：预乘颜色 + 遮挡 alpha
      float w = (1.0 - e) * faceCut * uOpacity * alphaM;
      vColor = aColor * tw * mix(1.0, depthF, uDepthMul) * w;
      vAlpha = aOccl * w;
    } else {
      // 星云形态：加法
      float w = e * uOpacity * alphaM;
      vColor = aScatterColor * tw * w * uNebula;
      vAlpha = 0.0;
    }
  } else {
    float w = uOpacity * alphaM * mix(1.0, faceMul, 1.0 - e);
    // 星云形态整体压暗一些：几十万颗加法叠加时中心很容易过曝
    vColor = mix(aColor, aScatterColor * uNebula, e) * tw * w;
    vAlpha = 0.0;
  }
  // 配色主题：绕灰轴旋转色相（保亮度）+ 整体染色，由 tree.js 按图层平滑过渡
  vColor = max(uHueMat * vColor, vec3(0.0)) * uTint;
  vWorldY = (modelMatrix * vec4(pos, 1.0)).y;
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uMirror;
uniform float uWaterY;
uniform float uPremult;
uniform float uPass;

varying vec3 vColor;
varying float vAlpha;
varying float vWorldY;

void main() {
  if (uMirror > 0.5 && vWorldY > uWaterY + 0.04) discard;
  vec4 tex = texture2D(uMap, gl_PointCoord);
  if (tex.a < 0.004) discard;
  if (uPremult > 0.5 && uPass < 0.5) {
    // 预乘 over：rgb 已含亮度，alpha 负责遮挡
    gl_FragColor = vec4(vColor * tex.rgb * tex.a, vAlpha * tex.a);
  } else {
    // 加法（ONE, ONE）：直接输出预乘颜色
    gl_FragColor = vec4(vColor * tex.rgb * tex.a, 0.0);
  }
}
`;

/**
 * @param {THREE.Texture} map
 * @param {object} opts
 *   premult  是否预乘 over 图层（树体）
 *   pass     0 = 树形态，1 = 星云形态（仅 premult 用）
 *   face     [lo, hi] 朝向剔除 / 背向压暗区间（facing 从 lo 到 hi 渐显）
 *   faceMin  背向时的最低亮度比例（加法图层）
 *   depthMul 树体是否乘「前亮后暗」
 *   twAmp    闪烁幅度
 */
export function createMorphMaterial(map, opts = {}) {
    const premult = !!opts.premult;
    const pass = opts.pass ?? 0;
    const face = opts.face || [-2, 2];
    const over = premult && pass === 0;
    const mat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uScatter: { value: 1 },
            uPixelRatio: { value: 1 },
            uSizeScale: { value: 1 },
            uOpacity: { value: 1 },
            uMirror: { value: 0 },
            uWaterY: { value: 0 },
            uPremult: { value: premult ? 1 : 0 },
            uPass: { value: pass },
            uFace: { value: new THREE.Vector2(face[0], face[1]) },
            uFaceMin: { value: opts.faceMin ?? 1 },
            uDepthMul: { value: opts.depthMul ? 1 : 0 },
            uTwAmp: { value: opts.twAmp ?? 0.25 },
            uNebula: { value: 1 },
            uHueMat: { value: new THREE.Matrix3() },
            uTint: { value: new THREE.Vector3(1, 1, 1) },
            uMap: { value: map },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: over ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: over ? THREE.OneMinusSrcAlphaFactor : THREE.OneFactor,
    });
    return mat;
}

/** 收集一组粒子，最后一次性生成 BufferGeometry */
export class PointBuilder {
    constructor() {
        this.pos = [];
        this.scatter = [];
        this.color = [];
        this.scatterColor = [];
        this.size = [];
        this.delay = [];
        this.burst = [];
        this.twinkle = [];
        this.orbit = [];
        this.spin = [];
        this.occl = [];
    }

    /**
     * @param {number[]} p      树上位置 [x,y,z]
     * @param {number[]} s      星云位置 [x,y,z]
     * @param {number[]} c      树上颜色（线性 RGB；premult 图层为「预乘颜色」）
     * @param {number[]} sc     星云颜色
     * @param {object} o        { size, delay, burst, twinkle, orbit, spin, occl }
     */
    add(p, s, c, sc, o) {
        this.pos.push(p[0], p[1], p[2]);
        this.scatter.push(s[0], s[1], s[2]);
        this.color.push(c[0], c[1], c[2]);
        this.scatterColor.push(sc[0], sc[1], sc[2]);
        this.size.push(o.size);
        this.delay.push(o.delay ?? Math.random());
        this.burst.push(o.burst ?? 1.5);
        this.twinkle.push(o.twinkle ?? Math.random());
        this.orbit.push(o.orbit ?? 0);
        this.spin.push(o.spin ?? 1);
        this.occl.push(o.occl ?? 0);
    }

    get count() { return this.size.length; }

    toGeometry() {
        const g = new THREE.BufferGeometry();
        const f = (arr, n) => new THREE.BufferAttribute(new Float32Array(arr), n);
        g.setAttribute('position', f(this.pos, 3));
        g.setAttribute('aScatter', f(this.scatter, 3));
        g.setAttribute('aColor', f(this.color, 3));
        g.setAttribute('aScatterColor', f(this.scatterColor, 3));
        g.setAttribute('aSize', f(this.size, 1));
        g.setAttribute('aDelay', f(this.delay, 1));
        g.setAttribute('aBurst', f(this.burst, 1));
        g.setAttribute('aTwinkle', f(this.twinkle, 1));
        g.setAttribute('aOrbit', f(this.orbit, 1));
        g.setAttribute('aSpin', f(this.spin, 1));
        g.setAttribute('aOccl', f(this.occl, 1));
        return g;
    }
}
