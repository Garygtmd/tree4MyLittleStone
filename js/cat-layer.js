/**
 * 猫前景。开场在画面外。
 * 双击，或连续两次轻点，才从左边走进来，走到树下，再站起来够高处。
 * 够完之后按动作图谱接到坐着、母鸡蹲、蜷缩睡觉。暂定的转移不写成已经定下的规则。
 * 双击后只操控猫，不再操控圣诞树。再双击，猫朝右离开，圣诞树才能再操控。
 * 点在猫身上、在猫身上滑动，和空白处操作分开。
 * 猫层本身不接收指针。猫在场时，画面上的拖动和滚轮也不再交给树。
 * 不做摄像头看向目标，不做语音，不水平翻转。
 * 坐着、母鸡蹲、够完后的树下站立、双眼眨眼时，目光缓慢看向鼠标或手指。
 */

import { CAT_GRAPH, FADE_MS, TENTATIVE_TIMING, nodeById, pickEdge } from './cat-graph.js?v=split2';
import {
    GAZE_IDLE_MS,
    eyeCenterOnScreen,
    lookImage,
    lookTarget,
    smoothLook,
    specFor,
} from './cat-gaze.js?v=split2';

const el = document.getElementById('cat-layer');
if (!el) {
    throw new Error('[cat] 页面上没有 #cat-layer');
}

/** 和猫页 reachFrame 同一套：连续够三次，第三次最慢，然后停住，不循环。 */
const REACH_SEQ = [
    ['low', 0.16],
    ['mid', 0.16],
    ['high', 0.18],
    ['mid', 0.16],
    ['high', 0.18],
    ['mid', 0.26],
    ['high', 0.34],
    ['mid', 0.26],
    ['low', 0.18],
];

const WALK_FRAME_MS = 320; // 暂定，等 Fable 看
const WALK_SPEED = 260;
const MOVE_LIMIT = { mouse: 12, pen: 12, touch: 22 };
const DOUBLE_MS = 450;
const TAP_MS = 500;
const TAP_GAP = 48;

/**
 * 角色比例对齐之后的整体缩小。
 * 正面姿势仍按两眼间距对齐；行走是侧面，rolePx 已按身高对齐坐姿。
 * 桌面沿用 0.94。窄屏再缩小，让 iPhone 12（390×844）上坐姿大约占屏高两成，
 * 行走整只留在画面内，并且和坐着、够高、睡觉看起来是同一只猫。
 */
const SCENE_CAT_SHRINK = 0.94;
const PHONE_CAT_SHRINK = 0.60;
const PHONE_MAX_WALK_WIDTH = 0.88;

const params = new URLSearchParams(location.search);
const preview = params.get('cat');
const shortPace = params.get('pace') === 'short';
const previewIds = new Set(['sit', 'loaf', 'sleep', 'wake', 'blink', 'glass']);
const previewHold = previewIds.has(preview);

const images = {};
const masks = {};
const ownAnchor = {};
let ready = false;
let wantSummon = false;
let walkAnchor = null;
let reachAnchor = null;
let blinkAnchor = null;

let node = 'outside';
let standPhase = '';
let settledAt = 0;
let stirDelay = TENTATIVE_TIMING.sleepStirMaxMs;
let fade = null;
let clip = null;

let walkP = 0;
let walkT0 = 0;
let walkMs = 1;
let walkFrame = 0;
let leaveFromX = 0;
let reachName = '';
let reachStep = -1;
let reachT0 = 0;
let holdFrame = '';

let hitList = [];

const canvas = document.createElement('canvas');
canvas.id = 'cat-canvas';
const ctx = canvas.getContext('2d');
el.appendChild(canvas);

const api = {
    catState: 'outside',
    phase: 'outside',
    node: 'outside',
    walkP: 0,
    reachName: '',
    reachStep: -1,
    holdFrame: '',
    catLayer: el,
    graph: CAT_GRAPH,
    lookNx: 0,
    lookNy: 0,
    gazeOn: false,
    gazeIdleMs: GAZE_IDLE_MS,
    treeLocked: false,
};
window.guoguoScene = api;

