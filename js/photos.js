/**
 * 照片：加载、做成金框拍立得、沿树身螺旋排布。
 */
import * as THREE from 'three';
import { CONFIG, STATE, treeControlsLocked } from './config.js?v=load11';
import { camera, mainGroup, renderer } from './scene.js?v=load11';
import { Particle, particleSystem } from './particle.js?v=load11';
import { createPlaceholderTexture } from './utils.js?v=split2';
import { fitPhotoSize, photoMaxEdge, pickNearestToCenter } from './tree-logic.js?v=load11';
import { isDemoMode } from './demo.js?v=split2';

/**
 * 黄金角。照片沿螺旋排布时只按高度算角度会退化：
 * 当照片数正好是 loops 的倍数（例如 3 张 / 3 圈），每张相差整圈，
 * 结果所有照片叠在同一条竖线上。叠加黄金角可以保证任意数量都均匀散开。
 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const photoMeshGroup = new THREE.Group();
const textureLoader = new THREE.TextureLoader();
const PHOTO_LONG_EDGE = 1.2;
const PHOTO_TREE_SCALE = 2.0;
const FOCUS_MAX_EDGE = 2560;
const LIGHT_MAX_EDGE = 2560;
const _worldPos = new THREE.Vector3();
const _ndc = new THREE.Vector3();
const _toCamera = new THREE.Vector3();
const _worldNormal = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _pointer = new THREE.Vector2();
let photoClickBound = false;

// 框体几何/材质共享，每张照片只新建一个平面
const FRAME_GEO = new THREE.BoxGeometry(1.4, 1.4, 0.05);
const FRAME_MAT = new THREE.MeshStandardMaterial({
    color: 0xf0c85a,
    metalness: 0.82,
    roughness: 0.42,
    envMapIntensity: 0.75,
    emissive: 0x6a4e14,
    emissiveIntensity: 0.34,
});

/** 照片高光先压一档，再交给全场曝光，避免白底图和金框一起过亮。 */
function createPhotoMaterial(texture) {
    const material = new THREE.MeshBasicMaterial({
        map: texture,
        side: THREE.DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <tonemapping_fragment>',
            `
            {
                vec3 photoColor = gl_FragColor.rgb;
                float luma = dot(photoColor, vec3(0.2126, 0.7152, 0.0722));
                float knee = 0.40;
                float rolled = luma <= knee
                    ? luma
                    : knee + (1.0 - knee) * (1.0 - exp(-(luma - knee) * 2.35));
                gl_FragColor.rgb = photoColor * (rolled / max(luma, 1e-5));
            }
            #include <tonemapping_fragment>
            `
        );
    };
    material.customProgramCacheKey = () => 'photo-highlight-roll-v2';
    return material;
}

let layoutQueued = false;

export function initPhotos() {
    mainGroup.add(photoMeshGroup);
    bindPhotoClick();
    bindPhotoPinch();
}

export function photoCount() {
    return photoMeshGroup.children.length;
}

/**
 * 启动时加载照片。
 *
 * 旧版本会盲扫 `./images/(1..200).jpg`，失败再试 `.png` —— 每次打开页面最多
 * 400 个 404，控制台和 Network 面板直接被刷满。现在改成读一个可选的
 * manifest.json：文件不存在就静默回退到示例图。
 */
function setLoaderText(text) {
    const el = document.querySelector('#loader .loader-text');
    if (el) el.textContent = text;
}

function waitForMusicReady() {
    if (window.__treeMusicReady) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => resolve();
        window.addEventListener('tree-music-ready', done, { once: true });
        setTimeout(done, 45000);
    });
}

export async function loadInitialPhotos() {
    await waitForMusicReady();
    const local = await readManifest();

    if (local.length) {
        for (let i = 0; i < local.length; i += 1) {
            setLoaderText(`照片 ${i + 1}/${local.length}`);
            await loadTreePhoto(local[i]);
        }
        upgradePhotosInBackground();
    } else {
        for (const url of CONFIG.preload.fallbackImages) {
            await loadPhoto(url);
        }
    }

    // 一张都没加载成功（离线、或者外链图床挂了）就用本地生成的占位图兜底
    if (photoCount() === 0) {
        console.info('[tree] 未加载到任何照片，已挂上占位图。把照片放进 ./images/ 并列进 manifest.json 即可替换。');
        for (let i = 0; i < CONFIG.photos.placeholderCount; i++) {
            addPhotoToScene(fitTexture(createPlaceholderTexture(i), currentPhotoMaxEdge()));
        }
    }
}

