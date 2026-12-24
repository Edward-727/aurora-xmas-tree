import { STATE } from './config.js';

/** 界面层：按钮、首次引导、快捷键、提示条、摄像头小窗。 */

const $ = (id) => document.getElementById(id);

const GESTURE_BADGE = {
    FIST: ['✊', '握拳'],
    OPEN: ['🖐', '张开'],
    PINCH: ['🤏', '捏合'],
    NONE: ['·', '等待手势'],
};

export function createUI(handlers) {
    const body = document.body;
    const loader = $('loader');
    const guide = $('onboarding');
    const gestureBtn = $('gesture-btn');
    const gestureBtnLabel = $('gesture-btn-label');
    const webcamPanel = $('webcam-panel');
    const camStatus = $('cam-status');
    const camDebug = $('cam-debug');
    const camBadge = $('cam-badge');
    const camBadgeIcon = $('cam-badge-icon');
    const camBadgeText = $('cam-badge-text');
    const focusCaption = $('focus-caption');
    const toastWrap = $('toast-wrap');
    const onboardingStart = $('onboarding-start');
    const themeBtnLabel = $('theme-btn-label');
    const themeDot = $('theme-dot');
    const cycleBtn = $('cycle-btn');
    const cycleBtnLabel = $('cycle-btn-label');
    const curtain = $('curtain');
    const curtainStart = $('curtain-start');

    let guideOpen = false;
    let loaderHidden = false;
    // 窄屏下隐藏了调试参数行，不再频繁写 DOM 触发布局计算
    const debugMq = window.matchMedia?.('(max-width: 860px)');
    let debugHidden = !!debugMq?.matches;
    debugMq?.addEventListener?.('change', (e) => { debugHidden = e.matches; });

    function refreshStartLabel() {
        const st = handlers.gestureState ? handlers.gestureState() : 'idle';
        onboardingStart.textContent = st === 'on'
            ? '开始体验'
            : st === 'loading' ? '正在开启摄像头…' : '开启摄像头 · 开始体验';
    }

    // ---- 按钮 ----
    gestureBtn.addEventListener('click', () => handlers.onGestureToggle());
    $('theme-btn').addEventListener('click', () => handlers.onThemeNext());
    cycleBtn.addEventListener('click', () => { if (handlers.onCycleToggle) handlers.onCycleToggle(); });
    $('save-btn').addEventListener('click', () => handlers.onSave());
    $('help-btn').addEventListener('click', () => showGuide());
    $('cam-close').addEventListener('click', () => handlers.onGestureToggle());
    // 小窗画面点一下放大/缩小（方便手机上确认手有没有对准，平时保持迷你尺寸）
    const camView = document.getElementById('cam-view');
    camView?.addEventListener('click', (e) => {
        if (e.target?.closest?.('#cam-close')) return;
        webcamPanel.classList.toggle('expanded');
    });
    curtainStart.addEventListener('click', () => { if (handlers.onStart) handlers.onStart(); });

    const fileInput = $('file-input');
    fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) handlers.onFiles(fileInput.files);
        fileInput.value = '';
    });

    // 拖拽图片到页面也能换上
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
        e.preventDefault();
        if (e.dataTransfer?.files?.length) handlers.onFiles(e.dataTransfer.files);
    });

    // ---- 首次引导 ----
    $('onboarding-start').addEventListener('click', () => {
        hideGuide(true);
        if (handlers.onGestureStart) handlers.onGestureStart();
        else handlers.onGestureToggle();
    });
    $('onboarding-skip').addEventListener('click', () => hideGuide(true));

    function showGuide() {
        guideOpen = true;
        refreshStartLabel();
        guide.hidden = false;
        requestAnimationFrame(() => guide.classList.add('show'));
    }
    function hideGuide(remember = true) {
        guideOpen = false;
        guide.classList.remove('show');
        setTimeout(() => { if (!guideOpen) guide.hidden = true; }, 260);
        if (remember) {
            try { localStorage.setItem('aurora-guide-seen', '1'); } catch (e) { /* ignore */ }
        }
    }
    guide.addEventListener('click', (e) => { if (e.target === guide) hideGuide(true); });

    // ---- 键盘 ----
    window.addEventListener('keydown', (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const tag = (e.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        const k = e.key.toLowerCase();
        if (k === 't') handlers.onMode('TREE');
        else if (k === 's') handlers.onMode('SCATTER');
        else if (k === 'c') handlers.onThemeNext();
        else if (k === 'p') { if (handlers.onCycleToggle) handlers.onCycleToggle(); }
        else if (k === 'h') {
            STATE.uiHidden = !STATE.uiHidden;
            body.classList.toggle('ui-hidden', STATE.uiHidden);
        } else if (k === 'escape') {
            if (guideOpen) hideGuide(true);
            else if (STATE.mode === 'FOCUS') handlers.onExitFocus();
        } else if (k === 'f') {
            if (document.fullscreenElement) document.exitFullscreen?.();
            else document.documentElement.requestFullscreen?.().catch(() => {});
        }
    });

    return {
        showGuide,
        hideGuide,
        isGuideOpen: () => guideOpen,

        hideLoader() {
            if (loaderHidden) return;
            loaderHidden = true;
            loader.classList.add('hidden');
            setTimeout(() => loader.remove(), 900);
        },

        setStatus(text) { if (text !== null && text !== undefined) camStatus.textContent = text; },
        setDebug(text) { if (!debugHidden && text !== null && text !== undefined && text !== camDebug.textContent) camDebug.textContent = text; },

        /** 摄像头小窗里的手势徽章：g = 'FIST' | 'OPEN' | 'PINCH' | 'NONE' */
        setGestureBadge(g) {
            const key = g || 'NONE';
            const [icon, text] = GESTURE_BADGE[key] || GESTURE_BADGE.NONE;
            camBadge.dataset.g = key;
            camBadgeIcon.textContent = icon;
            camBadgeText.textContent = text;
        },

        showWebcam(show) { webcamPanel.hidden = !show; },
        setGestureBtn(mode) {
            // mode: 'idle' | 'loading' | 'on'
            gestureBtn.classList.toggle('on', mode === 'on');
            gestureBtn.classList.toggle('loading', mode === 'loading');
            gestureBtn.disabled = mode === 'loading';
            gestureBtnLabel.textContent = mode === 'on' ? '手势已开启' : mode === 'loading' ? '加载中…' : '开启手势';
            if (guideOpen) refreshStartLabel();
        },

        showFocusCaption(show) { focusCaption.hidden = !show; },

        setThemeBtn(short, dot) {
            themeBtnLabel.textContent = `配色 · ${short}`;
            if (dot) {
                themeDot.style.background = dot;
                themeDot.style.boxShadow = `0 0 10px ${dot}`;
            }
        },

        /** 配色自动轮换按钮：on = 轮换中（显示暂停图标），否则显示播放图标 */
        setCycleBtn(on) {
            cycleBtn.classList.toggle('on', !!on);
            cycleBtnLabel.textContent = on ? '自动' : '手动';
            cycleBtn.title = on ? '配色自动轮换中：点击暂停（P）' : '配色自动轮换已暂停：点击恢复（P）';
        },
        setCycleAvailable(ok) { cycleBtn.hidden = !ok; },

        showCurtain() {
            curtain.hidden = false;
            requestAnimationFrame(() => curtain.classList.add('show'));
        },
        hideCurtain(instant = false) {
            if (instant) {
                curtain.classList.remove('show');
                curtain.classList.add('leaving');
                curtain.hidden = true;
                return;
            }
            curtain.classList.add('leaving');
            setTimeout(() => { curtain.hidden = true; }, 1200);
        },

        toast(text, ms = 2600) {
            // 相同内容的提示还在屏幕上时不重复堆叠
            for (const node of toastWrap.children) {
                if (node.textContent === text) return;
            }
            const el = document.createElement('div');
            el.className = 'toast';
            el.textContent = text;
            toastWrap.appendChild(el);
            setTimeout(() => {
                el.style.opacity = '0';
                el.style.transform = 'translateY(-6px)';
                setTimeout(() => el.remove(), 420);
            }, ms);
        },
    };
}