function timing() {
    const k = shortPace ? 0.15 : 1;
    return {
        pauseAfterReachMs: TENTATIVE_TIMING.pauseAfterReachMs,
        sitToLoafMs: TENTATIVE_TIMING.sitToLoafMs * k,
        loafToSleepMs: TENTATIVE_TIMING.loafToSleepMs * k,
        sleepStirMinMs: TENTATIVE_TIMING.sleepStirMinMs * k,
        sleepStirMaxMs: TENTATIVE_TIMING.sleepStirMaxMs * k,
        glassHoldMs: TENTATIVE_TIMING.glassHoldMs,
    };
}

function publish() {
    let catState = node;
    let phase = node;
    if (node === 'walk') {
        catState = 'walking';
        phase = fade ? 'standing' : 'walking';
    } else if (node === 'reach') {
        catState = 'reachTree';
        phase = 'reaching';
    } else if (node === 'stand') {
        catState = 'reachTree';
        phase = standPhase === 'afterReach' ? 'hold' : 'standing';
    } else if (node === 'leave') {
        catState = 'leaving';
        phase = 'leaving';
    }
    api.catState = catState;
    api.phase = phase;
    api.node = node;
    api.treeLocked = node !== 'outside';
    api.walkP = walkP;
    api.reachName = reachName;
    api.reachStep = reachStep;
    api.holdFrame = holdFrame;
    api.standPhase = standPhase;
    el.dataset.state = catState;
    el.dataset.node = node;
    el.setAttribute('aria-hidden', node === 'outside' ? 'true' : 'false');
}

function frameUrls() {
    const urls = [];
    CAT_GRAPH.nodes.forEach((item) => {
        item.frames.forEach((frame) => urls.push(frame.url));
    });
    return [...new Set(urls)];
}

function loadImages() {
    return Promise.all(frameUrls().map((url) => new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => {
            images[url] = im;
            resolve();
        };
        im.onerror = () => reject(new Error(url));
        im.src = url;
    })));
}

function measure(im) {
    const c = document.createElement('canvas');
    c.width = im.width;
    c.height = im.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0);
    const data = g.getImageData(0, 0, im.width, im.height).data;
    const mask = new Uint8Array(im.width * im.height);
    let minX = im.width;
    let minY = im.height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < im.height; y += 1) {
        for (let x = 0; x < im.width; x += 1) {
            const on = data[(y * im.width + x) * 4 + 3] > 20;
            if (!on) continue;
            mask[y * im.width + x] = 1;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        }
    }
    const span = Math.max(2, maxY - minY);
    const y0 = maxY - Math.round(span * 0.12);
    let sx = 0;
    let sn = 0;
    for (let y = y0; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            if (mask[y * im.width + x]) {
                sx += x;
                sn += 1;
            }
        }
    }
    return {
        mask,
        minX,
        minY,
        maxX,
        maxY,
        footX: sn ? sx / sn : (minX + maxX) / 2,
        footY: maxY,
    };
}

function sharedAnchor(list) {
    const footY = Math.max(...list.map((m) => m.footY));
    const footX = list.reduce((sum, m) => sum + m.footX, 0) / list.length;
    const maxX = Math.max(...list.map((m) => m.maxX));
    const minY = Math.min(...list.map((m) => m.minY));
    const minX = Math.min(...list.map((m) => m.minX));
    const maxY = Math.max(...list.map((m) => m.maxY));
    return { footX, footY, maxX, minX, minY, maxY };
}

let canvasW = 0;
let canvasH = 0;
let canvasDpr = 0;

