import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { CONFIG, STATE } from './config.js';

/**
 * MediaPipe 手势识别。
 * 模型与 wasm 全部在本地 vendor/mediapipe/ 下，不访问外网，离线可用。
 *
 * 三种手势靠几何特征区分，互不重叠（阈值见 config.js 的 CONFIG.gestures）：
 *   捏合 PINCH  拇指尖-食指尖贴近（捏合度 < 0.28），且中指/无名指/小指至少两根伸直
 *   握拳 FIST   四指里至少三根弯曲（手指伸展比 ≤ 1.00），或张开度兜底偏低
 *   张开 OPEN   四指全部伸直、张开度 > 1.65，且拇指没有贴着食指（捏合度 > 0.34）
 * 「捏合 vs 握拳」是以前最容易混的地方：握拳时拇指也常贴着食指，所以现在捏合必须同时满足
 * 「其余三指伸开」，握拳必须「四指弯曲」——两种姿势不会再互相触发。
 * 实测（MediaPipe 真实关键点）：握拳时四指伸展比 0.62~0.81、张开手掌 1.28~1.34、
 * 捏合时食指 0.87~0.93 而其余三指 1.36~1.42，分界很清楚。
 *
 * 稳定性：每个手势有进入/保持两套阈值（滞回）+ 连续 2 帧确认（约 66ms），
 * 边界处不会来回抖；所有识别失败都只影响手势本身，不影响画面。
 */

const WASM_PATH = './vendor/mediapipe/wasm';
const MODEL_PATH = './vendor/mediapipe/hand_landmarker.task';
const ERROR_LIMIT = 30;
const NONE_RESET_FRAMES = 4;   // 连续 4 帧认不出手势才清空候选（容忍偶尔掉帧）

const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
];

/** 每根手指的关节索引：[MCP, PIP, TIP]，顺序：食指 / 中指 / 无名指 / 小指 */
const FINGERS = [
    [5, 6, 8],
    [9, 10, 12],
    [13, 14, 16],
    [17, 18, 20],
];
const TIPS = [8, 12, 16, 20];

const GESTURE_LABEL = {
    FIST: '✊ 握拳 · 聚成树',
    OPEN: '🖐 张开 · 星云',
    PINCH: '🤏 捏合 · 看照片',
    NONE: '已看到手 · 握拳 / 张开 / 捏合',
};

/** 骨架颜色（RGB 字符串，供 rgba 拼接）：按识别出的手势变色，一眼能看出识别成了什么 */
const GESTURE_COLOR = {
    FIST: '255, 200, 96',
    OPEN: '120, 216, 255',
    PINCH: '255, 148, 190',
    NONE: '176, 192, 216',
};

/**
 * 纯函数：根据 21 个手部关键点判定手势（便于单独测试）。
 * @param lm      21 个归一化关键点（MediaPipe 输出）
 * @param cfg     CONFIG.gestures
 * @param aspect  视频宽 / 高：MediaPipe 的 x 按画面宽归一化、y 按高归一化，
 *                不校正的话横向距离会被压扁，捏合/伸直的比值会随画面比例漂移
 * @param prev    当前已确认的手势：处于同一手势时用更宽松的保持阈值（滞回）
 */
