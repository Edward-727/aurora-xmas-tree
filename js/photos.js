import * as THREE from 'three';
import { CONFIG, STATE } from './config.js';
import { mulberry32, makeCanvas, damp, smoothstep } from './utils.js';

/**
 * 拍立得照片系统（来自 r2 的玩法）：
 *  - 照片沿树身螺旋悬浮，始终面向镜头
 *  - 张开手掌散开时，照片飞进星云里漂浮
 *  - 捏合（或点击照片）把某一张放大到眼前，其余变暗
 *  - 支持上传本地图片 / 整个文件夹替换默认插画
 * 没有上传照片时，用 Canvas 程序化画 8 张冬日插画当占位图。
 */

const TAU = Math.PI * 2;
const ART = 444;
const PW = 512, PH = 620;

// ---------- 程序化占位插画 ----------

function stars(ctx, rng, n, w, h, alpha = 0.9) {
    for (let i = 0; i < n; i++) {
        ctx.globalAlpha = alpha * (0.3 + rng() * 0.7);
        ctx.fillStyle = '#ffffff';
        const r = 0.6 + rng() * 1.6;
        ctx.beginPath();
        ctx.arc(rng() * w, rng() * h * 0.75, r, 0, TAU);
        ctx.fill();
    }
    ctx.globalAlpha = 1;
}

function artTree(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#0a1730'); g.addColorStop(1, '#17315c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    stars(ctx, mulberry32(11), 60, ART, ART);
    // 雪地
    ctx.fillStyle = '#d7e6f7';
    ctx.beginPath(); ctx.ellipse(ART / 2, ART + 10, ART * 0.62, 70, 0, 0, TAU); ctx.fill();
    // 树
    const cx = ART / 2;
    ctx.fillStyle = '#5a3a22'; ctx.fillRect(cx - 12, 340, 24, 46);
    const layers = [[250, 350, 128], [215, 300, 105], [185, 250, 80], [160, 205, 55]];
    layers.forEach(([top, base, half], i) => {
        ctx.fillStyle = ['#1e5c49', '#26705a', '#2f8469', '#3a9878'][i];
        ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx + half, base); ctx.lineTo(cx - half, base); ctx.closePath(); ctx.fill();
        // 雪顶
        ctx.fillStyle = 'rgba(235,246,255,0.85)';
        ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx + half * 0.34, top + (base - top) * 0.34); ctx.lineTo(cx, top + (base - top) * 0.24); ctx.lineTo(cx - half * 0.34, top + (base - top) * 0.34); ctx.closePath(); ctx.fill();
    });
    // 彩球
    const rng = mulberry32(5);
    for (let i = 0; i < 16; i++) {
        ctx.fillStyle = ['#ffc45c', '#ff6b5e', '#ffe9b8'][i % 3];
        ctx.beginPath(); ctx.arc(cx + (rng() - 0.5) * 200, 200 + rng() * 150, 5 + rng() * 4, 0, TAU); ctx.fill();
    }
    // 星
    ctx.fillStyle = '#ffe08a'; ctx.shadowColor = '#ffd166'; ctx.shadowBlur = 18;
    drawStar(ctx, cx, 150, 5, 24, 10); ctx.fill(); ctx.shadowBlur = 0;
}

function drawStar(ctx, cx, cy, spikes, outer, inner) {
    let rot = -Math.PI / 2;
    const step = Math.PI / spikes;
    ctx.beginPath(); ctx.moveTo(cx, cy - outer);
    for (let i = 0; i < spikes; i++) {
        ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer); rot += step;
        ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner); rot += step;
    }
    ctx.closePath();
}

function artGift(ctx) {
    const g = ctx.createLinearGradient(0, 0, ART, ART);
    g.addColorStop(0, '#fbe9d8'); g.addColorStop(1, '#f2c4b2');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    ctx.fillStyle = 'rgba(120,60,50,0.16)';
    ctx.beginPath(); ctx.ellipse(222, 372, 150, 26, 0, 0, TAU); ctx.fill();
    // 盒子
    ctx.fillStyle = '#c5322c'; ctx.fillRect(112, 190, 220, 176);
    ctx.fillStyle = '#a82622'; ctx.fillRect(112, 190, 220, 30);
    ctx.fillStyle = '#e04a3e'; ctx.fillRect(98, 160, 248, 40);
    // 丝带
    ctx.fillStyle = '#f3c15a'; ctx.fillRect(206, 160, 32, 206); ctx.fillRect(98, 174, 248, 14);
    // 蝴蝶结
    ctx.fillStyle = '#f7d27a';
    ctx.beginPath(); ctx.ellipse(190, 148, 34, 20, -0.5, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(254, 148, 34, 20, 0.5, 0, TAU); ctx.fill();
    ctx.fillStyle = '#e9b44c'; ctx.beginPath(); ctx.arc(222, 154, 14, 0, TAU); ctx.fill();
    // 雪点
    const rng = mulberry32(8);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 30; i++) { ctx.beginPath(); ctx.arc(rng() * ART, rng() * ART, 1.5 + rng() * 2.5, 0, TAU); ctx.fill(); }
}

