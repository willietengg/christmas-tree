import { useState, useMemo, useRef, useEffect, Suspense } from 'react';
import { Canvas, useFrame, extend } from '@react-three/fiber';
import {
  OrbitControls,
  Environment,
  PerspectiveCamera,
  shaderMaterial,
  Float,
  Sparkles,
  useTexture
} from '@react-three/drei';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { MathUtils } from 'three';
import * as random from 'maath/random';
import { GestureRecognizer, FilesetResolver, DrawingUtils } from "@mediapipe/tasks-vision";
import { OpennessFilter } from "./opennessFilter";

// --- 加密照片：输入密码后在浏览器里解开 (对应 scripts/encrypt-photos.mjs) ---
const PHOTO_DIR = `${import.meta.env.BASE_URL}photos-enc/`;
const b64ToBytes = (b: string) => Uint8Array.from(atob(b), c => c.charCodeAt(0));
type PhotoManifest = { v: number; build: string; count: number; iter: number; salt: string; check: string };

// 密码不对时抛出 'WRONG_PASSWORD'；成功则返回解密后的照片 blob 网址
async function unlockPhotos(password: string, onProgress: (done: number, total: number) => void): Promise<string[]> {
  const manifest: PhotoManifest = await fetch(`${PHOTO_DIR}manifest.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.json());
  const subtle = window.crypto.subtle;
  const baseKey = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', salt: b64ToBytes(manifest.salt), iterations: manifest.iter, hash: 'SHA-256' },
    baseKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
  );
  const open = (sealed: Uint8Array) => subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12) }, key, sealed.slice(12));
  try { await open(b64ToBytes(manifest.check)); } catch { throw new Error('WRONG_PASSWORD'); }
  let done = 0;
  onProgress(0, manifest.count);
  return Promise.all(Array.from({ length: manifest.count }, async (_, i) => {
    const res = await fetch(`${PHOTO_DIR}${i}.bin?v=${manifest.build}`);
    const sealed = new Uint8Array((await res.arrayBuffer()) as ArrayBuffer);
    const plain = await open(sealed);
    onProgress(++done, manifest.count);
    return URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' }));
  }));
}

// --- 视觉配置 ---
const CONFIG = {
  // 梦幻甜系配色：还是红绿金白，但换成柔和的奶油、蜜桃、玫瑰、薄荷、薰衣草
  colors: {
    emerald: '#2F7F68',
    // 树叶：几种深浅不同的绿，再撒一点粉色和香槟色的"霜光"
    foliage: ['#1F5C4A', '#2D7F68', '#4E9E84', '#7CC7AA', '#A6E3C9'],
    foliageSparkle: ['#FFB7D0', '#FFE2A8', '#E6D6FF'],
    gold: '#F7D9A8',      // 香槟金
    silver: '#FFE6F0',    // 粉白闪光
    red: '#D9577A',       // 覆盆子红
    white: '#FFF5EC',     // 奶油白
    warmLight: '#FFC9A8', // 蜜桃暖光
    // 彩灯：粉、蜜桃、香槟、薰衣草、薄荷、暖白
    lights: ['#FF8FB8', '#FFB37A', '#FFD37A', '#B49CFF', '#7FE0C0', '#FFF1D6'],
    // 拍立得边框：奶油、樱花粉、薰衣草、薄荷、蜜桃、香草
    borders: ['#FFF8F0', '#FCE4EC', '#EDE3FF', '#E3F6EE', '#FFEBD9', '#FFF4D6'],
    // 礼物和圣诞球：玫瑰、覆盆子、香槟、薄荷、薰衣草、珍珠
    giftColors: ['#E88AA6', '#C94F6D', '#E8C690', '#8CCFB5', '#B8A2E3', '#F5EDE4'],
    candyColors: ['#D9577A', '#FFF5EC']
  },
  counts: {
    foliage: 15000,
    ornaments: 300,   // 拍立得照片数量
    elements: 200,    // 圣诞元素数量
    lights: 400       // 彩灯数量
  },
  tree: { height: 22, radius: 9 }, // 树体尺寸
};

// --- Shader Material (Foliage) ---
const FoliageMaterial = shaderMaterial(
  { uTime: 0, uProgress: 0 },
  `uniform float uTime; uniform float uProgress; attribute vec3 aTargetPos; attribute float aRandom;
  attribute vec3 aColor; attribute float aSparkle;
  varying vec3 vColor; varying float vMix; varying float vTwinkle; varying float vSparkle;
  float cubicInOut(float t) { return t < 0.5 ? 4.0 * t * t * t : 0.5 * pow(2.0 * t - 2.0, 3.0) + 1.0; }
  void main() {
    vec3 noise = vec3(sin(uTime * 1.5 + position.x), cos(uTime + position.y), sin(uTime * 1.5 + position.z)) * 0.15;
    float t = cubicInOut(uProgress);
    vec3 finalPos = mix(position, aTargetPos + noise, t);
    vec4 mvPosition = modelViewMatrix * vec4(finalPos, 1.0);
    vTwinkle = 0.55 + 0.45 * sin(uTime * (1.5 + aRandom * 2.5) + aRandom * 40.0);
    gl_PointSize = (70.0 * (1.0 + aRandom) * (1.0 + aSparkle * 0.6 * vTwinkle)) / -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
    vMix = t; vColor = aColor; vSparkle = aSparkle;
  }`,
  `varying vec3 vColor; varying float vMix; varying float vTwinkle; varying float vSparkle;
  void main() {
    float r = distance(gl_PointCoord, vec2(0.5)); if (r > 0.5) discard;
    float soft = smoothstep(0.5, 0.05, r);           // 柔边，像一颗颗小光点
    float glow = mix(0.5, 1.15, vMix);
    float spark = mix(1.0, 0.6 + vTwinkle * 1.2, vSparkle);
    gl_FragColor = vec4(vColor * glow * spark, soft);
  }`
);
extend({ FoliageMaterial });

// 帧率掉的时候 delta 很大，直接用 delta*k 会冲过头（星星会变巨大）。这个写法永远在 0~1 之间。
const ease = (k: number, delta: number) => 1 - Math.exp(-k * Math.min(delta, 0.1));

// 手势/按钮 → 场景的共享控制值。每帧直接读写，不经过 React（避免整页每帧重画而卡顿）
const control = {
  spreadTarget: 1, // 0 = 完整的树，1 = 完全散开；手张开多少就是多少
  spread: 1,       // 平滑后的当前值（Experience 每帧更新）
  rotHand: 0,      // 转手腕给的速度 rad/s
  rotKey: 0,       // 键盘 ← → 给的速度
};
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
// 本地开发时可以在浏览器控制台用 __tree.spreadTarget = 0.5 测试（上线版本没有）
if (import.meta.env.DEV) (window as any).__tree = control;

// --- Helper: Tree Shape ---
const getTreePosition = () => {
  const h = CONFIG.tree.height; const rBase = CONFIG.tree.radius;
  const y = (Math.random() * h) - (h / 2); const normalizedY = (y + (h/2)) / h;
  const currentRadius = rBase * (1 - normalizedY); const theta = Math.random() * Math.PI * 2;
  const r = Math.random() * currentRadius;
  return [r * Math.cos(theta), y, r * Math.sin(theta)];
};

// --- Component: Foliage ---
const Foliage = () => {
  const materialRef = useRef<any>(null);
  const { positions, targetPositions, randoms, colors, sparkles } = useMemo(() => {
    const count = CONFIG.counts.foliage;
    const positions = new Float32Array(count * 3); const targetPositions = new Float32Array(count * 3); const randoms = new Float32Array(count);
    const colors = new Float32Array(count * 3); const sparkles = new Float32Array(count);
    const greens = CONFIG.colors.foliage.map(c => new THREE.Color(c));
    const frost = CONFIG.colors.foliageSparkle.map(c => new THREE.Color(c));
    const c = new THREE.Color();
    const spherePoints = random.inSphere(new Float32Array(count * 3), { radius: 25 }) as Float32Array;
    for (let i = 0; i < count; i++) {
      positions[i*3] = spherePoints[i*3]; positions[i*3+1] = spherePoints[i*3+1]; positions[i*3+2] = spherePoints[i*3+2];
      const [tx, ty, tz] = getTreePosition();
      targetPositions[i*3] = tx; targetPositions[i*3+1] = ty; targetPositions[i*3+2] = tz;
      randoms[i] = Math.random();
      // 越靠外、越靠上越亮，颜色自然渐变而不是一整片同色
      const h = (ty + CONFIG.tree.height / 2) / CONFIG.tree.height;
      const outer = Math.hypot(tx, tz) / (CONFIG.tree.radius * (1 - h) + 0.001);
      const isSparkle = Math.random() < 0.06;
      if (isSparkle) {
        c.copy(frost[Math.floor(Math.random() * frost.length)]);
      } else {
        const k = Math.min(greens.length - 1, Math.max(0, outer * 2.2 + h * 1.6 + (Math.random() - 0.5) * 1.8));
        const i0 = Math.floor(k), i1 = Math.min(greens.length - 1, i0 + 1);
        c.copy(greens[i0]).lerp(greens[i1], k - i0);
      }
      colors[i*3] = c.r; colors[i*3+1] = c.g; colors[i*3+2] = c.b;
      sparkles[i] = isSparkle ? 1 : 0;
    }
    return { positions, targetPositions, randoms, colors, sparkles };
  }, []);
  useFrame((rootState, delta) => {
    if (materialRef.current) {
      materialRef.current.uTime = rootState.clock.elapsedTime;
      materialRef.current.uProgress = MathUtils.damp(materialRef.current.uProgress, 1 - control.spread, 8, delta);
    }
  });
  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aTargetPos" args={[targetPositions, 3]} />
        <bufferAttribute attach="attributes-aRandom" args={[randoms, 1]} />
        <bufferAttribute attach="attributes-aColor" args={[colors, 3]} />
        <bufferAttribute attach="attributes-aSparkle" args={[sparkles, 1]} />
      </bufferGeometry>
      {/* @ts-ignore */}
      <foliageMaterial ref={materialRef} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
};

// --- Component: Photo Ornaments (Double-Sided Polaroid) ---
const PhotoOrnaments = ({ photos }: { photos: string[] }) => {
  const textures = useTexture(photos);
  const count = CONFIG.counts.ornaments;
  const groupRef = useRef<THREE.Group>(null);

  const borderGeometry = useMemo(() => new THREE.PlaneGeometry(1.2, 1.5), []);
  const photoGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map((_, i) => {
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*70, (Math.random()-0.5)*70, (Math.random()-0.5)*70);
      const h = CONFIG.tree.height; const y = (Math.random() * h) - (h / 2);
      const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) + 0.5;
      const theta = Math.random() * Math.PI * 2;
      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));

      const isBig = Math.random() < 0.2;
      const baseScale = isBig ? 2.2 : 0.8 + Math.random() * 0.6;
      const weight = 0.8 + Math.random() * 1.2;
      const borderColor = CONFIG.colors.borders[Math.floor(Math.random() * CONFIG.colors.borders.length)];

      const rotationSpeed = {
        x: (Math.random() - 0.5) * 1.0,
        y: (Math.random() - 0.5) * 1.0,
        z: (Math.random() - 0.5) * 1.0
      };
      const chaosRotation = new THREE.Euler(Math.random()*Math.PI, Math.random()*Math.PI, Math.random()*Math.PI);

      return {
        chaosPos, targetPos, scale: baseScale, weight,
        textureIndex: i % textures.length,
        borderColor,
        currentPos: chaosPos.clone(),
        chaosRotation,
        rotationSpeed,
        wobbleOffset: Math.random() * 10,
        wobbleSpeed: 0.5 + Math.random() * 0.5
      };
    });
  }, [textures, count]);

  const desired = useMemo(() => new THREE.Vector3(), []);
  const lookTarget = useMemo(() => new THREE.Vector3(), []);
  const qChaos = useMemo(() => new THREE.Quaternion(), []);

  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const s = control.spread; // 0 = 在树上，1 = 散到最远
    const time = stateObj.clock.elapsedTime;

    groupRef.current.children.forEach((group, i) => {
      const o = data[i];
      // 位置 = 树上的位置 和 散开位置 之间，按手张开的程度取中间点
      desired.copy(o.targetPos).lerp(o.chaosPos, s);
      o.currentPos.lerp(desired, ease(3 + o.weight * 2, delta));
      group.position.copy(o.currentPos);

      // 在树上：照片朝外，轻轻晃
      lookTarget.set(group.position.x * 2, group.position.y + 0.5, group.position.z * 2);
      group.lookAt(lookTarget);
      group.rotation.x += Math.sin(time * o.wobbleSpeed + o.wobbleOffset) * 0.05;
      group.rotation.z += Math.cos(time * o.wobbleSpeed * 0.8 + o.wobbleOffset) * 0.05;

      // 散开时：自己慢慢翻转；越散开越接近自由翻转
      o.chaosRotation.x += delta * o.rotationSpeed.x;
      o.chaosRotation.y += delta * o.rotationSpeed.y;
      o.chaosRotation.z += delta * o.rotationSpeed.z;
      if (s > 0.001) {
        qChaos.setFromEuler(o.chaosRotation);
        group.quaternion.slerp(qChaos, Math.min(1, s * 1.3));
      }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => (
        <group key={i} scale={[obj.scale, obj.scale, obj.scale]}>
          {/* 正面 */}
          <group position={[0, 0, 0.015]}>
            <mesh geometry={photoGeometry}>
              <meshStandardMaterial
                map={textures[obj.textureIndex]}
                roughness={0.5} metalness={0}
                emissive={CONFIG.colors.white} emissiveMap={textures[obj.textureIndex]} emissiveIntensity={1.0}
                side={THREE.FrontSide}
              />
            </mesh>
            <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]}>
              <meshStandardMaterial color={obj.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
            </mesh>
          </group>
          {/* 背面 */}
          <group position={[0, 0, -0.015]} rotation={[0, Math.PI, 0]}>
            <mesh geometry={photoGeometry}>
              <meshStandardMaterial
                map={textures[obj.textureIndex]}
                roughness={0.5} metalness={0}
                emissive={CONFIG.colors.white} emissiveMap={textures[obj.textureIndex]} emissiveIntensity={1.0}
                side={THREE.FrontSide}
              />
            </mesh>
            <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]}>
              <meshStandardMaterial color={obj.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
            </mesh>
          </group>
        </group>
      ))}
    </group>
  );
};

// --- Component: Christmas Elements ---
const ChristmasElements = () => {
  const count = CONFIG.counts.elements;
  const groupRef = useRef<THREE.Group>(null);

  const boxGeometry = useMemo(() => new THREE.BoxGeometry(0.8, 0.8, 0.8), []);
  const sphereGeometry = useMemo(() => new THREE.SphereGeometry(0.5, 16, 16), []);
  const caneGeometry = useMemo(() => new THREE.CylinderGeometry(0.15, 0.15, 1.2, 8), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map(() => {
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*60, (Math.random()-0.5)*60, (Math.random()-0.5)*60);
      const h = CONFIG.tree.height;
      const y = (Math.random() * h) - (h / 2);
      const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) * 0.95;
      const theta = Math.random() * Math.PI * 2;

      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));

      const type = Math.floor(Math.random() * 3);
      let color; let scale = 1;
      if (type === 0) { color = CONFIG.colors.giftColors[Math.floor(Math.random() * CONFIG.colors.giftColors.length)]; scale = 0.8 + Math.random() * 0.4; }
      else if (type === 1) { color = CONFIG.colors.giftColors[Math.floor(Math.random() * CONFIG.colors.giftColors.length)]; scale = 0.6 + Math.random() * 0.4; }
      else { color = Math.random() > 0.5 ? CONFIG.colors.red : CONFIG.colors.white; scale = 0.7 + Math.random() * 0.3; }

      const rotationSpeed = { x: (Math.random()-0.5)*2.0, y: (Math.random()-0.5)*2.0, z: (Math.random()-0.5)*2.0 };
      return { type, chaosPos, targetPos, color, scale, currentPos: chaosPos.clone(), chaosRotation: new THREE.Euler(Math.random()*Math.PI, Math.random()*Math.PI, Math.random()*Math.PI), rotationSpeed };
    });
  }, [boxGeometry, sphereGeometry, caneGeometry]);

  const desired = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const s = control.spread;
    groupRef.current.children.forEach((child, i) => {
      const mesh = child as THREE.Mesh;
      const objData = data[i];
      desired.copy(objData.targetPos).lerp(objData.chaosPos, s);
      objData.currentPos.lerp(desired, ease(4, delta));
      mesh.position.copy(objData.currentPos);
      mesh.rotation.x += delta * objData.rotationSpeed.x; mesh.rotation.y += delta * objData.rotationSpeed.y; mesh.rotation.z += delta * objData.rotationSpeed.z;
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => {
        let geometry; if (obj.type === 0) geometry = boxGeometry; else if (obj.type === 1) geometry = sphereGeometry; else geometry = caneGeometry;
        return ( <mesh key={i} scale={[obj.scale, obj.scale, obj.scale]} geometry={geometry} rotation={obj.chaosRotation}>
          <meshStandardMaterial color={obj.color} roughness={0.35} metalness={0.25} emissive={obj.color} emissiveIntensity={0.3} />
        </mesh> )})}
    </group>
  );
};

// --- Component: Fairy Lights ---
const FairyLights = () => {
  const count = CONFIG.counts.lights;
  const groupRef = useRef<THREE.Group>(null);
  const geometry = useMemo(() => new THREE.SphereGeometry(0.8, 8, 8), []);

  const data = useMemo(() => {
    return new Array(count).fill(0).map(() => {
      const chaosPos = new THREE.Vector3((Math.random()-0.5)*60, (Math.random()-0.5)*60, (Math.random()-0.5)*60);
      const h = CONFIG.tree.height; const y = (Math.random() * h) - (h / 2); const rBase = CONFIG.tree.radius;
      const currentRadius = (rBase * (1 - (y + (h/2)) / h)) + 0.3; const theta = Math.random() * Math.PI * 2;
      const targetPos = new THREE.Vector3(currentRadius * Math.cos(theta), y, currentRadius * Math.sin(theta));
      const color = CONFIG.colors.lights[Math.floor(Math.random() * CONFIG.colors.lights.length)];
      const speed = 2 + Math.random() * 3;
      return { chaosPos, targetPos, color, speed, currentPos: chaosPos.clone(), timeOffset: Math.random() * 100 };
    });
  }, []);

  const desired = useMemo(() => new THREE.Vector3(), []);
  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const s = control.spread;
    const time = stateObj.clock.elapsedTime;
    groupRef.current.children.forEach((child, i) => {
      const objData = data[i];
      desired.copy(objData.targetPos).lerp(objData.chaosPos, s);
      objData.currentPos.lerp(desired, ease(5, delta));
      const mesh = child as THREE.Mesh;
      mesh.position.copy(objData.currentPos);
      const intensity = (Math.sin(time * objData.speed + objData.timeOffset) + 1) / 2;
      if (mesh.material) { (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = MathUtils.lerp(1.6 + intensity * 2.6, 0.4 + intensity * 0.6, s); }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((obj, i) => ( <mesh key={i} scale={[0.15, 0.15, 0.15]} geometry={geometry}>
          <meshStandardMaterial color={obj.color} emissive={obj.color} emissiveIntensity={0} toneMapped={false} />
        </mesh> ))}
    </group>
  );
};

// --- Component: Top Star (No Photo, Pure Gold 3D Star) ---
const TopStar = () => {
  const groupRef = useRef<THREE.Group>(null);

  const starShape = useMemo(() => {
    const shape = new THREE.Shape();
    const outerRadius = 1.3; const innerRadius = 0.7; const points = 5;
    for (let i = 0; i < points * 2; i++) {
      const radius = i % 2 === 0 ? outerRadius : innerRadius;
      const angle = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
      i === 0 ? shape.moveTo(radius*Math.cos(angle), radius*Math.sin(angle)) : shape.lineTo(radius*Math.cos(angle), radius*Math.sin(angle));
    }
    shape.closePath();
    return shape;
  }, []);

  const starGeometry = useMemo(() => {
    return new THREE.ExtrudeGeometry(starShape, {
      depth: 0.4, // 增加一点厚度
      bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.1, bevelSegments: 3,
    });
  }, [starShape]);

  // 纯金材质
  const goldMaterial = useMemo(() => new THREE.MeshStandardMaterial({
    color: '#FFE0B0',
    emissive: '#FFC49A', // 玫瑰香槟金
    emissiveIntensity: 1.3,
    roughness: 0.2,
    metalness: 0.8,
  }), []);

  useFrame((_, delta) => {
    if (groupRef.current) {
      groupRef.current.rotation.y += delta * 0.5;
      const targetScale = clamp01(1 - control.spread * 1.6); // 树散开一点，星星就先缩小
      groupRef.current.scale.lerp(new THREE.Vector3(targetScale, targetScale, targetScale), ease(6, delta));
    }
  });

  return (
    <group ref={groupRef} position={[0, CONFIG.tree.height / 2 + 1.8, 0]}>
      <Float speed={2} rotationIntensity={0.2} floatIntensity={0.2}>
        <mesh geometry={starGeometry} material={goldMaterial} />
      </Float>
    </group>
  );
};

// --- Dreamy Sky: 深靛蓝到梅紫的渐变夜空 + 粉蓝星云 ---
const SkyMaterial = shaderMaterial(
  { uTime: 0 },
  `varying vec3 vDir;
  void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  `uniform float uTime; varying vec3 vDir;
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    vec3 low = vec3(0.16, 0.06, 0.18);   // 地平线：梅子紫
    vec3 mid = vec3(0.07, 0.04, 0.16);   // 中段：紫罗兰夜
    vec3 top = vec3(0.015, 0.02, 0.07);  // 天顶：深靛蓝
    vec3 col = mix(low, mid, smoothstep(-0.35, 0.15, h));
    col = mix(col, top, smoothstep(0.15, 0.85, h));
    float n1 = fbm(d * 2.2 + vec3(0.0, uTime * 0.006, 0.0));
    float n2 = fbm(d * 4.5 - vec3(uTime * 0.004, 0.0, 0.0) + 7.0);
    col += vec3(0.50, 0.18, 0.40) * smoothstep(0.48, 0.85, n1) * 0.32;  // 粉色星云
    col += vec3(0.14, 0.22, 0.52) * smoothstep(0.52, 0.90, n2) * 0.28;  // 蓝色星云
    col += vec3(0.30, 0.22, 0.45) * pow(max(0.0, 1.0 - abs(h + 0.05) * 2.2), 3.0) * 0.18; // 地平线柔光
    gl_FragColor = vec4(pow(col, vec3(2.2)), 1.0); // 上面用 sRGB 调色，这里转成线性
  }`
);
extend({ SkyMaterial });

const DreamySky = () => {
  const ref = useRef<any>(null);
  useFrame((s) => { if (ref.current) ref.current.uTime = s.clock.elapsedTime; });
  return (
    <mesh renderOrder={-10}>
      <sphereGeometry args={[400, 48, 32]} />
      {/* @ts-ignore */}
      <skyMaterial ref={ref} side={THREE.BackSide} depthWrite={false} />
    </mesh>
  );
};

// --- Twinkling Stars: 彩色、会闪烁、柔光的星星 ---
const StarMaterial = shaderMaterial(
  { uTime: 0, uPixelRatio: 1 },
  `uniform float uTime; uniform float uPixelRatio;
  attribute float aSize; attribute float aPhase; attribute vec3 aColor;
  varying vec3 vColor; varying float vTw;
  void main() {
    vTw = 0.55 + 0.45 * sin(uTime * (0.6 + fract(aPhase * 7.3) * 2.2) + aPhase * 6.2831);
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (0.75 + 0.5 * vTw) * uPixelRatio;
    gl_Position = projectionMatrix * mv;
  }`,
  `varying vec3 vColor; varying float vTw;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float core = smoothstep(0.18, 0.0, d);
    float halo = pow(smoothstep(0.5, 0.0, d), 3.0) * 0.6;
    float a = (core + halo) * (0.35 + 0.65 * vTw);
    gl_FragColor = vec4(vColor * a * 1.6, a);
  }`
);
extend({ StarMaterial });

const TwinkleStars = ({ count = 3500 }: { count?: number }) => {
  const ref = useRef<any>(null);
  const { positions, colors, sizes, phases } = useMemo(() => {
    const palette = ['#FFFFFF', '#FFFFFF', '#D6E4FF', '#FFD6EA', '#FFEBC2', '#E6DAFF'].map(c => new THREE.Color(c));
    const positions = new Float32Array(count * 3), colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count), phases = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2;
      const y = Math.pow(Math.abs(u), 0.8) * Math.sign(u) * 0.9 + 0.1; // 上半天空多一点
      const r = Math.sqrt(Math.max(0, 1 - y * y)), R = 250 + Math.random() * 100;
      positions[i*3] = Math.cos(th) * r * R; positions[i*3+1] = y * R; positions[i*3+2] = Math.sin(th) * r * R;
      const c = palette[Math.floor(Math.random() * palette.length)];
      colors[i*3] = c.r; colors[i*3+1] = c.g; colors[i*3+2] = c.b;
      const big = Math.random() < 0.04;
      sizes[i] = big ? 7 + Math.random() * 6 : 1.5 + Math.random() * 3.5;
      phases[i] = Math.random();
    }
    return { positions, colors, sizes, phases };
  }, [count]);
  useFrame((s) => {
    if (ref.current) { ref.current.uTime = s.clock.elapsedTime; ref.current.uPixelRatio = s.gl.getPixelRatio(); }
  });
  return (
    <points renderOrder={-9}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aColor" args={[colors, 3]} />
        <bufferAttribute attach="attributes-aSize" args={[sizes, 1]} />
        <bufferAttribute attach="attributes-aPhase" args={[phases, 1]} />
      </bufferGeometry>
      {/* @ts-ignore */}
      <starMaterial ref={ref} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
};

