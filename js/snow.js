import * as THREE from 'three';
import { mulberry32, makeDotTexture } from './utils.js';

/** 飘雪：全部在着色器里算，CPU 每帧只更新一个时间 uniform。 */
export function createSnow(scene, count) {
    const rng = mulberry32(4242);
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const size = new Float32Array(count);
    const speed = new Float32Array(count);
    const H = 18;
    for (let i = 0; i < count; i++) {
        pos[i * 3] = (rng() - 0.5) * 44;
        pos[i * 3 + 1] = rng() * H;
        pos[i * 3 + 2] = -8 + rng() * 18;
        seed[i] = rng();
        size[i] = 0.09 + rng() * 0.2;
        speed[i] = 0.55 + rng() * 0.85;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));

    const mat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uPixelRatio: { value: 1 },
            uOpacity: { value: 1 },
            uMap: { value: makeDotTexture() },
            uHeight: { value: H },
        },
        vertexShader: /* glsl */ `
            uniform float uTime, uPixelRatio, uHeight;
            attribute float aSeed, aSize, aSpeed;
            varying float vTw;
            void main() {
                float y = mod(position.y - uTime * aSpeed, uHeight);
                float x = position.x + sin(uTime * 0.42 + aSeed * 31.0) * 0.9 + sin(uTime * 0.19 + aSeed * 13.0) * 1.5;
                float z = position.z + cos(uTime * 0.33 + aSeed * 17.0) * 0.5;
                vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);
                gl_Position = projectionMatrix * mv;
                gl_PointSize = aSize * uPixelRatio * (300.0 / max(1.0, -mv.z));
                vTw = 0.65 + 0.35 * sin(uTime * 1.3 + aSeed * 40.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform sampler2D uMap;
            uniform float uOpacity;
            varying float vTw;
            void main() {
                vec4 t = texture2D(uMap, gl_PointCoord);
                gl_FragColor = vec4(vec3(0.82, 0.9, 1.0) * 1.05, t.a * 0.7 * uOpacity * vTw);
            }
        `,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(g, mat);
    points.frustumCulled = false;
    points.renderOrder = 9;
    scene.add(points);

    return {
        points,
        update(time, pixelRatio, opacity) {
            mat.uniforms.uTime.value = time;
            mat.uniforms.uPixelRatio.value = pixelRatio;
            mat.uniforms.uOpacity.value = opacity;
        },
    };
}
