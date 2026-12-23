/**
 * 单个粒子的行为：在「树形」「散开」「聚焦」三种目标位置之间插值。
 */
import * as THREE from 'three';
import { CONFIG } from './config.js?v=load6';
import { camera, mainGroup, clock } from './scene.js?v=load6';
import { damp } from './utils.js?v=split2';
import { focusPhotoLayout } from './tree-logic.js?v=load6';

/**
 * 复用的临时对象。
 * 原来的实现每个粒子每帧都 `new THREE.Vector3(s,s,s)`，FOCUS 模式下还要再
 * `new THREE.Matrix4().invert()` —— 3500 个粒子 × 60fps 就是每秒二十多万个
 * 一次性对象，GC 压力全浪费在这上面了。
 */
const _tmpScale = new THREE.Vector3();
const _invMatrix = new THREE.Matrix4();
const _focusForward = new THREE.Vector3();
const _focusCurrent = new THREE.Quaternion();
const _focusTarget = new THREE.Quaternion();

/** FOCUS 模式下被选中照片飞到的位置（世界坐标）。每帧按当前镜头重算。 */
const FOCUS_WORLD_POS = new THREE.Vector3(0, 2, 35);
let focusScale = 6.5;

function refreshFocusLayout() {
    camera.updateMatrixWorld(true);
    camera.getWorldDirection(_focusForward);
    const layout = focusPhotoLayout({
        width: window.innerWidth,
        height: window.innerHeight,
        fovDeg: camera.fov,
        cameraX: camera.position.x,
        cameraY: camera.position.y,
        cameraZ: camera.position.z,
        lookX: camera.position.x + _focusForward.x,
        lookY: camera.position.y + _focusForward.y,
        lookZ: camera.position.z + _focusForward.z,
        frameLongEdge: 1.4,
    });
    FOCUS_WORLD_POS.set(layout.x, layout.y, layout.z);
    focusScale = layout.scale;
}

export const particleSystem = [];

/** 所有 InstancedMesh，每帧统一置一次 needsUpdate。 */
export const instancedMeshes = [];

export function registerInstancedMesh(mesh) {
    instancedMeshes.push(mesh);
    return mesh;
}

export class Particle {
    /**
     * @param {THREE.Object3D} mesh
     *   照片是真正在场景图里的 Group；装饰物和金尘则是**游离的 Object3D**
     *   —— 它不进场景图，只当一个持久的变换容器（位置 / 旋转 / 缩放），
     *   每帧把合成好的矩阵写进对应 InstancedMesh 的第 index 个实例。
     *   这样 3500 个粒子从 3500 次 draw call 压缩到 6 次。
     * @param {{mesh: THREE.InstancedMesh, index: number} | null} instanced
     */
    constructor(mesh, type, isDust = false, instanced = null) {
        this.mesh = mesh;
        this.type = type;
        this.isDust = isDust;
        this.instanced = instanced;

        this.posTree = new THREE.Vector3();
        this.posScatter = new THREE.Vector3();
        this.focusWorld = new THREE.Vector3();
        this.focusFlying = false;
        this.baseScale = mesh.scale.x;

        const speedMult = type === 'PHOTO' ? 0.3 : 2.0;
        this.spinSpeed = new THREE.Vector3(
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult,
            (Math.random() - 0.5) * speedMult
        );

        this.calculatePositions();
    }

    calculatePositions() {
        this.randomizeScatterPosition(this.isDust ? 12 : 8, this.isDust ? 20 : 12);

        if (this.type === 'PHOTO') {
            // 照片的树形位置由 photos.js 的 updatePhotoLayout() 统一排布
            this.posTree.set(0, 0, 0);
            return;
        }

        const h = CONFIG.particles.treeHeight;
        let t = Math.pow(Math.random(), 0.8);
        const y = t * h - h / 2;

        const rMax = Math.max(CONFIG.particles.treeRadius * (1.0 - t), 0.5);
        const angle = t * 50 * Math.PI + Math.random() * Math.PI;
        const r = rMax * (0.8 + Math.random() * 0.4);

        this.posTree.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    }

    /** 在一个球壳里均匀取点，作为散开时的位置。 */
    randomizeScatterPosition(minR, spread) {
        const r = minR + Math.random() * spread;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        this.posScatter.set(
            r * Math.sin(phi) * Math.cos(theta),
            r * Math.sin(phi) * Math.sin(theta),
            r * Math.cos(phi)
        );
    }

