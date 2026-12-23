import * as THREE from 'three';
import { CONFIG } from './config.js';
import {
    mulberry32, makeDotTexture, makeGlowTexture, makeCrossTexture, makeBallTexture, makeStarTexture,
    makeFlareTexture, makeHaloTexture, smoothstep, clamp,
} from './utils.js';
import { createMorphMaterial, PointBuilder } from './particles.js';

/**
 * 极光粒子圣诞树 —— 生成算法移植自 r4（Star-coder-77/Christmas-Tree）：
 *  - 树干芯针 + 13 层轮生枝，每条枝再细分出小枝与针叶，针叶沿枝梢逐级变亮
 *  - 枝端积霜（rime）：沿枝梢分叉的冰蓝霜花，负责树外缘那圈毛茸茸的冷光
 *  - 灯芯与星芒（sparks）：枝上随机分布的暖金 / 冰蓝光点，大的带四向星芒
 *  - 挂饰（jewelry）：细金吊线 + 顶帽 + 红 / 琥珀 / 冰蓝玻璃球，约四分之一是五角星
 *  - 金线（ribbon）：4 股细金丝 + 亮珠 + 金粉沿 4.77 圈螺旋从树底绕到树顶
 *  - 树底金粉环、树顶星与耀斑、水面倒影
 * 所有粒子层都能在「树」与「星系」两种形态间连续变形（见 particles.js）。
 */

const TAU = Math.PI * 2;
const H = CONFIG.tree.height;          // 12 个世界单位
const R = CONFIG.tree.radius;
const U = H / 674;                     // r4 坐标 → 世界坐标（r4 的树高 674，树底 y=41）
const SZ = 0.072;                      // r4 屏幕直径 → 本项目 aSize（aSize×10.9px ≈ r4 单位×0.78px）
const TURNS = 4.77;                    // 金线从树底到树顶的圈数（r4 SETTINGS.turns）

// 各图层整体亮度微调（1 = r4 原值；r4 的成片在 T≈17s 的「鎏金」状态，这里按同一状态定标）
const NEEDLE_K = 2.8;
const LACE_K = 2.3;
const SPARK_K = 1.8;
const RIBBON_K = 2.1;
const STARORN_K = 1.35;

const s = smoothstep;
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

// ---- 星系形态的调色板（线性空间，可超过 1 作 HDR 高光）----
const lin = (hex, k = 1) => {
    const c = new THREE.Color(hex);
    return [c.r * k, c.g * k, c.b * k];
};
const S_ICE = lin('#a8d4ff', 1.18);
const S_WHITE = lin('#eef6ff', 1.12);
const S_GOLD = lin('#ffcf7a', 1.18);
const S_AMBER = lin('#ff9a45', 1.1);

const GOLD = lin('#ffc45c');
const GOLD_HOT = lin('#ffe2a0');
const AMBER = lin('#ff9d3f');

/** 星系里的落点：三条旋臂 + 轻微倾斜的盘面，中心在树腰高度 */
function galaxyPoint(rng) {
    const r = 2.6 + Math.pow(rng(), 0.62) * 14.8;
    const arm = Math.floor(rng() * 3);
    const ang = arm * (TAU / 3) + r * 0.44 + (rng() - 0.5) * (0.55 + r * 0.1);
    const y0 = (rng() - 0.5) * (0.85 + r * 0.2);
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;
    const tilt = -0.15;
    const y = y0 * Math.cos(tilt) - z * Math.sin(tilt) + 6.0;
    const zz = y0 * Math.sin(tilt) + z * Math.cos(tilt);
    return [x, y, zz];
}

// ============ 树体（移植 r4 makeTree）============