async function loadTreePhoto(name) {
    const thumbOk = await loadPhoto(`./images/thumbs/${name}`, name);
    if (thumbOk) return true;
    return loadPhoto(`./images/${name}`, name);
}

function upgradePhotosInBackground() {
    const groups = photoMeshGroup.children.slice();
    groups.forEach((group) => {
        upgradePhotoTexture(group);
    });
}

function upgradePhotoTexture(group) {
    const fileName = group.userData.photoFile;
    if (!fileName || group.userData.lightLoaded || group.userData.lightLoading) return;
    group.userData.lightLoading = true;
    textureLoader.load(
        `./images/${fileName}`,
        (texture) => {
            const fitted = fitTexture(texture, LIGHT_MAX_EDGE);
            const photo = group.userData.photoMesh;
            if (!photo) return;
            const prev = photo.material.map;
            photo.material.map = fitted;
            photo.material.needsUpdate = true;
            if (prev && prev !== fitted) prev.dispose();
            group.userData.sourceImage = fitted.userData.sourceImage || fitted.image || null;
            group.userData.textureEdge = Math.max(fitted.image?.width || 0, fitted.image?.height || 0);
            group.userData.lightLoaded = true;
            group.userData.lightLoading = false;
            group.userData.focusLoading = false;
        },
        undefined,
        () => {
            group.userData.lightLoading = false;
        }
    );
}

async function readManifest() {
    try {
        const res = await fetch(CONFIG.preload.manifest, { cache: 'no-cache' });
        if (!res.ok) return [];
        const list = await res.json();
        return Array.isArray(list) ? list.filter((n) => typeof n === 'string') : [];
    } catch {
        // 没有 manifest 是完全正常的情况，不值得打扰用户
        return [];
    }
}

/** 加载一张图；无论成功失败都 resolve，这样调用方可以等「全部尝试完毕」。 */
function loadPhoto(url, fileName = '') {
    return new Promise((resolve) => {
        textureLoader.load(
            url,
            (texture) => {
                const groupAdded = addPhotoToScene(fitTexture(texture, currentPhotoMaxEdge()), fileName);
                resolve(!!groupAdded);
            },
            undefined,
            () => {
                console.warn(`[tree] 照片加载失败：${url}`);
                resolve(false);
            }
        );
    });
}

export function addPhotoToScene(texture, fileName = '') {
    if (photoCount() >= CONFIG.photos.maxCount) {
        texture.dispose();
        return false;
    }

    // 按原图比例缩放，长边固定，避免照片被拉变形
    let width = PHOTO_LONG_EDGE;
    let height = PHOTO_LONG_EDGE;
    if (texture.image) {
        const aspect = texture.image.width / texture.image.height;
        if (aspect > 1) height = width / aspect;
        else width = height * aspect;
    }

    const frame = new THREE.Mesh(FRAME_GEO, FRAME_MAT);
    frame.scale.set(width / PHOTO_LONG_EDGE, height / PHOTO_LONG_EDGE, 1);

    const photo = new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        createPhotoMaterial(texture)
    );
    photo.position.z = 0.04;

    const group = new THREE.Group();
    group.add(frame, photo);
    group.scale.setScalar(PHOTO_TREE_SCALE);
    group.userData.photoMesh = photo;
    group.userData.photoFile = fileName;
    group.userData.sourceImage = texture.userData.sourceImage || texture.image || null;
    group.userData.textureEdge = Math.max(texture.image?.width || 0, texture.image?.height || 0);
    group.userData.focusLoading = false;

    photoMeshGroup.add(group);
    particleSystem.push(new Particle(group, 'PHOTO'));

    queueLayout();
    return true;
}

/**
 * 沿树的锥面把照片排成螺旋。
 * 每加一张就重排一次是 O(n²)，所以合并到下一个微任务里只跑一次。
 */
function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    queueMicrotask(() => {
        layoutQueued = false;
        updatePhotoLayout();
    });
}