// --- Shooting Star: 每隔几秒划过一颗流星 ---
const ShootingStar = () => {
  const SEG = 24;
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SEG * 3), 3));
    const col = new Float32Array(SEG * 4);
    for (let i = 0; i < SEG; i++) {
      const t = i / (SEG - 1); // 0 = 头, 1 = 尾
      col[i*4] = 1.6; col[i*4+1] = 1.4 - t * 0.5; col[i*4+2] = 1.6 - t * 0.2; col[i*4+3] = Math.pow(1 - t, 1.8);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    return g;
  }, []);
  const mat = useMemo(() => new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }), []);
  const line = useMemo(() => new THREE.Line(geo, mat), [geo, mat]);
  const st = useRef({ active: false, t: 0, next: 2 + Math.random() * 3, start: new THREE.Vector3(), dir: new THREE.Vector3(), dur: 1.2 });
  useFrame((_, delta) => {
    const s = st.current;
    if (!s.active) {
      s.next -= delta; line.visible = false;
      if (s.next <= 0) {
        const th = Math.random() * Math.PI * 2;
        s.start.set(Math.cos(th) * 180, 70 + Math.random() * 80, Math.sin(th) * 180);
        const side = new THREE.Vector3(-Math.sin(th), 0, Math.cos(th)).multiplyScalar(Math.random() < 0.5 ? 1 : -1);
        s.dir.copy(side).multiplyScalar(1).add(new THREE.Vector3(0, -0.45 - Math.random() * 0.3, 0)).normalize();
        s.active = true; s.t = 0; s.dur = 0.9 + Math.random() * 0.8;
      }
      return;
    }
    s.t += delta;
    const p = s.t / s.dur;
    if (p >= 1) { s.active = false; s.next = 4 + Math.random() * 6; line.visible = false; return; }
    line.visible = true;
    const travel = 160, tail = 28 * Math.sin(Math.PI * Math.min(1, p * 1.2));
    const head = s.start.clone().addScaledVector(s.dir, travel * p);
    const arr = geo.attributes.position.array as Float32Array;
    for (let i = 0; i < SEG; i++) {
      const q = head.clone().addScaledVector(s.dir, -tail * (i / (SEG - 1)));
      arr[i*3] = q.x; arr[i*3+1] = q.y; arr[i*3+2] = q.z;
    }
    geo.attributes.position.needsUpdate = true;
    mat.opacity = Math.sin(Math.PI * p);
  });
  return <primitive object={line} />;
};