function fitCanvas() {
    const phone = Math.min(window.innerWidth, window.innerHeight) <= 500 || window.innerWidth <= 720;
    const dpr = Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (bw !== canvasW || bh !== canvasH || dpr !== canvasDpr) {
        canvasW = bw;
        canvasH = bh;
        canvasDpr = dpr;
        canvas.width = bw;
        canvas.height = bh;
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
}

function rolePxOf(nodeId) {
    const item = nodeById(nodeId);
    if (!item) return 0;
    if (item.scaleFrom && item.scaleFrom !== nodeId) return rolePxOf(item.scaleFrom);
    return item.rolePx || 0;
}

function isPhoneViewport(vw, vh) {
    return Math.min(vw, vh) <= 500 || vw <= 720;
}

function sceneShrink(vw, vh) {
    return isPhoneViewport(vw, vh) ? PHONE_CAT_SHRINK : SCENE_CAT_SHRINK;
}

function layout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const reachTall = Math.max(1, reachAnchor.footY - reachAnchor.minY);
    let reachScale = (vh * 0.58) / reachTall;
    const footY = vh * 0.86;
    const endX = vw * 0.5;
    let walkScale = scaleFor('walk', reachScale);
    const walkW = Math.max(1, (walkAnchor.maxX - walkAnchor.minX) * walkScale);
    const maxWalkW = vw * PHONE_MAX_WALK_WIDTH;
    if (walkW > maxWalkW) {
        reachScale *= maxWalkW / walkW;
        walkScale = scaleFor('walk', reachScale);
    }
    const startX = -16 - (walkAnchor.maxX - walkAnchor.footX) * walkScale;
    const leaveX = vw + 16 + walkAnchor.footX * walkScale;
    return { reachScale, footY, startX, endX, leaveX };
}

function scaleFor(nodeId, reachScale) {
    const shrink = sceneShrink(window.innerWidth, window.innerHeight);
    const metric = rolePxOf(nodeId);
    const reachMetric = rolePxOf('reach');
    if (!metric || !reachMetric) return reachScale * shrink;
    return reachScale * (reachMetric / metric) * shrink;
}

function anchorFor(url, nodeId) {
    if (nodeId === 'walk' || nodeId === 'leave') return walkAnchor;
    if (nodeId === 'stand' || nodeId === 'reach') return reachAnchor;
    if (nodeId === 'blink') return blinkAnchor;
    return ownAnchor[url];
}

function makeDesc(nodeId, frameIndex, reachScale) {
    const item = nodeById(nodeId);
    const frame = item.frames[frameIndex] || item.frames[0];
    const url = frame.url;
    return {
        nodeId,
        url,
        im: images[url],
        anchor: anchorFor(url, nodeId),
        scale: scaleFor(nodeId, reachScale),
    };
}

function smoothstep(u) {
    const t = Math.max(0, Math.min(1, u));
    return t * t * (3 - 2 * t);
}

function reachAt(elapsedSec) {
    let acc = 0;
    for (let i = 0; i < REACH_SEQ.length; i += 1) {
        acc += REACH_SEQ[i][1];
        if (elapsedSec < acc) return { name: REACH_SEQ[i][0], step: i };
    }
    return null;
}

function bobOf(nodeId, now) {
    if (fade || clip) return 0;
    const t = now / 1000;
    if (nodeId === 'sit') return Math.round(Math.sin((t * Math.PI * 2) / 3.4) * 2);
    if (nodeId === 'loaf') return Math.round(Math.sin((t * Math.PI * 2) / 2.4) * 2);
    if (nodeId === 'sleep') return Math.round(Math.sin((t * Math.PI * 2) / 2.8) * 3);
    return 0;
}

function settle(id, now) {
    node = id;
    settledAt = now;
    fade = null;
    if (id !== 'stand') standPhase = '';
    if (id === 'sleep') {
        const span = timing();
        stirDelay = span.sleepStirMinMs + Math.random() * (span.sleepStirMaxMs - span.sleepStirMinMs);
    }
    if (id === 'stand') holdFrame = 'reach-0';
    if (id !== 'reach') {
        if (id !== 'stand') holdFrame = '';
    }
    publish();
}

function startFade(from, to, now, onDone) {
    fade = { from, to, t0: now, ms: FADE_MS, onDone };
}

function summon() {
    if (!ready) {
        wantSummon = true;
        return;
    }
    if (node !== 'outside') return;
    node = 'walk';
    standPhase = '';
    fade = null;
    clip = null;
    walkP = 0;
    walkFrame = 0;
    reachName = '';
    reachStep = -1;
    holdFrame = '';
    walkT0 = performance.now();
    const { startX, endX } = layout();
    const distance = Math.max(1, endX - startX);
    walkMs = Math.min(4600, Math.max(2600, (distance / WALK_SPEED) * 1000));
    publish();
}