function artSnowman(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#0c1b3c'); g.addColorStop(1, '#1f3a6c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    stars(ctx, mulberry32(21), 70, ART, ART);
    ctx.fillStyle = '#dce9f8';
    ctx.beginPath(); ctx.ellipse(ART / 2, ART + 16, ART * 0.7, 86, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#f4f9ff';
    ctx.beginPath(); ctx.arc(222, 330, 74, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(222, 232, 54, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(222, 158, 40, 0, TAU); ctx.fill();
    // 帽子
    ctx.fillStyle = '#1d2433'; ctx.fillRect(176, 104, 92, 12); ctx.fillRect(190, 52, 64, 54);
    // 围巾
    ctx.fillStyle = '#d83a3a'; ctx.fillRect(180, 190, 84, 16); ctx.fillRect(244, 200, 16, 46);
    // 五官
    ctx.fillStyle = '#1d2433';
    ctx.beginPath(); ctx.arc(208, 150, 4.5, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(236, 150, 4.5, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ff9b3d'; ctx.beginPath(); ctx.moveTo(222, 158); ctx.lineTo(262, 170); ctx.lineTo(222, 172); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1d2433';
    [[222, 212], [222, 238], [222, 264]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 5, 0, TAU); ctx.fill(); });
    // 手臂
    ctx.strokeStyle = '#7a4b2a'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(160, 240); ctx.lineTo(108, 210); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(284, 240); ctx.lineTo(336, 208); ctx.stroke();
}

function artAurora(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#05101f'); g.addColorStop(0.62, '#0d2740'); g.addColorStop(1, '#07182c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    stars(ctx, mulberry32(31), 80, ART, ART * 0.8);
    // 极光
    const bands = [
        { y: 110, amp: 34, col: ['rgba(90,255,170,0)', 'rgba(90,255,170,0.55)', 'rgba(120,220,255,0)'], w: 46, x0: 40, x1: 400 },
        { y: 150, amp: 26, col: ['rgba(80,255,190,0)', 'rgba(110,255,200,0.45)', 'rgba(90,180,255,0)'], w: 34, x0: 10, x1: 380 },
        { y: 90, amp: 22, col: ['rgba(140,120,255,0)', 'rgba(120,200,255,0.35)', 'rgba(120,120,255,0)'], w: 26, x0: 180, x1: 440 },
    ];
    for (const b of bands) {
        for (let x = b.x0; x < b.x1; x += 6) {
            const t = (x - b.x0) / (b.x1 - b.x0);
            const cy = b.y + Math.sin(t * 7 + b.y) * b.amp + Math.sin(t * 17) * 8;
            const grd = ctx.createLinearGradient(0, cy - b.w, 0, cy + b.w);
            grd.addColorStop(0, b.col[0]); grd.addColorStop(0.5, b.col[1]); grd.addColorStop(1, b.col[2]);
            ctx.fillStyle = grd;
            ctx.fillRect(x, cy - b.w, 7, b.w * 2);
        }
    }
    // 雪山
    ctx.fillStyle = '#0a1b30';
    ctx.beginPath(); ctx.moveTo(0, 310); ctx.lineTo(90, 250); ctx.lineTo(170, 300); ctx.lineTo(260, 228); ctx.lineTo(350, 296); ctx.lineTo(444, 262); ctx.lineTo(444, 350); ctx.lineTo(0, 350); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(200,225,255,0.55)';
    ctx.beginPath(); ctx.moveTo(90, 250); ctx.lineTo(112, 268); ctx.lineTo(96, 276); ctx.lineTo(78, 266); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(260, 228); ctx.lineTo(292, 252); ctx.lineTo(270, 262); ctx.lineTo(246, 250); ctx.closePath(); ctx.fill();
    // 湖面
    ctx.fillStyle = '#07172b'; ctx.fillRect(0, 350, ART, 94);
    ctx.fillStyle = 'rgba(90,230,180,0.25)';
    for (let i = 0; i < 5; i++) ctx.fillRect(110 + i * 14, 366 + i * 9, 150 - i * 16, 4);
}

function artMoon(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#0a0f26'); g.addColorStop(1, '#232c5e');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    stars(ctx, mulberry32(41), 90, ART, ART * 0.85);
    // 月牙
    ctx.save();
    ctx.shadowColor = 'rgba(255,236,180,0.9)'; ctx.shadowBlur = 40;
    ctx.fillStyle = '#ffeec2';
    ctx.beginPath(); ctx.arc(250, 160, 78, 0, TAU); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#0f1633';
    ctx.beginPath(); ctx.arc(282, 140, 70, 0, TAU); ctx.fill();
    // 松树剪影
    ctx.fillStyle = '#0a1026';
    for (const [x, h, w] of [[70, 130, 44], [130, 96, 34], [350, 150, 50], [400, 100, 34], [300, 84, 30]]) {
        ctx.beginPath(); ctx.moveTo(x, ART - h); ctx.lineTo(x + w, ART); ctx.lineTo(x - w, ART); ctx.closePath(); ctx.fill();
    }
    ctx.fillRect(0, ART - 18, ART, 18);
}

function artBauble(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#0c2626'); g.addColorStop(1, '#123c3a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    // 松枝
    ctx.strokeStyle = '#1f5f4c'; ctx.lineWidth = 9; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, 70); ctx.quadraticCurveTo(220, 60, 444, 96); ctx.stroke();
    ctx.strokeStyle = '#2a7a61'; ctx.lineWidth = 5;
    for (let i = 0; i < 14; i++) {
        const x = 20 + i * 30;
        ctx.beginPath(); ctx.moveTo(x, 66 + Math.sin(i) * 6); ctx.lineTo(x + 16, 44); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, 68 + Math.sin(i) * 6); ctx.lineTo(x - 12, 92); ctx.stroke();
    }
    // 挂球
    const balls = [[120, 190, 52, '#ffc45c'], [238, 240, 62, '#d83a3a'], [352, 180, 46, '#ffe9c4']];
    for (const [x, y, r, col] of balls) {
        ctx.strokeStyle = '#d9c08a'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(x, 78); ctx.lineTo(x, y - r); ctx.stroke();
        const grd = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
        grd.addColorStop(0, '#ffffff'); grd.addColorStop(0.25, col); grd.addColorStop(1, 'rgba(0,0,0,0.55)');
        ctx.fillStyle = grd;
        ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
        ctx.fillStyle = '#e8c56f'; ctx.fillRect(x - 10, y - r - 8, 20, 12);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    const rng = mulberry32(51);
    for (let i = 0; i < 26; i++) { ctx.beginPath(); ctx.arc(rng() * ART, rng() * ART, 1 + rng() * 2, 0, TAU); ctx.fill(); }
}

function artCandle(ctx) {
    const g = ctx.createRadialGradient(222, 220, 20, 222, 240, 300);
    g.addColorStop(0, '#4a2c12'); g.addColorStop(1, '#150d06');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    // 光晕
    const gl = ctx.createRadialGradient(222, 190, 4, 222, 190, 120);
    gl.addColorStop(0, 'rgba(255,220,140,0.85)'); gl.addColorStop(0.4, 'rgba(255,170,70,0.3)'); gl.addColorStop(1, 'rgba(255,150,60,0)');
    ctx.fillStyle = gl; ctx.fillRect(0, 0, ART, ART);
    // 烛台
    ctx.fillStyle = '#8a6a3a'; ctx.beginPath(); ctx.ellipse(222, 356, 86, 16, 0, 0, TAU); ctx.fill();
    // 蜡烛
    const cg = ctx.createLinearGradient(180, 0, 264, 0);
    cg.addColorStop(0, '#d9c39a'); cg.addColorStop(0.5, '#fff3d6'); cg.addColorStop(1, '#c9ad7d');
    ctx.fillStyle = cg; ctx.fillRect(182, 210, 80, 146);
    ctx.beginPath(); ctx.ellipse(222, 210, 40, 10, 0, 0, TAU); ctx.fill();
    // 火焰
    ctx.fillStyle = '#ffb347';
    ctx.beginPath(); ctx.moveTo(222, 128); ctx.quadraticCurveTo(256, 180, 222, 206); ctx.quadraticCurveTo(188, 180, 222, 128); ctx.fill();
    ctx.fillStyle = '#fff0b8';
    ctx.beginPath(); ctx.moveTo(222, 158); ctx.quadraticCurveTo(240, 186, 222, 202); ctx.quadraticCurveTo(204, 186, 222, 158); ctx.fill();
    // 松枝
    ctx.strokeStyle = '#2a6b52'; ctx.lineWidth = 7; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(60, 350); ctx.quadraticCurveTo(130, 320, 170, 330); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(384, 350); ctx.quadraticCurveTo(314, 320, 274, 330); ctx.stroke();
}

function artStar(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, ART);
    g.addColorStop(0, '#081230'); g.addColorStop(1, '#1b2c5c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ART, ART);
    stars(ctx, mulberry32(61), 80, ART, ART);
    ctx.fillStyle = '#dbe7f7';
    ctx.beginPath(); ctx.ellipse(ART / 2, ART + 12, ART * 0.66, 74, 0, 0, TAU); ctx.fill();
    // 流星尾迹
    const tg = ctx.createLinearGradient(90, 110, 222, 222);
    tg.addColorStop(0, 'rgba(255,220,140,0)'); tg.addColorStop(1, 'rgba(255,220,140,0.75)');
    ctx.strokeStyle = tg; ctx.lineWidth = 10; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(70, 80); ctx.quadraticCurveTo(150, 140, 210, 208); ctx.stroke();
    // 大星
    ctx.save();
    ctx.shadowColor = 'rgba(255,208,110,0.95)'; ctx.shadowBlur = 46;
    ctx.fillStyle = '#ffe19a';
    drawStar(ctx, 236, 236, 5, 92, 38); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#fff6d8';
    drawStar(ctx, 236, 236, 5, 56, 22); ctx.fill();
}

const ART_FNS = [artTree, artGift, artSnowman, artAurora, artMoon, artBauble, artCandle, artStar];

// ---------- 拍立得纹理 ----------

function coverDraw(ctx, src, x, y, w, h) {
    const sw = src.width || src.videoWidth;
    const sh = src.height || src.videoHeight;
    const s = Math.max(w / sw, h / sh);
    const dw = sw * s, dh = sh * s;
    ctx.drawImage(src, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function makePolaroidCanvas(source) {
    const c = makeCanvas(PW, PH);
    const ctx = c.getContext('2d');
    // 奶白纸面
    const bg = ctx.createLinearGradient(0, 0, 0, PH);
    bg.addColorStop(0, '#fbf5e6'); bg.addColorStop(1, '#eadcbd');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, PW, PH);
    // 纸面细微暗角
    const vg = ctx.createRadialGradient(PW / 2, PH / 2, PH * 0.3, PW / 2, PH / 2, PH * 0.78);
    vg.addColorStop(0, 'rgba(120,90,40,0)'); vg.addColorStop(1, 'rgba(120,90,40,0.16)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, PW, PH);

    // 照片区域
    const px = 32, py = 32, ps = 448;
    ctx.save();
    ctx.beginPath(); ctx.rect(px, py, ps, ps); ctx.clip();
    coverDraw(ctx, source, px, py, ps, ps);
    // 轻微暖色 + 暗角，像老照片
    ctx.fillStyle = 'rgba(255,214,150,0.07)'; ctx.fillRect(px, py, ps, ps);
    const iv = ctx.createRadialGradient(px + ps / 2, py + ps / 2, ps * 0.32, px + ps / 2, py + ps / 2, ps * 0.74);
    iv.addColorStop(0, 'rgba(0,0,0,0)'); iv.addColorStop(1, 'rgba(20,12,0,0.28)');
    ctx.fillStyle = iv; ctx.fillRect(px, py, ps, ps);
    ctx.restore();
    ctx.strokeStyle = 'rgba(170,132,64,0.9)'; ctx.lineWidth = 3;
    ctx.strokeRect(px + 1.5, py + 1.5, ps - 3, ps - 3);

    // 烫金标题
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#8a6a2f';
    ctx.font = '600 34px Cinzel, "Times New Roman", serif';
    try { ctx.letterSpacing = '2px'; } catch (e) { /* 老浏览器忽略 */ }
    ctx.fillText('Merry Christmas', PW / 2, 543);
    ctx.font = '500 14px Cinzel, "Times New Roman", serif';
    try { ctx.letterSpacing = '5px'; } catch (e) { /* ignore */ }
    ctx.fillStyle = 'rgba(150,120,66,0.8)';
    ctx.fillText('AURORA TREE', PW / 2, 588);
    try { ctx.letterSpacing = '0px'; } catch (e) { /* ignore */ }
    // 两角小星
    ctx.fillStyle = 'rgba(190,150,72,0.85)';
    for (const sx of [58, PW - 58]) {
        drawStar(ctx, sx, 543, 4, 8, 3); ctx.fill();
    }
    return c;
}

function makePlaceholderCanvas(i) {
    const c = makeCanvas(ART, ART);
    const ctx = c.getContext('2d');
    ART_FNS[i % ART_FNS.length](ctx);
    return c;
}

// ---------- 照片系统 ----------

export function createPhotos(scene, world) {
    const rng = mulberry32(777);
    let photos = [];
    let placeholderCanvases = null;

    const geometry = new THREE.PlaneGeometry(1.42, 1.72);
    const meshToPhoto = new Map();

    function disposePhotos() {
        for (const p of photos) {
            world.remove(p.mesh);
            p.mesh.material.map?.dispose();
            p.mesh.material.dispose();
        }
        photos = [];
        meshToPhoto.clear();
        STATE.focusTarget = null;
    }

    function build(sources) {
        disposePhotos();
        const n = Math.min(sources.length, CONFIG.photos.max);
        const GA = CONFIG.photos.goldenAngle;
        for (let i = 0; i < n; i++) {
            const canvas = makePolaroidCanvas(sources[i]);
            const tex = new THREE.CanvasTexture(canvas);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = 4;
            tex.needsUpdate = true;

            const mat = new THREE.MeshBasicMaterial({
                map: tex, transparent: true, opacity: 1, side: THREE.DoubleSide,
                depthWrite: false, toneMapped: true,
            });
            mat.color.setScalar(0.6);
            const mesh = new THREE.Mesh(geometry, mat);
            mesh.renderOrder = 8;
            mesh.frustumCulled = false;
            world.add(mesh);

            // 树上的螺旋位置参数
            const y = 2.45 + (n > 1 ? (i / (n - 1)) : 0.5) * 7.35;
            const radius = CONFIG.tree.radius * (1 - y / CONFIG.tree.height) + CONFIG.photos.orbitGap + (i % 2) * 0.42;
            const angle = i * GA + 0.55;

            // 星云里的位置
            const sa = i * GA * 1.7 + 0.9;
            const sr = 6.0 + (i % 4) * 1.75;
            const sy = 3.9 + (((i * 37) % 100) / 100) * 4.9;

            const photo = {
                mesh, mat, index: i,
                angle, radius, baseY: y,
                scatter: new THREE.Vector3(Math.cos(sa) * sr, sy, Math.sin(sa) * sr),
                phase: rng() * TAU,
                curPos: new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius),
                curScale: 0.001,
                curOpacity: 0,
            };
            mesh.position.copy(photo.curPos);
            mesh.scale.setScalar(0.001);
            mat.opacity = 0;
            mesh.userData.photo = photo;
            photos.push(photo);
            meshToPhoto.set(mesh, photo);
        }
    }

    function resetPlaceholders() {
        if (!placeholderCanvases) {
            placeholderCanvases = [];
            for (let i = 0; i < CONFIG.photos.placeholder; i++) placeholderCanvases.push(makePlaceholderCanvas(i));
        }
        build(placeholderCanvases);
    }

    /** 读取用户选择的图片文件，替换掉占位图 */
    async function loadFiles(fileList) {
        const files = Array.from(fileList || [])
            .filter((f) => f.type.startsWith('image/'))
            .slice(0, CONFIG.photos.max);
        if (!files.length) return 0;
        const urls = files.map((f) => URL.createObjectURL(f));
        const imgs = await Promise.all(urls.map((u) => new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = u;
        })));
        const ok = imgs.filter(Boolean);
        if (ok.length) build(ok);
        urls.forEach((u) => URL.revokeObjectURL(u));
        return ok.length;
    }

    // ---- 聚焦逻辑 ----
    function focusPhoto(photo) {
        if (!photo) return;
        if (STATE.mode !== 'FOCUS') STATE.focusReturn = STATE.mode === 'SCATTER' ? 'SCATTER' : 'TREE';
        STATE.mode = 'FOCUS';
        STATE.focusTarget = photo;
    }

    function focusRandomPhoto() {
        if (!photos.length) return;
        let pick = photos[Math.floor(Math.random() * photos.length)];
        if (photos.length > 1 && STATE.focusTarget && pick === STATE.focusTarget) {
            pick = photos[(pick.index + 1) % photos.length];
        }
        focusPhoto(pick);
    }

    function exitFocus() {
        if (STATE.mode === 'FOCUS') {
            STATE.mode = STATE.focusReturn || 'TREE';
            STATE.focusTarget = null;
        }
    }

    const _camDir = new THREE.Vector3();
    const _focusWorld = new THREE.Vector3();
    const _focusLocal = new THREE.Vector3();
    const _treePos = new THREE.Vector3();
    const _target = new THREE.Vector3();

    function update(dt, time, scatter, camera) {
        if (!photos.length) return;
        const focus = STATE.mode === 'FOCUS' ? STATE.focusTarget : null;

        camera.getWorldDirection(_camDir);
        _focusWorld.copy(camera.position).addScaledVector(_camDir, CONFIG.photos.focusDistance);
        _focusWorld.y -= 0.12;
        world.updateMatrixWorld(true);
        _focusLocal.copy(_focusWorld);
        world.worldToLocal(_focusLocal);

        const sEase = smoothstep(0, 1, scatter);

        for (const p of photos) {
            const isFocus = focus === p;

            // 树上的螺旋位置（缓慢自转 + 上下浮动）
            const ang = p.angle + time * 0.05;
            const y = p.baseY + Math.sin(time * 0.9 + p.phase) * 0.16;
            const r = p.radius + Math.sin(time * 0.7 + p.phase) * 0.08;
            _treePos.set(Math.cos(ang) * r, y, Math.sin(ang) * r);

            // 星云里缓慢漂移
            const sang = p.index * 0.9 + time * 0.07;
            const sr = Math.hypot(p.scatter.x, p.scatter.z);
            _target.set(
                Math.cos(sang + Math.atan2(p.scatter.z, p.scatter.x)) * sr,
                p.scatter.y + Math.sin(time * 0.6 + p.phase) * 0.35,
                Math.sin(sang + Math.atan2(p.scatter.z, p.scatter.x)) * sr
            );

            let targetScale, targetOpacity, rate;
            if (isFocus) {
                _target.copy(_focusLocal);
                targetScale = CONFIG.photos.focusScale;
                targetOpacity = 1;
                rate = 6.5;
            } else {
                _target.lerpVectors(_treePos, _target, sEase);
                targetScale = focus ? 0.78 : 1.0;
                targetOpacity = focus ? 0.07 : 1.0;
                rate = focus ? 4.5 : 2.8;
            }

            p.curPos.x = damp(p.curPos.x, _target.x, rate, dt);
            p.curPos.y = damp(p.curPos.y, _target.y, rate, dt);
            p.curPos.z = damp(p.curPos.z, _target.z, rate, dt);
            p.curScale = damp(p.curScale, targetScale, isFocus ? 6 : 4.5, dt);
            p.curOpacity = damp(p.curOpacity, targetOpacity, 5.5, dt);

            p.mesh.position.copy(p.curPos);
            p.mesh.scale.setScalar(Math.max(0.001, p.curScale * CONFIG.photos.scale));
            p.mesh.visible = p.curOpacity > 0.01;
            p.mat.opacity = p.curOpacity;

            // 面向镜头，带一点手写卡片式的轻微倾斜
            p.mesh.lookAt(camera.position);
            p.mesh.rotateZ(Math.sin(time * 0.8 + p.phase) * 0.045 + sEase * Math.sin(p.phase) * 0.22);
        }
    }

    /** 点击拾取：返回被点中的 photo，没有则 null */
    function pick(raycaster) {
        const meshes = photos.map((p) => p.mesh);
        const hits = raycaster.intersectObjects(meshes, false);
        if (hits.length) return hits[0].object.userData.photo;
        return null;
    }

    resetPlaceholders();

    // photos 用 getter：上传重建后数组会被重新赋值，外部（含调试入口）始终拿到最新列表
    return { get photos() { return photos; }, update, loadFiles, focusPhoto, focusRandomPhoto, exitFocus, pick, resetPlaceholders, get count() { return photos.length; } };
}