// --- Main Scene Experience ---
const Experience = ({ photos }: { photos: string[] | null }) => {
  const controlsRef = useRef<any>(null);
  // rotationSpeed is in radians per second. Rotate the tree group directly:
  // OrbitControls' damping was swallowing most of setAzimuthalAngle's change.
  const treeRef = useRef<THREE.Group>(null);
  const currentSpeed = useRef(0);
  useFrame((_, delta) => {
    // 散开程度：跟手很快，但不抖
    control.spread = MathUtils.damp(control.spread, control.spreadTarget, 7, delta);
    const rotationSpeed = control.rotHand + control.rotKey;
    if (controlsRef.current) controlsRef.current.autoRotate = rotationSpeed === 0 && control.spread < 0.3;
    // Inertia: speed up quickly, slow down gently (the tree coasts after a fast twist).
    const cur = currentSpeed.current;
    const reversing = rotationSpeed !== 0 && cur !== 0 && Math.sign(rotationSpeed) !== Math.sign(cur);
    const speedingUp = !reversing && Math.abs(rotationSpeed) > Math.abs(cur);
    const lambda = speedingUp ? 8 : reversing ? 4 : 1.5;
    currentSpeed.current = MathUtils.damp(cur, rotationSpeed, lambda, delta);
    if (treeRef.current) treeRef.current.rotation.y += currentSpeed.current * delta;
  });

  return (
    <>
      <PerspectiveCamera makeDefault position={[0, 8, 60]} fov={45} />
      <OrbitControls ref={controlsRef} enablePan={false} enableZoom={true} minDistance={30} maxDistance={120} autoRotateSpeed={0.3} maxPolarAngle={Math.PI / 1.7} />

      <color attach="background" args={['#05040f']} />
      <DreamySky />
      <TwinkleStars />
      <ShootingStar />
      <Suspense fallback={null}><Environment preset="night" background={false} /></Suspense>

      <ambientLight intensity={0.5} color="#3a2850" />
      <pointLight position={[30, 30, 30]} intensity={100} color={CONFIG.colors.warmLight} />
      <pointLight position={[-30, 10, -30]} intensity={60} color="#FF9EC4" />
      <pointLight position={[0, -20, 10]} intensity={30} color="#B8C8FF" />

      <group ref={treeRef} position={[0, -6, 0]}>
        <Foliage />
        <Suspense fallback={null}>
           {photos && <PhotoOrnaments photos={photos} />}
           <ChristmasElements />
           <FairyLights />
           <TopStar />
        </Suspense>
        <Sparkles count={500} scale={50} size={7} speed={0.3} opacity={0.5} color={CONFIG.colors.silver} />
        <Sparkles count={250} scale={40} size={10} speed={0.2} opacity={0.45} color="#FFE2A8" />
      </group>

      <EffectComposer>
        <Bloom luminanceThreshold={0.65} luminanceSmoothing={0.25} intensity={1.3} radius={0.75} mipmapBlur />
        <Vignette eskil={false} offset={0.15} darkness={0.85} />
      </EffectComposer>
    </>
  );
};

