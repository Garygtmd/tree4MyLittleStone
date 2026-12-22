/**
 * 目光跟随。只在运行时改现有像素，不写新图。
 * 慢，但追的是当前指针：LOOK_TAU 与猫页相同，换方向立刻改追新方向。
 * 头部小幅倾斜，脖子一带逐渐回到身体，避免切开。瞳孔只在眼睛里挪。
 */

export const LOOK_TAU = 0.55;
/** 指针停多久算「一段时间」。暂定，等 Fable 看。 */
export const GAZE_IDLE_MS = 4000;

const LOOK_SPECS = {
    'cat-img/default.png': {
        neckY: 448, pivotX: 490, pivotY: 446, maxTilt: 6, shiftX: 10, shiftY: 6, blend: 22, pupilShift: 6,
    },
    'cat-img/loaf.png': {
        neckY: 612, pivotX: 600, pivotY: 600, maxTilt: 6, shiftX: 10, shiftY: 6, blend: 26, pupilShift: 6,
    },
    'cat-img/reach-0.png': {
        neckY: 318, pivotX: 176, pivotY: 316, maxTilt: 6, shiftX: 5, shiftY: 3, blend: 14, pupilShift: 3,
    },
    'cat-img/greet-start-low.png': {
        neckY: 458, pivotX: 478, pivotY: 456, maxTilt: 5, shiftX: 9, shiftY: 5, blend: 22, pupilShift: 6,
    },
    'cat-img/greet-double-smalllift.png': {
        neckY: 458, pivotX: 478, pivotY: 456, maxTilt: 5, shiftX: 9, shiftY: 5, blend: 22, pupilShift: 0,
    },
    'cat-img/greet-open-smalllift.png': {
        neckY: 452, pivotX: 478, pivotY: 450, maxTilt: 5, shiftX: 9, shiftY: 5, blend: 22, pupilShift: 6,
    },
};

const sourceCache = new Map();
const eyeCache = new Map();
const lookCache = new Map();
const scratch = { canvas: null, ctx: null, image: null, w: 0, h: 0 };
const lookSmooth = { nx: 0, ny: 0, t: null };

export function specFor(url) {
    return LOOK_SPECS[url] || null;
}

export function gazeWanted(nx, ny) {
    return Math.abs(nx) > 0.012 || Math.abs(ny) > 0.012;
}

export function smoothLook(nx, ny, now) {
    if (lookSmooth.t == null) {
        lookSmooth.nx = 0;
        lookSmooth.ny = 0;
        lookSmooth.t = now;
    }
    // 用真实经过的时间追当前目标。场景帧率不稳时，仍按约 0.55 秒靠过去。
    const dt = Math.min(0.25, Math.max(0, (now - lookSmooth.t) / 1000));
    lookSmooth.t = now;
    const k = 1 - Math.exp(-dt / LOOK_TAU);
    lookSmooth.nx += (nx - lookSmooth.nx) * k;
    lookSmooth.ny += (ny - lookSmooth.ny) * k;
    return lookSmooth;
}

export function lookTarget(pointer, eyeX, eyeY, rangeX, rangeY) {
    if (!pointer) return { nx: 0, ny: 0 };
    let px = pointer.x;
    let py = pointer.y;
    const ex = (px - eyeX) / rangeX;
    const ey = (py - eyeY) / rangeY;
    const el = Math.hypot(ex, ey);
    if (el > 1) {
        px = eyeX + (px - eyeX) / el;
        py = eyeY + (py - eyeY) / el;
    }
    return {
        nx: Math.max(-1, Math.min(1, (px - eyeX) / rangeX)),
        ny: Math.max(-1, Math.min(1, (py - eyeY) / rangeY)),
    };
}

function sourcePixels(im, url) {
    const hit = sourceCache.get(url);
    if (hit) return hit;
    const c = document.createElement('canvas');
    c.width = im.width;
    c.height = im.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingEnabled = false;
    g.drawImage(im, 0, 0);
    const data = g.getImageData(0, 0, im.width, im.height);
    const packed = { w: im.width, h: im.height, data: data.data };
    sourceCache.set(url, packed);
    return packed;
}