function generateTree(q, rng) {
    const needles = new PointBuilder();
    const lace = new PointBuilder();
    const lights = new PointBuilder();
    const sparkles = new PointBuilder();
    const ornaments = new PointBuilder();
    const ornStars = new PointBuilder();

    const r = rng;
    const range = (a, b) => a + (b - a) * r();
    const normal = () => r() + r() + r() - 1.5;
    const keep = q.keep, lkeep = q.laceKeep, fkeep = q.fireKeep;

    const scat = () => galaxyPoint(r);
    const scatIce = () => mix3(S_ICE, S_WHITE, r());
    const scatWarm = () => (r() < 0.24 ? mix3(S_GOLD, S_AMBER, r() * 0.5) : scatIce());
    const opts = (size, extra) => ({
        size, delay: r(), burst: 1.2 + r() * 3.2, twinkle: r(), spin: 0.65 + r() * 0.7, ...extra,
    });

    // ---- 针叶：冰蓝到冷白，枝梢与外缘更亮（r4 frost 着色器的静态部分）----
    function addNeedle(px, py, pz, lum, size, rand, green) {
        const rr = Math.hypot(px, pz);
        const outer = rr / (242 * clamp((716 - py) / 658, 0, 1) + 8);
        const lit = lum * (0.23 + 0.77 * s(0.62, 1.04, outer));
        const dark = mix3([0.003, 0.011, 0.046], [0.001, 0.060, 0.073], green);
        // r4 原式 lit*1.4 + green*.18 偏蓝；这里让高光更早过渡到冷白，贴近成片里冰蓝发白的针叶
        const cold = mix3([0.098, 0.41, 1.0], [0.78, 1.0, 1.4], clamp(lit * 1.75 + green * 0.24, 0, 1));
        let glow = mix3(dark, cold, lit);
        const wk = 0.1 + 0.9 * lit;
        glow = mix3(glow, [1.5 * wk, 1.24 * wk, 0.85 * wk], 0.15 * s(0.62, 1.0, rand));
        const glare = 0.72 + 0.34 * rand + (rand > 0.88 ? 0.45 : 0);
        const outerMul = 0.23 + 0.77 * s(0.6, 1.0, outer);
        const alpha = 0.55 + 0.42 * rand;
        needles.add(
            [px * U, (py - 41) * U, pz * U], scat(), scale3(glow, glare * outerMul * alpha * NEEDLE_K), scatIce(),
            opts(size * SZ * 1.2, { occl: alpha, twinkle: r() * 0.3, burst: 1.0 + r() * 2.6 })
        );
    }

    // ---- 枝端积霜（r4 rime）：冰蓝到冷白，少量染上暖金 ----
    function addLace(px, py, pz, br, size, rand) {
        let tint = mix3([0.076, 0.43, 0.92], [0.82, 0.98, 1.5], rand);
        tint = mix3(tint, [1.45, 0.79, 0.34], 0.41 * rand * rand);
        lace.add(
            [px * U, (py - 41) * U, pz * U], scat(), scale3(tint, br * 1.07 * LACE_K), scatIce(),
            opts(size * SZ * 1.36, { burst: 1.3 + r() * 3.0 })
        );
    }

    // ---- 灯芯与星芒（r4 sparks）----
    function flare(x, y, z, d, w, kind = 0) {
        const rnd = r();
        const on = r() < fkeep;
        const warm = Math.min(1, w);
        const c = mix3(
            mix3([0.22, 0.72, 1.65], [0.91, 1.26, 1.6], rnd),
            mix3([1.3, 0.41, 0.087], [1.55, 1.02, 0.39], rnd),
            warm
        );
        const outer = Math.hypot(x, z) / (238 * clamp((718 - y) / 654, 0, 1) + 11);
        const base = (0.40 + rnd * 0.61)
            * (0.12 + 0.88 * s(0.56, 1.03, outer))
            * (w < 1.01 ? 0.83 : 0.92)
            * (rnd < 0.47 ? 0.21 : 1);
        const wp = [x * U, (y - 41) * U, z * U];
        const emit = (motif, diam, motifK) => {
            if (!on) return;
            const col = scale3(c, base * motifK * SPARK_K);
            if (motif === 1) {
                sparkles.add(wp, scat(), col, r() < 0.7 ? S_GOLD : S_WHITE, opts(diam * SZ * 1.1, { burst: 1.4 + r() * 3.0 }));
            } else {
                lights.add(wp, scat(), col, r() < 0.5 ? S_GOLD : S_WHITE, opts(diam * SZ * 1.18, { burst: 1.4 + r() * 3.0 }));
            }
        };
        emit(0, d, 1.22);                    // 普通灯芯
        if (d > 4.2) emit(2, d * 5.4, 0.009); // 大光晕
        if (kind) emit(1, d * 5.8, 0.86);     // 四向星芒
    }

    // ---- 挂饰：细金吊线 + 顶帽 + 玻璃球 / 五角星 ----
    function hang(x, y, z, scale) {
        const star = r() < 0.235;
        const d = range(9, 20) * scale * (star ? 1.32 : 1);
        const len = range(6, 23) * scale;
        const shade = r();
        r(); // id：r4 里给每颗挂饰一个独立随机相位，这里保持序列一致
        const tx = x * U, tz = z * U;
        for (let l = 0.4; l < len; l += 0.95) {
            ornaments.add([tx, (y - l - 41) * U, tz], scat(), [0.73 * 0.68, 0.39 * 0.68, 0.13 * 0.68], S_GOLD, opts(0.98 * SZ * 1.3, {
                occl: 0.68, twinkle: r() * 0.3, burst: 1.0 + r() * 2.0,
            }));
        }
        const cy = y - len, by = y - len - d * 0.48;
        ornaments.add([tx, (cy - 41) * U, tz], scat(), [1.5 * 0.9, 0.7 * 0.9, 0.14 * 0.9], S_GOLD, opts(Math.max(1.0, d * 0.21) * SZ * 1.7, {
            occl: 0.95, twinkle: r() * 0.2, burst: 1.2 + r() * 2.0,
        }));
        if (star) {
            ornStars.add([tx, (by - 41) * U, tz], scat(), scale3([1.5, 0.78, 0.2], 0.86 * STARORN_K), S_GOLD, opts(d * SZ * 0.98, {
                twinkle: 0.3 + r() * 0.4, burst: 1.4 + r() * 2.6,
            }));
            flare(x, by, z, 5, 1.06, 1);
        } else {
            // 配色比例沿用 r4：红 / 琥珀金 / 冰蓝，玻璃球的明暗由 makeBallTexture 提供
            const b = shade < 0.34 ? [0.88, 0.045, 0.04] : shade < 0.84 ? [1.08, 0.5, 0.12] : [0.52, 0.7, 0.95];
            ornaments.add([tx, (by - 41) * U, tz], scat(), scale3(b, 1.45), r() < 0.6 ? S_GOLD : S_ICE, opts(d * SZ * 1.28, {
                occl: 1.0, twinkle: 0.1 + r() * 0.3, burst: 1.4 + r() * 2.6,
            }));
        }
    }

    // ---- 树干芯针 ----
    for (let i = 0; i < 5500; i++) {
        const y = 40 + r() * 655;
        const rr = range(1, 10) * clamp((708 - y) * 0.056, 0, 1);
        const a = r() * TAU;
        const lum = r() * 0.16, size = range(1, 3.1), rand = r();
        addNeedle(rr * Math.cos(a), y, rr * Math.sin(a), lum, size, rand, 0.54);
        if (r() < 0.072) flare(rr * Math.cos(a), y, rr * Math.sin(a), range(1, 3.7), 0.95);
    }

    // ---- 13 层轮生枝 ----
    for (let l = 0; l < 13; l++) {
        const base = 79 + l * 50.3;
        const mass = 1 - l / 13;
        const radius = 240 * Math.pow(mass, 1.105) + 4;
        const n = Math.round(5 + mass * 12);
        const offset = l * 2.4 + 0.35;
        for (let j = 0; j < n; j++) {
            const a = offset + (j + range(-0.25, 0.25)) * TAU / n;
            const c = Math.cos(a), b = Math.sin(a);
            const y0 = base + range(-6, 6);
            const len = radius * range(0.94, 1.063);
            const spread = range(0.63, 1.05);
            const thick = Math.pow(mass, 0.51) * 0.68 + 0.32;
            const slope = range(92, 131) * thick;
            const twist = normal() * 22 * thick;
            const section = r();
            const count = Math.floor(14 + mass * 26);

            for (let k = 0; k < count; k++) {
                const t = 0.18 + 0.82 * k / count;
                const D = len * t;
                const Hh = slope * (1 - t) * (1.14 - t * 0.21) + 12 * Math.pow(t, 7) * thick;
                const side = k % 2 ? 1 : -1;
                const wid = thick * (8 + 65 * Math.pow(1 - t, 0.73)) * spread;
                const L = wid * range(0.77, 1.5), angle = range(0.67, 1.52);
                const dx = L * Math.cos(angle), dz = L * Math.sin(angle) * side;
                const up = thick * range(-8, 14) + t * 6, roll = range(-12, 3) * thick;
                const start = twist * Math.sin(t * Math.PI);
                const ct = 6 + Math.floor(L * 0.22);
                const value = range(0.53, 1.24);

                for (let m = 0; m < ct; m++) {
                    const u = m / ct;
                    const shoot = range(6, 21) * thick * (1.13 - 0.45 * u);
                    const turn = angle * side + range(-1.04, 1.04);
                    const end = range(-10, 14) * thick;
                    const h = Hh + up * u + Math.sin(u * Math.PI) * roll;
                    const rad = D + dx * u;
                    const sideShift = start + dz * u;
                    const tip = clamp(0.29 * t + 0.53 * u + 0.23 * end / 14, 0, 1);
                    const branches = 6 + Math.floor(shoot * 0.41);
                    const bk = Math.max(3, Math.round(branches * keep));
                    for (let i = 0; i < bk; i++) {
                        const v = i / bk;
                        const ad = shoot * v;
                        const px = rad + ad * Math.cos(turn) + normal() * 3.5;
                        const py = h + v * end + normal() * 5;
                        const pz = sideShift + ad * Math.sin(turn) + normal() * 4;
                        const lum = Math.pow(clamp(0.07 + tip * 0.42 + 0.32 * v + 0.26 * r(), 0, 1), 3) * value;
                        const wx = px * c - b * pz, wz = px * b + c * pz;
                        const size = range(1.15, 3.0) * (0.92 + v * 0.11);
                        addNeedle(wx, y0 + py, wz, lum, size, r(), section);
                        if (i === bk - 1 && r() < 0.31) flare(wx, y0 + py, wz, range(1.2, 4.2), r() < 0.56 ? 0.09 : 1.0, r() < 0.025);
                    }
                }
                const ptx = (D + dx) * c - b * (start + dz), ptz = (D + dx) * b + c * (start + dz);
                const pty = y0 + Hh + up;
                if (t > 0.67 && r() < 0.25) flare(ptx, pty, ptz, range(3.7, 8.9), 1.12, r() < 0.18);
                if (t > 0.62 && r() < 0.019) hang(ptx, pty, ptz, 0.66 * thick + 0.18);
            }

            const tipx = len * c, tipz = len * b, tipy = y0 + 12 * thick;
            flare(tipx, tipy, tipz, range(4.5, 9), 1.04, r() < 0.31);
            if ((l < 11 && r() < 0.82) || (l >= 11 && j % 2 === 1)) hang(tipx, tipy, tipz, thick);

            // ---- 枝端积霜：每根枝梢 17 束扇形霜花 ----
            const lv = range(0.57, 1.33);
            const lc = Math.max(7, Math.round(21 * lkeep));
            for (let u = 0; u < 17; u++) {
                const m = 0.61 + u * 0.022;
                const spread2 = (1.15 - m) * range(34, 70) * thick;
                const side = u % 2 ? -1 : 1;
                const h0 = slope * (1 - m) * (1.22 - 0.18 * m) + 10 * Math.pow(m, 7) * thick;
                const turn = range(0.19, 1.41) * side;
                const incline = range(-0.25, 0.6);
                const phase = r() * 6.28;
                const cx = twist * Math.sin(m * Math.PI);
                for (let i = 0; i < lc; i++) {
                    const f = i / lc;
                    const ad = f * spread2;
                    const rd = ad * Math.cos(turn) + len * m + normal() * 1.9;
                    const dzz = ad * Math.sin(turn) + cx + normal() * 1.6;
                    const yy = h0 + ad * incline + 5 * f * f + normal() * 2.4;
                    const br = lv * (0.11 + 1.27 * f * f) * Math.pow(m, 2.7);
                    addLace(rd * c - b * dzz, y0 + yy, rd * b + c * dzz, br, range(0.9, 2.45), r());
                    if (i % 3 === 2 && f < 0.86 && lkeep > 0.3) {
                        const dx2 = turn + (i % 2 ? 1 : -1) * 0.76;
                        for (let k = 0; k < 5; k++) {
                            const l2 = k * 1.57 * thick;
                            const rx = rd + l2 * Math.cos(dx2), rz = dzz + l2 * Math.sin(dx2), ry = yy + l2 * 0.45;
                            addLace(rx * c - b * rz, y0 + ry, rx * b + c * rz, br * 0.71, range(0.81, 2.0), r());
                        }
                    }
                }
            }
        }
    }

    return { needles, lace, lights, sparkles, ornaments, ornStars };
}