// --- Gesture Controller ---
// 手张开多少 → 树散开多少（0% 拳头 = 树，100% 手掌全开 = 散到最远）；转手腕 → 转树
const GestureController = ({ onFormedChange, onStatus, debugMode }: { onFormedChange: (formed: boolean) => void, onStatus: (s: string) => void, debugMode: boolean }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const debugRef = useRef(debugMode);
  debugRef.current = debugMode; // 切换 DEBUG 不再重启摄像头

  useEffect(() => {
    let cancelled = false;
    let gestureRecognizer: GestureRecognizer | null = null;
    let stream: MediaStream | null = null;
    let requestRef = 0;
    let lastVideoTime = -1;
    // 转手腕速度
    let prevAngle: number | null = null, prevTime = 0, twistVel = 0;
    // 手张开程度：经过容错滤波（见 opennessFilter.ts）
    const openFilter = new OpennessFilter();
    let lastFormed: boolean | null = null;

    const setup = async () => {
      onStatus("DOWNLOADING AI...");
      try {
        const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm");
        if (cancelled) return;
        gestureRecognizer = await GestureRecognizer.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task",
            delegate: "GPU"
          },
          runningMode: "VIDEO",
          numHands: 1,
          // 放宽一点，手不容易"跟丢"
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.4,
          minTrackingConfidence: 0.4,
        });
        if (cancelled) return;
        onStatus("REQUESTING CAMERA...");
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } });
          if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play().catch(() => {});
            onStatus("AI READY: SHOW HAND");
            predictWebcam();
          }
        } else {
          onStatus("ERROR: CAMERA PERMISSION DENIED");
        }
      } catch (err: any) {
        if (!cancelled) onStatus(`ERROR: ${err.message || 'MODEL FAILED'}`);
      }
    };

    const predictWebcam = () => {
      if (cancelled) return;
      const video = videoRef.current, canvas = canvasRef.current;
      // 只在摄像头有新画面时才识别，省下来的时间给 3D 画面
      if (gestureRecognizer && video && canvas && video.videoWidth > 0 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const debug = debugRef.current;
        const results = gestureRecognizer.recognizeForVideo(video, performance.now());

        const ctx = canvas.getContext("2d");
        if (ctx) {
          if (debug) {
            canvas.width = video.videoWidth; canvas.height = video.videoHeight;
            const drawingUtils = new DrawingUtils(ctx);
            for (const landmarks of results.landmarks) {
              drawingUtils.drawConnectors(landmarks, GestureRecognizer.HAND_CONNECTIONS, { color: "#FFC2D6", lineWidth: 2 });
              drawingUtils.drawLandmarks(landmarks, { color: "#F7D9A8", lineWidth: 1 });
            }
          } else ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        if (results.landmarks.length > 0) {
          const lm = results.landmarks[0];
          const aspect = video.videoWidth / video.videoHeight; // x、y 的比例不同，要校正才不会被转手影响

          // ---- 转手腕：手腕(0) → 中指根(9) 的角度，以自己眼睛看的方向为准 ----
          const wrist = lm[0], knuckle = lm[9];
          const dx = -(knuckle.x - wrist.x) * aspect; // 镜像
          const up = wrist.y - knuckle.y;             // 图像 y 向下
          const angleDeg = Math.atan2(dx, up) * 180 / Math.PI;
          const DEAD = 15, FULL = 60, MAX_SPEED = 2.5;
          const strength = clamp01((Math.abs(angleDeg) - DEAD) / (FULL - DEAD));
          const steady = Math.sign(angleDeg) * strength * MAX_SPEED;
          // 转得越快，树转得越快
          const now = performance.now();
          if (prevAngle !== null && now > prevTime) {
            const v = (angleDeg - prevAngle) / ((now - prevTime) / 1000);
            twistVel = twistVel * 0.6 + v * 0.4;
          }
          prevAngle = angleDeg; prevTime = now;
          const outward = Math.sign(twistVel) === Math.sign(angleDeg) && Math.abs(angleDeg) > 5;
          const FLICK_MIN = 60, FLICK_GAIN = 0.02, FLICK_MAX = 9;
          const flick = outward ? Math.sign(twistVel) * Math.min(FLICK_MAX, Math.max(0, Math.abs(twistVel) - FLICK_MIN) * FLICK_GAIN) : 0;
          control.rotHand = steady + flick;

          // ---- 手张开多少：用 3D 坐标量每根手指"有多直" ----
          // 直度 = 指根到指尖的直线距离 ÷ 手指三节的总长。伸直 ≈ 1.0，握拳 ≈ 0.4。
          // 用 3D 是因为手指是往镜头方向弯的，平面画面里看不准；也不受手掌倾斜、离镜头远近影响。
          const w3 = results.worldLandmarks?.[0];
          const pts = w3 && w3.length === 21 ? w3 : lm;
          const d3 = (a: number, b: number) => Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y, pts[a].z - pts[b].z);
          const fingers = [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
          let sum = 0;
          for (const [mcp, pip, dip, tip] of fingers) {
            const straight = d3(mcp, tip) / Math.max(1e-6, d3(mcp, pip) + d3(pip, dip) + d3(dip, tip));
            sum += clamp01((straight - 0.42) / (0.97 - 0.42));
          }
          const rawOpen = clamp01((sum / 4 - 0.05) / 0.9);
          const top = results.gestures?.[0]?.[0];
          const handSize = Math.hypot((lm[9].x - lm[0].x) * aspect, lm[9].y - lm[0].y);
          const open = openFilter.update({
            raw: rawOpen, gesture: top?.categoryName, gestureScore: top?.score,
            palmX: lm[9].x * aspect, palmY: lm[9].y, handSize, t: performance.now(),
            twistDeg: angleDeg, twistVel: twistVel, // 转手的时候锁住散开程度
          });
          control.spreadTarget = open;
          const formed = open < 0.5;
          if (formed !== lastFormed) { lastFormed = formed; onFormedChange(formed); }


          if (debug) onStatus(`OPEN ${(open * 100).toFixed(0)}% (raw ${(rawOpen * 100).toFixed(0)}%) · ${top?.categoryName ?? '-'}${openFilter.twistLocked ? ' · TWIST-LOCK' : openFilter.frozen ? ' · HOLD' : ''} · TWIST ${angleDeg.toFixed(0)}°`);
        } else {
          // 手离开镜头：树停在当下的样子，不乱跳
          control.rotHand = 0; prevAngle = null; twistVel = 0; openFilter.handLost();
          if (debug) onStatus("AI READY: NO HAND");
        }
      }
      requestRef = requestAnimationFrame(predictWebcam);
    };

    setup();
    return () => {
      cancelled = true;
      cancelAnimationFrame(requestRef);
      stream?.getTracks().forEach(t => t.stop());
      gestureRecognizer?.close();
      control.rotHand = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <video ref={videoRef} style={{ opacity: debugMode ? 0.6 : 0, position: 'fixed', top: 0, right: 0, width: debugMode ? '320px' : '1px', zIndex: debugMode ? 100 : -1, pointerEvents: 'none', transform: 'scaleX(-1)' }} playsInline muted autoPlay />
      <canvas ref={canvasRef} style={{ position: 'fixed', top: 0, right: 0, width: debugMode ? '320px' : '1px', height: debugMode ? 'auto' : '1px', zIndex: debugMode ? 101 : -1, pointerEvents: 'none', transform: 'scaleX(-1)' }} />
    </>
  );
};