function currentFootX(place) {
    if (node === 'walk') {
        return place.startX + (place.endX - place.startX) * Math.min(1, walkP);
    }
    if (node === 'leave') {
        return leaveFromX + (place.leaveX - leaveFromX) * Math.min(1, walkP);
    }
    return place.endX;
}

function startLeaveWalk(now, place) {
    walkP = 0;
    walkFrame = 0;
    walkT0 = now;
    const distance = Math.max(1, place.leaveX - leaveFromX);
    walkMs = Math.min(4600, Math.max(1800, (distance / WALK_SPEED) * 1000));
}

function finishLeave() {
    node = 'outside';
    standPhase = '';
    fade = null;
    clip = null;
    walkP = 0;
    walkFrame = 0;
    leaveFromX = 0;
    reachName = '';
    reachStep = -1;
    holdFrame = '';
    publish();
}

function beginLeave(now) {
    if (!ready || previewHold) return;
    if (node === 'outside' || node === 'leave') return;
    const place = layout();
    leaveFromX = currentFootX(place);
    const alreadyWalking = node === 'walk' && !fade;
    fade = null;
    clip = null;
    standPhase = '';
    holdFrame = '';
    reachName = '';
    reachStep = -1;
    if (alreadyWalking) {
        node = 'leave';
        startLeaveWalk(now, place);
        publish();
        return;
    }
    const from = currentDesc(place.reachScale);
    node = 'leave';
    startFade(from, makeDesc('leave', 0, place.reachScale), now, () => {
        startLeaveWalk(performance.now(), layout());
    });
    publish();
}

function beginArrive(now) {
    const { reachScale } = layout();
    const from = makeDesc('walk', walkFrame, reachScale);
    node = 'stand';
    standPhase = 'arrive';
    startFade(from, makeDesc('stand', 0, reachScale), now, () => {
        const edge = pickEdge('stand', 'thenReach', 'arrive');
        if (edge) applyEdge(edge, performance.now());
    });
    publish();
}

function beginReach(now) {
    node = 'reach';
    standPhase = '';
    fade = null;
    clip = null;
    reachT0 = now;
    reachName = 'low';
    reachStep = 0;
    holdFrame = '';
    publish();
}

function beginAfterReach(now) {
    fade = null;
    clip = null;
    node = 'stand';
    standPhase = 'afterReach';
    settledAt = now;
    reachName = 'low';
    reachStep = REACH_SEQ.length - 1;
    holdFrame = 'reach-0';
    publish();
}

function beginPose(edge, now) {
    const { reachScale } = layout();
    let to = edge.to;
    if (edge.alt && Math.random() < 0.5) to = edge.alt;
    const from = currentDesc(reachScale);
    node = to;
    standPhase = '';
    startFade(from, makeDesc(to, 0, reachScale), now, () => {
        settle(to, performance.now());
    });
    publish();
}

function beginWake(now) {
    const { reachScale } = layout();
    node = 'wake';
    standPhase = '';
    startFade(makeDesc('sleep', 0, reachScale), makeDesc('sit', 0, reachScale), now, () => {
        const edge = pickEdge('wake', 'wakeDone', '');
        applyEdge(edge, performance.now());
    });
    publish();
}

function beginClip(to, now) {
    const { reachScale } = layout();
    const rest = node === 'stand' || node === 'sit' || node === 'loaf' || node === 'sleep' ? node : 'sit';
    const from = currentDesc(reachScale);
    node = to;
    standPhase = '';
    clip = {
        id: to,
        phase: 'in',
        rest,
        playT0: 0,
        holdT0: 0,
        freezeIndex: -1,
    };
    startFade(from, makeDesc(to, 0, reachScale), now, () => {
        if (!clip) return;
        clip.phase = to === 'blink' ? 'play' : 'hold';
        clip.playT0 = performance.now();
        clip.holdT0 = clip.playT0;
    });
    publish();
}

