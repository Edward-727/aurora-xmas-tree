import { CONFIG, STATE } from './config.js';

/**
 * MediaPipe 手势识别。
 * 模型与 wasm 优先用本地 vendor/mediapipe/（离线可用）；手机网络拉不动时自动回退到
 * jsDelivr / GitHub Raw 的同仓库文件，并把下载结果存进 Cache Storage，下次直接秒开。
 *
 * 三种手势靠几何特征区分，互不重叠（阈值见 config.js 的 CONFIG.gestures）：
 *   捏合 PINCH  拇指尖-食指尖贴近（捏合度 < 0.32）且食指弯成拱形，其余三指伸开 / 半弯 / 握拢都可以
 *   握拳 FIST   四指里至少三根弯曲（手指伸展比 ≤ 1.00），或张开度兜底偏低（紧攥拳不会被误当捏合）
 *   张开 OPEN   四指全部伸直、张开度 > 1.65，且拇指没有贴着食指（捏合度 > 0.34）
 * 「捏合 vs 握拳」：握拳时拇指压在食指侧面，拇指尖-食指尖距离实测约 0.89（掌长倍数），
 * 而捏合时只有约 0.08，单靠捏合度就足以分开；所以握拳后再捏合（其余三指仍握拢）也能触发。
 * 实测（MediaPipe 真实关键点）：握拳时四指伸展比 0.62~0.81、张开手掌 1.28~1.34、
 * 捏合时食指 0.87~0.93 而其余三指 1.36~1.42，分界很清楚。
 *
 * 稳定性：每个手势有进入/保持两套阈值（滞回）+ 连续 2 帧确认（约 66ms），
 * 边界处不会来回抖；所有识别失败都只影响手势本身，不影响画面。
 */

// 模型 / wasm 加载源：本地优先，失败依次回退到 CDN（同仓库文件，内容完全一致）
const WASM_BASES = [
    './vendor/mediapipe/wasm',
    'https://cdn.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/wasm',
    'https://fastly.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/wasm',
    'https://raw.githubusercontent.com/Edward-727/aurora-xmas-tree/main/vendor/mediapipe/wasm',
];
// 模型按设备分档：
//  手机：INT8 权重量化版 hand_landmarker_int8.task（4.3MB，gzip 后约 2.9MB；原版 7.8MB / 5.9MB），配 CPU 推理
//        —— 实测关键点平均误差 1.8%~3%，OPEN/FIST/PINCH 判定与原模型一致
//  桌面：原版 hand_landmarker.task，配 GPU 推理，效果完全不变
const MODEL_MOBILE_FILE = 'hand_landmarker_int8.task';
const MODEL_FULL_FILE = 'hand_landmarker.task';
const MODEL_BYTES_MOBILE = 4317754;
const MODEL_BYTES_FULL = 7819105;
const IS_MOBILE = window.matchMedia?.('(pointer: coarse)').matches
    || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');