// ============ 金线（移植 r4 ribbon：细金丝 + 亮珠 + 金粉）============

function spiralPoint(h, lane, out) {
    const a = (h * TURNS - 0.12) * TAU;
    const k = Math.max(0, 1 - h);
    let radius = Math.pow(k, 1.072) * 281 + 7 * s(1, 0.88, h);
    radius += (lane * 5.5 + 5 * Math.sin(a * 2 + 0.3)) * s(1, 0.8, h);
    const dy = (Math.sin(a * 1.78 + 1.3) * 9 + 11 * Math.sin(a * 0.64) + lane * (3 + 4 * Math.sin(a * 1.3)))
        * s(0, 0.13, h) * s(1, 0.66, h);
    return out.set(radius * Math.cos(a), 41 + h * 674 + dy, radius * Math.sin(a));
}

function buildRibbon(q, rng) {
    const b = new PointBuilder();
    const r = rng;
    const range = (a, c) => a + (c - a) * r();
    const normal = () => r() + r() + r() - 1.5;
    const v = new THREE.Vector3();
    const goldDust = [1.48, 0.48, 0.048];
    const goldLight = [1.22, 1.13, 0.84];

    const push = (h, lane, dx, dy, dz, size, mode, rand) => {
        spiralPoint(h, lane, v);
        const b01 = 0.5 + 0.5 * Math.cos(h * 71 + lane * 3);
        const fr = ((h * 3 + 0.13) % 1 + 1) % 1;
        const chase = Math.exp(-Math.pow((fr - 0.5) * 9, 2));
        let col = mix3(goldDust, goldLight, rand * 0.72);
        let k = 0.34 + 0.59 * b01 * b01 + 0.51 + 0.51 * chase;
        if (mode === 0) k *= 0.86;
        k *= s(1, 0.87, h) * 0.83;
        if (mode === 1) k *= 3.6;
        if (mode === 2) {
            k *= 0.78;
            if (rand > 0.9) col = [col[2] * 0.7, col[1] * 0.7, col[0] * 0.7];
        }
        b.add(
            [(v.x + dx) * U, (v.y + dy - 41) * U, (v.z + dz) * U], galaxyPoint(r),
            scale3(col, k * RIBBON_K), r() < 0.6 ? S_GOLD : S_WHITE, {
                size: size * SZ, delay: r(), burst: 1.2 + r() * 2.8, twinkle: r(), spin: 0.7 + r() * 0.6,
            }
        );
    };

    // 4 股细金丝（r4 为每股 2790 颗，按画质档位抽样）
    const nStrand = Math.round(2400 * q.ribbon);
    for (const lane of [-1.1, -0.65, 0.54, 1.06]) {
        for (let i = 0; i < nStrand; i++) {
            const h = i / nStrand;
            push(h, lane, 0, 0, 0, lane === 0.54 ? 2.4 : 1.45, 0, r());
        }
    }
    // 亮珠：沿金线流动的高光点
    const nBead = Math.round(340 * q.ribbon);
    for (let i = 0; i < nBead; i++) {
        const h = i / nBead;
        push(h, 0, 0, 0, 0, range(3.1, 6.2) * (1 - 0.42 * h), 1, r());
    }
    // 金粉：金线周围散开的细尘
    const nDust = Math.round(4200 * q.ribbon);
    for (let i = 0; i < nDust; i++) {
        const h = r(), w = (1 - 0.51 * h) * (r() < 0.22 ? 31 : 9);
        push(h, range(-1, 1), normal() * w, normal() * w, normal() * w, 1.05 + Math.pow(r(), 3) * 4.2, 2, r());
    }
    return b;
}