function currentDesc(reachScale) {
    if (node === 'walk') return makeDesc('walk', walkFrame, reachScale);
    if (node === 'leave') return makeDesc('leave', walkFrame, reachScale);
    if (node === 'reach') return makeDesc('reach', reachName === 'high' ? 2 : reachName === 'mid' ? 1 : 0, reachScale);
    if (node === 'blink' && clip && clip.phase === 'play') return makeDesc('blink', blinkIndex(performance.now()), reachScale);
    if (node === 'glass') return makeDesc('glass', 0, reachScale);
    if (node === 'wake') return makeDesc('sit', 0, reachScale);
    if (nodeById(node) && nodeById(node).frames.length) return makeDesc(node, 0, reachScale);
    return makeDesc('sit', 0, reachScale);
}

function applyEdge(edge, now) {
    if (!edge || edge.play === false) return;
    if (edge.effect === 'keep' || edge.effect === 'tree') return;
    if (edge.effect === 'settle') {
        settle(edge.to, now);
        clip = null;
        return;
    }
    if (edge.id === 'summon') {
        summon();
        return;
    }
    if (edge.id === 'dismiss') {
        beginLeave(now);
        return;
    }
    if (edge.id === 'leave-done') {
        finishLeave();
        return;
    }
    if (edge.id === 'arrive') {
        beginArrive(now);
        return;
    }
    if (edge.id === 'then-reach') {
        beginReach(now);
        return;
    }
    if (edge.id === 'reach-done') {
        beginAfterReach(now);
        return;
    }
    if (edge.id === 'sleep-tap') {
        beginWake(now);
        return;
    }
    if (edge.to === 'blink' || edge.to === 'glass') {
        beginClip(edge.to, now);
        return;
    }
    beginPose(edge, now);
}

function blinkIndex(now) {
    if (clip && clip.freezeIndex >= 0) return clip.freezeIndex;
    const frames = nodeById('blink').frames;
    let t = now - (clip ? clip.playT0 : now);
    for (let i = 0; i < frames.length; i += 1) {
        if (t < frames[i].ms) return i;
        t -= frames[i].ms;
    }
    return frames.length - 1;
}

function blinkDone(now) {
    const frames = nodeById('blink').frames;
    const total = frames.reduce((sum, frame) => sum + frame.ms, 0);
    return now - clip.playT0 >= total;
}

function finishClip(now, fromDesc) {
    const edge = pickEdge(clip.id, 'clipDone', '');
    if (!edge) return;
    const rest = clip.rest;
    clip.phase = 'out';
    startFade(fromDesc, makeDesc(rest, 0, layout().reachScale), now, () => {
        clip = null;
        settle(rest, performance.now());
        if (rest === 'stand') standPhase = 'afterReach';
    });
}

function advanceClip(now) {
    if (!clip || fade || clip.phase === 'freeze' || clip.phase === 'in' || clip.phase === 'out') return;
    const { reachScale } = layout();
    if (clip.phase === 'play' && blinkDone(now)) {
        finishClip(now, makeDesc('blink', blinkIndex(now), reachScale));
        return;
    }
    if (clip.phase === 'hold' && now - clip.holdT0 >= timing().glassHoldMs) {
        finishClip(now, makeDesc('glass', 0, reachScale));
    }
}

function advanceFade(now) {
    if (!fade) return;
    if (now - fade.t0 < fade.ms) return;
    const done = fade.onDone;
    fade = null;
    if (done) done(now);
}

function simulate(now) {
    if ((node === 'walk' || node === 'leave') && !fade) {
        const u = Math.min(1, (now - walkT0) / walkMs);
        walkP = u;
        if (u < 1) {
            const frames = nodeById('walk').frames.length;
            walkFrame = Math.floor((now - walkT0) / WALK_FRAME_MS) % frames;
        }
    }
    if (node === 'reach' && !fade) {
        const hit = reachAt((now - reachT0) / 1000);
        if (hit) {
            reachName = hit.name;
            reachStep = hit.step;
        }
    }
}