function warpHead(src, w, h, spec, nx, ny) {
    const out = new Uint8ClampedArray(src.length);
    out.set(src);
    const src32 = new Uint32Array(src.buffer, src.byteOffset, src.length >> 2);
    const out32 = new Uint32Array(out.buffer, out.byteOffset, out.length >> 2);
    const neck = spec.neckY;
    const blend = spec.blend;
    const ang = nx * spec.maxTilt * Math.PI / 180;
    const sx = nx * spec.shiftX;
    const sy = ny * spec.shiftY;
    const yMax = Math.min(h, Math.ceil(neck + blend));
    for (let y = 0; y < yMax; y += 1) {
        let t = 1;
        if (y > neck - blend) t = (neck + blend - y) / (2 * blend);
        if (t <= 0) continue;
        const a = ang * t;
        const shx = sx * t;
        const shy = sy * t;
        const c = Math.cos(-a);
        const s = Math.sin(-a);
        const pvx = spec.pivotX + shx;
        const pvy = spec.pivotY + shy;
        const row = y * w;
        for (let x = 0; x < w; x += 1) {
            const dx = x - pvx;
            const dy = y - pvy;
            const ix = Math.round(c * dx - s * dy + spec.pivotX);
            const iy = Math.round(s * dx + c * dy + spec.pivotY);
            if (ix >= 0 && iy >= 0 && ix < w && iy < h) out32[row + x] = src32[iy * w + ix];
            else out32[row + x] = 0;
        }
    }
    return out;
}

function isFur(r, g, b, a) {
    return a < 20 || (r > 205 && g > 195 && b > 185);
}

function isHighlight(r, g, b, a) {
    return a >= 20 && r > 220 && g > 220 && b > 220;
}

function touchesFur(data, w, h, x, y) {
    for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
            const nx = x + ox;
            const ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) return true;
            const i = (ny * w + nx) * 4;
            if (isFur(data[i], data[i + 1], data[i + 2], data[i + 3])) return true;
        }
    }
    return false;
}

function isIris(r, g, b, a, kind) {
    if (a < 20) return false;
    if (kind === 'green') return g > r + 18 && g > b + 8 && g > 70;
    return b > r + 18 && b > g + 4 && b > 70;
}

function collectClusters(data, w, h, kind) {
    const seen = new Uint8Array(w * h);
    const clusters = [];
    const yMax = Math.min(h - 1, Math.floor(h * 0.62));
    for (let y = 1; y < yMax; y += 1) {
        for (let x = 1; x < w - 1; x += 1) {
            const idx = y * w + x;
            if (seen[idx]) continue;
            const p = idx * 4;
            if (!isIris(data[p], data[p + 1], data[p + 2], data[p + 3], kind)) continue;
            const stack = [idx];
            seen[idx] = 1;
            const pts = [];
            let minx = x;
            let maxx = x;
            let miny = y;
            let maxy = y;
            let sx = 0;
            let sy = 0;
            while (stack.length) {
                const q = stack.pop();
                const qx = q % w;
                const qy = (q / w) | 0;
                const qi = q * 4;
                pts.push({ x: qx, y: qy, r: data[qi], g: data[qi + 1], b: data[qi + 2] });
                sx += qx;
                sy += qy;
                if (qx < minx) minx = qx;
                if (qx > maxx) maxx = qx;
                if (qy < miny) miny = qy;
                if (qy > maxy) maxy = qy;
                for (let oy = -3; oy <= 3; oy += 1) {
                    for (let ox = -3; ox <= 3; ox += 1) {
                        const nx = qx + ox;
                        const ny = qy + oy;
                        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                        const ni = ny * w + nx;
                        if (seen[ni]) continue;
                        const np = ni * 4;
                        if (isIris(data[np], data[np + 1], data[np + 2], data[np + 3], kind)) {
                            seen[ni] = 1;
                            stack.push(ni);
                        }
                    }
                }
            }
            if (pts.length >= 40) {
                clusters.push({
                    kind,
                    pts,
                    minx,
                    maxx,
                    miny,
                    maxy,
                    cx: sx / pts.length,
                    cy: sy / pts.length,
                });
            }
        }
    }
    clusters.sort((a, b) => b.pts.length - a.pts.length);
    return clusters;
}

function findEyes(data, w, h) {
    const green = collectClusters(data, w, h, 'green')[0];
    const blue = collectClusters(data, w, h, 'blue')[0];
    if (!green || !blue) return [];
    const eyes = [green, blue];
    eyes.sort((a, b) => a.cx - b.cx);
    if (eyes[0].kind !== 'green' || eyes[1].kind !== 'blue') return [];
    return eyes;
}

function eyesFor(url, data, w, h) {
    const hit = eyeCache.get(url);
    if (hit) return hit;
    const eyes = findEyes(data, w, h);
    eyeCache.set(url, eyes);
    return eyes;
}

