/**
 * 入口：按顺序搭好场景，先跑起渲染循环，再去后台加载手势模型。
 */
import * as THREE from 'three';
import { CONFIG, STATE, applyQuality, treeControlsLocked } from './config.js?v=split2';
import { initScene, composer, controls, mainGroup, clock, camera } from './scene.js?v=load2';
import { createTree, createDust, updateStar } from './tree.js?v=load2';
import { createSnow, updateSnow } from './snow.js?v=load2';
import { initPhotos, loadInitialPhotos, pickPhotoNearestCenter } from './photos.js?v=load2';
import { updateParticles } from './particle.js?v=load2';
import { initUI, hideLoader, setStatus } from './ui.js?v=load3';
import { initDemo, isDemoMode, updateDemo } from './demo.js?v=split2';
import { scatterSteer } from './tree-logic.js?v=load2';

function boot() {
    try {
        const tier = applyQuality();
        console.info(
            `[tree] 画质档位：${tier}（装饰物 ${CONFIG.particles.count} / 金尘 ${CONFIG.particles.dustCount} / 雪花 ${CONFIG.particles.snowCount}）` +
            ' · 可用 ?quality=high|medium|low 强制指定'
        );

        // 要在 initUI 之前确定，否则首次引导会盖在演示画面上
        initDemo(pickPhotoNearestCenter);

        initScene();
        createTree();
        createDust();
        createSnow();
        initPhotos();
        initUI(startExperience);

        animate();
        loadInitialPhotos();
        waitForMusicThenReveal();

        if (isDemoMode()) return;
        armGestureStart();
    } catch (err) {
        console.error('[tree] 启动失败', err);
        hideLoader();
    }
}

function waitForMusicThenReveal() {
    if (window.__treeMusicReady) {
        hideLoader();
        return;
    }
    window.addEventListener('tree-music-ready', () => hideLoader(), { once: true });
}

let gesturesReady = null;
let experienceStarted = false;

function armGestureStart() {
    const btn = document.getElementById('gesture-start');
    setStatus('点教程里的「开始」后才会申请摄像头');
    // 手势模型等点了开始再加载，避免和音乐、照片抢首次带宽。
    gesturesReady = null;

    if (!btn) return;
    btn.addEventListener('click', () => startExperience());
}

/** 必须在点击回调里同步调用，iOS 才肯弹出摄像头权限并允许播放音乐。 */
function startExperience() {
    window.dispatchEvent(new Event('tree-experience-start'));

    const btn = document.getElementById('gesture-start');
    if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('此浏览器不支持摄像头 · 鼠标仍可操作');
        if (btn) btn.hidden = false;
        return;
    }

    if (experienceStarted) return;
    experienceStarted = true;

    const streamPromise = navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
    });

    if (btn) btn.disabled = true;
    setStatus('正在开启摄像头…');

    const ready = gesturesReady || import('./gestures.js?v=load2')
        .then((mod) => {
            mod.prepareGestures().catch((err) => {
                console.warn('[tree] 手势模型加载失败', err);
            });
            return mod;
        })
        .catch((err) => {
            console.warn('[tree] 手势模块加载失败', err);
            return null;
        });
    gesturesReady = ready;

    ready.then(async (mod) => {
        if (!mod) {
            streamPromise.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => {});
            setStatus('手势模块加载失败 · 鼠标仍可操作');
            experienceStarted = false;
            if (btn) {
                btn.hidden = false;
                btn.disabled = false;
            }
            return;
        }
        const ok = await mod.startGesturesFromUser(streamPromise);
        if (ok) {
            if (btn) btn.hidden = true;
            return;
        }
        experienceStarted = false;
        if (btn) {
            btn.hidden = false;
            btn.disabled = false;
        }
    });
}

function animate() {
    requestAnimationFrame(animate);

    try {
        const dt = Math.min(clock.getDelta(), 0.1); // 切回标签页时 dt 会很大，钳一下防止粒子瞬移

        updateDemo(dt, pickPhotoNearestCenter);
        syncTreeControls();
        updateRotation(dt);

        // 必须在 updateParticles 之前刷新：FOCUS 模式要把世界坐标换算回 mainGroup
        // 的局部坐标，而 matrixWorld 默认要等到 render() 才更新 —— 那样用的就是上一帧
        // 的朝向，被选中的照片在树旋转时会跟着飘而不是钉在镜头前。
        mainGroup.updateMatrixWorld(true);

        updateParticles(dt, STATE.mode, STATE.focusTarget);
        updateSnow(dt);
        updateStar();

        controls.update();
        composer.render();
    } catch (err) {
        console.error('[tree] 渲染出错', err);
    }
}

/** 猫在场时锁住拖拽和滚轮，离开后再交回圣诞树。 */
function syncTreeControls() {
    const locked = treeControlsLocked();
    controls.enableDamping = !locked;
    if (controls.enabled === !locked) return;
    controls.enabled = !locked;
    if (locked) STATE.userControllingCamera = false;
}

const _yawAxis = new THREE.Vector3(0, 1, 0);
const _pitchAxis = new THREE.Vector3();
const _camDir = new THREE.Vector3();
let scatterPitch = 0;
let scatterActive = false;

/** 手势散开时由手的位置驱动旋转，否则缓慢自转。 */
function updateRotation(dt) {
    if (!treeControlsLocked() && STATE.mode === 'SCATTER' && STATE.hand.detected) {
        // 球面滚动：中间线性慢转，边缘更容易进入展示速度，最快也不至于翻到看不清。
        const steer = scatterSteer(STATE.hand.x, STATE.hand.y);
        mainGroup.rotateOnWorldAxis(_yawAxis, steer.x * 0.85 * dt);
        camera.getWorldDirection(_camDir);
        _pitchAxis.crossVectors(_camDir, _yawAxis);
        if (_pitchAxis.lengthSq() > 1e-6) {
            _pitchAxis.normalize();
            const nextPitch = Math.max(-0.85, Math.min(0.85, scatterPitch + (-steer.y * 0.42 * dt)));
            const applied = nextPitch - scatterPitch;
            scatterPitch = nextPitch;
            mainGroup.rotateOnWorldAxis(_pitchAxis, applied);
        }
        scatterActive = true;
        STATE.rotation.x = mainGroup.rotation.x;
        STATE.rotation.y = mainGroup.rotation.y;
        return;
    }

    if (scatterActive) {
        scatterActive = false;
        scatterPitch = mainGroup.rotation.x;
        STATE.rotation.x = mainGroup.rotation.x;
        STATE.rotation.y = mainGroup.rotation.y;
    }

    if (!STATE.userControllingCamera) {
        const spin = STATE.mode === 'TREE' ? 0.3 : 0.1;
        STATE.rotation.y += spin * dt;
        if (STATE.mode === 'TREE') {
            STATE.rotation.x += (0 - STATE.rotation.x) * 2.0 * dt;
        }
    }

    mainGroup.rotation.y = STATE.rotation.y;
    mainGroup.rotation.x = STATE.rotation.x;
}

boot();