function autoReady(trigger, now) {
    const span = timing();
    if (trigger === 'arrived') return node === 'walk' && walkP >= 1 && !fade;
    if (trigger === 'left') return node === 'leave' && walkP >= 1 && !fade;
    if (trigger === 'reachFinished') return node === 'reach' && !fade && !reachAt((now - reachT0) / 1000);
    if (trigger === 'pauseAfterReach') {
        return node === 'stand' && standPhase === 'afterReach' && !fade && !clip
            && now - settledAt >= span.pauseAfterReachMs;
    }
    if (trigger === 'idleSit') {
        return node === 'sit' && !fade && !clip && now - settledAt >= span.sitToLoafMs;
    }
    if (trigger === 'idleLoaf') {
        return node === 'loaf' && !fade && !clip && now - settledAt >= span.loafToSleepMs;
    }
    if (trigger === 'sleptAWhile') {
        return node === 'sleep' && !fade && !clip && now - settledAt >= stirDelay;
    }
    return false;
}

function poll(now) {
    simulate(now);
    advanceFade(now);
    advanceClip(now);
    if (previewHold || fade || clip) return;
    const triggers = ['arrived', 'left', 'reachFinished', 'pauseAfterReach', 'idleSit', 'idleLoaf', 'sleptAWhile'];
    for (let i = 0; i < triggers.length; i += 1) {
        if (!autoReady(triggers[i], now)) continue;
        const edge = pickEdge(node, triggers[i], standPhase);
        if (edge) {
            applyEdge(edge, now);
            return;
        }
    }
}

function canInteract() {
    if (!ready || fade || clip) return false;
    if (node === 'sit' || node === 'loaf' || node === 'sleep') return true;
    return node === 'stand' && standPhase === 'afterReach';
}

function canGazeNow() {
    if (!ready || fade) return false;
    if (node === 'sit' || node === 'loaf' || node === 'blink') return true;
    return node === 'stand' && standPhase === 'afterReach';
}

function gazeLive(now) {
    if (!gazeInside || !gazePointer) return false;
    return now - gazeMovedAt <= GAZE_IDLE_MS;
}

function applyGaze(layers, now) {
    const eligible = canGazeNow();
    let wantX = 0;
    let wantY = 0;
    if (eligible && gazeLive(now) && layers.length) {
        const layer = layers[layers.length - 1];
        const desc = layer.desc;
        if (specFor(desc.url) && desc.im) {
            const left = layer.x - desc.anchor.footX * desc.scale;
            const top = layer.y - desc.anchor.footY * desc.scale;
            const eye = eyeCenterOnScreen(desc.im, desc.url, left, top, desc.scale);
            const rangeX = Math.max(120, window.innerWidth * 0.38);
            const rangeY = Math.max(90, window.innerHeight * 0.34);
            const target = lookTarget(gazePointer, eye.x, eye.y, rangeX, rangeY);
            wantX = target.nx;
            wantY = target.ny;
        }
    }
    const slow = smoothLook(wantX, wantY, now);
    api.lookNx = slow.nx;
    api.lookNy = slow.ny;
    api.gazeOn = eligible;
    if (!eligible) return layers;
    return layers.map((layer) => {
        if (!specFor(layer.desc.url) || !layer.desc.im) return layer;
        const drawn = lookImage(layer.desc.im, layer.desc.url, slow.nx, slow.ny);
        return { ...layer, desc: { ...layer.desc, im: drawn } };
    });
}

function drawSprite(desc, screenX, screenY, alpha) {
    if (!desc || !desc.im || alpha <= 0) return;
    const x = Math.round(screenX - desc.anchor.footX * desc.scale);
    const y = Math.round(screenY - desc.anchor.footY * desc.scale);
    const w = Math.round(desc.im.width * desc.scale);
    const h = Math.round(desc.im.height * desc.scale);
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(desc.im, x, y, w, h);
    hitList.push({
        url: desc.url,
        anchor: desc.anchor,
        scale: desc.scale,
        screenX,
        screenY,
    });
}

