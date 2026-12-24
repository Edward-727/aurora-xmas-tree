import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { CONFIG, STATE } from './config.js';

/**
 * 渲染管线：
 *   场景（透明前景）→ RenderPass → UnrealBloomPass → 合成 Pass（背景图 + 泛光前景）
 * 背景是一张公版星空极光照片（NPS Glacier Bay 夜空，assets/bg-wide.jpg / bg-tall.jpg），
 * 在合成 Pass 里做轻微推拉漂移与随主题变化的染色；
 * 前景（树、星云、烟花、手写祝福）全部由 WebGL 实时绘制后叠加在背景之上。
 */

const CompositeShader = {
    uniforms: {
        tDiffuse: { value: null },
        uVideo: { value: null },
        uVideoRes: { value: new THREE.Vector2(1920, 1080) },
        uVideoReady: { value: 0 },
        uAspect: { value: 16 / 9 },
        uBgGain: { value: CONFIG.bgGain },
        uBgTint: { value: new THREE.Vector3(0.86, 0.92, 1.12) }, // 随配色主题变化的背景染色
        uBgShift: { value: 0 }, // 背景图已在素材里把地平线压到树脚（预留微调）
        uTime: { value: 0 },
        uExposure: { value: CONFIG.exposure },
        uVignette: { value: 0.5 },
        // 树形遮挡蒙版：把树身后的视频压暗，树体才有「实心遮挡」的层次（r4 用 alpha 遮挡底图）
        uTreeMask: { value: new THREE.Vector3(0.5366, 0.86, 0.2) }, // x=树轴 uv.x，y=树顶 uv.y，z=树底 uv.y
        uTreeHalfW: { value: 0.12 },
        uTreeMaskAmt: { value: 0.62 },
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D uVideo;
        uniform vec2 uVideoRes;
        uniform float uVideoReady;
        uniform float uAspect;
        uniform float uBgGain;
        uniform vec3 uBgTint;
        uniform float uBgShift;
        uniform float uTime;
        uniform float uExposure;
        uniform float uVignette;
        uniform vec3 uTreeMask;
        uniform float uTreeHalfW;
        uniform float uTreeMaskAmt;
        varying vec2 vUv;

        // 圆锥形柔和遮挡：yN=0 在树顶，yN=1 在树底
        float coneMask(vec2 p) {
            float h = max(1e-4, uTreeMask.y - uTreeMask.z);
            float yN = (uTreeMask.y - p.y) / h;
            float inside = smoothstep(-0.03, 0.05, yN) * (1.0 - smoothstep(0.99, 1.04, yN));
            float t = clamp(yN, 0.0, 1.0);
            float halfW = uTreeHalfW * (0.035 + 0.965 * pow(t, 0.95));
            float dx = abs(p.x - uTreeMask.x);
            float w = 1.0 - smoothstep(halfW * 0.5, halfW * 1.18, dx);
            return inside * w;
        }

        // 树脚贴地阴影：在树底周围压暗地面，让树像扎在土里而不是浮在画面里
        float baseShadow(vec2 p) {
            float rx = max(0.02, uTreeHalfW * 1.05);
            float ry = max(0.008, uTreeHalfW * 0.24 * uAspect);
            vec2 c = vec2(uTreeMask.x, uTreeMask.z - 0.004);
            vec2 d = vec2((p.x - c.x) / rx, (p.y - c.y) / ry);
            return 1.0 - smoothstep(0.2, 1.0, length(d));
        }

        vec3 aces(vec3 x) {
            const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
            return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
        }
        vec3 toSRGB(vec3 c) {
            return mix(12.92 * c, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        }
        vec3 sampleVideo(vec2 uv) {
            // 轻微缓动推拉 + 漂移，让静态背景图也有呼吸感
            vec2 duv = (uv - 0.5) / (1.0 + 0.03 * sin(uTime * 0.07)) + 0.5;
            duv += vec2(sin(uTime * 0.05) * 0.004, cos(uTime * 0.04) * 0.003);
            // 整体下移：把照片的地平线压到树脚高度
            duv.y -= uBgShift;
            float sa = uAspect;
            float va = uVideoRes.x / uVideoRes.y;
            vec2 st = duv;
            if (sa > va) st.y = (duv.y - 0.5) * (va / sa) + 0.5;
            else st.x = (duv.x - 0.5) * (sa / va) + 0.5;
            st.x = clamp(st.x, 0.0, 1.0);
            if (st.y < 0.0) {
                // 下移后屏幕最底部一小条采样出界：用照片底部的暗色草地延伸并压暗，避免拉出竖条纹
                vec3 row0 = texture2D(uVideo, vec2(st.x, 0.0)).rgb;
                vec3 ground = texture2D(uVideo, vec2(0.5, 0.015)).rgb;
                vec3 base = mix(ground, row0, smoothstep(-0.02, 0.0, st.y));
                return base * max(0.35, 1.0 + st.y * 2.2);
            }
            return texture2D(uVideo, vec2(st.x, min(st.y, 1.0))).rgb;
        }
        void main() {
            vec3 fg = texture2D(tDiffuse, vUv).rgb;

            // 底图：视频还没就绪时用深蓝夜空兜底
            vec3 bg;
            if (uVideoReady > 0.5) {
                bg = sampleVideo(vUv);
            } else {
                float g = smoothstep(0.0, 1.0, vUv.y);
                bg = mix(vec3(0.010, 0.024, 0.060), vec3(0.022, 0.045, 0.100), g);
            }
            vec2 q = vUv - 0.5;
            bg *= uBgTint;
            bg *= 1.0 - uVignette * dot(q, q) * 1.5;

            vec3 fgT = aces(fg * uExposure);
            float treeAmt = clamp(uTreeMaskAmt / 0.72, 0.0, 1.0);
            bg *= 1.0 - 0.62 * baseShadow(vUv) * treeAmt;
            float mask = coneMask(vUv) * uTreeMaskAmt;
            vec3 c = bg * uBgGain * (1.0 - mask) + fgT;
            gl_FragColor = vec4(toSRGB(clamp(c, 0.0, 1.0)), 1.0);
        }
    `,
};

export function initScene(container) {
    const quality = CONFIG.active;
    const W = container.clientWidth || window.innerWidth;
    const Hh = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
    const pixelRatio = Math.min(window.devicePixelRatio || 1, quality.pixelRatio);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(W, Hh);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);

    const cam = CONFIG.camera;
    const camera = new THREE.PerspectiveCamera(cam.fov, W / Hh, 0.1, 300);
    camera.position.set(cam.x, cam.y, cam.z);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(cam.targetX, cam.targetY, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = cam.minDistance;
    controls.maxDistance = cam.maxDistance;
    controls.minPolarAngle = 1.12;
    controls.maxPolarAngle = 1.56;
    controls.minAzimuthAngle = -0.55;
    controls.maxAzimuthAngle = 0.55;
    controls.rotateSpeed = 0.55;
    controls.zoomSpeed = 0.7;
    controls.update();
    controls.addEventListener('start', () => { STATE.userDragging = true; });
    controls.addEventListener('end', () => { STATE.userDragging = false; });

    // ---- 背景图：星空 + 极光 + 雪松剪影（宽屏 / 竖屏各一张，公版照片：NPS Glacier Bay 夜空）----
    const isPortrait = () => window.innerWidth / window.innerHeight < 1.05;
    const bgLoader = new THREE.TextureLoader();
    const bgReady = { wide: false, tall: false };
    const loadBg = (key, url) => {
        const tex = bgLoader.load(url, () => { bgReady[key] = true; });
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        return tex;
    };
    const bgTextures = {
        wide: loadBg('wide', 'assets/bg-wide.jpg'),
        tall: loadBg('tall', 'assets/bg-tall.jpg'),
    };

    // ---- 合成器（移动端关闭高带宽的 MSAA 半浮点多重采样，帧率更稳、画面观感基本不变）----
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
    if (renderer.capabilities.isWebGL2) rt.samples = quality.msaa ?? 4;
    const composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(W, Hh);

    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(W, Hh), CONFIG.bloom.strength, CONFIG.bloom.radius, CONFIG.bloom.threshold);
    composer.addPass(bloom);

    const composite = new ShaderPass(CompositeShader);
    composite.uniforms.uVideo.value = bgTextures.wide;
    composite.uniforms.uAspect.value = W / Hh;
    composer.addPass(composite);

    // 竖屏手机构图：水平 FOV 窄，居中目标并适当拉远 / 加宽视角，保证树和环绕照片不被左右裁掉
    function portraitBaseZ(aspect, fovDeg) {
        const halfTan = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
        return THREE.MathUtils.clamp(5.6 / (halfTan * aspect), 25, 44);
    }
    let lastPortrait = isPortrait();
    const stageApi = {
        renderer, scene, camera, controls, composer, bloom, composite,
        render, onResize, pixelRatio,
        baseCameraZ: camera.position.z,
        setPixelRatio(pr) {
            renderer.setPixelRatio(pr);
            composer.setPixelRatio(pr);
            stageApi.pixelRatio = pr;
            onResize(false);
        },
    };

    function onResize(first = false) {
        const w = container.clientWidth || window.innerWidth;
        const h = container.clientHeight || window.innerHeight;
        const aspect = w / h;
        const portrait = aspect < 1.05;
        const fov = portrait ? 46 : cam.fov;
        const baseZ = portrait ? portraitBaseZ(aspect, fov) : cam.z;
        const tx = portrait ? 0 : cam.targetX;
        const oldBaseZ = stageApi.baseCameraZ || cam.z;

        camera.aspect = aspect;
        camera.fov = fov;
        camera.updateProjectionMatrix();

        // 横竖屏切换时调整镜头中心和距离（按当前轨道偏移等比缩放，保留用户已拖好的角度）
        if (first || portrait !== lastPortrait) {
            const offset = camera.position.clone().sub(controls.target);
            offset.multiplyScalar(baseZ / Math.max(offset.length(), 1e-3));
            controls.target.set(tx, portrait ? 4.6 : cam.targetY, 0);
            if (first) {
                camera.position.set(portrait ? 0 : cam.x, portrait ? 4.8 : cam.y, baseZ);
            } else {
                camera.position.copy(controls.target).add(offset);
            }
            controls.update();
        }
        stageApi.baseCameraZ = baseZ;
        lastPortrait = portrait;
        renderer.setSize(w, h);
        composer.setSize(w, h);
        composite.uniforms.uAspect.value = aspect;
    }
    onResize(true);
    window.addEventListener('resize', () => onResize(false));

    /** 每帧调用：按横竖屏挑背景图并渲染 */
    function render() {
        const want = isPortrait() ? 'tall' : 'wide';
        const tex = bgTextures[want];
        composite.uniforms.uVideo.value = tex;
        composite.uniforms.uBgShift.value = 0;
        const ready = bgReady[want] && tex.image;
        composite.uniforms.uVideoReady.value = ready ? 1 : 0;
        if (ready) {
            composite.uniforms.uVideoRes.value.set(tex.image.width, tex.image.height);
        }
        controls.update();
        composer.render();
    }

    return stageApi;
}
