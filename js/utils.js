import * as THREE from 'three';

/** 可复现的伪随机数（固定种子 → 每次刷新树形一致） */
export function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
};
/** 帧率无关的指数阻尼 */
export const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

export function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
}

function canvasTexture(canvas) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

/** 逐像素生成纹理：fn(x, y, r, dx, dy) → [r, g, b, a]（0..1） */
function pixelTexture(w, h, fn) {
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const d = img.data;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const dx = (x + 0.5) / w * 2 - 1;
            const dy = (y + 0.5) / h * 2 - 1;
            const r = Math.min(1, Math.hypot(dx, dy));
            const [cr, cg, cb, ca] = fn(x, y, r, dx, dy);
            const i = (y * w + x) * 4;
            d[i] = clamp(cr, 0, 1) * 255;
            d[i + 1] = clamp(cg, 0, 1) * 255;
            d[i + 2] = clamp(cb, 0, 1) * 255;
            d[i + 3] = clamp(ca, 0, 1) * 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    return canvasTexture(c);
}

/** 柔和圆点：针叶 / 雪 / 浮尘 */
export function makeDotTexture() {
    return pixelTexture(64, 64, (x, y, r) => {
        const a = Math.pow(Math.max(0, 1 - r), 2.1);
        return [1, 1, 1, a];
    });
}

/** 光晕：灯串 / 金尘 / 星星光晕，亮核 + 大范围柔光 */
export function makeGlowTexture() {
    return pixelTexture(128, 128, (x, y, r) => {
        const core = Math.exp(-r * r * 42) * 0.95;
        const halo = Math.pow(Math.max(0, 1 - r), 2.6) * 0.55;
        return [1, 1, 1, clamp(core + halo, 0, 1)];
    });
}

/** 星芒：霜花 / 闪粉，中心亮核 + 四向细芒 */
export function makeSparkTexture() {
    return pixelTexture(64, 64, (x, y, r, dx, dy) => {
        const core = Math.exp(-r * r * 70) * 1.15;
        const ax = Math.abs(dx), ay = Math.abs(dy);
        const rayH = Math.exp(-ay * 26) * Math.exp(-ax * 3.2) * 0.55;
        const rayV = Math.exp(-ax * 26) * Math.exp(-ay * 3.2) * 0.55;
        return [1, 1, 1, clamp(core + rayH + rayV, 0, 1)];
    });
}

/** 四向细芒：枝上的星芒灯（r4 sparks 的 motif 1：细十字 + 亮核） */
export function makeCrossTexture() {
    return pixelTexture(128, 128, (x, y, r, dx, dy) => {
        const px = Math.abs(dx), py = Math.abs(dy);
        const a = (Math.exp(-Math.min(px, py) * 77) * 0.62 + Math.exp(-r * 9) * 2.2)
            * Math.pow(Math.max(0, 1 - r), 2);
        return [1, 1, 1, clamp(a, 0, 1)];
    });
}

/** 五角星：挂在树上的星星挂饰（r4 的 jewelry 星形挂件） */
export function makeStarTexture() {
    return pixelTexture(128, 128, (x, y, r, dx, dy) => {
        const ang = Math.atan2(dx, -dy) + Math.PI * 2;
        const seg = (ang % (Math.PI * 2 / 5)) - Math.PI / 5;
        // r4 的星形边界：len = 0.38197 / (cos(seg) - 0.72654|sin(seg)|)
        // seg=±36° 方向是星尖（半径 1），seg=0 方向是内凹顶点（半径 0.382）
        const denom = Math.max(0.001, Math.cos(seg) - 0.72654 * Math.abs(Math.sin(seg)));
        const len = 0.95 * 0.38197 / denom;
        const edge = r / len;
        const e = Math.min(1, edge);
        // 中心亮、尖角略暗，边缘留一点柔化
        const a = (1 - smoothstep(0.86, 1.0, edge)) * (0.38 + 0.62 * Math.pow(1 - e, 1.3));
        return [1, 1, 1, clamp(a, 0, 1)];
    });
}

/**
 * 挂球：玻璃球明暗（灰度，由粒子颜色着色）。
 * 明暗结构移植自 r4 jewelry 的球体着色：暗色球身 + 横向条纹 + 金色轮廓反光 + 两处镜面高光。
 */
export function makeBallTexture() {
    return pixelTexture(128, 128, (x, y, r, dx, dy) => {
        const mask = 1 - smoothstep(0.9, 0.99, r);
        const d = Math.min(1, r);
        const z = Math.sqrt(Math.max(0, 1 - d * d));
        const rim = Math.pow(1 - z, 2);
        const h = -dy * z * 2;
        const phi = Math.atan2(z * dx * 2, z * z * 2 - 1);
        const bands = 0.8 * Math.exp(-Math.pow(h * 6 - 3, 2))
            + 0.6 * Math.exp(-Math.pow(h * 13 + 6, 2))
            + 0.5 * Math.max(0, Math.cos(phi * 3 - 4));
        const hl = (px, py, power) => Math.exp(-((dx - px) ** 2 + (dy - py) ** 2) * power);
        let v = 0.06 + 0.2 * Math.max(0, -dy) + 0.09 * rim + 0.3 * bands + 0.55 * Math.pow(Math.max(0, dy), 3);
        // 金色轮廓反光 + 镜面高光（乘上粒子底色后自然带出各自的金/红/冰蓝）
        v += (0.6 + rim) * (0.44 * hl(0.51, -0.21, 10) + rim * 0.62);
        v += 3.0 * hl(-0.36, -0.49, 52) + 2.2 * hl(0.34, -0.61, 109) + 0.8 * hl(-0.44, 0.68, 56);
        v = clamp(v, 0, 2.2);
        return [v, v, v, mask];
    });
}

/** 横向拉长的星芒耀斑（树顶星的水平镜头光） */
export function makeFlareTexture() {
    return pixelTexture(512, 64, (x, y, r, dx, dy) => {
        const a = Math.exp(-dy * dy * 7.5) * Math.exp(-dx * dx * 4.2) * 0.9
            + Math.exp(-dy * dy * 46) * Math.exp(-dx * dx * 1.3) * 0.32;
        return [1, 1, 1, clamp(a, 0, 1)];
    });
}

/** 竖向光柱：星星在水面的倒影光带 */
export function makeStreakTexture() {
    return pixelTexture(96, 256, (x, y, r, dx, dy) => {
        const a = Math.exp(-dx * dx * 16) * Math.exp(-dy * dy * 2.4) * 0.85;
        return [1, 1, 1, clamp(a, 0, 1)];
    });
}

/** 大范围椭圆柔光：树底雪地反光 */
export function makeHaloTexture() {
    return pixelTexture(256, 256, (x, y, r, dx, dy) => {
        const a = Math.exp(-(dx * dx * 4.2 + dy * dy * 13.0)) * 0.95;
        return [1, 1, 1, clamp(a, 0, 1)];
    });
}
