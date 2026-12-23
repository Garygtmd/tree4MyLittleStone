/**
 * 树页可单测的纯函数：照片缩图、捏合选图、散开摇杆、手势降频。
 */

export function fitPhotoSize(width, height, maxEdge) {
    const w = Math.max(1, width | 0);
    const h = Math.max(1, height | 0);
    const edge = Math.max(w, h);
    if (!maxEdge || edge <= maxEdge) return { width: w, height: h };
    const scale = maxEdge / edge;
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
    };
}

export function photoMaxEdge(isTouch) {
    return isTouch ? 512 : 1024;
}

/**
 * 捏合照片停在当前镜头正前方，并按屏幕短边收进画面。
 * 终点始终在屏幕中心，飞行过程按这个点插值。
 */
export function focusPhotoLayout({
    width,
    height,
    fovDeg,
    cameraX,
    cameraY,
    cameraZ,
    lookX,
    lookY,
    lookZ,
    frameLongEdge = 1.4,
    fill = 0.78,
    distance = 15,
}) {
    const aspect = Math.max(1e-6, width / Math.max(1, height));
    const visH = 2 * distance * Math.tan((fovDeg * Math.PI) / 360);
    const visW = visH * aspect;
    const maxWorld = Math.min(visW, visH) * fill;
    const scale = maxWorld / Math.max(1e-6, frameLongEdge);

    let fx = lookX - cameraX;
    let fy = lookY - cameraY;
    let fz = lookZ - cameraZ;
    const flen = Math.hypot(fx, fy, fz) || 1;
    fx /= flen;
    fy /= flen;
    fz /= flen;

    return {
        x: cameraX + fx * distance,
        y: cameraY + fy * distance,
        z: cameraZ + fz * distance,
        scale,
        distance,
    };
}

export function pickNearestToCenter(candidates) {
    if (!candidates || !candidates.length) return null;

    const near = candidates.filter((item) => item.near && item.onScreen);
    const facing = candidates.filter((item) => item.onScreen && item.facing);
    const pool = near.length ? near : (facing.length ? facing : candidates);

    let best = pool[0];
    let bestD = best.x * best.x + best.y * best.y;
    for (let i = 1; i < pool.length; i += 1) {
        const item = pool[i];
        const d = item.x * item.x + item.y * item.y;
        if (d < bestD) {
            best = item;
            bestD = d;
        }
    }
    return best;
}

export function scatterSteer(handX, handY, deadzoneX = 0.12, deadzoneY = 0.06) {
    // 纵向画面行程更短，先放大再进死区，抬手就能把偏上或偏下的照片移到中间。
    const boostedY = Math.max(-1.7, Math.min(1.7, handY * 1.6));
    return { x: axisSteer(handX, deadzoneX), y: axisSteer(boostedY, deadzoneY) };
}

function axisSteer(value, deadzone) {
    const mag = Math.abs(value);
    if (mag <= deadzone) return 0;
    // 中间区按线性加速；靠近边缘后仍线性升到展示速度上限。
    const t = Math.min(1, (mag - deadzone) / Math.max(1e-6, 1 - deadzone));
    return Math.sign(value) * t;
}

export function shouldDetectGesture(now, lastDetectAt, intervalMs) {
    return now - lastDetectAt >= intervalMs;
}