function modelSources(file) {
    return [
        `./vendor/mediapipe/${file}`,
        `https://cdn.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/${file}`,
        `https://fastly.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/${file}`,
        `https://raw.githubusercontent.com/Edward-727/aurora-xmas-tree/main/vendor/mediapipe/${file}`,
    ];
}
// MediaPipe 的 JS 模块也按需动态加载：本地加载失败不会拖垮整个页面，还能回退 CDN
const MP_SOURCES = [
    '@mediapipe/tasks-vision',
    'https://cdn.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/vision_bundle.mjs',
    'https://fastly.jsdelivr.net/gh/Edward-727/aurora-xmas-tree@main/vendor/mediapipe/vision_bundle.mjs',
    'https://raw.githubusercontent.com/Edward-727/aurora-xmas-tree/main/vendor/mediapipe/vision_bundle.mjs',
];
const CACHE_NAME = 'aurora-gesture-v1';
const FETCH_TIMEOUT = 60000;   // 单个文件下载超时（毫秒）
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

    const avgTipDist = TIPS.reduce((s, t) => s + d(t, 0), 0) / TIPS.length;
    const extensionRatio = avgTipDist / handSize;
    const pinchRatio = d(4, 8) / handSize;

    const pinchTh = prev === 'PINCH' ? cfg.pinchStay : cfg.pinchRatio;
    const fistTh = prev === 'FIST' ? cfg.fistStayExtensionRatio : cfg.fistExtensionRatio;
    const openTh = prev === 'OPEN' ? cfg.openStayExtensionRatio : cfg.openExtensionRatio;

    // 1) 捏合：拇指尖与食指尖贴近 + 食指弯成拱形。
    //    握拳时拇指常会压到食指尖上（捏合度 < 0.32），但此时食指尖折向指根/掌心（弦比小、离手腕近），
    //    用这两个只跟食指自身几何有关的比值把「拇指搭在拳头上」和「真捏合」分开；
    //    其余三指伸开、半弯、握拢都不影响捏合。
    const indexChordRatio = d(5, 8) / Math.max(d(5, 6), 1e-6);
    const indexArch = indexChordRatio > (prev === 'PINCH' ? cfg.pinchIndexChordStay : cfg.pinchIndexChord)
        && fingers[0] > (prev === 'PINCH' ? cfg.pinchIndexExtStay : cfg.pinchIndexExt);
    const pinching = pinchRatio < pinchTh && indexArch;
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
        gesture, handSize, extensionRatio, pinchRatio, indexArch, indexChordRatio,
        fingers, extendedCount, curledCount,
        // 镜像：预览是 scaleX(-1) 的，用户看着预览往右移，树也该往右转
        x: -(lm[9].x - 0.5) * 2,
        y: (lm[9].y - 0.5) * 2,
    };
}