export function updatePhotoLayout() {
    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    if (!photos.length) return;

    const fullH = CONFIG.particles.treeHeight;
    const h = fullH * 0.9;
    const stepY = h / photos.length;

    photos.forEach((p, i) => {
        const y = -h / 2 + stepY * i + stepY / 2;
        const normalizedH = (y + fullH / 2) / fullH;

        // 比树身半径再外扩 3，让照片浮在装饰物外面
        const r = Math.max(CONFIG.particles.treeRadius * (1.0 - normalizedH), 1.0) + 3.0;
        const angle = normalizedH * Math.PI * 2 * CONFIG.photos.loops + i * GOLDEN_ANGLE;

        p.posTree.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    });
}

export function handleImageUpload(event) {
    const files = Array.from(event.target.files || []).filter((f) => f.type.startsWith('image/'));

    // 必须在任何早退之前清空：否则用户选了一个筛完为空的文件夹（比如里面都是
    // 浏览器报不出 MIME 的 .heic），再选同一个文件夹时 change 事件根本不会触发，
    // 按钮看起来就像坏了。
    event.target.value = '';

    if (!files.length) return;

    const room = CONFIG.photos.maxCount - photoCount();
    if (room <= 0) {
        console.warn(`[tree] 已达到 ${CONFIG.photos.maxCount} 张上限，忽略本次选择`);
        return;
    }
    if (files.length > room) {
        console.warn(`[tree] 选中 ${files.length} 张，只加载前 ${room} 张（上限 ${CONFIG.photos.maxCount}）`);
    }

    files.slice(0, room).forEach((file) => {
        // 用 object URL 而不是 FileReader 的 base64：后者会把整张图以字符串
        // 形式多留一份在内存里，选文件夹时很容易把内存吃满。
        const url = URL.createObjectURL(file);
        textureLoader.load(
            url,
            (texture) => {
                addPhotoToScene(fitTexture(texture, currentPhotoMaxEdge()));
                URL.revokeObjectURL(url);
            },
            undefined,
            () => {
                console.warn(`[tree] 无法读取 ${file.name}`);
                URL.revokeObjectURL(url);
            }
        );
    });
}

function currentPhotoMaxEdge() {
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    return photoMaxEdge(!!touch);
}

function fitTexture(texture, maxEdge) {
    const image = texture.image;
    if (!image || !image.width || !image.height) {
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
    }

    const size = fitPhotoSize(image.width, image.height, maxEdge);
    if (size.width === image.width && size.height === image.height) {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.userData.sourceImage = image;
        return texture;
    }

    try {
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, size.width, size.height);

        const fitted = new THREE.CanvasTexture(canvas);
        fitted.colorSpace = THREE.SRGBColorSpace;
        fitted.generateMipmaps = true;
        fitted.minFilter = THREE.LinearMipmapLinearFilter;
        fitted.userData.sourceImage = image;
        texture.dispose();
        return fitted;
    } catch (err) {
        console.warn('[tree] 照片缩图失败，改用原图', err);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.userData.sourceImage = image;
        return texture;
    }
}

/**
 * 监测不到手时，点击照片飞出展示。
 * 拖拽旋转不算点击；已经放大时再点空白处回到树上。
 */
function bindPhotoClick() {
    const canvas = renderer?.domElement;
    if (!canvas || photoClickBound) return;
    photoClickBound = true;

    let down = null;
    canvas.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        down = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointerup', (e) => {
        if (!down) return;
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        if (moved > 10) return;
        if (STATE.hand.detected || treeControlsLocked() || isDemoMode()) return;

        const onboarding = document.getElementById('onboarding');
        if (onboarding && !onboarding.hidden) return;

        const rect = canvas.getBoundingClientRect();
        _pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        _pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        _raycaster.setFromCamera(_pointer, camera);

        const hits = _raycaster.intersectObjects(photoMeshGroup.children, true);
        const group = hits.length ? findPhotoGroup(hits[0].object) : null;
        if (group) {
            STATE.mode = 'FOCUS';
            STATE.focusTarget = group;
            STATE.focusZoom = 1;
            ensureFocusTexture(group);
            return;
        }
        if (STATE.mode === 'FOCUS') {
            STATE.mode = 'TREE';
            STATE.focusTarget = null;
        }
    });
}


let photoPinchBound = false;

function photoFront() {
    return STATE.mode === 'FOCUS' && !!STATE.focusTarget;
}

function touchDistance(touches) {
    return Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY
    );
}

