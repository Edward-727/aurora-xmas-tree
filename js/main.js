import * as THREE from 'three';
import { CONFIG, STATE, THEMES, applyQuality } from './config.js';
import { initScene } from './scene.js';
import { createTree } from './tree.js';
import { createPhotos } from './photos.js';
import { createSnow } from './snow.js';
import { createFireworks } from './fireworks.js';
import { createGreeting } from './greeting.js';
import { ensureFonts } from './fonts.js';
import { createGestures } from './gestures.js';
import { createUI } from './ui.js';
import { saveImage } from './capture.js';
import { clamp, smoothstep, damp } from './utils.js';

const INTRO_END = 4.25;       // 「星落成树」收拢完成
const GREETING_START = 4.2;   // 手写祝福开始
const GREETING_DUR = 4.6;     // 手写时长
const FIREWORKS_START = 5.8;  // 第一朵烟花

async function boot() {
    const tier = applyQuality();
    const params = new URLSearchParams(location.search);
    const isDemo = params.get('demo') === '1';
    const autoStart = isDemo || params.get('autostart') === '1';   // 演示 / 自动化测试跳过幕布
    console.info(`[aurora] 画质档位：${tier}`, CONFIG.active);

    await ensureFonts();

    const stage = initScene(document.getElementById('canvas-container'));
    const tree = createTree(stage.scene, CONFIG.active);
    const photos = createPhotos(stage.scene, tree.world);
    const snow = createSnow(stage.scene, CONFIG.active.snow);
    const fireworks = createFireworks(stage.scene, stage.pixelRatio);
    const greeting = await createGreeting(stage.scene);

    STATE.rotY = 0;
    STATE.rotX = 0;
    STATE.dim = 1;
    STATE.time = 0;
    STATE.clock = 0;
    STATE.started = false;

    // ---------- 配色主题（自动轮换 + 手动切换）----------
    let themeIndex = 0;
    try {
        const saved = localStorage.getItem('aurora-theme');
        const idx = THEMES.findIndex((x) => x.id === saved);
        if (idx >= 0) themeIndex = idx;
    } catch (e) { /* ignore */ }
    const bgTintCur = new THREE.Vector3().fromArray(THEMES[themeIndex].bgTint);
    const currentTheme = () => THEMES[themeIndex];

    // 循环顺序：URL ?cycleOrder=id,id > 配置 themeCycle.order > THEMES 定义顺序
    const cycleCfg = CONFIG.themeCycle;
    const cycleOrder = (() => {
        const raw = params.get('cycleOrder');
        const ids = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : (cycleCfg.order || []);
        const idxs = [];
        for (const id of ids) {
            const i = THEMES.findIndex((t) => t.id === id);
            if (i >= 0 && !idxs.includes(i)) idxs.push(i);
        }
        return idxs.length >= 2 ? idxs : THEMES.map((_, i) => i);
    })();
    // 切换间隔：URL ?cycle=秒（0 / off 关闭）> 配置 themeCycle.interval
    let cycleInterval = cycleCfg.interval;
    let cycleAllowed = cycleCfg.enabled;
    const cycleParam = params.get('cycle');
    if (cycleParam !== null) {
        const n = parseFloat(cycleParam);
        if (cycleParam === 'off' || n === 0) cycleAllowed = false;
        else if (n >= 2) { cycleAllowed = true; cycleInterval = n; }
    }
    if (isDemo) cycleAllowed = false;   // 演示模式自带轮换，不重复
    let cycleOn = cycleAllowed;
    if (cycleAllowed) {
        // 记住用户上次的暂停 / 恢复状态
        try { if (localStorage.getItem('aurora-cycle-on') === '0') cycleOn = false; } catch (e) { /* ignore */ }
    }
    // 计时从「开场仪式结束」开始；负初值 = 开场后先等 startDelay 秒再开始轮换
    let cycleTimer = -(cycleCfg.startDelay || 0);

    function setTheme(i, { silent = false } = {}) {
        themeIndex = ((i % THEMES.length) + THEMES.length) % THEMES.length;
        const th = THEMES[themeIndex];
        try { localStorage.setItem('aurora-theme', th.id); } catch (e) { /* ignore */ }
        ui.setThemeBtn(th.short, th.dot);
        cycleTimer = 0;   // 任何一次切换（手动 / 自动）都重新计时，避免刚切完马上又切
        if (!silent) ui.toast(`配色 · ${th.name}`, 1800);
    }
    function nextTheme() { setTheme(themeIndex + 1); }
    function nextThemeInCycle() {
        const pos = cycleOrder.indexOf(themeIndex);
        setTheme(cycleOrder[(pos + 1) % cycleOrder.length], { silent: true });
    }
    function setCycle(on, { silent = false } = {}) {
        if (!cycleAllowed) return;
        cycleOn = !!on;
        try { localStorage.setItem('aurora-cycle-on', cycleOn ? '1' : '0'); } catch (e) { /* ignore */ }
        cycleTimer = 0;
        ui.setCycleBtn(cycleOn);
        if (!silent) {
            ui.toast(cycleOn ? `配色自动轮换已恢复 · 每 ${cycleInterval} 秒` : '配色自动轮换已暂停 · 按 P 或点「自动」恢复', 2000);
        }
    }
    function toggleCycle() { setCycle(!cycleOn); }

    // ---------- 模式切换 ----------
    function refreshFocusUI() {
        ui.showFocusCaption(STATE.mode === 'FOCUS');
    }

    function setMode(mode) {
        if (mode === 'FOCUS') return;
        STATE.mode = mode;
        STATE.focusTarget = null;
        refreshFocusUI();
    }

    function focusRandom() {
        photos.focusRandomPhoto();
        refreshFocusUI();
    }

    function exitFocus() {
        photos.exitFocus();
        refreshFocusUI();
    }

    // ---------- 界面 ----------
    const ui = createUI({
        onMode: (m) => { if (!STATE.intro) setMode(m); },
        onPinch: () => { if (!STATE.intro) focusRandom(); },
        onExitFocus: exitFocus,
        onSave: async () => {
            const ok = await saveImage(stage);
            ui.toast(ok ? '已保存高清图片' : '保存失败，请检查浏览器下载权限');
        },
        onFiles: async (files) => {
            const n = await photos.loadFiles(files);
            if (n > 0) {
                STATE.focusTarget = null;
                if (STATE.mode === 'FOCUS') STATE.mode = 'TREE';
                refreshFocusUI();
                ui.toast(`已挂上 ${n} 张照片`);
            } else {
                ui.toast('没有找到可用的图片文件');
            }
        },
        onGestureToggle: () => toggleGestures(),
        onGestureStart: () => { startGestures(); },
        gestureState: () => (gestureBusy ? 'loading' : gestures?.isRunning() ? 'on' : 'idle'),
        onThemeNext: () => nextTheme(),
        onCycleToggle: () => toggleCycle(),
        onStart: () => startExperience(),
    });
    ui.setThemeBtn(currentTheme().short, currentTheme().dot);
    ui.setCycleBtn(cycleOn);
    ui.setCycleAvailable(cycleAllowed);

    // ---------- 手势 ----------
    let gestures = null;
    let gestureBusy = false;

    // 每种失败原因都给出下一步能做什么，而不是静默失败
    const isTouchDevice = window.matchMedia?.('(pointer: coarse)').matches || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    const isIOSDevice = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const GESTURE_HINTS = {
        embedded: '内嵌预览窗口不允许使用摄像头 · 请点右上角「···」选择在系统浏览器（Safari / Chrome）打开本链接',
        denied: isTouchDevice
            ? (isIOSDevice
                ? '摄像头未授权 · 请到 iPhone「设置 → Safari（或所用浏览器）→ 相机」允许访问后重试'
                : '摄像头未授权 · 请到系统「设置 → 应用 → 浏览器 → 权限」允许相机后重试')
            : '摄像头未授权 · 点地址栏的摄像头图标选「允许」后点右上角「开启手势」',
        'wechat-denied': isIOSDevice
            ? '微信还没拿到相机权限 · 请到 iPhone「设置 → 微信」打开「相机」后点右上角「开启手势」；若仍不行，点右上角「···」→「在 Safari 打开」'
            : '微信还没拿到相机权限 · 请到手机「设置 → 应用 → 微信 → 权限」允许相机后重试；也可点右上角「···」→「在浏览器打开」',
        notfound: '没有检测到摄像头 · 触屏拖拽 / 双指缩放仍可玩',
        busy: '摄像头被其他程序占用 · 关掉占用相机的应用（如系统相机）后再点「开启手势」',
        inapp: '当前内置浏览器未开放摄像头接口 · 请点右上角「···」选择「在浏览器打开」（Safari / Chrome）',
        model: '手势模型加载失败 · 请检查网络后点右上角「开启手势」重试，触屏拖拽也能玩',
        unsupported: '当前浏览器不支持摄像头 · 请点右上角「···」选择在系统浏览器打开',
        insecure: '当前是 http 地址，浏览器只允许 HTTPS 页面使用摄像头 · 手势请用 HTTPS 链接打开',
        unknown: '手势暂不可用 · 触屏拖拽 / 点照片仍能玩',
    };

    /** 开启手势（幂等）：页面启动后自动调用，引导弹窗与按钮也走这里 */
    async function startGestures({ silent = false } = {}) {
        if (!gestures || gestures.isRunning()) return true;
        if (gestureBusy) return false;
        gestureBusy = true;
        ui.showWebcam(true);
        ui.setGestureBtn('loading');
        ui.setStatus('正在请求摄像头权限…');
        ui.setDebug('');
        let res = { ok: false, reason: 'unknown' };
        try {
            res = await gestures.start();
        } catch (err) {
            console.warn('[aurora] 手势启动异常', err);
        } finally {
            gestureBusy = false;
        }
        if (res?.ok) {
            ui.setGestureBtn('on');
            STATE.cameraOn = true;
            return true;
        }
        ui.setGestureBtn('idle');
        ui.showWebcam(false);
        let reason = res?.reason || 'unknown';
        if (reason === 'denied' && res?.inapp) reason = 'wechat-denied';
        let hint = GESTURE_HINTS[reason] || GESTURE_HINTS.unknown;
        // 微信内其他摄像头异常（占用/找不到）也附带「在浏览器打开」的兜底出口
        if (res?.inapp && reason !== 'wechat-denied' && !hint.includes('在浏览器打开')) {
            hint += ' · 或点右上角「···」在浏览器打开';
        }
        if (res?.detail && (reason === 'model' || reason === 'unknown')) {
            hint += `（${String(res.detail).slice(0, 70)}）`;
        }
        // 自动开启失败也要告诉用户为什么（之前静默降级，看起来像「手势没反应」）
        const slow = reason === 'denied' || reason === 'wechat-denied' || reason === 'embedded' || reason === 'inapp' || reason === 'model';
        ui.toast(hint, slow ? 8000 : 4500);
        console.info(`[aurora] 手势未开启（${reason}）：${hint}`);
        return false;
    }

    function stopGestures() {
        if (!gestures) return;
        gestures.stop();
        ui.showWebcam(false);
        ui.setGestureBtn('idle');
        ui.setGestureBadge('NONE');
        STATE.cameraOn = false;
    }

    async function toggleGestures() {
        if (!gestures) return;
        if (gestures.isRunning()) stopGestures();
        else await startGestures();
    }

    gestures = createGestures({
        video: document.getElementById('webcam'),
        overlay: document.getElementById('hand-overlay'),
        onMode: (m) => { if (!STATE.intro) setMode(m); },
        onPinch: () => { if (!STATE.intro) focusRandom(); },
        onStatus: (text) => ui.setStatus(text),
        onDebug: (text) => ui.setDebug(text),
        onGesture: (g) => ui.setGestureBadge(g),
    });

    // ---------- 点击照片 / 空白处 ----------
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dom = stage.renderer.domElement;
    let downX = 0, downY = 0, downT = 0;

    dom.addEventListener('pointerdown', (e) => {
        downX = e.clientX; downY = e.clientY; downT = performance.now();
    });
    dom.addEventListener('pointerup', (e) => {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6 || performance.now() - downT > 650) return;
        if (STATE.intro) return;
        const rect = dom.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, stage.camera);
        const photo = photos.pick(raycaster);
        if (photo) photos.focusPhoto(photo);
        else if (STATE.mode === 'FOCUS') photos.exitFocus();
        refreshFocusUI();
    });

    // ---------- 入场仪式：点击「轻触点亮」后幕布淡出、时间线启动 ----------
    const flashEl = document.getElementById('flash');
    function startExperience() {
        if (STATE.started) return;
        STATE.started = true;
        STATE.time = 0;
        document.body.classList.remove('pre-start');
        ui.hideCurtain();
        // 在用户点击的手势里请求摄像头，浏览器才愿意弹授权
        startGestures();
    }

    // ---------- 演示模式 ?demo=1：自动循环 树 → 星云 → 照片，并轮换配色 ----------
    let demoLast = '';
    let demoThemeSlot = 0;
    function updateDemo(t) {
        if (!isDemo || t < 7.5) return;
        const slot = Math.floor((t - 7.5) / 6.3);
        if (slot !== demoThemeSlot) {
            demoThemeSlot = slot;
            setTheme(themeIndex + 1, { silent: true });
        }
        const cycle = (t - 7.5) % 19;
        let want;
        if (cycle < 5.5) want = 'TREE';
        else if (cycle < 11.0) want = 'SCATTER';
        else if (cycle < 15.5) want = 'FOCUS';
        else want = 'TREE';
        if (want === demoLast) return;
        demoLast = want;
        if (want === 'FOCUS') focusRandom();
        else { photos.exitFocus(); setMode(want); }
    }

    // ---------- 每帧更新 ----------
    // 与 r2 一致：散开态下手的位置直接驱动视角（左右 → Y 轴，上下 → X 轴），否则缓慢自转
    function updateRotation(dt) {
        if (STATE.mode === 'SCATTER' && STATE.hand.detected) {
            const targetY = STATE.hand.x * Math.PI * 0.9;
            const targetX = STATE.hand.y * Math.PI * 0.25;
            const k = Math.min(1, 3.0 * dt);
            STATE.rotY += (targetY - STATE.rotY) * k;
            STATE.rotX += (targetX - STATE.rotX) * k;
        } else {
            const speed = STATE.mode === 'TREE' ? 0.115 : 0.06;
            STATE.rotY += speed * dt;
            STATE.rotX += (0 - STATE.rotX) * Math.min(1, 2.0 * dt);
        }
        tree.world.rotation.y = STATE.rotY;
        tree.world.rotation.x = STATE.rotX;
    }

    // ---------- 树形遮挡蒙版：把树轴、树顶、树底、树底左右缘投影到屏幕，交给合成着色器压暗底图 ----------
    const _pv = new THREE.Vector3();
    function updateTreeMask() {
        const cam = stage.camera;
        const u = stage.composite.uniforms;
        const px = (x, y, z) => { _pv.set(x, y, z).project(cam); return _pv.x * 0.5 + 0.5; };
        const py = (x, y, z) => { _pv.set(x, y, z).project(cam); return _pv.y * 0.5 + 0.5; };
        const Ht = CONFIG.tree.height;
        const halfW = 4.95;
        const left = px(-halfW, 0.4, 0), right = px(halfW, 0.4, 0);
        u.uTreeMask.value.set(px(0, Ht * 0.5, 0), py(0, Ht + 0.35, 0), py(0, 0.25, 0));
        u.uTreeHalfW.value = Math.max(0.01, (right - left) * 0.5);
        const treeAmt = (1 - smoothstep(0.04, 0.38, STATE.scatter)) * (STATE.mode === 'FOCUS' ? 0.45 : 1.0);
        u.uTreeMaskAmt.value = 0.72 * treeAmt;
    }

    // 自适应像素比：手机 GPU 压力大时自动小幅降渲染分辨率（下限 1.0），优先保证动画流畅
    let perfAcc = 0, perfFrames = 0, perfTimer = 0;
    let curPixelRatio = stage.pixelRatio || Math.min(window.devicePixelRatio || 1, CONFIG.active?.pixelRatio || 1.5);

    let last = performance.now();
    function frame(now) {
        requestAnimationFrame(frame);
        const rawMs = now - last;
        const dt = Math.min(0.05, Math.max(0.001, rawMs / 1000));
        last = now;
        if (rawMs > 0 && rawMs < 120) {
            perfAcc += rawMs; perfFrames++; perfTimer += rawMs / 1000;
            if (perfTimer > 1.6 && perfAcc > 0) {
                const fps = (perfFrames * 1000) / perfAcc;
                perfAcc = 0; perfFrames = 0; perfTimer = 0;
                if (fps < 36 && curPixelRatio > 1.05) {
                    curPixelRatio = Math.max(1.0, curPixelRatio - 0.2);
                    stage.setPixelRatio(curPixelRatio);
                }
            }
        }
        STATE.clock += dt;
        if (STATE.started) STATE.time += dt;
        const t = STATE.time;      // 入场时间线：点击「点亮」后才开始走
        const clk = STATE.clock;   // 环境时钟：一直在走，驱动闪烁 / 雪 / 星系自转

        // 配色自动轮换：开场仪式结束（STATE.intro 变 false）后才开始计时；暂停或手动切换会重置计时
        if (cycleOn && STATE.started && !STATE.intro) {
            cycleTimer += dt;
            if (cycleTimer >= cycleInterval) nextThemeInCycle();
        }

        updateDemo(t);

        // 开场：所有粒子先在星系里，0.45s 起向树心收拢（星落成树）；点亮前保持满散开
        if (!STATE.started) {
            STATE.scatter = 1;
        } else if (t < INTRO_END) {
            STATE.scatter = 1 - smoothstep(0.45, 4.0, t);
        } else {
            STATE.intro = false;
            const target = STATE.mode === 'SCATTER' ? 1 : 0;
            STATE.scatter = damp(STATE.scatter, target, CONFIG.scatterRate, dt);
            if (Math.abs(STATE.scatter - target) < 0.0006) STATE.scatter = target;
        }

        updateRotation(dt);

        // 聚焦照片时压暗场景与底图，把视线留给照片
        const dimTarget = STATE.mode === 'FOCUS' ? 0.3 : 1;
        STATE.dim = damp(STATE.dim, dimTarget, 5.0, dt);

        // 开场镜头轻轻推近
        if (!STATE.userDragging && t < 5.2) {
            const k = 1 - smoothstep(0.0, 4.6, t);
            stage.camera.position.z = (stage.baseCameraZ || 27.5) + 3.4 * k;
        }

        const theme = currentTheme();
        tree.world.updateMatrixWorld(true);
        tree.update({ time: clk, scatter: STATE.scatter, dim: STATE.dim, camera: stage.camera, pixelRatio: stage.pixelRatio, dt, theme });
        photos.update(dt, clk, STATE.scatter, stage.camera);
        snow.update(clk, stage.pixelRatio, 0.9);

        const fwOn = STATE.started && t > FIREWORKS_START && STATE.mode !== 'FOCUS' && STATE.scatter < 0.6;
        fireworks.update(t, dt, fwOn, STATE.mode === 'FOCUS' ? 0.15 : 1, stage.pixelRatio);

        const gProgress = clamp((t - GREETING_START) / GREETING_DUR, 0, 1);
        // 星云散开时把祝福语淡下去，免得和星云叠在一起糊成一片
        const gOpacity = STATE.mode === 'FOCUS' ? 0.16 : 1 - STATE.scatter;
        greeting.update(gProgress, gOpacity);

        // 配色过渡：背景染色随主题平滑变化
        const kt = 1 - Math.exp(-4.2 * dt);
        bgTintCur.x += (theme.bgTint[0] - bgTintCur.x) * kt;
        bgTintCur.y += (theme.bgTint[1] - bgTintCur.y) * kt;
        bgTintCur.z += (theme.bgTint[2] - bgTintCur.z) * kt;
        const cu = stage.composite.uniforms;
        cu.uBgTint.value.copy(bgTintCur);
        cu.uBgGain.value = CONFIG.bgGain * (0.4 + 0.6 * STATE.dim);
        cu.uTime.value = clk;
        updateTreeMask();

        // 树落成瞬间的一下柔光（仪式感的高光时刻）
        const flash = STATE.started && !isDemo
            ? smoothstep(3.45, 3.92, t) * (1 - smoothstep(3.92, 4.9, t)) * 0.32
            : 0;
        flashEl.style.opacity = flash.toFixed(3);

        stage.render();

        if (clk > 0.12) ui.hideLoader();
    }

    requestAnimationFrame(frame);

    // 页面就绪后后台预加载手势模型（不请求摄像头）：用户看幕布/点「轻触点亮」时模型已在下载或就绪
    setTimeout(() => { gestures.preload?.(); }, 250);

    if (autoStart) {
        // 演示 / 自动化：跳过幕布，直接开演
        STATE.started = true;
        STATE.time = 0;
        ui.hideCurtain(true);
        if (isDemo) {
            document.body.classList.add('ui-hidden');
        } else {
            setTimeout(() => { startGestures({ silent: true }); }, 350);
        }
    } else {
        // 正常进入：先看到幕布，点「轻触点亮」后时间线才启动；幕布阶段隐藏顶栏与提示条
        document.body.classList.add('pre-start');
        ui.showCurtain();
    }

    // 调试 / 自动化测试入口
    window.__AURORA = {
        stage, tree, photos, fireworks, greeting, STATE, CONFIG,
        themes: THEMES, setTheme, nextTheme, getTheme: () => THEMES[themeIndex],
        setMode, focusRandom, exitFocus, toggleGestures, startGestures, stopGestures,
        start: startExperience,
        gestureDebug: () => gestures?.debug?.(),
        themeCycle: {
            isOn: () => cycleOn,
            isAvailable: () => cycleAllowed,
            pause: () => setCycle(false, { silent: true }),
            resume: () => setCycle(true, { silent: true }),
            toggle: () => setCycle(!cycleOn, { silent: true }),
            /** 运行时改切换间隔（秒，≥ 2），并恢复轮换 */
            setInterval(sec) {
                const n = Number(sec);
                if (!(n >= 2)) return false;
                cycleInterval = n;
                cycleAllowed = true;
                cycleOn = true;
                cycleTimer = 0;
                ui.setCycleAvailable(true);
                ui.setCycleBtn(true);
                return true;
            },
            /** 运行时改循环顺序（THEMES 的 id 数组，至少 2 个有效 id） */
            setOrder(ids) {
                const next = [];
                for (const id of ids || []) {
                    const i = THEMES.findIndex((th) => th.id === id);
                    if (i >= 0 && !next.includes(i)) next.push(i);
                }
                if (next.length < 2) return false;
                cycleOrder.length = 0;
                cycleOrder.push(...next);
                cycleTimer = 0;
                return true;
            },
            state: () => ({
                on: cycleOn,
                available: cycleAllowed,
                interval: cycleInterval,
                order: cycleOrder.map((i) => THEMES[i].id),
                timer: +cycleTimer.toFixed(2),
                current: THEMES[themeIndex].id,
            }),
        },
    };
}

boot().catch((err) => {
    console.error('[aurora] 启动失败', err);
    const loader = document.getElementById('loader');
    if (loader) {
        const p = loader.querySelector('p');
        if (p) p.textContent = '启动失败：请用本地服务器打开（不要直接双击 index.html），并确认浏览器支持 WebGL 2。';
    }
});