function collectIrisInBox(data, w, h, kind, box) {
    const pts = [];
    let sx = 0;
    let sy = 0;
    let minx = w;
    let miny = h;
    let maxx = 0;
    let maxy = 0;
    const x0 = Math.max(0, box.minx);
    const y0 = Math.max(0, box.miny);
    const x1 = Math.min(w - 1, box.maxx);
    const y1 = Math.min(h - 1, box.maxy);
    for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
            const i = (y * w + x) * 4;
            if (!isIris(data[i], data[i + 1], data[i + 2], data[i + 3], kind)) continue;
            pts.push({ x, y, r: data[i], g: data[i + 1], b: data[i + 2] });
            sx += x;
            sy += y;
            if (x < minx) minx = x;
            if (x > maxx) maxx = x;
            if (y < miny) miny = y;
            if (y > maxy) maxy = y;
        }
    }
    if (pts.length < 20) return null;
    return { kind, pts, minx, maxx, miny, maxy, cx: sx / pts.length, cy: sy / pts.length };
}

function eyesAfterWarp(url, data, w, h) {
    const base = eyesFor(url, data, w, h);
    if (base.length !== 2) return findEyes(data, w, h);
    const found = [];
    for (let i = 0; i < base.length; i += 1) {
        const eye = base[i];
        const warped = collectIrisInBox(data, w, h, eye.kind, {
            minx: eye.minx - 24,
            miny: eye.miny - 24,
            maxx: eye.maxx + 24,
            maxy: eye.maxy + 24,
        });
        if (!warped) return findEyes(data, w, h);
        found.push(warped);
    }
    found.sort((a, b) => a.cx - b.cx);
    if (found[0].kind !== 'green' || found[1].kind !== 'blue') return [];
    return found;
}

function findPupil(data, w, h, eye) {
    const lums = eye.pts.map((p) => p.r + p.g + p.b).sort((a, b) => a - b);
    const med = lums[(lums.length / 2) | 0];
    const thresh = Math.min(150, Math.max(70, (med * 0.42) | 0));
    const mask = new Uint8Array(w * h);
    let darkest = -1;
    let darkestLum = 9999;
    for (let y = eye.miny; y <= eye.maxy; y += 1) {
        for (let x = eye.minx; x <= eye.maxx; x += 1) {
            const i = (y * w + x) * 4;
            if (data[i + 3] < 20) continue;
            const lum = data[i] + data[i + 1] + data[i + 2];
            if (lum <= thresh && !touchesFur(data, w, h, x, y)) {
                mask[y * w + x] = 1;
                if (lum < darkestLum) {
                    darkestLum = lum;
                    darkest = y * w + x;
                }
            }
        }
    }
    if (darkest < 0) return [];
    const stack = [darkest];
    const seen = new Uint8Array(w * h);
    seen[darkest] = 1;
    const pts = [];
    while (stack.length) {
        const q = stack.pop();
        pts.push(q);
        const qx = q % w;
        const qy = (q / w) | 0;
        for (let oy = -1; oy <= 1; oy += 1) {
            for (let ox = -1; ox <= 1; ox += 1) {
                const nx = qx + ox;
                const ny = qy + oy;
                if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                const ni = ny * w + nx;
                if (seen[ni] || !mask[ni]) continue;
                seen[ni] = 1;
                stack.push(ni);
            }
        }
    }
    return pts.length >= 6 ? pts : [];
}

function allowedDest(data, w, h, x, y, irisSet, pupilSet) {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const i = (y * w + x) * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a < 20 || isFur(r, g, b, a) || isHighlight(r, g, b, a)) return false;
    const key = y * w + x;
    if (irisSet.has(key) || pupilSet.has(key)) return true;
    if (r + g + b <= 180 && !touchesFur(data, w, h, x, y)) return true;
    return false;
}

function medianChannel(pts, key) {
    const vals = pts.map((p) => p[key]).sort((a, b) => a - b);
    return vals[(vals.length / 2) | 0];
}