// ============ 树底金粉环 ============

function buildBaseDust(q, rng) {
    const b = new PointBuilder();
    const scat = () => galaxyPoint(rng);
    for (let i = 0; i < q.dust; i++) {
        const r = 0.8 + Math.pow(rng(), 0.8) * 4.3;
        const ang = rng() * TAU;
        const y = 0.03 + Math.pow(rng(), 2.2) * (r < 2.0 ? 1.05 : 0.4);
        const col = rng() < 0.5 ? mix3(GOLD, GOLD_HOT, rng()) : mix3(AMBER, GOLD, rng());
        const bright = 0.95 + rng() * 0.6;
        b.add([Math.cos(ang) * r, y, Math.sin(ang) * r], scat(), scale3(col, bright), mix3(S_GOLD, S_AMBER, rng() * 0.6), {
            size: 0.11 + rng() * 0.26, delay: rng(), burst: 1.2 + rng() * 3.0, twinkle: rng(),
            orbit: (rng() < 0.5 ? 1 : -1) * (0.16 + rng() * 0.34), spin: 0.8 + rng() * 0.5,
        });
    }
    return b;
}

// ============ 树顶星 ============

function starShape() {
    const shape = new THREE.Shape();
    const outer = 0.78, inner = 0.33;
    for (let i = 0; i < 10; i++) {
        const ang = (i / 10) * TAU + Math.PI / 2;
        const r = i % 2 === 0 ? outer : inner;
        const x = Math.cos(ang) * r, y = Math.sin(ang) * r;
        if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    return shape;
}

// ============ 组装 ============

export function createTree(scene, quality) {
    const rng = mulberry32(372324);
    const world = new THREE.Group();
    scene.add(world);

    const texDot = makeDotTexture();
    const texGlow = makeGlowTexture();
    const texCross = makeCrossTexture();
    const texBall = makeBallTexture();
    const texStar = makeStarTexture();
    const texFlare = makeFlareTexture();
    const texHalo = makeHaloTexture();

    const gen = generateTree(quality, rng);
    const ribbon = buildRibbon(quality, rng);
    const dust = buildBaseDust(quality, rng);

    /**
     * 图层表：
     *  premult=true 的层（针叶、挂饰）会生成「树 over / 星云 add」两份材质；
     *  其余为加法层（树 + 星云共用一份）。
     *  theme 标记该层跟随哪一组配色：'body' 树体主色，'light' 灯串 / 金线 / 挂饰（保持暖金）。
     */
    const layerDefs = [
        { name: 'needles', b: gen.needles, map: texDot, premult: true, face: [-1.1, -0.22], depthMul: true, order: 2, opacity: 1.0, twAmp: 0.08, nebula: 0.28, theme: 'body' },
        { name: 'lace', b: gen.lace, map: texDot, face: [-0.75, 0.5], faceMin: 0.19, order: 4, opacity: 1.0, twAmp: 0.22, nebula: 0.22, theme: 'body' },
        { name: 'lights', b: gen.lights, map: texGlow, order: 4, opacity: 1.0, twAmp: 0.34, nebula: 0.34, theme: 'light' },
        { name: 'sparkles', b: gen.sparkles, map: texCross, order: 4, opacity: 1.0, twAmp: 0.34, nebula: 0.36, theme: 'light' },
        { name: 'ornaments', b: gen.ornaments, map: texBall, premult: true, face: [-0.14, 0.22], order: 5, opacity: 1.0, twAmp: 0.08, nebula: 0.3, theme: 'light' },
        { name: 'ornStars', b: gen.ornStars, map: texStar, face: [-0.14, 0.22], order: 6, opacity: 1.0, twAmp: 0.3, nebula: 0.45, theme: 'light' },
        { name: 'ribbon', b: ribbon, map: texDot, face: [-0.53, 0.16], faceMin: 0.09, order: 7, opacity: 1.0, twAmp: 0.26, nebula: 0.22, theme: 'light' },
        { name: 'dust', b: dust, map: texGlow, order: 6, opacity: 1.15, twAmp: 0.3, nebula: 0.55, theme: 'light' },
    ];

    const materials = [];
    const stats = {};
    for (const def of layerDefs) {
        const geometry = def.b.toGeometry();
        stats[def.name] = def.b.count;
        const common = { face: def.face, faceMin: def.faceMin, depthMul: def.depthMul, twAmp: def.twAmp };
        const addPoints = (mat, order) => {
            const pts = new THREE.Points(geometry, mat);
            pts.frustumCulled = false;
            pts.renderOrder = order;
            world.add(pts);
            return pts;
        };

        if (def.premult) {
            const treeMat = createMorphMaterial(def.map, { ...common, premult: true, pass: 0 });
            const galMat = createMorphMaterial(def.map, { ...common, premult: true, pass: 1 });
            addPoints(treeMat, def.order);
            addPoints(galMat, def.order);
            for (const mat of [treeMat, galMat]) {
                materials.push({ mat, baseOpacity: def.opacity, nebula: def.nebula ?? 0.42, theme: def.theme });
            }
        } else {
            const mat = createMorphMaterial(def.map, common);
            addPoints(mat, def.order);
            materials.push({ mat, baseOpacity: def.opacity, nebula: def.nebula ?? 0.42, theme: def.theme });
        }
    }
    console.info('[aurora] 粒子统计', JSON.stringify(stats));

    // ---- 树底雪地暖光 ----
    const baseGlowMat = new THREE.SpriteMaterial({
        map: texHalo, color: new THREE.Color(1.0, 0.66, 0.3), transparent: true, opacity: 0.34,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    });
    const baseGlow = new THREE.Sprite(baseGlowMat);
    baseGlow.position.set(0, 0.08, 0);
    baseGlow.scale.set(7.4, 1.7, 1);
    baseGlow.renderOrder = 7;
    world.add(baseGlow);

    // ---- 树顶星（始终面向相机，单独放在场景里）----
    const starGroup = new THREE.Group();
    starGroup.position.set(0, H + 0.62, 0);
    scene.add(starGroup);

    const starMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.6, 1.12, 0.52), transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
    });
    const starMesh = new THREE.Mesh(new THREE.ShapeGeometry(starShape()), starMat);
    starMesh.renderOrder = 12;
    starGroup.add(starMesh);

    const glowMat = new THREE.SpriteMaterial({
        map: texGlow, color: new THREE.Color(1.35, 0.92, 0.44), transparent: true, opacity: 0.6,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    });
    const starGlow = new THREE.Sprite(glowMat);
    starGlow.scale.set(5.6, 5.6, 1);
    starGlow.renderOrder = 11;
    starGroup.add(starGlow);

    const flareHMat = new THREE.SpriteMaterial({
        map: texFlare, color: new THREE.Color(1.0, 0.68, 0.32), transparent: true, opacity: 0.32,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    });
    const flareH = new THREE.Sprite(flareHMat);
    flareH.scale.set(8.5, 0.52, 1);
    flareH.renderOrder = 11;
    starGroup.add(flareH);

    const flareVMat = new THREE.SpriteMaterial({
        map: texFlare, color: new THREE.Color(0.98, 0.72, 0.38), transparent: true, opacity: 0.24,
        blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, rotation: Math.PI / 2,
    });
    const flareV = new THREE.Sprite(flareVMat);
    flareV.scale.set(4.4, 0.44, 1);
    flareV.renderOrder = 11;
    starGroup.add(flareV);

    // ---- 配色主题：绕灰轴 (1,1,1)/√3 的色相旋转矩阵（保亮度，线性可交换）----
    let curBodyHue = null, curLightHue = 0;
    const curBodyTint = new THREE.Vector3(1, 1, 1);
    const curLightTint = new THREE.Vector3(1, 1, 1);
    const bodyHueMat = new THREE.Matrix3();
    const lightHueMat = new THREE.Matrix3();
    const _tintTmp = new THREE.Vector3();

    function setHueMatrix(out, deg) {
        const a = (deg * Math.PI) / 180;
        const c = Math.cos(a), sn = Math.sin(a), t = 1 - c, k = 1 / Math.sqrt(3), kk = t * k * k, sk = sn * k;
        out.set(
            c + kk, kk - sk, kk + sk,
            kk + sk, c + kk, kk - sk,
            kk - sk, kk + sk, c + kk
        );
        return out;
    }

    function update({ time, scatter, dim, camera, pixelRatio, dt = 0.016, theme }) {
        // 主题切换：按 dt 平滑过渡色相与染色（首帧直接对齐目标，避免从默认色转过来）
        if (theme) {
            if (curBodyHue === null) {
                curBodyHue = theme.bodyHue;
                curLightHue = theme.lightHue;
                curBodyTint.fromArray(theme.bodyTint);
                curLightTint.fromArray(theme.lightTint);
            } else {
                const k = 1 - Math.exp(-4.2 * dt);
                curBodyHue += (theme.bodyHue - curBodyHue) * k;
                curLightHue += (theme.lightHue - curLightHue) * k;
                curBodyTint.lerp(_tintTmp.fromArray(theme.bodyTint), k);
                curLightTint.lerp(_tintTmp.fromArray(theme.lightTint), k);
            }
        }
        setHueMatrix(bodyHueMat, curBodyHue);
        setHueMatrix(lightHueMat, curLightHue);

        for (const m of materials) {
            const mat = m.mat;
            mat.uniforms.uTime.value = time;
            mat.uniforms.uScatter.value = scatter;
            mat.uniforms.uPixelRatio.value = pixelRatio;
            mat.uniforms.uOpacity.value = m.baseOpacity * dim;
            mat.uniforms.uNebula.value = m.nebula;
            const body = m.theme === 'body';
            mat.uniforms.uHueMat.value.copy(body ? bodyHueMat : lightHueMat);
            mat.uniforms.uTint.value.copy(body ? curBodyTint : curLightTint);
        }

        const treeFade = 1 - smoothstep(0.12, 0.5, scatter);
        baseGlowMat.opacity = 0.34 * treeFade * dim;

        // 树顶星：出现时「啵」地弹一下，然后缓慢呼吸；散开时缩小隐去
        const starFade = (1 - smoothstep(0.02, 0.36, scatter)) * dim;
        const pulse = 1 + 0.045 * Math.sin(time * 2.3);
        const pop = 1 + 0.12 * Math.sin(Math.min(1, starFade) * Math.PI);
        starGroup.quaternion.copy(camera.quaternion);
        starGroup.scale.setScalar(Math.max(0.001, starFade * pulse * pop));
        starMat.opacity = Math.min(1, starFade * 1.2);
        glowMat.opacity = 0.6 * starFade * (0.9 + 0.1 * Math.sin(time * 1.7));
        flareHMat.opacity = 0.32 * starFade * (0.85 + 0.15 * Math.sin(time * 2.9 + 1.0));
        flareVMat.opacity = 0.24 * starFade * (0.85 + 0.15 * Math.sin(time * 2.1 + 2.0));
        starGroup.visible = starFade > 0.01;
    }

    return { world, update, starGroup, ribbonCount: 4, stats };
}