function buildLayers(now) {
    const place = layout();
    const footY = place.footY + bobOf(node, now);
    if (fade) {
        const u = smoothstep((now - fade.t0) / fade.ms);
        return [
            { desc: fade.from, x: place.endX, y: place.footY, alpha: 1 - u },
            { desc: fade.to, x: place.endX, y: place.footY, alpha: u },
        ];
    }
    if (node === 'outside' || !walkAnchor || !reachAnchor) return [];
    if (node === 'walk') {
        const u = Math.min(1, walkP);
        const x = place.startX + (place.endX - place.startX) * u;
        return [{ desc: makeDesc('walk', walkFrame, place.reachScale), x, y: place.footY, alpha: 1 }];
    }
    if (node === 'leave') {
        const u = Math.min(1, walkP);
        const x = leaveFromX + (place.leaveX - leaveFromX) * u;
        return [{ desc: makeDesc('leave', walkFrame, place.reachScale), x, y: place.footY, alpha: 1 }];
    }
    if (node === 'reach') {
        const name = reachName || 'low';
        const index = name === 'high' ? 2 : name === 'mid' ? 1 : 0;
        return [{ desc: makeDesc('reach', index, place.reachScale), x: place.endX, y: place.footY, alpha: 1 }];
    }
    if (node === 'blink' && clip && (clip.phase === 'play' || clip.phase === 'freeze')) {
        return [{ desc: makeDesc('blink', blinkIndex(now), place.reachScale), x: place.endX, y: footY, alpha: 1 }];
    }
    if (node === 'glass') {
        return [{ desc: makeDesc('glass', 0, place.reachScale), x: place.endX, y: footY, alpha: 1 }];
    }
    const item = nodeById(node);
    if (!item || !item.frames.length) return [];
    return [{ desc: makeDesc(node, 0, place.reachScale), x: place.endX, y: footY, alpha: 1 }];
}

function frame(now) {
    if (document.hidden) {
        requestAnimationFrame(frame);
        return;
    }
    fitCanvas();
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.imageSmoothingEnabled = false;
    hitList = [];
    if (ready && walkAnchor && reachAnchor) {
        poll(now);
        const layers = applyGaze(buildLayers(now), now);
        layers.forEach((layer) => drawSprite(layer.desc, layer.x, layer.y, layer.alpha));
    }
    ctx.globalAlpha = 1;
    if (hitList.length) {
        const layer = hitList[hitList.length - 1];
        const left = layer.screenX - layer.anchor.footX * layer.scale;
        const top = layer.screenY - layer.anchor.footY * layer.scale;
        api.box = {
            x: Math.round(left + ((layer.anchor.minX + layer.anchor.maxX) / 2) * layer.scale),
            y: Math.round(top + ((layer.anchor.minY + layer.anchor.maxY) / 2) * layer.scale),
        };
    } else {
        api.box = null;
    }
    publish();
    requestAnimationFrame(frame);
}

function hitCat(clientX, clientY) {
    if (!hitList.length || !canvas.width || !canvas.height) return false;
    const dpr = canvasDpr || 1;
    const pad = Math.ceil(8 * dpr);
    const x = Math.round(clientX * dpr);
    const y = Math.round(clientY * dpr);
    const x0 = Math.max(0, x - pad);
    const y0 = Math.max(0, y - pad);
    const x1 = Math.min(canvas.width - 1, x + pad);
    const y1 = Math.min(canvas.height - 1, y + pad);
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w <= 0 || h <= 0) return false;
    const data = ctx.getImageData(x0, y0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 20) return true;
    }
    return false;
}

function isSceneTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest('#onboarding, #loader, button, label, a, input, textarea')) return false;
    return !!target.closest('#canvas-container, #guoguo-stage');
}

const pointers = new Map();
let armedTap = null;
let tapTimer = 0;
let multiTouch = false;
let gazePointer = null;
let gazeMovedAt = 0;
let gazeInside = false;

function rememberGazePointer(e) {
    gazePointer = { x: e.clientX, y: e.clientY };
    gazeMovedAt = performance.now();
    gazeInside = true;
}

function forgetGazePointer() {
    gazeInside = false;
}

function moveLimit(pointerType) {
    return MOVE_LIMIT[pointerType] || MOVE_LIMIT.mouse;
}

function clearTapTimer() {
    if (tapTimer) window.clearTimeout(tapTimer);
    tapTimer = 0;
}

function fireTap(tap) {
    if (!tap || !tap.onCat || !canInteract()) return;
    const edge = pickEdge(node, 'tapOnCat', standPhase);
    if (edge) applyEdge(edge, performance.now());
}