    update(dt, mode, focusTargetMesh) {
        if (this.isDust && mode === 'TREE' && this.mesh.scale.x < 0.001) {
            if (this.instanced) {
                this.mesh.updateMatrix();
                this.instanced.mesh.setMatrixAt(this.instanced.index, this.mesh.matrix);
            }
            return;
        }

        const isFocused = mode === 'FOCUS' && this.mesh === focusTargetMesh;

        if (isFocused) {
            // 飞行轨迹记在世界坐标里。树每帧都在转，如果从被转走后的位置再插值，
            // 照片会停在中心旁边，靠近后再被钉回去，看起来就是闪到中间。
            if (!this.focusFlying) {
                this.mesh.updateMatrixWorld(true);
                this.mesh.getWorldPosition(this.focusWorld);
                this.focusFlying = true;
            }
            if (this.focusWorld.distanceToSquared(FOCUS_WORLD_POS) < 1e-6) {
                this.focusWorld.copy(FOCUS_WORLD_POS);
            } else {
                this.focusWorld.lerp(FOCUS_WORLD_POS, damp(5.0, dt));
            }
            setMeshWorldPosition(this.mesh, this.focusWorld);
        } else {
            this.focusFlying = false;
            const target = (mode === 'SCATTER' || mode === 'FOCUS') ? this.posScatter : this.posTree;
            this.mesh.position.lerp(target, damp(2.0, dt));
        }

        if (mode === 'SCATTER') {
            if (this.type === 'PHOTO') {
                this.mesh.rotation.y += this.spinSpeed.y * 0.18 * dt;
            } else {
                this.mesh.rotation.x += this.spinSpeed.x * dt;
                this.mesh.rotation.y += this.spinSpeed.y * dt;
                this.mesh.rotation.z += this.spinSpeed.z * dt;
            }
        } else if (mode === 'TREE') {
            if (this.type === 'PHOTO') {
                this.mesh.lookAt(0, this.mesh.position.y, 0);
                this.mesh.rotateY(Math.PI);
            } else {
                const k = damp(1.0, dt);
                this.mesh.rotation.x = THREE.MathUtils.lerp(this.mesh.rotation.x, 0, k);
                this.mesh.rotation.z = THREE.MathUtils.lerp(this.mesh.rotation.z, 0, k);
                this.mesh.rotation.y += 0.5 * dt;
            }
        }

        if (isFocused) {
            _focusCurrent.copy(this.mesh.quaternion);
            this.mesh.lookAt(camera.position);
            _focusTarget.copy(this.mesh.quaternion);
            this.mesh.quaternion.copy(_focusCurrent);
            this.mesh.quaternion.slerp(_focusTarget, damp(5.0, dt));
        }

        this.mesh.scale.lerp(_tmpScale.setScalar(this.targetScale(mode, isFocused)), damp(4, dt));

        if (this.instanced) {
            this.mesh.updateMatrix();
            this.instanced.mesh.setMatrixAt(this.instanced.index, this.mesh.matrix);
        }
    }

    targetScale(mode, isFocused) {
        if (this.isDust) {
            // 金尘只在散开时出现，聚成树时缩到 0 藏起来
            if (mode === 'TREE') return 0;
            return this.baseScale * (0.8 + 0.4 * Math.sin(clock.elapsedTime * 4 + this.mesh.id));
        }
        if (mode === 'SCATTER' && this.type === 'PHOTO') return this.baseScale * 1.5;
        if (mode === 'FOCUS') return isFocused ? focusScale : this.baseScale * 0.8;
        return this.baseScale;
    }
}

/** 每帧更新全部粒子，最后统一提交实例矩阵。 */
function setMeshWorldPosition(mesh, worldPos) {
    const parent = mesh.parent;
    if (!parent) {
        mesh.position.copy(worldPos);
        return;
    }
    parent.updateMatrixWorld(true);
    _invMatrix.copy(parent.matrixWorld).invert();
    mesh.position.copy(worldPos).applyMatrix4(_invMatrix);
}

export function updateParticles(dt, mode, focusTarget) {
    if (mode === 'FOCUS') refreshFocusLayout();
    for (const p of particleSystem) p.update(dt, mode, focusTarget);
    for (const m of instancedMeshes) m.instanceMatrix.needsUpdate = true;
}
