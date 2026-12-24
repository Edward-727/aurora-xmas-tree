/**
 * 全局配置与运行时状态。
 * 调效果基本只改这一个文件：树的大小、相机、粒子数量、手势阈值、Bloom。
 */

export const CONFIG = {
    tree: {
        height: 12.0,
        radius: 4.3,           // 树底半径（r4 算法：244 r4 单位 × U）
    },

    camera: {
        fov: 38,
        // 相机略偏左，让树轴落在画宽 53.66% 处（与 r4 构图一致，给左侧手写祝福留位置）
        x: -1.23,
        y: 4.9,
        z: 27.5,
        targetX: -1.23,
        targetY: 4.6,
        minDistance: 19,
        maxDistance: 40,
    },

    /**
     * 粒子密度按设备能力分档，可用 ?quality=high|medium|low 强制指定。
     * keep 控制 r4 轮生枝的细分密度（满值约 59 万针叶 + 13 万霜花，这里按档位抽样）。
     */
    quality: {
        high:   { keep: 0.70, laceKeep: 0.62, fireKeep: 1.0,  ribbon: 1.0,  dust: 1800, snow: 900, pixelRatio: 2,   msaa: 4 },
        medium: { keep: 0.42, laceKeep: 0.40, fireKeep: 0.75, ribbon: 0.78, dust: 1200, snow: 600, pixelRatio: 1.5, msaa: 0 },
        low:    { keep: 0.30, laceKeep: 0.28, fireKeep: 0.6,  ribbon: 0.65, dust: 800,  snow: 400, pixelRatio: 1.25, msaa: 0 },
    },

    photos: {
        max: 12,
        placeholder: 8,
        goldenAngle: 2.399963229728653,
        focusDistance: 7.6,
        focusScale: 2.05,
        orbitGap: 2.45,         // 照片螺旋离树身表面的距离
        scale: 0.74,            // 拍立得整体缩放（别挡住树）
    },

    /**
     * 手势阈值（js/gestures.js 的 classify 使用）。
     * 「手指伸展比」= 指尖到手腕的距离 / 指节(PIP)到手腕的距离（按视频宽高校正过）：
     *   伸直 ≈ 1.25~1.40，半弯 ≈ 1.0~1.15，握紧 ≈ 0.75~0.90。
     * 「张开度」= 四指指尖到手腕的平均距离 / 掌长(手腕→中指指根)。
     * 「捏合度」= 拇指尖到食指尖的距离 / 掌长。
     * 每个手势都有「进入阈值」和更宽松的「保持阈值」，配合连续帧确认，边界处不会来回跳。
     */
    gestures: {
        // 单指伸直 / 弯曲
        fingerExtended: 1.18,       // 进入判定：伸展比 ≥ 此值算伸直
        fingerExtendedStay: 1.10,   // 保持判定（已处于张开/捏合时更宽容）
        fingerCurled: 1.00,         // 进入判定：伸展比 ≤ 此值算弯曲
        fingerCurledStay: 1.06,     // 保持判定（已处于握拳时更宽容）
        // 捏合：拇指尖-食指尖贴近，且食指弯成拱形（不能攥死在拳心里）
        // （实测紧攥拳哪怕拇指压在食指尖上，食指弦比 < 1.1、伸展比 < 0.8；捏合拱形分别 > 1.2 / > 0.85）
        pinchRatio: 0.32,           // 进入：拇指尖与食指尖贴近到 0.32 以内
        pinchStay: 0.40,            // 保持：已处于捏合时更宽容
        pinchIndexChord: 1.20,      // 进入：食指根到指尖弦长 d(5,8) ÷ 食指近节骨长 d(5,6) 需大于此值
        pinchIndexChordStay: 1.15,  // 保持：已在捏合时的弦比阈值
        pinchIndexExt: 0.85,        // 进入：食指尖离手腕 d(8,0) ÷ PIP 离手腕 d(6,0) 需大于此值（排除收拢握拳）
        pinchIndexExtStay: 0.82,    // 保持：已在捏合时的伸展比阈值
        pinchRelease: 0.58,         // 松开超过此值重新上膛，下一次捏合才算「再捏一张」
        pinchCooldown: 420,         // 两次捏合之间的最短间隔（毫秒）
        // 握拳：四指里至少三根弯曲，或张开度低于兜底阈值
        fistExtensionRatio: 1.42,
        fistStayExtensionRatio: 1.55,
        // 张开：四指全部伸直、张开度足够，且拇指没有贴着食指
        openExtensionRatio: 1.65,
        openStayExtensionRatio: 1.55,
        openThumbMin: 0.34,         // 张开时捏合度至少要大于此值（排除捏合被当成张开）
        // 看照片时收回：必须是「四指都伸直、张开度够大」保持若干帧，避免松一下手指照片就被弹走
        focusExitExtension: 1.68,
        focusExitThumb: 0.34,
        focusExitFrames: 5,
        confirmFrames: 2,           // 候选手势连续命中 2 帧（约 66ms）才生效
        minHandSize: 0.02,          // 手太小（太远）时忽略，避免抖动
    },

    bloom: {
        strength: 0.62,
        radius: 0.62,
        threshold: 0.56,        // 高于拍立得纸面亮度，照片不会被泛光洗白
    },

    scatterRate: 1.85,          // 树 <-> 星云 的过渡速度
    exposure: 1.0,
    bgGain: 0.30,               // 底图亮度（压暗成午夜蓝，让粒子树跳出来）

    /**
     * 配色自动轮换（主循环在 main.js）：
     *  - order     循环顺序（THEMES 里的 id 数组）；少于 2 个有效 id 时回退为 THEMES 定义顺序
     *  - interval  切换间隔（秒）；开场「星落成树」结束后再等 startDelay 秒才开始计时
     *  - 运行时：顶栏「自动」按钮或 P 键暂停 / 恢复；URL 参数 ?cycle=秒（0 或 off 关闭）、
     *            ?cycleOrder=ice,emerald,violet 可覆盖间隔与顺序
     *  - 切换走 setTheme(silent)，树体色相 / 背景染色沿用阻尼过渡，不会硬切
     */
    themeCycle: {
        enabled: true,
        interval: 12,
        startDelay: 1.5,
        order: ['ice', 'emerald', 'teal', 'violet', 'rose', 'amber'],
    },
};