function shiftEye(data, src, w, h, eye, nx, ny, maxShift) {
    const pupil = findPupil(src, w, h, eye);
    if (!pupil.length || !maxShift) return;
    const irisSet = new Set(eye.pts.map((p) => p.y * w + p.x));
    const pupilSet = new Set(pupil);
    const fillR = medianChannel(eye.pts, 'r');
    const fillG = medianChannel(eye.pts, 'g');
    const fillB = medianChannel(eye.pts, 'b');

    const placeable = (dx, dy) => {
        let ok = 0;
        for (let i = 0; i < pupil.length; i += 1) {
            const q = pupil[i];
            const x = q % w;
            const y = (q / w) | 0;
            if (allowedDest(src, w, h, x + dx, y + dy, irisSet, pupilSet)) ok += 1;
        }
        return ok / pupil.length;
    };

    let dx = Math.round(nx * maxShift);
    let dy = Math.round(ny * maxShift * 0.8);
    while ((dx || dy) && placeable(dx, dy) < 0.92) {
        if (Math.abs(dx) >= Math.abs(dy) && dx) dx -= dx > 0 ? 1 : -1;
        else if (dy) dy -= dy > 0 ? 1 : -1;
        else break;
    }

    for (let i = 0; i < pupil.length; i += 1) {
        const p = pupil[i] * 4;
        data[p] = fillR;
        data[p + 1] = fillG;
        data[p + 2] = fillB;
        data[p + 3] = 255;
    }
    for (let i = 0; i < pupil.length; i += 1) {
        const q = pupil[i];
        const x = q % w;
        const y = (q / w) | 0;
        const tx = x + dx;
        const ty = y + dy;
        const sp = q * 4;
        if (allowedDest(src, w, h, tx, ty, irisSet, pupilSet)) {
            const tp = (ty * w + tx) * 4;
            data[tp] = src[sp];
            data[tp + 1] = src[sp + 1];
            data[tp + 2] = src[sp + 2];
            data[tp + 3] = src[sp + 3];
        } else {
            data[sp] = src[sp];
            data[sp + 1] = src[sp + 1];
            data[sp + 2] = src[sp + 2];
            data[sp + 3] = src[sp + 3];
        }
    }
}

function shiftPupils(data, w, h, url, nx, ny, maxShift) {
    if (!maxShift || (!nx && !ny)) return;
    const src = new Uint8ClampedArray(data);
    const eyes = eyesAfterWarp(url, src, w, h);
    eyes.forEach((eye) => shiftEye(data, src, w, h, eye, nx, ny, maxShift));
}

function scratchFor(w, h) {
    if (!scratch.canvas || scratch.w !== w || scratch.h !== h) {
        scratch.canvas = document.createElement('canvas');
        scratch.canvas.width = w;
        scratch.canvas.height = h;
        scratch.ctx = scratch.canvas.getContext('2d');
        scratch.ctx.imageSmoothingEnabled = false;
        scratch.image = scratch.ctx.createImageData(w, h);
        scratch.w = w;
        scratch.h = h;
    }
    return scratch;
}

export function lookImage(im, url, nx, ny) {
    const spec = specFor(url);
    if (!spec || !im) return im;
    const qx = Math.round(nx * 10) / 10;
    const qy = Math.round(ny * 10) / 10;
    if (!gazeWanted(qx, qy)) return im;
    const key = `${url}|${qx}|${qy}`;
    const cached = lookCache.get(key);
    if (cached) return cached;
    const packed = sourcePixels(im, url);
    eyesFor(url, packed.data, packed.w, packed.h);
    const warped = warpHead(packed.data, packed.w, packed.h, spec, qx, qy);
    shiftPupils(warped, packed.w, packed.h, url, qx, qy, spec.pupilShift);
    const canvas = document.createElement('canvas');
    canvas.width = packed.w;
    canvas.height = packed.h;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = false;
    const image = g.createImageData(packed.w, packed.h);
    image.data.set(warped);
    g.putImageData(image, 0, 0);
    if (lookCache.size > 280) lookCache.clear();
    lookCache.set(key, canvas);
    return canvas;
}

export function eyeCenterOnScreen(im, url, left, top, scale) {
    const spec = specFor(url);
    if (!spec || !im) {
        return { x: left + (im ? im.width * scale * 0.55 : 0), y: top + (im ? im.height * scale * 0.38 : 0) };
    }
    try {
        const packed = sourcePixels(im, url);
        const eyes = eyesFor(url, packed.data, packed.w, packed.h);
        if (eyes.length === 2) {
            return {
                x: left + ((eyes[0].cx + eyes[1].cx) / 2) * scale,
                y: top + ((eyes[0].cy + eyes[1].cy) / 2) * scale,
            };
        }
    } catch (err) {
        // 读像素失败时退回图上的估计位置
    }
    return {
        x: left + spec.pivotX * scale,
        y: top + (spec.pivotY - 80) * scale,
    };
}