// --- Password Gate: 朋友打开先输入密码 ---
const PasswordGate = ({ onUnlock }: { onUnlock: (urls: string[]) => void }) => {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!pw || busy) return;
    setBusy(true); setMsg('解锁中…');
    try {
      const urls = await unlockPhotos(pw, (d, t) => setMsg(`正在打开照片 ${d} / ${t}`));
      onUnlock(urls);
    } catch (err: any) {
      setMsg(err?.message === 'WRONG_PASSWORD' ? '密码不对，再试一次 · Wrong password' : '照片载入失败，请重新整理页面');
      setBusy(false);
    }
  };
  const pink = '#FFD1E3';
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', background: 'radial-gradient(ellipse at center, rgba(40,20,60,0.35), rgba(5,4,15,0.75))' }}>
      <form onSubmit={submit} style={{ width: '100%', maxWidth: '340px', textAlign: 'center', padding: '32px 26px', borderRadius: '24px', background: 'rgba(30,18,48,0.55)', border: '1px solid rgba(255,183,208,0.35)', boxShadow: '0 0 40px rgba(255,150,200,0.18)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)', fontFamily: 'sans-serif', color: '#FFE9F1' }}>
        <div style={{ fontSize: '34px', marginBottom: '6px' }}>🎄</div>
        <div style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic', fontSize: '22px', color: '#F7D9A8', marginBottom: '4px' }}>Merry Christmas</div>
        <div style={{ fontSize: '12px', letterSpacing: '1px', opacity: 0.7, marginBottom: '22px' }}>输入密码打开圣诞树 · Enter password</div>
        <input type="password" value={pw} onChange={e => setPw(e.target.value)} autoFocus disabled={busy} placeholder="密码 / Password"
          style={{ width: '100%', boxSizing: 'border-box', padding: '12px 16px', borderRadius: '999px', border: `1px solid ${pink}66`, background: 'rgba(255,255,255,0.08)', color: '#fff', fontSize: '16px', outline: 'none', textAlign: 'center' }} />
        <button type="submit" disabled={busy || !pw}
          style={{ marginTop: '14px', width: '100%', padding: '12px', borderRadius: '999px', border: 'none', cursor: busy ? 'default' : 'pointer', fontSize: '14px', letterSpacing: '3px', fontWeight: 'bold', color: '#3a1838', background: 'linear-gradient(90deg, #FFC2D6, #F7D9A8)', opacity: busy || !pw ? 0.6 : 1 }}>
          {busy ? '…' : 'OPEN'}
        </button>
        <div style={{ minHeight: '18px', marginTop: '12px', fontSize: '12px', color: msg.includes('不对') || msg.includes('失败') ? '#FF9BB3' : 'rgba(255,233,241,0.7)' }}>{msg}</div>
      </form>
    </div>
  );
};