export function createGestures({ video, overlay, onMode, onPinch, onStatus, onDebug, onGesture }) {
    let handLandmarker = null;
    let vision = null;
    let delegateUsed = null;     // 当前模型使用的推理后端：GPU | CPU
    let rebuilding = false;      // 正在从 GPU 降级重建 CPU 模型
    let stream = null;
    let running = false;
    let rafId = 0;
    let lastVideoTime = -1;
    let lastDetectAt = 0;
    let consecutiveErrors = 0;
    let startToken = 0;          // 取消令牌：加载途中被 stop() 时中止启动
    // 手机端降低识别频率（约 30fps），避免每帧推理把渲染拖卡
    const COARSE_POINTER = window.matchMedia?.('(pointer: coarse)').matches;
    const DETECT_MIN_MS = COARSE_POINTER ? 55 : 0;   // 手机最多约 18 次/秒同步推理，给 Three.js 动画让出主线程
    let detectInterval = DETECT_MIN_MS;              // 按单次推理耗时自适应调整，避免检测拖慢画面帧率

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

    // ---- 模型 / wasm 加载（自己下载 + 缓存 + 多源回退，失败可诊断、可重试）----
    let mediaPipe = null;
    let mediaPipePromise = null;
    let modelBlobUrl = null;
    let wasmFileset = null;
    let modelLoadPromise = null;
    const debugInfo = { stage: 'idle', error: null, simd: null, delegate: null, source: null };

    /** 动态加载 MediaPipe 模块：本地 → jsDelivr → GitHub Raw，失败可重试 */
    function loadMediaPipe() {
        if (mediaPipe) return Promise.resolve(mediaPipe);
        if (mediaPipePromise) return mediaPipePromise;
        mediaPipePromise = (async () => {
            let lastErr = null;
            for (const src of MP_SOURCES) {
                try {
                    const mod = await withTimeout(import(/* @vite-ignore */ src), 15000, '模块加载');
                    if (mod?.HandLandmarker && mod?.FilesetResolver) {
                        mediaPipe = mod;
                        return mod;
                    }
                    lastErr = new Error('模块内容不完整');
                } catch (err) {
                    lastErr = err;
                    console.warn(`[gesture] MediaPipe 模块加载失败（${src}），换源重试`, err);
                }
            }
            throw new Error(`识别模块加载失败：${lastErr?.message || '网络错误'}`);
        })().catch((err) => {
            mediaPipePromise = null;
            throw err;
        });
        return mediaPipePromise;
    }

    function withTimeout(promise, ms, label) {
        let timer = 0;
        return Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), ms); }),
        ]).finally(() => clearTimeout(timer));
    }

    // 已知解压后体积（用于并行下载时的综合进度百分比）
    const WASM_BYTES = 8689767;
    let progressCb = null;          // 当前进度回调（预加载时不显示，点击开启后接上）
    function report(text) {
        try { progressCb?.(text); } catch (e) { /* ignore */ }
    }

    function sourceName(url) {
        if (url.startsWith('./')) return 'local';
        if (url.includes('cdn.jsdelivr')) return 'jsdelivr';
        if (url.includes('fastly.jsdelivr')) return 'jsdelivr-fastly';
        if (url.includes('raw.githubusercontent')) return 'github-raw';
        return 'cdn';
    }

    /**
     * 多源竞速下载：同时向多个源发起请求，谁先返回有效响应就用谁，其余立即取消。
     * 手机访问 GitHub Pages 慢时会自动切到更快的 jsDelivr，无需人工干预。
     * 胜出后只要持续有数据就不会超时（每收到一块就续期），真正卡住 60 秒才中止。
     */
    async function fetchRace(urls, onProgress) {
        const ctrls = urls.map(() => new AbortController());
        let winner = -1;
        let res = null;
        await new Promise((resolve, reject) => {
            let failed = 0;
            urls.forEach((url, i) => {
                const timer = setTimeout(() => ctrls[i].abort(), FETCH_TIMEOUT);
                fetch(url, { signal: ctrls[i].signal, mode: 'cors', credentials: 'omit' })
                    .then((r) => {
                        clearTimeout(timer);
                        if (!r.ok) throw new Error(`HTTP ${r.status}`);
                        if (winner >= 0) { try { ctrls[i].abort(); } catch (e) { /* ignore */ } return; }
                        winner = i;
                        res = r;
                        resolve();
                    })
                    .catch((err) => {
                        clearTimeout(timer);
                        if (++failed === urls.length && winner < 0) reject(err);
                    });
            });
        });
        ctrls.forEach((c, i) => { if (i !== winner) { try { c.abort(); } catch (e) { /* ignore */ } } });
        let readTimer = 0;
        const arm = () => {
            clearTimeout(readTimer);
            readTimer = setTimeout(() => { try { ctrls[winner].abort(); } catch (e) { /* ignore */ } }, FETCH_TIMEOUT);
        };
        arm();
        try {
            const reader = res.body?.getReader?.();
            if (!reader) {
                const buf = await res.arrayBuffer();
                onProgress?.(buf.byteLength);
                return { buf, url: urls[winner] };
            }
            const chunks = [];
            let received = 0;
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                arm();
                chunks.push(value);
                received += value.length;
                onProgress?.(received);
            }
            const out = new Uint8Array(received);
            let off = 0;
            for (const c of chunks) { out.set(c, off); off += c.length; }
            return { buf: out.buffer, url: urls[winner] };
        } finally {
            clearTimeout(readTimer);
        }
    }

    /** 前两个源竞速（本地 + jsDelivr），都失败再顺序尝试备用源（fastly / GitHub Raw） */
    async function fetchBest(urls, onProgress) {
        try {
            return await fetchRace(urls.slice(0, 2), onProgress);
        } catch (err) {
            console.warn('[gesture] 竞速源均失败，尝试备用源', err);
        }
        let lastErr = null;
        for (const url of urls.slice(2)) {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    return await fetchRace([url], onProgress);
                } catch (err) {
                    lastErr = err;
                    console.warn(`[gesture] 备用源下载失败（${url}）第 ${attempt + 1} 次`, err);
                }
            }
        }
        throw lastErr || new Error('网络错误');
    }

    async function cacheGet(key) {
        try {
            if (!self.caches) return null;
            const cache = await caches.open(CACHE_NAME);
            const hit = await cache.match(key);
            return hit ? await hit.arrayBuffer() : null;
        } catch (e) { return null; }
    }

    async function cachePut(key, buf, type) {
        try {
            if (!self.caches) return;
            const cache = await caches.open(CACHE_NAME);
            await cache.put(key, new Response(buf.slice(0), { headers: { 'Content-Type': type } }));
        } catch (e) { /* 缓存不可用不影响使用 */ }
    }

    /** 下载手部模型（约 7.8MB）→ Blob URL，供 MediaPipe 读取；成功后写入 Cache Storage */
    async function loadModel(onProgress) {
        if (modelBlobUrl) return modelBlobUrl;
        const file = IS_MOBILE ? MODEL_MOBILE_FILE : MODEL_FULL_FILE;
        const size = IS_MOBILE ? MODEL_BYTES_MOBILE : MODEL_BYTES_FULL;
        const key = `${location.origin}/__aurora_cache/${file}`;
        debugInfo.model = file;
        let buf = await cacheGet(key);
        if (buf) {
            debugInfo.source = debugInfo.source || 'cache';
            onProgress?.(size);
        } else {
            let r;
            try {
                r = await fetchBest(modelSources(file), (n) => onProgress?.(n));
            } catch (err) {
                throw new Error(`模型下载失败：${err?.message || '网络错误'}`);
            }
            buf = r.buf;
            debugInfo.source = sourceName(r.url);
            cachePut(key, buf, 'application/octet-stream');
        }
        modelBlobUrl = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
        return modelBlobUrl;
    }

    /**
     * 下载 wasm loader + wasm 二进制 → 自定义 fileset（Blob URL）。
     * 两个文件都走竞速下载（本地 / jsDelivr），失败自动换备用源，并写入 Cache Storage。
     */
    async function loadWasm(onProgress) {
        if (wasmFileset) return wasmFileset;
        const { FilesetResolver } = await loadMediaPipe();
        let simd = false;
        try {
            if (typeof FilesetResolver.isSimdSupported === 'function') simd = await FilesetResolver.isSimdSupported();
        } catch (e) { /* 老浏览器检测失败就当不支持 */ }
        debugInfo.simd = simd;
        const base = simd ? 'vision_wasm_internal' : 'vision_wasm_nosimd_internal';
        const keyJs = `${location.origin}/__aurora_cache/${base}.js`;
        const keyWasm = `${location.origin}/__aurora_cache/${base}.wasm`;
        let jsBuf = await cacheGet(keyJs);
        let wasmBuf = await cacheGet(keyWasm);
        if (!jsBuf) {
            let r;
            try {
                r = await fetchBest(WASM_BASES.map((d) => `${d}/${base}.js`));
            } catch (err) {
                throw new Error(`识别引擎下载失败：${err?.message || '网络错误'}`);
            }
            jsBuf = r.buf;
            cachePut(keyJs, jsBuf, 'text/javascript');
        }
        if (!wasmBuf) {
            let r;
            try {
                r = await fetchBest(WASM_BASES.map((d) => `${d}/${base}.wasm`), (n) => onProgress?.(n));
            } catch (err) {
                throw new Error(`识别引擎下载失败：${err?.message || '网络错误'}`);
            }
            wasmBuf = r.buf;
            cachePut(keyWasm, wasmBuf, 'application/wasm');
        } else {
            onProgress?.(WASM_BYTES);
        }
        wasmFileset = {
            wasmLoaderPath: URL.createObjectURL(new Blob([jsBuf], { type: 'text/javascript' })),
            wasmBinaryPath: URL.createObjectURL(new Blob([wasmBuf], { type: 'application/wasm' })),
        };
        return wasmFileset;
    }

    /**
     * 加载并初始化识别引擎。
     *  - wasm 与模型并行下载（合并成一个百分比进度），不再串行等待
     *  - 手机端 CPU 优先（更稳，避免 iOS Safari / 低端机 GPU delegate 卡死或崩），桌面端 GPU 优先
     *  - 每次创建都带超时，失败自动尝试另一种后端
     */
    function ensureModel(onProgress) {
        if (handLandmarker) return Promise.resolve();
        if (onProgress) progressCb = onProgress;
        if (modelLoadPromise) return modelLoadPromise;
        modelLoadPromise = (async () => {
            debugInfo.stage = 'module';
            debugInfo.error = null;
            const { HandLandmarker } = await loadMediaPipe();
            debugInfo.stage = 'download';
            const progress = { wasm: 0, model: 0 };
            const modelBytes = IS_MOBILE ? MODEL_BYTES_MOBILE : MODEL_BYTES_FULL;
            const total = WASM_BYTES + modelBytes;
            const onPart = () => {
                const pct = Math.min(99, Math.round(((progress.wasm + progress.model) / total) * 100));
                report(`加载中 ${pct}%`);
            };
            const [fileset, modelUrl] = await Promise.all([
                loadWasm((n) => { progress.wasm = Math.min(WASM_BYTES, n); onPart(); }),
                loadModel((n) => { progress.model = Math.min(modelBytes, n); onPart(); }),
            ]);
            // 手机量化模型走 CPU（GPU 后端不支持该量化模型）；桌面原模型 GPU 优先、失败退 CPU
            const delegates = IS_MOBILE ? ['CPU'] : ['GPU', 'CPU'];
            let lastErr = null;
            for (const delegate of delegates) {
                debugInfo.stage = `init-${delegate}`;
                report(`初始化引擎 ${delegate}…`);
                try {
                    await withTimeout(
                        HandLandmarker.createFromOptions(fileset, {
                            baseOptions: { modelAssetPath: modelUrl, delegate },
                            runningMode: 'VIDEO',
                            numHands: 1,
                        }).then((lm) => { handLandmarker = lm; delegateUsed = delegate; }),
                        delegate === 'GPU' ? 15000 : 30000,
                        `${delegate} 初始化`,
                    );
                    debugInfo.stage = 'ready';
                    debugInfo.delegate = delegate;
                    return;
                } catch (err) {
                    lastErr = err;
                    console.warn(`[gesture] ${delegate} 推理不可用，尝试下一方案`, err);
                }
            }
            throw new Error(`识别引擎初始化失败：${lastErr?.message || '未知错误'}`);
        })().catch((err) => {
            debugInfo.stage = 'error';
            debugInfo.error = err?.message || String(err);
            modelLoadPromise = null;   // 失败后允许下次点击重试
            throw err;
        });
        return modelLoadPromise;
    }

    /** 页面就绪后后台预加载模型（不请求摄像头）：点「轻触点亮」时往往已下载好或接近就绪 */
    function preload() {
        if (handLandmarker || modelLoadPromise) return;
        ensureModel().catch((err) => console.warn('[gesture] 预加载失败，点击开启时会重试', err));
    }

    function releaseStream() {
        if (stream) {
            stream.getTracks().forEach((t) => t.stop());
            stream = null;
        }
        video.srcObject = null;
    }

    /**
     * 开启摄像头与识别循环。
     * 返回 { ok: true } 或 { ok: false, reason }，reason 用于界面给出可操作的提示：
     *   'unsupported' | 'embedded' | 'inapp' | 'denied' | 'notfound' | 'busy' | 'model' | 'unknown' | 'insecure'
     *
     * 顺序很关键：getUserMedia 必须在用户点击的同步调用栈里立刻发起。
     * iOS Safari 要求摄像头授权由用户手势触发，如果先 await 模型加载（25MB，手机要好几秒）
     * 再调 getUserMedia，用户手势已过期，会直接抛 NotAllowedError —— 表现就是「手机上打不开手势」。
     * 所以这里同步发起 getUserMedia，同时并行加载模型，摄像头权限框和预览会立刻出现。
     */
    async function start() {
        if (running) return { ok: true };
        const token = ++startToken;
        const embedded = window.self !== window.top;
        // 手机通过局域网 http://192.168.x.x 访问时不是安全上下文，浏览器直接禁用摄像头
        if (!window.isSecureContext) {
            onStatus('http 地址下浏览器禁用摄像头 · 鼠标/触屏仍可操作');
            return { ok: false, reason: 'insecure' };
        }
        // 内置浏览器（微信 iOS 14.3+ / 安卓 XWeb 等）也允许直接尝试开启；只在拿不到 getUserMedia 接口时才提示换浏览器
        const isInAppBrowser = /MicroMessenger|QQ\/|Weibo|DingTalk|AlipayClient/i.test(navigator.userAgent || '');
        if (!navigator.mediaDevices?.getUserMedia) {
            // 内嵌 iframe 未授予 camera 权限策略时，Chrome 会直接拿掉 mediaDevices
            if (isInAppBrowser) {
                onStatus('当前内置浏览器未开放摄像头 · 请用右上角「···」在浏览器打开');
                return { ok: false, reason: 'inapp', inapp: true };
            }
            onStatus(embedded ? '内嵌窗口不支持摄像头 · 鼠标仍可操作' : '此浏览器不支持摄像头 · 鼠标仍可操作');
            return { ok: false, reason: embedded ? 'embedded' : 'unsupported', inapp: isInAppBrowser };
        }

        // ① 同步发起 getUserMedia（不 await 任何东西，保证还在点击手势的调用栈里）
        onStatus('正在请求摄像头权限…');
        const streamPromise = navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 640 },
                height: { ideal: 480 },
                frameRate: { ideal: 30 },
                facingMode: { ideal: 'user' },
            },
            audio: false,
        }).catch((err) => {
            // 部分微信 X5 内核对约束挑剔：约束不满足（非权限拒绝）时立刻放宽约束重试一次
            if (err?.name === 'OverconstrainedError') {
                return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
            }
            throw err;
        });
        // ② 并行加载模型（进度实时写到小窗状态）；失败结果先捕获，等摄像头结果出来后再统一处理
        const modelPromise = ensureModel((text) => {
            if (token === startToken) onStatus(text);
        }).then(() => null, (err) => err || new Error('model'));

        // ③ 先等摄像头：失败时给出具体原因
        try {
            stream = await streamPromise;
        } catch (err) {
            modelPromise.then(() => {});   // 模型仍会在后台加载完并缓存，下次点击更快
            console.warn('[gesture] 摄像头不可用', err);
            const name = err?.name || '';
            let reason = 'unknown';
            if (name === 'NotAllowedError' || name === 'SecurityError') reason = embedded ? 'embedded' : 'denied';
            else if (name === 'NotFoundError' || name === 'OverconstrainedError') reason = 'notfound';
            else if (name === 'NotReadableError' || name === 'AbortError') reason = 'busy';
            onStatus(reason === 'denied' || reason === 'embedded' ? '摄像头未授权 · 触屏仍可操作' : '摄像头不可用 · 触屏仍可操作');
            return { ok: false, reason, inapp: isInAppBrowser };
        }

        // ④ 摄像头一到立刻播放预览（iOS 上 video.play 也尽量贴近用户手势）
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        // play() 一般很快返回；个别浏览器可能长时间挂起，最多等 2 秒就继续，不让启动卡死
        try { await Promise.race([video.play().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]); } catch (e) { /* ignore */ }

        // ⑤ 再等模型加载（此时摄像头预览已出现，小窗状态会显示下载/初始化进度）
        const modelErr = await modelPromise;
        if (token !== startToken) {          // 加载途中被 stop()
            releaseStream();
            return { ok: false, reason: 'cancelled' };
        }
        if (modelErr) {
            console.warn('[gesture] 模型加载失败', modelErr);
            releaseStream();
            onStatus('手势模型加载失败 · 检查网络后重试');
            return { ok: false, reason: 'model', detail: String(modelErr.message || modelErr).slice(0, 90) };
        }
        if (video.paused) {
            try { await video.play(); } catch (e) { /* ignore */ }
        }

        running = true;
        resetTracking();
        lastVideoTime = -1;
        lastDetectAt = 0;
        consecutiveErrors = 0;
        onStatus('摄像头已开启，伸手试试');
        loop();
        return { ok: true };
    }

    function stop() {
        startToken++;
        running = false;
        cancelAnimationFrame(rafId);
        releaseStream();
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

        // 拇指尖 + 捏合连线：只在食指呈捏合拱形时画粉色连线；握拳时保持金色拇指点，不再误显捏合
        const pr = info ? info.pinchRatio : 9;
        if (pr < 0.62 && (!info || info.indexArch)) {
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

    /** GPU 推理连续出错时自动降级到 CPU（部分手机 / iOS Safari 上 GPU delegate 创建成功但推理会抛错） */
    async function degradeToCpu() {
        if (rebuilding || delegateUsed !== 'GPU') return;
        rebuilding = true;
        try {
            console.warn('[gesture] GPU 推理连续失败，切换为 CPU 模式');
            handLandmarker?.close?.();
            handLandmarker = null;
            delegateUsed = null;
            const { HandLandmarker } = await loadMediaPipe();
            const fileset = wasmFileset || await loadWasm();
            const modelUrl = modelBlobUrl || await loadModel();
            await withTimeout(
                HandLandmarker.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' },
                    runningMode: 'VIDEO',
                    numHands: 1,
                }).then((lm) => { handLandmarker = lm; delegateUsed = 'CPU'; }),
                30000,
                'CPU 初始化',
            );
            consecutiveErrors = 0;
            lastVideoTime = -1;
            onStatus('已切换 CPU 识别模式');
        } catch (err) {
            console.warn('[gesture] 切换 CPU 失败', err);
        } finally {
            rebuilding = false;
        }
    }

    function loop() {
        if (!running) return;
        // rAF 排在最前：detectForVideo 抛错时循环也不会断
        rafId = requestAnimationFrame(loop);

        if (!handLandmarker || rebuilding || !video) return;
        const now = performance.now();
        // 微信 / 手机浏览器偶发自动暂停视频流：节流尝试恢复播放（不阻塞主循环）
        if (video.paused && stream && !video.ended) {
            if (!loop._lastPlayTry || now - loop._lastPlayTry > 1500) {
                loop._lastPlayTry = now;
                video.play().catch(() => {});
            }
        }
        if (video.readyState < 2) return;
        if (now - lastDetectAt < detectInterval) return;   // 手机端自适应限制识别频率，避免拖卡渲染
        const sameFrame = video.currentTime === lastVideoTime;
        // 正常按新帧去重；部分手机浏览器（尤其部分 WebView）直播流 currentTime 偶发不更新，按间隔兜底检测
        const fallbackMs = Math.max(120, detectInterval);
        if (sameFrame && now - lastDetectAt < fallbackMs) return;
        lastVideoTime = video.currentTime;
        lastDetectAt = now;

        try {
            const t0 = performance.now();
            processResult(handLandmarker.detectForVideo(video, now));
            const cost = performance.now() - t0;
            if (COARSE_POINTER) {
                // 目标让识别推理最多占用约 32% 主线程时间（其余留给 60fps 动画），间隔平滑收敛在 55~95ms
                const targetPeriod = Math.min(95, Math.max(DETECT_MIN_MS, cost / 0.32));
                detectInterval = detectInterval * 0.7 + targetPeriod * 0.3;
            }
            consecutiveErrors = 0;
        } catch (err) {
            consecutiveErrors++;
            if (consecutiveErrors === Math.ceil(ERROR_LIMIT / 3) && delegateUsed === 'GPU') {
                degradeToCpu();
            } else if (consecutiveErrors === ERROR_LIMIT) {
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

        // 松开后重新上膛：拇指食指分开超过 pinchRelease，或已稳定进入握拳（不再处于捏合姿态），下一次捏合都算「再捏一张」
        if (info.pinchRatio > g.pinchRelease || (candidate === 'FIST' && candidateCount >= g.confirmFrames)) {
            pinchArmed = true;
        }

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

    return {
        start,
        stop,
        preload,
        isRunning: () => running,
        debug: () => ({ ...debugInfo, delegateUsed, running }),
    };
}