/**
 * 配色主题：页面里点「配色」按钮或按 C 循环切换。
 *  bodyHue / lightHue   绕灰轴旋转色相的角度（度）：0 为原始冰蓝 / 暖金
 *  bodyTint / lightTint 整体染色倍率（RGB）
 *  bgTint               背景图染色倍率（RGB）
 *  dot                  顶栏按钮上的色点
 */
export const THEMES = [
    { id: 'ice',     name: '冰蓝 · 鎏金', short: '冰蓝', dot: '#8fd0ff', bodyHue: 0,    bodyTint: [1.00, 1.00, 1.00], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [0.84, 0.90, 1.14] },
    { id: 'emerald', name: '翡翠 · 极光', short: '翡翠', dot: '#5fe3a1', bodyHue: -72,  bodyTint: [0.96, 1.05, 0.98], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [0.78, 1.00, 0.92] },
    { id: 'teal',    name: '极光 · 青蓝', short: '青蓝', dot: '#5fd8e6', bodyHue: -44,  bodyTint: [0.93, 1.03, 1.03], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [0.74, 0.98, 1.12] },
    { id: 'violet',  name: '紫晶 · 星河', short: '紫晶', dot: '#b58cff', bodyHue: 54,   bodyTint: [1.00, 0.95, 1.07], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [1.00, 0.72, 1.30] },
    { id: 'rose',    name: '绯樱 · 玫瑰', short: '绯樱', dot: '#ff8fb8', bodyHue: 112,  bodyTint: [1.06, 0.94, 1.00], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [1.16, 0.78, 1.12] },
    { id: 'amber',   name: '琥珀 · 暖金', short: '琥珀', dot: '#ffc45c', bodyHue: -168, bodyTint: [1.06, 1.00, 0.92], lightHue: 0, lightTint: [1.00, 1.00, 1.00], bgTint: [1.18, 0.94, 0.72] },
];

/** 运行时状态，模块之间共享读写。 */
export const STATE = {
    mode: 'TREE',               // TREE | SCATTER | FOCUS
    focusTarget: null,          // photos.js 里的 photo 对象
    focusReturn: 'TREE',
    hand: { detected: false, x: 0, y: 0 },
    userDragging: false,
    cameraOn: false,
    intro: true,
    uiHidden: false,
    scatter: 1,                 // 当前散开程度 0..1（启动时从 1 落到 0，即「星落成树」）
    time: 0,                    // 入场时间线（秒）：点击「点亮」后才开始走
    clock: 0,                   // 环境时钟（秒）：一直在走，驱动闪烁 / 雪 / 星系自转
    started: false,             // 是否已经点亮（幕布已收起、时间线启动）
};

/** 按设备能力挑一档画质，并把结果写回 CONFIG.quality 对应的值。 */
export function applyQuality() {
    const forced = new URLSearchParams(location.search).get('quality');
    const valid = forced !== null && Object.prototype.hasOwnProperty.call(CONFIG.quality, forced);
    const tier = valid ? forced : detectTier();
    CONFIG.active = CONFIG.quality[tier];
    CONFIG.activeTier = tier;
    return tier;
}

function detectTier() {
    const isTouch = window.matchMedia?.('(pointer: coarse)').matches;
    const cores = navigator.hardwareConcurrency || 4;
    const narrow = Math.min(window.innerWidth, window.innerHeight) < 500;
    if (isTouch && (narrow || cores <= 4)) return 'low';
    if (isTouch || cores <= 4) return 'medium';
    return 'high';
}
