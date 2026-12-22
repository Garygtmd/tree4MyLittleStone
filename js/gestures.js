/**
 * MediaPipe 手势识别。
 *
 * 设计前提：这一整块都是「锦上添花」。没有摄像头、用户拒绝授权、CDN 连不上，
 * 都只会让手势失效，绝不能影响 3D 场景的渲染。
 * MediaPipe 改成动态加载，避免模块失败时整页停在 Loading Memories。
 */
import { CONFIG, STATE, treeControlsLocked } from './config.js?v=split2';
import { pickPhotoNearestCenter } from './photos.js?v=focus2';
import { shouldDetectGesture } from './tree-logic.js?v=focus2';
import { setStatus, setDebug } from './ui.js?v=guide1';

// 与 index.html 的 importmap 同一原因：cdn.jsdelivr.net 在这台机器上连不上，wasm 改走 fastly。版本路径不变。
const WASM_PATH = 'https://fastly.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm';
const MODEL_PATH =
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const MODE_LABEL = {
    TREE: '握拳 · 聚成树',
    SCATTER: '张开 · 星云',
    FOCUS: '捏合 · 看照片',
};

// 连续出错多少帧才提示用户（偶发单帧失败不值得打扰）
const ERROR_LIMIT = 30;
const DETECT_INTERVAL_MS = 80;

let handLandmarker = null;
let video = null;
let lastVideoTime = -1;
let lastDetectAt = 0;
let consecutiveErrors = 0;
let preparePromise = null;
let cameraStarted = false;

async function createLandmarker(delegate) {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
    return HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
    });
}

/** 只加载模型，不碰摄像头。 */
export function prepareGestures() {
    if (handLandmarker) return Promise.resolve(true);
    if (preparePromise) return preparePromise;

    preparePromise = (async () => {
        try {
            handLandmarker = await createLandmarker('GPU');
            return true;
        } catch (gpuErr) {
            console.warn('[tree] GPU 手势模型失败，改试 CPU', gpuErr);
            handLandmarker = await createLandmarker('CPU');
            return true;
        }
    })().catch((err) => {
        preparePromise = null;
        throw err;
    });

    return preparePromise;
}

/**
 * 点击「开启手势」后调用。
 * streamPromise 必须在点击回调里同步创建，这样 iOS 才会弹出权限。
 * @returns {Promise<boolean>}
 */
export async function startGesturesFromUser(streamPromise) {
    video = document.getElementById('webcam');
    if (!video) {
        console.warn('[tree] 没有手势视频节点，仅鼠标模式可用');
        return false;
    }

    let stream;
    try {
        stream = await streamPromise;
    } catch (err) {
        console.warn('[tree] 摄像头不可用', err);
        disableWebcamUI('摄像头不可用 · 可再点开启手势');
        return false;
    }

    try {
        await prepareGestures();
    } catch (err) {
        stream.getTracks().forEach((track) => track.stop());
        console.warn('[tree] 手势模型加载失败，仅鼠标模式可用', err);
        disableWebcamUI('手势模型加载失败 · 鼠标仍可操作');
        return false;
    }

    const wrapper = document.getElementById('webcam-wrapper');
    if (wrapper) {
        wrapper.hidden = false;
        wrapper.style.display = '';
    }

    video.srcObject = stream;
    try {
        await video.play();
    } catch (err) {
        console.warn('[tree] 摄像头画面没能开始播放', err);
    }

    if (!cameraStarted) {
        cameraStarted = true;
        video.addEventListener('loadeddata', predictWebcam, { once: true });
        if (video.readyState >= 2) predictWebcam();
    }
    setStatus('摄像头已开启，伸手试试');
    return true;
}

function disableWebcamUI(message) {
    const wrapper = document.getElementById('webcam-wrapper');
    const showBtn = document.getElementById('webcam-show');
    const startBtn = document.getElementById('gesture-start');
    if (wrapper) {
        wrapper.hidden = true;
        wrapper.style.display = 'none';
    }
    if (showBtn) showBtn.hidden = true;
    if (startBtn) {
        startBtn.hidden = false;
        startBtn.disabled = false;
    }
    setStatus(message);
}