export function classify(lm, cfg = CONFIG.gestures, aspect = 4 / 3, prev = 'NONE') {
    const p = lm.map((q) => ({ x: q.x * aspect, y: q.y }));
    const d = (a, b) => Math.hypot(p[a].x - p[b].x, p[a].y - p[b].y);

    const handSize = d(0, 9);
    if (handSize < cfg.minHandSize) {
        return {
            gesture: 'NONE', handSize, extensionRatio: 0, pinchRatio: 9,
            fingers: [0, 0, 0, 0], extendedCount: 0, curledCount: 0, x: 0, y: 0,
        };
    }

    // 每根手指的伸展比 = 指尖到手腕 / 指节到手腕：伸直远大于 1，弯曲小于 1
    const fingers = FINGERS.map(([, pip, tip]) => d(tip, 0) / Math.max(d(pip, 0), 1e-6));
    const staying = prev === 'FIST' || prev === 'OPEN' || prev === 'PINCH';
    const extTh = staying ? cfg.fingerExtendedStay : cfg.fingerExtended;
    const curlTh = staying ? cfg.fingerCurledStay : cfg.fingerCurled;
    const extended = fingers.map((r) => r >= extTh);
    const curled = fingers.map((r) => r <= curlTh);
    const extendedCount = extended.filter(Boolean).length;
    const curledCount = curled.filter(Boolean).length;
    const othersExtended = (extended[1] ? 1 : 0) + (extended[2] ? 1 : 0) + (extended[3] ? 1 : 0);

    const avgTipDist = TIPS.reduce((s, t) => s + d(t, 0), 0) / TIPS.length;
    const extensionRatio = avgTipDist / handSize;
    const pinchRatio = d(4, 8) / handSize;

    const pinchTh = prev === 'PINCH' ? cfg.pinchStay : cfg.pinchRatio;
    const fistTh = prev === 'FIST' ? cfg.fistStayExtensionRatio : cfg.fistExtensionRatio;
    const openTh = prev === 'OPEN' ? cfg.openStayExtensionRatio : cfg.openExtensionRatio;

    // 1) 捏合：拇指尖与食指尖贴近，其余三指至少两根伸开
    const pinching = pinchRatio < pinchTh && othersExtended >= (prev === 'PINCH' ? 1 : 2);
    // 2) 握拳：至少三指弯曲，或张开度兜底偏低
    const fisting = !pinching && (curledCount >= 3 || extensionRatio < fistTh);
    // 3) 张开：四指全部伸直（食指也伸直 —— 捏合时食指是弯的，这一条把两者彻底分开）、
    //    张开度够大、拇指没贴着食指
    const opening = !pinching && !fisting
        && extendedCount >= 4
        && extensionRatio > openTh
        && pinchRatio > cfg.openThumbMin;

    let gesture = 'NONE';
    if (pinching) gesture = 'PINCH';
    else if (fisting) gesture = 'FIST';
    else if (opening) gesture = 'OPEN';

    return {
        gesture, handSize, extensionRatio, pinchRatio,
        fingers, extendedCount, curledCount,
        // 镜像：预览是 scaleX(-1) 的，用户看着预览往右移，树也该往右转
        x: -(lm[9].x - 0.5) * 2,
        y: (lm[9].y - 0.5) * 2,
    };
}