// --- App Entry ---
export default function GrandTreeApp() {
  // 只用来显示按钮文字；真正的散开程度在 control.spreadTarget
  const [formed, setFormed] = useState(false);
  const [aiStatus, setAiStatus] = useState("INITIALIZING...");
  const [debugMode, setDebugMode] = useState(false);
  const [photos, setPhotos] = useState<string[] | null>(null);
  // Keyboard fallback: hold ← / → to turn the tree (works without a camera).
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') control.rotKey = -1.5;
      if (e.key === 'ArrowRight') control.rotKey = 1.5;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') control.rotKey = 0;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  return (
    <div style={{ width: '100vw', height: '100vh', backgroundColor: '#05040f', position: 'relative', overflow: 'hidden' }}>
      <div style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0, zIndex: 1 }}>
        <Canvas dpr={[1, 2]} gl={{ toneMapping: THREE.ReinhardToneMapping }} shadows>
            <Experience photos={photos} />
        </Canvas>
      </div>
      {photos && <GestureController onFormedChange={setFormed} onStatus={setAiStatus} debugMode={debugMode} />}
      {!photos && <PasswordGate onUnlock={(urls) => { setPhotos(urls); control.spreadTarget = 0; setFormed(true); }} />}

      {/* UI - Stats */}
      <div style={{ position: 'absolute', bottom: '30px', left: '40px', color: '#888', zIndex: 10, fontFamily: 'sans-serif', userSelect: 'none' }}>
        <div style={{ marginBottom: '15px' }}>
          <p style={{ fontSize: '10px', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: '4px' }}>Memories</p>
          <p style={{ fontSize: '24px', color: '#F7D9A8', fontWeight: 'bold', margin: 0 }}>
            {CONFIG.counts.ornaments.toLocaleString()} <span style={{ fontSize: '10px', color: '#555', fontWeight: 'normal' }}>POLAROIDS</span>
          </p>
        </div>
        <div>
          <p style={{ fontSize: '10px', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: '4px' }}>Foliage</p>
          <p style={{ fontSize: '24px', color: '#8FD3B6', fontWeight: 'bold', margin: 0 }}>
            {(CONFIG.counts.foliage / 1000).toFixed(0)}K <span style={{ fontSize: '10px', color: '#555', fontWeight: 'normal' }}>EMERALD NEEDLES</span>
          </p>
        </div>
      </div>

      {/* UI - Buttons */}
      <div style={{ position: 'absolute', bottom: '30px', right: '40px', zIndex: 10, display: 'flex', gap: '10px' }}>
        <button onClick={() => setDebugMode(!debugMode)} style={{ padding: '12px 15px', backgroundColor: debugMode ? '#F7D9A8' : 'rgba(20,10,30,0.45)', border: '1px solid #F7D9A8', color: debugMode ? '#2a1638' : '#F7D9A8', borderRadius: '999px', fontFamily: 'sans-serif', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer', backdropFilter: 'blur(4px)' }}>
           {debugMode ? 'HIDE DEBUG' : '🛠 DEBUG'}
        </button>
        <button onClick={() => { control.spreadTarget = formed ? 1 : 0; setFormed(!formed); }} style={{ padding: '12px 30px', backgroundColor: 'rgba(20,10,30,0.45)', border: '1px solid rgba(255, 183, 208, 0.6)', color: '#FFE3EE', borderRadius: '999px', boxShadow: '0 0 18px rgba(255,150,200,0.25)', fontFamily: 'serif', fontSize: '14px', fontWeight: 'bold', letterSpacing: '3px', textTransform: 'uppercase', cursor: 'pointer', backdropFilter: 'blur(4px)' }}>
           {formed ? 'Disperse' : 'Assemble Tree'}
        </button>
      </div>

      {/* UI - AI Status */}
      <div style={{ position: 'absolute', top: '20px', left: '50%', transform: 'translateX(-50%)', color: aiStatus.includes('ERROR') ? '#FF0000' : 'rgba(255, 220, 235, 0.5)', fontSize: '10px', letterSpacing: '2px', zIndex: 10, background: 'rgba(0,0,0,0.5)', padding: '4px 8px', borderRadius: '4px' }}>
        {aiStatus}
      </div>
    </div>
  );
}