function armTap(tap) {
    const now = tap.t;
    if (
        armedTap
        && !armedTap.blockDouble
        && now - armedTap.t <= DOUBLE_MS
        && Math.hypot(tap.x - armedTap.x, tap.y - armedTap.y) <= TAP_GAP
    ) {
        armedTap = null;
        clearTapTimer();
        const edge = pickEdge(node, 'doubleTap', standPhase);
        if (edge) applyEdge(edge, now);
        return;
    }
    if (armedTap) fireTap(armedTap);
    armedTap = tap;
    clearTapTimer();
    tapTimer = window.setTimeout(() => {
        const pending = armedTap;
        armedTap = null;
        tapTimer = 0;
        fireTap(pending);
    }, DOUBLE_MS);
}

function onPointerDown(e) {
    if (!isSceneTarget(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pointers.size > 0) multiTouch = true;
    const onCat = canInteract() && hitCat(e.clientX, e.clientY);
    pointers.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        moved: 0,
        t: performance.now(),
        type: e.pointerType,
        onCat,
    });
    if (onCat) e.stopPropagation();
}

function onPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const moved = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (moved > p.moved) p.moved = moved;
}

function onPointerUp(e) {
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (!p) return;
    if (multiTouch) {
        if (pointers.size === 0) multiTouch = false;
        armedTap = null;
        clearTapTimer();
        return;
    }
    const now = performance.now();
    if (p.moved > moveLimit(p.type)) {
        if (armedTap) armedTap.blockDouble = true;
        if (p.onCat && canInteract()) {
            const edge = pickEdge(node, 'swipeOnCat', standPhase);
            if (edge) applyEdge(edge, now);
        }
        return;
    }
    if (now - p.t > TAP_MS) {
        if (armedTap) armedTap.blockDouble = true;
        return;
    }
    armTap({ t: now, x: e.clientX, y: e.clientY, onCat: p.onCat });
}

function onPointerCancel(e) {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) multiTouch = false;
    armedTap = null;
    clearTapTimer();
}

window.addEventListener('pointerdown', onPointerDown, true);
window.addEventListener('pointermove', onPointerMove, true);
window.addEventListener('pointerup', onPointerUp, true);
window.addEventListener('pointercancel', onPointerCancel, true);
window.addEventListener('pointermove', rememberGazePointer);
window.addEventListener('pointerdown', rememberGazePointer);
window.addEventListener('pointerleave', forgetGazePointer);
document.addEventListener('mouseleave', forgetGazePointer);
window.addEventListener('blur', forgetGazePointer);

function applyPreview() {
    const now = performance.now();
    if (preview === 'sit' || preview === 'loaf' || preview === 'sleep') {
        settle(preview, now);
        return;
    }
    if (preview === 'glass') {
        settle('glass', now);
        clip = { id: 'glass', phase: 'freeze', rest: 'sit', playT0: now, holdT0: now, freezeIndex: 0 };
        return;
    }
    if (preview === 'blink') {
        settle('blink', now);
        clip = { id: 'blink', phase: 'freeze', rest: 'sit', playT0: now, holdT0: now, freezeIndex: 1 };
        return;
    }
    if (preview === 'wake') {
        node = 'sleep';
        beginWake(now);
    }
}

publish();
fitCanvas();

loadImages().then(() => {
    frameUrls().forEach((url) => {
        const measured = measure(images[url]);
        masks[url] = { data: measured.mask, w: images[url].width, h: images[url].height };
        ownAnchor[url] = measured;
    });
    const walkNode = nodeById('walk');
    walkAnchor = sharedAnchor(walkNode.frames.map((frame) => ownAnchor[frame.url]));
    reachAnchor = sharedAnchor(nodeById('reach').frames.map((frame) => ownAnchor[frame.url]));
    blinkAnchor = sharedAnchor(nodeById('blink').frames.map((frame) => ownAnchor[frame.url]));
    ready = true;
    if (previewHold) {
        wantSummon = false;
        applyPreview();
    } else if (wantSummon || document.body.dataset.page === 'guoguo') {
        wantSummon = false;
        summon();
    }
}).catch((err) => {
    console.error('[cat] 猫图没有加载出来', err);
});

requestAnimationFrame(frame);