export function createGestures({ video, overlay, onMode, onPinch, onStatus, onDebug, onGesture }) {
    let handLandmarker = null;
    let stream = null;
    let running = false;
    let rafId = 0;
    let lastVideoTime = -1;
    let consecutiveErrors = 0;

    // ---- 判定状态 ----
    let pinchArmed = true;       // 捏合锁：触发一次后需松开（捏合度 > pinchRelease）才重新上膛
    let lastPinchAt = 0;         // 上一次捏合触发时间（冷却用）
    let candidate = 'NONE';      // 当前正在确认的手势
    let candidateCount = 0;      // 候选手势连续命中的帧数
    let noneStreak = 0;          // 连续认不出手势的帧数
    let committed = 'NONE';      // 最近一次确认生效的手势（滞回基准）
    let focusExitCount = 0;      // 看照片时「五指张开」连续命中的帧数

    function resetTracking() {
        pinchArmed = true;
        candidate = 'NONE';
        candidateCount = 0;
        noneStreak = 0;
        committed = 'NONE';
        focusExitCount = 0;
    }

    async function ensureModel() {
        if (handLandmarker) return;
        onStatus('正在加载手势模型…');
        const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
        const options = (delegate) => ({
            baseOptions: { modelAssetPath: MODEL_PATH, delegate },
            runningMode: 'VIDEO',
            numHands: 1,
        });
        try {
            handLandmarker = await HandLandmarker.createFromOptions(vision, options('GPU'));
        } catch (err) {
            console.warn('[gesture] GPU 推理不可用，改用 CPU', err);
            handLandmarker = await HandLandmarker.createFromOptions(vision, options('CPU'));
        }
    }

    /**
     * 开启摄像头与识别循环。
     * 返回 { ok: true } 或 { ok: false, reason }，reason 用于界面给出可操作的提示：
     *   'unsupported' | 'embedded' | 'denied' | 'notfound' | 'busy' | 'model' | 'unknown' | 'insecure'
     */
    async function start() {
        if (running) return { ok: true };
        const embedded = window.self !== window.top;
        // 手机通过局域网 http://192.168.x.x 访问时不是安全上下文，浏览器直接禁用摄像头
        if (!window.isSecureContext) {
            onStatus('http 地址下浏览器禁用摄像头 · 鼠标/触屏仍可操作');
            return { ok: false, reason: 'insecure' };
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            // 内嵌 iframe 未授予 camera 权限策略时，Chrome 会直接拿掉 mediaDevices
            onStatus(embedded ? '内嵌窗口不支持摄像头 · 鼠标仍可操作' : '此浏览器不支持摄像头 · 鼠标仍可操作');
            return { ok: false, reason: embedded ? 'embedded' : 'unsupported' };
        }

        // 浏览器已明确拦截摄像头时不必先等模型加载，直接给出原因
        try {
            const perm = await navigator.permissions.query({ name: 'camera' });
            if (perm.state === 'denied') {
                onStatus('摄像头权限被拦截 · 鼠标仍可操作');
                return { ok: false, reason: embedded ? 'embedded' : 'denied' };
            }
        } catch (e) { /* Safari 等不支持查询 camera 权限，继续走 getUserMedia */ }

        try {
            await ensureModel();
        } catch (err) {
            console.warn('[gesture] 模型加载失败', err);
            onStatus('手势模型加载失败 · 鼠标仍可操作');
            return { ok: false, reason: 'model' };
        }

        try {
            stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    width: { ideal: 640 },
                    height: { ideal: 480 },
                    frameRate: { ideal: 30 },
                    facingMode: 'user',
                },
                audio: false,
            });
        } catch (err) {
            console.warn('[gesture] 摄像头不可用', err);
            const name = err?.name || '';
            let reason = 'unknown';
            if (name === 'NotAllowedError' || name === 'SecurityError') reason = embedded ? 'embedded' : 'denied';
            else if (name === 'NotFoundError' || name === 'OverconstrainedError') reason = 'notfound';
            else if (name === 'NotReadableError' || name === 'AbortError') reason = 'busy';
            onStatus(reason === 'denied' || reason === 'embedded' ? '摄像头未授权 · 鼠标仍可操作' : '摄像头不可用 · 鼠标仍可操作');
            return { ok: false, reason };
        }
        video.srcObject = stream;
        video.muted = true;
        video.playsInline = true;
        await video.play().catch(() => {});
        running = true;
        resetTracking();
        lastVideoTime = -1;
        consecutiveErrors = 0;
        onStatus('摄像头已开启，伸手试试');
        loop();
        return { ok: true };
    }

    function stop() {
        running = false;
        cancelAnimationFrame(rafId);
        if (stream) {
            stream.getTracks().forEach((t) => t.stop());
            stream = null;
        }
        video.srcObject = null;
        STATE.hand.detected = false;
        resetTracking();
        clearOverlay();
        onStatus('摄像头已关闭');
        onDebug('');
        onGesture?.('NONE', null);
    }

    function clearOverlay() {
        if (!overlay) return;
        const ctx = overlay.getContext('2d');
        ctx.clearRect(0, 0, overlay.width, overlay.height);
    }

    /** 画骨架：按当前识别的手势变色；伸直/弯曲的指尖分开着色；拇指食指贴近时画出捏合连线 */
    function drawOverlay(lm, info, gesture) {
        if (!overlay) return;
        const ctx = overlay.getContext('2d');
        const w = overlay.width, h = overlay.height;
        ctx.clearRect(0, 0, w, h);
        if (!lm) return;

        const rgb = GESTURE_COLOR[gesture] || GESTURE_COLOR.NONE;
        const X = (i) => lm[i].x * w;
        const Y = (i) => lm[i].y * h;

        // 骨架连线
        ctx.lineWidth = 2;
        ctx.strokeStyle = `rgba(${rgb}, 0.9)`;
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
            ctx.moveTo(X(a), Y(a));
            ctx.lineTo(X(b), Y(b));
        }
        ctx.stroke();

        // 关节
        ctx.fillStyle = `rgba(${rgb}, 0.95)`;
        for (let i = 0; i < lm.length; i++) {
            if (TIPS.includes(i)) continue;
            ctx.beginPath();
            ctx.arc(X(i), Y(i), 2.2, 0, Math.PI * 2);
            ctx.fill();
        }

        // 四指指尖：伸直 = 实心亮绿，弯曲 = 暗灰小点
        for (let k = 0; k < TIPS.length; k++) {
            const tip = TIPS[k];
            const isExt = info ? info.fingers[k] >= CONFIG.gestures.fingerExtendedStay : false;
            ctx.beginPath();
            ctx.arc(X(tip), Y(tip), isExt ? 3.8 : 2.4, 0, Math.PI * 2);
            ctx.fillStyle = isExt ? 'rgba(150, 255, 170, 0.95)' : 'rgba(150, 160, 180, 0.55)';
            ctx.fill();
        }

        // 拇指尖 + 捏合连线：越接近触发越亮越粗
        const pr = info ? info.pinchRatio : 9;
        if (pr < 0.62) {
            const a = Math.max(0, Math.min(1, (0.62 - pr) / 0.34));
            ctx.strokeStyle = `rgba(255, 148, 190, ${0.35 + 0.65 * a})`;
            ctx.lineWidth = 1.5 + 2.5 * a;
            ctx.beginPath();
            ctx.moveTo(X(4), Y(4));
            ctx.lineTo(X(8), Y(8));
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(X(4), Y(4), 4.2, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255, 148, 190, ${0.55 + 0.45 * a})`;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(X(8), Y(8), 4.2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            ctx.arc(X(4), Y(4), 3.4, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255, 210, 140, 0.9)';
            ctx.fill();
        }
    }

    function loop() {
        if (!running) return;
        // rAF 排在最前：detectForVideo 抛错时循环也不会断
        rafId = requestAnimationFrame(loop);

        if (!handLandmarker || !video || video.readyState < 2) return;
        if (video.currentTime === lastVideoTime) return;
        lastVideoTime = video.currentTime;

        try {
            processResult(handLandmarker.detectForVideo(video, performance.now()));
            consecutiveErrors = 0;
        } catch (err) {
            if (++consecutiveErrors === ERROR_LIMIT) {
                console.warn('[gesture] 连续识别失败，降级为鼠标操作', err);
                onStatus('手势识别异常 · 鼠标仍可操作');
            }
        }
    }

    function processResult(result) {
        const lm = result?.landmarks?.[0];
        if (!lm) {
            STATE.hand.detected = false;
            resetTracking();
            clearOverlay();
            onStatus('未检测到手 · 把手放进画面');
            onDebug('—');
            onGesture?.('NONE', null);
            return;
        }

        const g = CONFIG.gestures;
        const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
        const info = classify(lm, g, aspect, committed);

        // 手太小（人离得远或识别不稳）时不写坐标，避免 SCATTER 下视角被甩飞
        if (info.handSize < g.minHandSize) {
            STATE.hand.detected = false;
            clearOverlay();
            onStatus('手离镜头太远 · 靠近一点');
            onGesture?.('NONE', null);
            return;
        }

        STATE.hand.detected = true;
        STATE.hand.x = info.x;
        STATE.hand.y = info.y;

        // ---- 连续帧确认：候选手势连中 confirmFrames 帧才生效；中间偶尔掉帧不打断 ----
        if (info.gesture === 'NONE') {
            noneStreak++;
            if (noneStreak > NONE_RESET_FRAMES) {
                candidate = 'NONE';
                candidateCount = 0;
                committed = 'NONE';
                focusExitCount = 0;
            }
        } else {
            noneStreak = 0;
            if (info.gesture === candidate) {
                candidateCount++;
            } else {
                candidate = info.gesture;
                candidateCount = 1;
                focusExitCount = 0;
            }
        }

        // 松开后重新上膛：拇指食指分开超过 pinchRelease，下一次捏合才算「再捏一张」
        if (info.pinchRatio > g.pinchRelease) pinchArmed = true;

        const now = performance.now();
        if (candidate !== 'NONE' && candidateCount >= g.confirmFrames) {
            if (candidate === 'FIST') {
                committed = 'FIST';
                focusExitCount = 0;
                onMode('TREE');
            } else if (candidate === 'OPEN') {
                if (STATE.mode === 'FOCUS') {
                    // 看照片时只认「五指明显张开并保持」，松一下手指不会把照片弹走
                    const wide = info.extensionRatio > g.focusExitExtension
                        && info.extendedCount >= 4
                        && info.pinchRatio > g.focusExitThumb;
                    focusExitCount = wide ? focusExitCount + 1 : 0;
                    if (focusExitCount >= g.focusExitFrames) {
                        committed = 'OPEN';
                        focusExitCount = 0;
                        onMode('SCATTER');
                    }
                } else {
                    committed = 'OPEN';
                    onMode('SCATTER');
                }
            } else if (candidate === 'PINCH') {
                if (pinchArmed && now - lastPinchAt > g.pinchCooldown) {
                    pinchArmed = false;
                    lastPinchAt = now;
                    committed = 'PINCH';
                    onPinch();
                }
            }
        }

        drawOverlay(lm, info, candidate);

        let label = GESTURE_LABEL[candidate];
        if (candidate === 'PINCH' && STATE.mode === 'FOCUS') {
            label = pinchArmed ? '🤏 再捏合 · 换一张' : '🤏 松开手指再捏 · 换一张';
        } else if (candidate === 'OPEN' && STATE.mode === 'FOCUS') {
            label = '🖐 张开 · 收回照片';
        }
        onStatus(label);
        onGesture?.(candidate, info);
        onDebug(
            `握拳度 ${info.extensionRatio.toFixed(2)} · 捏合度 ${info.pinchRatio.toFixed(2)}`
            + ` · 伸直 ${info.extendedCount}/4 · 弯曲 ${info.curledCount}/4`
            + ` · 指 ${info.fingers.map((r) => r.toFixed(1)).join(' ')}`
        );
    }

    return { start, stop, isRunning: () => running };
}