function predictWebcam() {
    // rAF 必须排在最前：一旦 detectForVideo 抛错（video 尚未就绪、GPU 上下文
    // 丢失、ROI 异常），循环就再也排不上队，手势会在余下的整个会话里静默失效。
    requestAnimationFrame(predictWebcam);

    if (!handLandmarker || document.hidden || video.currentTime === lastVideoTime) return;
    const now = performance.now();
    if (!shouldDetectGesture(now, lastDetectAt, DETECT_INTERVAL_MS)) return;
    lastDetectAt = now;
    lastVideoTime = video.currentTime;

    try {
        processGestures(handLandmarker.detectForVideo(video, performance.now()));
    } catch (err) {
        // 偶发一帧失败无所谓，下一帧再来；连续失败才值得提醒
        if (++consecutiveErrors === ERROR_LIMIT) {
            console.warn(`[tree] 手势识别连续 ${ERROR_LIMIT} 帧出错，已降级为鼠标操作`, err);
            setStatus('手势识别异常 · 鼠标仍可操作');
        }
        return;
    }

    consecutiveErrors = 0;
}

/**
 * 用「相对比例」而非绝对像素距离判定手势，
 * 这样手离摄像头远近不同也能稳定识别。
 */
function processGestures(result) {
    if (!result.landmarks?.length) {
        STATE.hand.detected = false;
        setStatus('未检测到手');
        setDebug('—');
        return;
    }

    const lm = result.landmarks[0];
    const wrist = lm[0];
    const middleMCP = lm[9];   // 中指指根

    // 以「手腕→中指指根」为基准长度，抵消远近带来的尺度差异。
    // 这道门槛必须在写 STATE.hand 之前：手太小说明人离得很远或识别不稳，
    // 此时的坐标抖得厉害，一旦写进去就会直接甩动 SCATTER 模式下的视角。
    const handSize = Math.hypot(middleMCP.x - wrist.x, middleMCP.y - wrist.y);
    if (handSize < CONFIG.gestures.minHandSize) {
        STATE.hand.detected = false;
        return;
    }

    STATE.hand.detected = true;

    // 取负号做镜像：预览画面用 CSS scaleX(-1) 翻转过（照镜子的直觉），
    // 而 MediaPipe 给的是未翻转的原始坐标。不翻的话，用户看着预览里手往右移，
    // 树却往反方向转 —— 画面和操作对不上。
    STATE.hand.x = -(middleMCP.x - 0.5) * 2;
    STATE.hand.y = (middleMCP.y - 0.5) * 2;

    const tips = [lm[8], lm[12], lm[16], lm[20]];
    const avgTipDist =
        tips.reduce((sum, t) => sum + Math.hypot(t.x - wrist.x, t.y - wrist.y), 0) / tips.length;

    const extensionRatio = avgTipDist / handSize;
    const pinchRatio = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y) / handSize;

    setDebug(
        `size ${handSize.toFixed(3)} · ext ${extensionRatio.toFixed(2)} · pinch ${pinchRatio.toFixed(2)}`
    );

    const g = CONFIG.gestures;

    // 猫在场时手势不再改树。检测还在跑，猫离开后立刻能再操控。
    if (treeControlsLocked()) {
        STATE.hand.detected = false;
        setStatus('正在和猫玩 · 再双击让猫离开');
        return;
    }

    // 先判握拳：否则大拇指贴近食指时会被误判成「捏合」
    if (extensionRatio < g.fistExtensionRatio) {
        STATE.mode = 'TREE';
        STATE.focusTarget = null;
    } else if (pinchRatio < g.pinchRatio) {
        if (STATE.mode !== 'FOCUS') {
            STATE.mode = 'FOCUS';
            STATE.focusTarget = pickPhotoNearestCenter();
        }
    } else if (extensionRatio > g.openExtensionRatio) {
        STATE.mode = 'SCATTER';
        STATE.focusTarget = null;
    }

    setStatus(MODE_LABEL[STATE.mode] ?? STATE.mode);
}