/** 照片已在前台时，双指缩放改照片大小，不再推拉镜头。 */
function bindPhotoPinch() {
    const canvas = renderer?.domElement;
    if (!canvas || photoPinchBound) return;
    photoPinchBound = true;

    let startDist = 0;
    let startZoom = 1;

    canvas.addEventListener('touchstart', (e) => {
        if (!photoFront() || e.touches.length !== 2) return;
        startDist = touchDistance(e.touches);
        startZoom = STATE.focusZoom || 1;
    }, { passive: true });

    canvas.addEventListener('touchmove', (e) => {
        if (!photoFront() || e.touches.length !== 2 || startDist <= 0) return;
        e.preventDefault();
        const next = startZoom * (touchDistance(e.touches) / startDist);
        STATE.focusZoom = Math.max(0.55, Math.min(2.4, next));
    }, { passive: false });

    const endPinch = (e) => {
        if (!e.touches || e.touches.length < 2) startDist = 0;
    };
    canvas.addEventListener('touchend', endPinch);
    canvas.addEventListener('touchcancel', endPinch);
}

function findPhotoGroup(object) {
    let current = object;
    while (current) {
        if (current.parent === photoMeshGroup) return current;
        current = current.parent;
    }
    return null;
}

/** 捏合或演示进入看照片时，换成离屏幕中心最近的一张。 */
export function pickPhotoNearestCenter() {
    if (!camera) return null;

    const photos = particleSystem.filter((p) => p.type === 'PHOTO');
    const candidates = photos.map((p) => {
        p.mesh.getWorldPosition(_worldPos);
        _ndc.copy(_worldPos).project(camera);
        p.mesh.getWorldDirection(_worldNormal);
        _toCamera.copy(camera.position).sub(_worldPos).normalize();
        const depth = camera.position.distanceTo(_worldPos);
        return {
            mesh: p.mesh,
            x: _ndc.x,
            y: _ndc.y,
            depth,
            onScreen: Math.abs(_ndc.x) <= 1.2 && Math.abs(_ndc.y) <= 1.2 && _ndc.z < 1,
            facing: _worldNormal.dot(_toCamera) > 0.05,
            near: false,
        };
    });

    if (candidates.length) {
        const nearestDepth = Math.min(...candidates.map((item) => item.depth));
        const farDepth = Math.max(...candidates.map((item) => item.depth));
        const midDepth = (nearestDepth + farDepth) / 2;
        candidates.forEach((item) => {
            item.near = item.facing && item.depth <= midDepth + 0.35;
        });
    }

    const best = pickNearestToCenter(candidates);
    if (best) ensureFocusTexture(best.mesh);
    return best ? best.mesh : null;
}

function applyFocusTexture(group, source) {
    const photo = group.userData.photoMesh;
    if (!photo || !source || !source.width) return;
    if ((group.userData.textureEdge || 0) >= Math.min(FOCUS_MAX_EDGE, Math.max(source.width, source.height))) {
        return;
    }

    const size = fitPhotoSize(source.width, source.height, FOCUS_MAX_EDGE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext('2d').drawImage(source, 0, 0, size.width, size.height);

    const next = new THREE.CanvasTexture(canvas);
    next.colorSpace = THREE.SRGBColorSpace;
    next.generateMipmaps = true;
    next.minFilter = THREE.LinearMipmapLinearFilter;
    next.userData.sourceImage = source;

    const prev = photo.material.map;
    photo.material.map = next;
    photo.material.needsUpdate = true;
    if (prev) prev.dispose();
    group.userData.sourceImage = source;
    group.userData.textureEdge = Math.max(size.width, size.height);
}

function ensureFocusTexture(group) {
    const fileName = group.userData.photoFile;
    if (fileName && group.userData.lightLoaded) {
        applyFocusTexture(group, group.userData.sourceImage);
        return;
    }
    if (fileName && !group.userData.focusLoading) {
        group.userData.focusLoading = true;
        textureLoader.load(
            `./images/${fileName}`,
            (texture) => {
                texture.colorSpace = THREE.SRGBColorSpace;
                applyFocusTexture(group, texture.image);
                texture.dispose();
            },
            undefined,
            () => {
                group.userData.focusLoading = false;
                applyFocusTexture(group, group.userData.sourceImage);
            }
        );
        return;
    }
    applyFocusTexture(group, group.userData.sourceImage);
}
