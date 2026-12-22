/**
 * 界面：加载遮罩、上传按钮、首次引导、保存图片、快捷键、状态条。
 */
import { STATE, treeControlsLocked } from './config.js?v=split2';
import { handleImageUpload } from './photos.js?v=focus2';
import { saveImage } from './capture.js?v=split2';
import { isDemoMode } from './demo.js?v=split2';

let statusEl = null;
let debugEl = null;
let onboardingEl = null;
let experienceStart = null;

export function initUI(onExperienceStart) {
    statusEl = document.getElementById('status-info');
    debugEl = document.getElementById('debug-info');
    onboardingEl = document.getElementById('onboarding');
    experienceStart = typeof onExperienceStart === 'function' ? onExperienceStart : null;

    const fileInput = document.getElementById('file-input');
    const folderInput = document.getElementById('folder-input');
    const saveBtn = document.getElementById('save-btn');
    const helpBtn = document.getElementById('help-btn');
    const onboardingClose = document.getElementById('onboarding-close');

    if (fileInput) fileInput.addEventListener('change', handleImageUpload);
    if (folderInput) folderInput.addEventListener('change', handleImageUpload);
    if (saveBtn) saveBtn.addEventListener('click', onSave);
    if (helpBtn) helpBtn.addEventListener('click', () => toggleOnboarding(true));
    if (onboardingClose) {
        onboardingClose.addEventListener('click', () => {
            // 先走开始回调：摄像头和音乐都必须在这次点击里同步发起。
            if (experienceStart) experienceStart();
            toggleOnboarding(false);
        });
    }

    window.addEventListener('keydown', onKeyDown);
    bindWebcamToggle();
    bindGuoguoEntry();

    if (onboardingEl && !isDemoMode()) toggleOnboarding(true);
}

function bindWebcamToggle() {
    const wrapper = document.getElementById('webcam-wrapper');
    const hideBtn = document.getElementById('webcam-hide');
    const showBtn = document.getElementById('webcam-show');
    if (!wrapper || !hideBtn || !showBtn) return;

    const setHidden = (hidden) => {
        wrapper.classList.toggle('is-collapsed', hidden);
        showBtn.hidden = !hidden;
        hideBtn.hidden = hidden;
        try {
            localStorage.setItem('grand-luxury-tree:webcam-hidden', hidden ? '1' : '0');
        } catch {
            // 存不下就只在本次打开期间生效
        }
    };

    hideBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setHidden(true);
    });
    showBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setHidden(false);
    });
    wrapper.addEventListener('click', () => {
        if (!wrapper.classList.contains('is-collapsed')) setHidden(true);
    });

    let hidden = false;
    try {
        hidden = localStorage.getItem('grand-luxury-tree:webcam-hidden') === '1';
    } catch {
        hidden = false;
    }
    setHidden(hidden);
}

function bindGuoguoEntry() {
    const stage = document.getElementById('canvas-container');
    if (!stage) return;

    let down = null;
    let lastTap = 0;
    stage.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        down = { x: e.clientX, y: e.clientY, t: performance.now() };
    });
    stage.addEventListener('pointerup', (e) => {
        if (!down) return;
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        const dt = performance.now() - down.t;
        down = null;
        if (moved > 18 || dt > 500) return;
        const now = performance.now();
        if (now - lastTap <= 450) {
            lastTap = 0;
            location.href = './guoguo.html';
            return;
        }
        lastTap = now;
    });
}

/* ---------- 首次引导 ---------- */

function toggleOnboarding(show) {
    if (!onboardingEl) return;
    onboardingEl.hidden = !show;
}

/* ---------- 保存图片 ---------- */

async function onSave(e) {
    const btn = e.currentTarget;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';

    try {
        const ok = await saveImage();
        btn.textContent = ok ? 'Saved' : 'Failed';
    } catch (err) {
        console.error('[tree] 保存图片失败', err);
        btn.textContent = 'Failed';
    }

    setTimeout(() => {
        btn.textContent = label;
        btn.disabled = false;
    }, 1600);
}

/* ---------- 快捷键 ---------- */

function onKeyDown(e) {
    // 在输入框里打字时不触发快捷键
    if (e.target instanceof HTMLInputElement) return;
    // 放过一切组合键：Cmd/Ctrl+S 是「保存网页」，不该把树炸开；
    // Cmd+H 是 macOS 的隐藏窗口，Ctrl+D 是加书签，都不该被我们截胡。
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // 演示模式接管了形态切换，按键掺和进来只会打架
    if (isDemoMode()) return;

    if (e.key === 'Escape') {
        toggleOnboarding(false);
        const startBtn = document.getElementById('gesture-start');
        if (startBtn && document.getElementById('webcam-wrapper')?.hidden) {
            startBtn.hidden = false;
        }
        return;
    }

    switch (e.key.toLowerCase()) {
        case 'h':
            // 隐藏全部 UI，方便截图 / 录屏当壁纸
            document.body.classList.toggle('ui-hidden-all');
            break;
        case 'd':
            // 手势调试数值默认藏起来，需要调阈值时按 D 打开
            document.body.classList.toggle('debug-visible');
            break;
        case 't':
            if (treeControlsLocked()) return;
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
            break;
        case 's':
            if (treeControlsLocked()) return;
            STATE.mode = 'SCATTER';
            STATE.focusTarget = null;
            break;
    }
}

/* ---------- 状态显示 ---------- */

/** 面向用户的一行提示。 */
export function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

/** 手势原始数值，只有按过 D 才可见。 */
export function setDebug(text) {
    if (debugEl) debugEl.textContent = text;
}

export function hideLoader() {
    const loader = document.getElementById('loader');
    if (!loader) return;
    loader.style.opacity = '0';
    loader.style.pointerEvents = 'none';
    setTimeout(() => loader.remove(), 800);
}
