import * as THREE from 'three';
import { makeCanvas, clamp } from './utils.js';
import { ensureFonts } from './fonts.js';

/**
 * 手写金字祝福（r4 的「手写 Merry Christmas」+ 一句中文）：
 * Canvas 2D 逐帧画出「正在被写出来」的金色字迹与笔尖光斑，再作为 Sprite 叠进 3D 场景，
 * 这样导出的图片里也会带上它。
 */

const W = 1600, Hc = 480;
const MAIN_Y = 198;
const SUB_Y = 404;

export async function createGreeting(scene) {
    await ensureFonts();

    const canvas = makeCanvas(W, Hc);
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    const mat = new THREE.SpriteMaterial({
        map: texture, transparent: true, opacity: 0, depthTest: false, depthWrite: false,
        blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(-10.15, 6.6, 0);
    sprite.scale.set(10.4, 10.4 * Hc / W, 1);
    sprite.renderOrder = 30;
    scene.add(sprite);

    function drawMain() {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '210px "Great Vibes", "Snell Roundhand", "Apple Chancery", cursive';
        const grad = ctx.createLinearGradient(0, 86, 0, 306);
        grad.addColorStop(0, '#ffeec4');
        grad.addColorStop(0.45, '#ffd27a');
        grad.addColorStop(1, '#d99a44');
        ctx.fillStyle = grad;
        ctx.shadowColor = 'rgba(255,170,70,0.95)';
        ctx.shadowBlur = 30;
        ctx.fillText('Merry Christmas', W / 2, MAIN_Y);
        ctx.shadowBlur = 9;
        ctx.fillText('Merry Christmas', W / 2, MAIN_Y);
        ctx.shadowBlur = 0;
    }

    function drawSub() {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '500 54px "Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", serif';
        try { ctx.letterSpacing = '8px'; } catch (e) { /* ignore */ }
        ctx.fillStyle = '#f3e3c2';
        ctx.shadowColor = 'rgba(255,190,100,0.85)';
        ctx.shadowBlur = 12;
        ctx.fillText('愿你走得再远，都有人为你留灯', W / 2 + 5, SUB_Y);
        ctx.shadowBlur = 0;
        try { ctx.letterSpacing = '0px'; } catch (e) { /* ignore */ }
    }

    function drawNib(x, y, k = 1) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const r = 30 * k;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.4);
        g.addColorStop(0, 'rgba(255,247,220,1)');
        g.addColorStop(0.28, 'rgba(255,208,120,0.9)');
        g.addColorStop(1, 'rgba(255,180,80,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, r * 2.4, 0, Math.PI * 2); ctx.fill();
        // 横向拉丝耀斑
        const lw = 190 * k;
        const lg = ctx.createLinearGradient(x - lw, 0, x + lw, 0);
        lg.addColorStop(0, 'rgba(255,200,110,0)');
        lg.addColorStop(0.5, 'rgba(255,238,200,0.95)');
        lg.addColorStop(1, 'rgba(255,200,110,0)');
        ctx.fillStyle = lg;
        ctx.fillRect(x - lw, y - 2.5 * k, lw * 2, 5 * k);
        // 竖向短芒
        const lv = 70 * k;
        const vg = ctx.createLinearGradient(0, y - lv, 0, y + lv);
        vg.addColorStop(0, 'rgba(255,200,110,0)');
        vg.addColorStop(0.5, 'rgba(255,238,200,0.7)');
        vg.addColorStop(1, 'rgba(255,200,110,0)');
        ctx.fillStyle = vg;
        ctx.fillRect(x - 1.8 * k, y - lv, 3.6 * k, lv * 2);
        ctx.restore();
    }

    let lastProgress = -1;

    function draw(progress) {
        const p = clamp(progress, 0, 1);
        if (Math.abs(p - lastProgress) < 0.0005) return;
        lastProgress = p;

        ctx.clearRect(0, 0, W, Hc);

        if (p > 0.001) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, W * p, Hc);
            ctx.clip();
            drawMain();
            ctx.restore();
            if (p < 0.995) drawNib(W * p, MAIN_Y, 1.0);
        }

        const p2 = clamp((p - 0.76) / 0.24, 0, 1);
        if (p2 > 0.001) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(110, 0, (W - 220) * p2, Hc);
            ctx.clip();
            drawSub();
            ctx.restore();
            if (p2 < 0.995) drawNib(110 + (W - 220) * p2, SUB_Y, 0.62);
        }

        texture.needsUpdate = true;
    }

    draw(0);

    return {
        sprite,
        /** progress: 0..1 书写进度；opacity: 整体透明度 */
        update(progress, opacity) {
            draw(progress);
            mat.opacity = opacity;
            sprite.visible = opacity > 0.01 && progress > 0.001;
        },
    };
}
