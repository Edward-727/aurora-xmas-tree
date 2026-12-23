import * as THREE from 'three';
import { mulberry32 } from './utils.js';

/**
 * 金色烟花（r4 场景里的点缀）：对象池 + GPU 着色器。
 * 每朵烟花 170 个方向 × 4 段拖尾，重力下坠 + 闪烁，颜色在香槟金 / 琥珀 / 冰蓝之间轮换。
 */

const DIRECTIONS = 170;
const TRAIL = 4;
const POOL = 4;

export function createFireworks(scene, pixelRatio) {
    const rng = mulberry32(9001);
    const total = DIRECTIONS * TRAIL;
    const dir = new Float32Array(total * 3);
    const trail = new Float32Array(total);
    const seed = new Float32Array(total);

    for (let i = 0; i < DIRECTIONS; i++) {
        // 球面均匀方向，速度略有差异（少数慢速内层）
        const z = rng() * 2 - 1;
        const phi = rng() * Math.PI * 2;
        const sp = (0.72 + rng() * 0.42) * (rng() < 0.2 ? 0.62 : 1);
        const r = Math.sqrt(1 - z * z) * sp;
        const dx = Math.cos(phi) * r, dy = Math.sin(phi) * r, dz = z * sp;
        const s = rng();
        for (let k = 0; k < TRAIL; k++) {
            const idx = i * TRAIL + k;
            dir[idx * 3] = dx; dir[idx * 3 + 1] = dy; dir[idx * 3 + 2] = dz;
            trail[idx] = k / (TRAIL - 1);
            seed[idx] = s;
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 3), 3)); // 占位
    geometry.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
    geometry.setAttribute('aTrail', new THREE.BufferAttribute(trail, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));

    const vertexShader = /* glsl */ `
        uniform float uTime, uStart, uRadius, uPixelRatio, uOpacity;
        uniform vec3 uOrigin, uColor;
        attribute vec3 aDir;
        attribute float aTrail, aSeed;
        varying vec3 vColor;
        void main() {
            float age = uTime - uStart;
            float t = age - aTrail * 0.36;
            if (uStart < 0.0 || t < 0.0 || age > 2.4) {
                gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                gl_PointSize = 0.0;
                vColor = vec3(0.0);
                return;
            }
            float span = (1.0 - exp(-t * 2.5)) * uRadius;
            vec3 pos = uOrigin + aDir * span;
            pos.y -= 0.5 * t * t;
            pos.x += sin(t * 2.0 + aSeed * 29.0) * 0.14 * aTrail;
            vec4 mv = modelViewMatrix * vec4(pos, 1.0);
            gl_Position = projectionMatrix * mv;

            float fade = smoothstep(0.0, 0.07, t) * exp(-t * 1.5);
            float twinkle = 0.55 + 0.45 * sin(t * 24.0 + aSeed * 60.0);
            float tail = pow(1.0 - aTrail, 1.5);
            vec3 c = mix(uColor, vec3(1.42, 1.12, 0.76), 0.35 * aSeed);
            vColor = c * fade * twinkle * tail * (0.75 + 0.5 * aSeed) * uOpacity;

            float size = (0.44 + 0.56 * aSeed) * (1.0 - aTrail * 0.55);
            gl_PointSize = size * uPixelRatio * (300.0 / max(1.0, -mv.z));
        }
    `;
    const fragmentShader = /* glsl */ `
        varying vec3 vColor;
        void main() {
            vec2 p = gl_PointCoord * 2.0 - 1.0;
            float d = dot(p, p);
            float a = max(0.0, 1.0 - d) * exp(-d * 2.2);
            gl_FragColor = vec4(vColor, a);
        }
    `;

    const palettes = [
        [1.42, 0.88, 0.38],  // 香槟金
        [1.5, 0.66, 0.26],   // 琥珀
        [1.36, 1.04, 0.58],  // 浅金
        [0.72, 0.96, 1.38],  // 冰蓝（偶尔）
    ];

    const bursts = [];
    for (let i = 0; i < POOL; i++) {
        const mat = new THREE.ShaderMaterial({
            uniforms: {
                uTime: { value: 0 }, uStart: { value: -1 }, uRadius: { value: 3 },
                uOrigin: { value: new THREE.Vector3() }, uColor: { value: new THREE.Vector3(1.55, 0.96, 0.40) },
                uPixelRatio: { value: pixelRatio }, uOpacity: { value: 1 },
            },
            vertexShader, fragmentShader,
            transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
        });
        const points = new THREE.Points(geometry, mat);
        points.frustumCulled = false;
        points.renderOrder = 10;
        points.visible = false;
        scene.add(points);
        bursts.push({ points, mat });
    }

    let nextIndex = 0;
    let nextAt = 5.6;
    let count = 0;

    function spawn(time) {
        const b = bursts[nextIndex];
        nextIndex = (nextIndex + 1) % POOL;
        // 交替在树两侧的天空炸开，都在树后方的深度
        const side = count % 2 === 0 ? -1 : 1;
        const x = side * (6.5 + Math.random() * 7.5);
        const y = 10.6 + Math.random() * 3.6;
        const z = -6 + Math.random() * 3.5;
        b.mat.uniforms.uStart.value = time;
        b.mat.uniforms.uOrigin.value.set(x, y, z);
        b.mat.uniforms.uRadius.value = 2.9 + Math.random() * 1.6;
        const pal = palettes[Math.random() < 0.06 ? 3 : Math.floor(Math.random() * 3)];
        b.mat.uniforms.uColor.value.set(pal[0], pal[1], pal[2]);
        b.points.visible = true;
        count++;
    }

    return {
        update(time, dt, active, opacity, pr) {
            for (const b of bursts) {
                b.mat.uniforms.uTime.value = time;
                b.mat.uniforms.uOpacity.value = opacity;
                b.mat.uniforms.uPixelRatio.value = pr;
                if (b.points.visible && time - b.mat.uniforms.uStart.value > 2.5) b.points.visible = false;
            }
            if (!active) { nextAt = Math.max(nextAt, time + 1.2); return; }
            if (time >= nextAt) {
                spawn(time);
                nextAt = time + 2.1 + Math.random() * 2.4;
            }
        },
        reset() { nextAt = 5.6; count = 0; for (const b of bursts) { b.points.visible = false; b.mat.uniforms.uStart.value = -1; } },
    };
}
