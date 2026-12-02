// ============================================================================
// MODULE 5: 4 ARTICULATED DUAL-ARM VIEWMODELS, 3D MODS, PIP OPTIC & BALLISTICS
// ============================================================================
import * as THREE from 'three';
import { batchGroupMeshes } from './world_arena.js';

export function createWeaponSystem({ camera, renderPipeline, sfx, simPrng, vfxPrng, state, biome }) {
  const { sharedTextures, pools, renderer, scene } = renderPipeline;
  const {
    brushedRoughTex, brushedNormalTex, polymerNormalTex,
    corduraFoldTex, weaveBumpTex, muzzleFlashTex,
  } = sharedTextures;

  const weaponRig = new THREE.Group();
  weaponRig.updateMatrixWorld = function (force) {
    if (!this.visible && !force) return;
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.parent === null) this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const ch = this.children;
    for (let i = 0; i < ch.length; i++) {
      if (ch[i].visible) ch[i].updateMatrixWorld(force);
    }
  };
  camera.add(weaponRig);

  const muzzleFlashGroup = new THREE.Group();
  const mfMat = new THREE.MeshBasicMaterial({
    map: muzzleFlashTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const mfFront = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), mfMat);
  const mfSideA = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.15), mfMat); mfSideA.rotation.y = Math.PI / 2; mfSideA.position.z = -0.13;
  const mfSideB = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.15), mfMat); mfSideB.rotation.y = Math.PI / 2; mfSideB.rotation.x = Math.PI / 2; mfSideB.position.z = -0.13;
  muzzleFlashGroup.add(mfFront, mfSideA, mfSideB);
  muzzleFlashGroup.position.set(0.165, -0.143, -1.48);
  muzzleFlashGroup.visible = false;
  weaponRig.add(muzzleFlashGroup);

  // True 3D Picture-in-Picture RenderTarget & Optic Camera for Rail-AWP
  const pipTarget = new THREE.WebGLRenderTarget(192, 192, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    type: THREE.UnsignedByteType,
  });
  pipTarget.texture.generateMipmaps = false;
  const pipCamera = new THREE.PerspectiveCamera(13, 1.0, 0.25, 460);
  pipCamera.rotation.order = 'YXZ';

  const SCOPE_MODE_MAP = { standard: 0, thermal: 1, nvg: 2 };
  const SCOPE_MODES = ['standard', 'thermal', 'nvg'];
  const SCOPE_LABELS = {
    standard: 'OPTIC · 光学直视 [T]',
    thermal: 'OPTIC · FLIR 热成像 [T]',
    nvg: 'OPTIC · 夜视微光 NVG [T]',
  };

  const pipScopeMat = new THREE.ShaderMaterial({
    uniforms: {
      tScope: { value: pipTarget.texture },
      uTime: { value: 0 },
      uMode: { value: 0 },
      uTexel: { value: 1.0 / 192.0 },
      uParallax: { value: new THREE.Vector2(0, 0) },
      uActive: { value: 0.0 },
      uRecoil: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalV, vViewDir;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform sampler2D tScope;
      uniform float uTime, uMode, uTexel, uActive, uRecoil;
      uniform vec2 uParallax;
      varying vec2 vUv;
      varying vec3 vNormalV, vViewDir;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

      vec3 flirRamp(float t) {
        vec3 c0 = vec3(0.04, 0.10, 0.28);
        vec3 c1 = vec3(0.62, 0.14, 0.52);
        vec3 c2 = vec3(1.28, 0.50, 0.08);
        vec3 c3 = vec3(1.55, 1.44, 0.95);
        if (t < 0.35) return mix(c0, c1, t / 0.35);
        if (t < 0.72) return mix(c1, c2, (t - 0.35) / 0.37);
        return mix(c2, c3, (t - 0.72) / 0.28);
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float rad = length(p);
        if (uActive < 0.04) {
          float fres = pow(1.0 - max(dot(normalize(vNormalV), normalize(vViewDir)), 0.0), 2.4);
          vec3 glassCol = mix(vec3(0.03, 0.09, 0.16), vec3(0.18, 0.62, 0.96), fres * 0.78);
          float spec = smoothstep(0.55, 0.92, 1.0 - length(p - vec2(-0.35, 0.38)));
          gl_FragColor = vec4(glassCol + vec3(0.35, 0.65, 0.92) * spec * 0.35, 1.0);
          return;
        }

        vec2 eyeShift = clamp(uParallax, vec2(-0.22), vec2(0.22));
        float barrel = 1.0 + 0.055 * dot(p, p);
        vec2 sampleUv = clamp(vec2(0.5) + (p * barrel) * 0.5 + eyeShift * 0.07, vec2(0.01), vec2(0.99));
        vec3 raw = texture2D(tScope, sampleUv).rgb;

        float lL = luma(texture2D(tScope, clamp(sampleUv - vec2(uTexel, 0.0), 0.01, 0.99)).rgb);
        float lR = luma(texture2D(tScope, clamp(sampleUv + vec2(uTexel, 0.0), 0.01, 0.99)).rgb);
        float lD = luma(texture2D(tScope, clamp(sampleUv - vec2(0.0, uTexel), 0.01, 0.99)).rgb);
        float lU = luma(texture2D(tScope, clamp(sampleUv + vec2(0.0, uTexel), 0.01, 0.99)).rgb);
        float edge = length(vec2(lR - lL, lU - lD));

        vec3 viewCol;
        vec3 retCol;
        if (uMode > 0.5 && uMode < 1.5) {
          // Thermal FLIR mode
          float heat = clamp(luma(raw) * 1.18 + edge * 1.35 + 0.06, 0.0, 1.0);
          viewCol = flirRamp(heat);
          float scan = 0.94 + 0.06 * sin(vUv.y * 256.0 * 1.5);
          viewCol *= scan;
          retCol = vec3(0.22, 0.96, 1.0);
        } else if (uMode >= 1.5) {
          // NVG emerald phosphor mode
          float nvgLum = clamp(luma(raw) * 1.48 + 0.05, 0.0, 1.25);
          float grain = (hash12(vUv * 256.0 + fract(uTime * 17.3)) - 0.5) * 0.09;
          viewCol = vec3(0.16, 1.35, 0.58) * (nvgLum + edge * 0.52 + grain);
          retCol = vec3(1.0, 0.88, 0.36);
        } else {
          // Standard crisp optical mode
          viewCol = (raw / (raw + vec3(0.42))) * 1.38;
          viewCol += vec3(0.05, 0.22, 0.38) * smoothstep(0.84, 1.0, rad);
          retCol = vec3(0.06, 0.08, 0.10);
        }

        // Crisp Mil-Dot Stadia Reticle
        float lineH = smoothstep(0.010, 0.002, abs(p.y)) * step(0.05, abs(p.x)) * step(abs(p.x), 0.86);
        float lineV = smoothstep(0.010, 0.002, abs(p.x)) * step(0.05, abs(p.y)) * step(abs(p.y), 0.86);
        float stadia = 0.0;
        for (int k = 1; k <= 3; k++) {
          float tk = float(k) * 0.22;
          stadia += smoothstep(0.022, 0.006, abs(abs(p.x) - tk)) * step(abs(p.y), 0.038);
          stadia += smoothstep(0.022, 0.006, abs(abs(p.y) - tk)) * step(abs(p.x), 0.038);
        }
        float centerDot = smoothstep(0.032, 0.008, rad);
        float retMask = clamp(lineH + lineV + stadia, 0.0, 1.0);
        viewCol = mix(viewCol, retCol, retMask * 0.92);
        vec3 dotCol = (uMode >= 0.5 && uMode < 1.5) ? vec3(0.25, 1.0, 1.0) : vec3(0.99, 0.76, 0.16);
        viewCol = mix(viewCol, dotCol * 1.25, centerDot);

        // Eye-relief scope shadow + bevel vignette
        float eyeShadow = 1.0 - smoothstep(0.76, 1.0, length(p - eyeShift * 0.85));
        float rimBevel = smoothstep(1.0, 0.90, rad);
        viewCol *= eyeShadow * rimBevel;
        gl_FragColor = vec4(viewCol, 1.0);
      }
    `,
  });

  const parallaxHoloMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uParallax: { value: new THREE.Vector2(0, 0) } },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vLocalView;
      void main() {
        vUv = uv;
        vec3 camLocal = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vLocalView = normalize(position - camLocal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec2 uParallax;
      varying vec2 vUv;
      varying vec3 vLocalView;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        vec2 shift = (vLocalView.xy / max(0.25, abs(vLocalView.z))) * 0.46 + uParallax;
        vec2 rp = p + shift;
        float r = length(rp);
        vec3 glassBg = vec3(0.03, 0.16, 0.22) * (0.35 + 0.25 * (1.0 - length(p)));
        float ring = smoothstep(0.055, 0.016, abs(r - 0.50));
        float tickX = smoothstep(0.032, 0.010, abs(rp.y)) * step(0.42, abs(rp.x)) * step(abs(rp.x), 0.72);
        float tickY = smoothstep(0.032, 0.010, abs(rp.x)) * step(0.42, abs(rp.y)) * step(abs(rp.y), 0.72);
        float dotC = smoothstep(0.085, 0.025, r);
        float ret = clamp(ring + tickX + tickY + dotC * 1.25, 0.0, 1.35);
        float aperture = smoothstep(1.0, 0.84, max(abs(p.x), abs(p.y)));
        vec3 retCol = vec3(0.18, 1.65, 0.78) * ret * (0.95 + 0.05 * sin(uTime * 36.0));
        vec3 outCol = (glassBg + retCol) * aperture;
        float alpha = clamp((0.22 + ret * 0.92) * aperture, 0.0, 1.0);
        gl_FragColor = vec4(outCol, alpha);
      }
    `,
  });

  const armCorduraMat = new THREE.MeshStandardMaterial({
    map: corduraFoldTex, color: 0xb8c2d0, roughness: 0.88, metalness: 0.05,
    normalMap: polymerNormalTex, normalScale: new THREE.Vector2(0.45, 0.45),
  });
  const sharedArmVColMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const tagVColW = (mat, tgt) => { mat.userData.__vcolTarget = tgt; return mat; };
  const armGloveLeather = tagVColW(new THREE.MeshLambertMaterial({ color: 0x242e3f }), sharedArmVColMat);
  const armCarbonCapMat = tagVColW(new THREE.MeshLambertMaterial({ color: 0x334052 }), sharedArmVColMat);
  const armVelcroMat = tagVColW(new THREE.MeshLambertMaterial({ color: 0x453e35 }), sharedArmVColMat);
  const armBuckleMat = tagVColW(new THREE.MeshLambertMaterial({ color: 0x8b98ac }), sharedArmVColMat);
  const armWristScreenMat = new THREE.MeshBasicMaterial({ color: 0x22a6e0 });

  function createArmoredTacticalArm(handPos, elbowPos, shoulderPos, isLeft) {
    const root = new THREE.Group();
    const corduraMat = armCorduraMat;
    const gloveLeather = armGloveLeather;
    const carbonCapMat = armCarbonCapMat;
    const velcroMat = armVelcroMat;
    const buckleMat = armBuckleMat;

    const pHand = new THREE.Vector3(...handPos);
    const pElbow = new THREE.Vector3(...elbowPos);
    const pShoulder = new THREE.Vector3(...shoulderPos);
    const armVec = new THREE.Vector3().subVectors(pElbow, pHand);
    const armDir = armVec.clone().normalize();
    const armLen = armVec.length();
    const qAlign = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), armDir);

    const hand = new THREE.Group();
    hand.position.copy(pHand);
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.056, 0.096), gloveLeather);
    palm.position.set(isLeft ? 0.008 : -0.008, -0.006, 0);
    const backHand = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.034, 0.088), gloveLeather);
    backHand.position.set(isLeft ? -0.010 : 0.010, 0.016, 0.004);
    const knucklePlate = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.052, 5, 10), carbonCapMat);
    knucklePlate.rotation.x = Math.PI / 2;
    knucklePlate.position.set(isLeft ? -0.022 : 0.022, 0.028, -0.018);
    const backTrim = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.064), velcroMat);
    backTrim.position.set(isLeft ? -0.036 : 0.036, 0.016, 0.012);
    for (let f = 0; f < 4; f++) {
      const fin = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.040, 4, 8), gloveLeather);
      fin.rotation.z = Math.PI / 2;
      fin.rotation.y = isLeft ? 0.14 : -0.14;
      fin.position.set(isLeft ? 0.034 : -0.030, -0.020 + f * 0.005, -0.044 + f * 0.022);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.010, 0.014), carbonCapMat);
      cap.position.set(isLeft ? -0.004 : 0.004, 0.009, 0);
      fin.add(cap);
      hand.add(fin);
    }
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0155, 0.056, 5, 8), gloveLeather);
    thumb.rotation.x = Math.PI / 2;
    thumb.rotation.z = isLeft ? -0.48 : 0.34;
    thumb.position.set(isLeft ? 0.020 : -0.026, 0.044, -0.016);
    const thumbPad = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.010, 0.022), carbonCapMat);
    thumbPad.position.set(isLeft ? 0.012 : -0.016, 0.056, -0.006);
    hand.add(palm, backHand, knucklePlate, backTrim, thumb, thumbPad);
    root.add(hand);

    const pWrist = pHand.clone().addScaledVector(armDir, 0.058);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.052, 0.054, 14), velcroMat);
    cuff.position.copy(pWrist); cuff.quaternion.copy(qAlign);
    const cuffTrim = new THREE.Mesh(new THREE.CylinderGeometry(0.057, 0.056, 0.014, 14), carbonCapMat);
    cuffTrim.position.copy(pWrist).addScaledVector(armDir, 0.018); cuffTrim.quaternion.copy(qAlign);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.018, 0.022), buckleMat);
    buckle.position.copy(pWrist).add(new THREE.Vector3(isLeft ? -0.048 : 0.048, 0.008, 0));
    root.add(cuff, cuffTrim, buckle);

    if (isLeft) {
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.014, 0.042), carbonCapMat);
      bezel.position.copy(pWrist).add(new THREE.Vector3(-0.016, 0.042, 0.004));
      bezel.quaternion.copy(qAlign);
      const screen = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.016, 0.026), armWristScreenMat);
      screen.position.copy(pWrist).add(new THREE.Vector3(-0.016, 0.044, 0.004));
      screen.quaternion.copy(qAlign);
      root.add(bezel, screen);
    }

    const pStart = pHand.clone().addScaledVector(armDir, 0.068);
    const segLen = Math.max(0.20, armLen - 0.068);
    const sleeveGroup = new THREE.Group();
    sleeveGroup.position.copy(pStart).addScaledVector(armDir, segLen * 0.5);
    sleeveGroup.quaternion.copy(qAlign);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.086, 0.056, segLen, 14), corduraMat);
    sleeve.scale.set(1.16, 1.0, 0.92);
    sleeveGroup.add(sleeve);
    const seamBand = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.068, 0.026, 14), carbonCapMat);
    seamBand.scale.set(1.17, 1.0, 0.93);
    seamBand.position.y = -0.02;
    sleeveGroup.add(seamBand);
    root.add(sleeveGroup);

    const elbowCap = new THREE.Mesh(new THREE.SphereGeometry(0.088, 10, 8), corduraMat);
    elbowCap.position.copy(pElbow);
    root.add(elbowCap);
    const upperVec = new THREE.Vector3().subVectors(pShoulder, pElbow);
    if (upperVec.length() > 0.05) {
      const qUpper = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), upperVec.clone().normalize());
      const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.086, upperVec.length(), 12), corduraMat);
      upperArm.position.copy(pElbow).addScaledVector(upperVec, 0.5);
      upperArm.quaternion.copy(qUpper);
      const shoulderPad = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.10, 0.16), carbonCapMat);
      shoulderPad.position.copy(pShoulder);
      root.add(upperArm, shoulderPad);
    }
    // Pre-batch arm geometry internally to keep draw calls minimal while preserving discrete arm Group
    batchGroupMeshes(root, 2);
    return root;
  }

  function buildWeaponModMeshes(slot, weaponModel, mats) {
    const { gunMetal, chromeSteel, darkPolymer, fdeAlloy, cyanGlow, amberGlow, copperMat, greenLaserMat, laserDotMat } = mats;
    const modRoot = weaponModel.userData.modRoot;
    const modGroups = {};

    const cfg = {
      1: { barrelY: 0.012, muzzleZ: -0.82, barrelZ: -0.48, magPos: [0, -0.142, -0.088], railPos: [0.044, 0.020, -0.46], supR: 0.029, supL: 0.22 },
      2: { barrelY: 0.026, muzzleZ: -0.92, barrelZ: -0.52, magPos: [0, -0.026, -0.78], railPos: [0.044, 0.008, -0.54], supR: 0.036, supL: 0.22 },
      3: { barrelY: 0.025, muzzleZ: -0.96, barrelZ: -0.56, magPos: [0, -0.095, -0.12], railPos: [0.044, 0.025, -0.52], supR: 0.034, supL: 0.24 },
      4: { barrelY: 0.025, muzzleZ: -0.76, barrelZ: -0.50, magPos: [0, -0.010, -0.21], railPos: [0.052, 0.010, -0.46], supR: 0.056, supL: 0.20 },
    }[slot];

    // 1. mod_suppressor (fluted suppressor + titanium collar + baffle rings)
    const supGrp = new THREE.Group();
    if (slot === 2) {
      const salvo = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.064, cfg.supL), darkPolymer);
      salvo.position.set(0, cfg.barrelY, cfg.muzzleZ - cfg.supL * 0.46);
      const collar = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.070, 0.026), chromeSteel);
      collar.position.set(0, cfg.barrelY, cfg.muzzleZ);
      supGrp.add(salvo, collar);
    } else {
      const supBody = new THREE.Mesh(new THREE.CylinderGeometry(cfg.supR, cfg.supR, cfg.supL, 14), darkPolymer);
      supBody.rotation.x = Math.PI / 2;
      supBody.position.set(0, cfg.barrelY, cfg.muzzleZ - cfg.supL * 0.45);
      const col = new THREE.Mesh(new THREE.TorusGeometry(cfg.supR + 0.002, 0.005, 6, 14), chromeSteel);
      col.position.set(0, cfg.barrelY, cfg.muzzleZ - 0.02);
      const midRing = new THREE.Mesh(new THREE.TorusGeometry(cfg.supR + 0.002, 0.004, 6, 14), gunMetal);
      midRing.position.set(0, cfg.barrelY, cfg.muzzleZ - cfg.supL * 0.45);
      const tipRing = new THREE.Mesh(new THREE.TorusGeometry(cfg.supR - 0.002, 0.005, 6, 14), chromeSteel);
      tipRing.position.set(0, cfg.barrelY, cfg.muzzleZ - cfg.supL * 0.90);
      supGrp.add(supBody, col, midRing, tipRing);
    }
    supGrp.visible = false;
    modRoot.add(supGrp);
    modGroups.mod_suppressor = supGrp;

    // 2. mod_drum_mag (C-Mag / extended tube / staggered mag / glowing drum collar)
    const drumGrp = new THREE.Group();
    if (slot === 1) {
      drumGrp.position.set(cfg.magPos[0], cfg.magPos[1], cfg.magPos[2]);
      const neck = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.11, 0.086), darkPolymer);
      neck.position.set(0, 0.02, 0);
      const drumL = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.082, 14), darkPolymer);
      drumL.rotation.x = Math.PI / 2; drumL.position.set(-0.068, -0.055, 0.004);
      const drumR = drumL.clone(); drumR.position.x = 0.068;
      const capL = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.088, 12), fdeAlloy);
      capL.rotation.x = Math.PI / 2; capL.position.set(-0.068, -0.055, 0.004);
      const capR = capL.clone(); capR.position.x = 0.068;
      drumGrp.add(neck, drumL, drumR, capL, capR);
    } else if (slot === 2) {
      const extTube = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 12), chromeSteel);
      extTube.rotation.x = Math.PI / 2; extTube.position.set(0, cfg.magPos[1], cfg.magPos[2]);
      const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.068, 0.028), fdeAlloy);
      clamp.position.set(0, 0.0, cfg.magPos[2] - 0.04);
      drumGrp.add(extTube, clamp);
    } else if (slot === 3) {
      const extMag = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.16, 0.12), gunMetal);
      extMag.position.set(0, cfg.magPos[1], cfg.magPos[2]);
      const basePad = new THREE.Mesh(new THREE.BoxGeometry(0.060, 0.022, 0.128), cyanGlow);
      basePad.position.set(0, cfg.magPos[1] - 0.082, cfg.magPos[2]);
      drumGrp.add(extMag, basePad);
    } else {
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.118, 0.012, 8, 18), amberGlow);
      collar.position.set(0, -0.01, -0.14);
      const collar2 = collar.clone(); collar2.position.z = -0.28;
      drumGrp.add(collar, collar2);
    }
    drumGrp.visible = false;
    modRoot.add(drumGrp);
    modGroups.mod_drum_mag = drumGrp;

    // 3. mod_cryo_coils (forward helical copper/titanium cryo coils + frosted cyan tubes)
    const cryoR = slot === 4 ? 0.058 : 0.036;
    const shroudR = slot === 4 ? 0.064 : 0.046;
    const cryoGrp = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const z = cfg.barrelZ - 0.13 - i * 0.046;
      const coil = new THREE.Mesh(new THREE.TorusGeometry(cryoR, 0.006, 6, 14), i % 2 === 0 ? copperMat : cyanGlow);
      coil.position.set(0, cfg.barrelY, z);
      cryoGrp.add(coil);
    }
    [-(cryoR - 0.002), cryoR - 0.002].forEach((sx) => {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.18, 8), cyanGlow);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(sx, cfg.barrelY - 0.012, cfg.barrelZ - 0.20);
      cryoGrp.add(tube);
    });
    cryoGrp.visible = false;
    modRoot.add(cryoGrp);
    modGroups.mod_cryo_coils = cryoGrp;

    // 4. mod_thermal_shroud (rear ventilated brass-titanium shroud + glowing orange fins)
    const thermGrp = new THREE.Group();
    const shroud = new THREE.Mesh(new THREE.CylinderGeometry(shroudR, shroudR, 0.20, 12, 1, true), copperMat);
    shroud.rotation.x = Math.PI / 2;
    shroud.position.set(0, cfg.barrelY, cfg.barrelZ + 0.02);
    thermGrp.add(shroud);
    for (let i = 0; i < 5; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(shroudR * 2.15, 0.012, 0.020), i % 2 === 0 ? amberGlow : gunMetal);
      fin.position.set(0, cfg.barrelY, cfg.barrelZ + 0.10 - i * 0.042);
      thermGrp.add(fin);
    }
    thermGrp.visible = false;
    modRoot.add(thermGrp);
    modGroups.mod_thermal_shroud = thermGrp;

    // 5. mod_laser_sight (PEQ-15 box + beam + raycasted dot)
    const laserGrp = new THREE.Group();
    const peq = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.028, 0.090), fdeAlloy);
    peq.position.set(cfg.railPos[0], cfg.railPos[1], cfg.railPos[2]);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.010, 8), darkPolymer);
    cap.position.set(cfg.railPos[0], cfg.railPos[1] + 0.016, cfg.railPos[2] + 0.01);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.0020, 0.0036, 1.80, 6), greenLaserMat);
    beam.rotation.x = Math.PI / 2;
    beam.position.set(cfg.railPos[0] + 0.008, cfg.railPos[1], cfg.railPos[2] - 0.94);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 8), laserDotMat);
    dot.position.set(cfg.railPos[0] + 0.008, cfg.railPos[1], cfg.railPos[2] - 2.6);
    laserGrp.add(peq, cap, beam, dot);
    laserGrp.visible = false;
    modRoot.add(laserGrp);
    modGroups.mod_laser_sight = laserGrp;

    weaponModel.userData.modGroups = modGroups;
    weaponModel.userData.laserBeam = beam;
    weaponModel.userData.laserDot = dot;
    weaponModel.userData.laserOriginLocal = new THREE.Vector3(cfg.railPos[0] + 0.008, cfg.railPos[1], cfg.railPos[2] - 0.04);
  }

  function buildWeaponModels() {
    const sharedWeaponMetalVCol = new THREE.MeshStandardMaterial({
      color: 0xffffff, vertexColors: true, roughness: 0.34, metalness: 0.78,
      roughnessMap: brushedRoughTex, normalMap: brushedNormalTex, normalScale: new THREE.Vector2(0.45, 0.45),
    });
    const sharedWeaponMatteVCol = new THREE.MeshLambertMaterial({ vertexColors: true });
    const gunMetal = tagVColW(new THREE.MeshStandardMaterial({ color: 0x2e3847 }), sharedWeaponMetalVCol);
    const lowerAlloy = tagVColW(new THREE.MeshStandardMaterial({ color: 0x3d4859 }), sharedWeaponMetalVCol);
    const chromeSteel = tagVColW(new THREE.MeshStandardMaterial({ color: 0x9aa8bc }), sharedWeaponMetalVCol);
    const darkPolymer = tagVColW(new THREE.MeshLambertMaterial({ color: 0x202938 }), sharedWeaponMatteVCol);
    const fdeAlloy = tagVColW(new THREE.MeshStandardMaterial({ color: 0x967a52 }), sharedWeaponMetalVCol);
    const walnutMat = new THREE.MeshStandardMaterial({
      color: 0x5c341b, roughness: 0.64, metalness: 0.10,
      normalMap: brushedNormalTex, normalScale: new THREE.Vector2(0.45, 0.45),
    });
    const copperMat = new THREE.MeshStandardMaterial({ color: 0xc26d3a, roughness: 0.26, metalness: 0.86, side: THREE.DoubleSide });
    const shellRed = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.38, metalness: 0.16 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xc99a32, roughness: 0.24, metalness: 0.90 });
    const redIndicator = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    const whiteIndicator = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
    const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const amberGlow = new THREE.MeshBasicMaterial({ color: 0xff8c24 });
    const greenLaserMat = new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.34, blending: THREE.AdditiveBlending, depthWrite: false });
    const laserDotMat = new THREE.MeshBasicMaterial({ color: 0x4ade80 });

    const modMats = { gunMetal, chromeSteel, darkPolymer, fdeAlloy, cyanGlow, amberGlow, copperMat, greenLaserMat, laserDotMat };

    // [1] M4A1 MK18 (stock flash hider + bare side rail; mods added via modRoot)
    const m4 = new THREE.Group();
    const m4UpperRec = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.058, 0.44), gunMetal); m4UpperRec.position.set(0, 0.025, 0.0);
    const m4LowerRec = new THREE.Mesh(new THREE.BoxGeometry(0.080, 0.054, 0.36), lowerAlloy); m4LowerRec.position.set(0, -0.028, 0.02);
    const m4Seam = new THREE.Mesh(new THREE.BoxGeometry(0.086, 0.005, 0.42), darkPolymer); m4Seam.position.set(0, -0.002, 0.01);
    const m4BoltCatch = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.032, 0.024), chromeSteel); m4BoltCatch.position.set(-0.044, -0.008, -0.052);
    const m4SelectorHub = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.010, 10), chromeSteel); m4SelectorHub.rotation.z = Math.PI / 2; m4SelectorHub.position.set(-0.044, -0.020, 0.078);
    const m4SelectorArm = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.009, 0.032), gunMetal); m4SelectorArm.position.set(-0.045, -0.020, 0.066); m4SelectorArm.rotation.x = 0.25;
    const m4FireDot = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.006, 0.006), redIndicator); m4FireDot.position.set(-0.042, -0.008, 0.076);
    const m4SafeDot = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.006, 0.006), whiteIndicator); m4SafeDot.position.set(-0.042, -0.022, 0.095);
    [-0.125, 0.145].forEach((pz) => {
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.088, 8), chromeSteel);
      pin.rotation.z = Math.PI / 2; pin.position.set(0, -0.018, pz); m4.add(pin);
    });
    const m4Magwell = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.052, 0.118), gunMetal); m4Magwell.position.set(0, -0.068, -0.088);
    const m4MagwellLip = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.014, 0.126), lowerAlloy); m4MagwellLip.position.set(0, -0.092, -0.088);
    const m4TrigGuard = new THREE.Mesh(new THREE.BoxGeometry(0.030, 0.010, 0.088), darkPolymer); m4TrigGuard.position.set(0, -0.088, 0.028);
    const m4Trigger = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.032, 0.010), chromeSteel); m4Trigger.position.set(0, -0.066, 0.038); m4Trigger.rotation.x = 0.30;
    const m4ChargeBar = new THREE.Mesh(new THREE.BoxGeometry(0.076, 0.016, 0.024), chromeSteel); m4ChargeBar.position.set(0, 0.044, 0.228);
    const m4ChargeLatch = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.020, 0.030), gunMetal); m4ChargeLatch.position.set(-0.040, 0.044, 0.222);
    const m4CastleNut = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.032, 12), chromeSteel); m4CastleNut.rotation.x = Math.PI / 2; m4CastleNut.position.set(0, 0.008, 0.220);
    const m4PortRecess = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.038, 0.128), darkPolymer); m4PortRecess.position.set(0.042, 0.022, -0.055);
    const m4Bolt = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.030, 0.112), chromeSteel); m4Bolt.position.set(0.044, 0.022, -0.055);
    const m4Deflector = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.032, 4), gunMetal); m4Deflector.rotation.z = -Math.PI / 2; m4Deflector.position.set(0.050, 0.020, 0.022);
    const m4FwdAssist = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.015, 0.046, 10), gunMetal); m4FwdAssist.rotation.x = Math.PI / 2; m4FwdAssist.rotation.z = -0.35; m4FwdAssist.position.set(0.050, 0.016, 0.090);
    const m4Rail = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.016, 0.78), darkPolymer); m4Rail.position.set(0, 0.062, -0.18);
    for (let t = 0; t < 15; t++) { const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.009, 0.020), gunMetal); tooth.position.set(0, 0.074, 0.16 - t * 0.050); m4.add(tooth); }
    const m4InnerBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.42, 12), darkPolymer); m4InnerBarrel.rotation.x = Math.PI / 2; m4InnerBarrel.position.set(0, 0.012, -0.41);
    const m4GasBlock = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.046, 0.048), chromeSteel); m4GasBlock.position.set(0, 0.020, -0.49);
    const m4GasTube = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.30, 6), chromeSteel); m4GasTube.rotation.x = Math.PI / 2; m4GasTube.position.set(0, 0.038, -0.35);
    const m4HandTop = new THREE.Mesh(new THREE.BoxGeometry(0.074, 0.022, 0.40), fdeAlloy); m4HandTop.position.set(0, 0.040, -0.40);
    const m4HandBot = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.022, 0.40), fdeAlloy); m4HandBot.position.set(0, -0.028, -0.40);
    const m4HandSideL = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.060, 0.40), fdeAlloy); m4HandSideL.position.set(-0.036, 0.006, -0.40);
    const m4HandSideR = m4HandSideL.clone(); m4HandSideR.position.x = 0.036;
    for (let v = 0; v < 5; v++) {
      const slotL = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.020, 0.052), darkPolymer); slotL.position.set(-0.036, 0.006, -0.25 - v * 0.074);
      const slotR = slotL.clone(); slotR.position.x = 0.036;
      m4.add(slotL, slotR);
    }
    const m4QdSocket = new THREE.Mesh(new THREE.TorusGeometry(0.012, 0.004, 6, 12), chromeSteel); m4QdSocket.rotation.y = Math.PI / 2; m4QdSocket.position.set(-0.044, 0.010, -0.22);
    const m4Grip = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.088, 0.048), darkPolymer); m4Grip.position.set(0, -0.072, -0.44); m4Grip.rotation.x = 0.32;
    const m4PistolGrip = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.132, 0.060), darkPolymer); m4PistolGrip.position.set(0, -0.106, 0.115); m4PistolGrip.rotation.x = -0.28;
    const m4Bar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.017, 0.24, 12), gunMetal); m4Bar.rotation.x = Math.PI / 2; m4Bar.position.set(0, 0.012, -0.68);
    const m4FlashHider = new THREE.Group();
    const fhBody = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.019, 0.068, 12), gunMetal);
    fhBody.rotation.x = Math.PI / 2; fhBody.position.set(0, 0.012, -0.82);
    const fhRing = new THREE.Mesh(new THREE.TorusGeometry(0.020, 0.0035, 6, 12), chromeSteel);
    fhRing.position.set(0, 0.012, -0.79);
    m4FlashHider.add(fhBody, fhRing);
    const m4SightBase = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.026, 0.140), darkPolymer); m4SightBase.position.set(0, 0.080, -0.05);
    const m4SightQdLever = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.016, 0.048), chromeSteel); m4SightQdLever.position.set(-0.040, 0.080, -0.05);
    const m4SightL = new THREE.Mesh(new THREE.BoxGeometry(0.011, 0.062, 0.114), gunMetal); m4SightL.position.set(-0.033, 0.114, -0.05);
    const m4SightR = m4SightL.clone(); m4SightR.position.x = 0.033;
    const m4SightTop = new THREE.Mesh(new THREE.BoxGeometry(0.077, 0.011, 0.114), gunMetal); m4SightTop.position.set(0, 0.144, -0.05);
    const m4Glass = new THREE.Mesh(new THREE.PlaneGeometry(0.056, 0.052), parallaxHoloMat); m4Glass.position.set(0, 0.114, -0.046);
    const m4Mag = new THREE.Group(); m4Mag.position.set(0, -0.145, -0.088); m4Mag.rotation.x = 0.22;
    const m4MagBody = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.185, 0.090), darkPolymer);
    const m4MagWin = new THREE.Mesh(new THREE.BoxGeometry(0.051, 0.072, 0.026), brassMat); m4MagWin.position.set(0, -0.015, 0.010);
    const m4MagFloor = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.018, 0.102), fdeAlloy); m4MagFloor.position.set(0, -0.096, 0.004);
    m4Mag.add(m4MagBody, m4MagWin, m4MagFloor);
    for (let r = 0; r < 4; r++) { const rib = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.010, 0.092), lowerAlloy); rib.position.set(0, 0.05 - r * 0.038, 0); m4Mag.add(rib); }
    const m4Stock = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.096, 0.22), fdeAlloy); m4Stock.position.set(0, 0.008, 0.30);
    const m4StockPad = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.100, 0.022), darkPolymer); m4StockPad.position.set(0, 0.008, 0.415);
    const m4LeftHand = createArmoredTacticalArm([-0.036, -0.030, -0.30], [-0.24, -0.28, -0.08], [-0.34, -0.36, 0.20], true);
    const m4RightHand = createArmoredTacticalArm([0.056, -0.062, 0.09], [0.240, -0.105, 0.23], [0.30, -0.17, 0.30], false);
    m4.add(
      m4UpperRec, m4LowerRec, m4Seam, m4BoltCatch, m4SelectorHub, m4SelectorArm, m4FireDot, m4SafeDot,
      m4Magwell, m4MagwellLip, m4TrigGuard, m4Trigger, m4ChargeBar, m4ChargeLatch, m4CastleNut,
      m4PortRecess, m4Bolt, m4Deflector, m4FwdAssist, m4Rail,
      m4InnerBarrel, m4GasBlock, m4GasTube, m4HandTop, m4HandBot, m4HandSideL, m4HandSideR, m4QdSocket,
      m4Grip, m4PistolGrip, m4Bar, m4FlashHider,
      m4SightBase, m4SightQdLever, m4SightL, m4SightR, m4SightTop, m4Glass,
      m4Mag, m4Stock, m4StockPad, m4LeftHand, m4RightHand
    );
    m4.userData = {
      magMesh: m4Mag, magRestY: -0.145, flashHider: m4FlashHider,
      leftArm: m4LeftHand, rightArm: m4RightHand,
      leftHand: m4LeftHand, leftHandRestY: 0, rightArmRestPos: m4RightHand.position.clone(),
      skipBatch: [m4Mag, m4FlashHider, m4LeftHand, m4RightHand],
    };

    // [2] M870
    const sg = new THREE.Group();
    const sgRec = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.112, 0.38), gunMetal);
    const sgTopRail = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.016, 0.30), darkPolymer); sgTopRail.position.set(0, 0.062, -0.02);
    const sgBolt = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.036, 0.12), chromeSteel); sgBolt.position.set(0.048, 0.016, -0.02);
    const sgRecPinA = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.100, 8), chromeSteel); sgRecPinA.rotation.z = Math.PI / 2; sgRecPinA.position.set(0, -0.024, 0.05);
    const sgRecPinB = sgRecPinA.clone(); sgRecPinB.position.z = 0.12;
    const sgBar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.72, 14), gunMetal); sgBar.rotation.x = Math.PI / 2; sgBar.position.set(0, 0.026, -0.53);
    const sgShield = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.48, 12, 1, true, -Math.PI * 0.45, Math.PI * 0.9), darkPolymer); sgShield.rotation.x = Math.PI / 2; sgShield.position.set(0, 0.03, -0.45);
    const sgTube = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.62, 12), chromeSteel); sgTube.rotation.x = Math.PI / 2; sgTube.position.set(0, -0.026, -0.47);
    const sgClamp = new THREE.Mesh(new THREE.BoxGeometry(0.054, 0.072, 0.032), lowerAlloy); sgClamp.position.set(0, 0.0, -0.74);
    const sgPumpGroup = new THREE.Group(); sgPumpGroup.position.set(0, -0.026, -0.44);
    const sgPump = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.078, 0.27), walnutMat);
    for (let pr = 0; pr < 5; pr++) { const groove = new THREE.Mesh(new THREE.BoxGeometry(0.096, 0.068, 0.012), darkPolymer); groove.position.set(0, 0, -0.09 + pr * 0.045); sgPumpGroup.add(groove); }
    const sgLeftHand = createArmoredTacticalArm([-0.038, -0.022, 0.06], [-0.24, -0.27, 0.34], [-0.34, -0.35, 0.62], true);
    sgPumpGroup.add(sgPump, sgLeftHand);
    const sgSaddle = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.048, 0.18), darkPolymer); sgSaddle.position.set(-0.052, 0.008, -0.04);
    for (let i = 0; i < 4; i++) {
      const sh = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.048, 10), shellRed); sh.position.set(-0.060, 0.006, -0.095 + i * 0.035); sg.add(sh);
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.0105, 0.0105, 0.014, 10), brassMat); br.position.set(-0.060, 0.032, -0.095 + i * 0.035); sg.add(br);
    }
    const sgBead = new THREE.Mesh(new THREE.SphereGeometry(0.010, 8, 8), amberGlow); sgBead.position.set(0, 0.058, -0.86);
    const sgStock = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.096, 0.24), walnutMat); sgStock.position.set(0, -0.025, 0.29); sgStock.rotation.x = 0.18;
    const sgRightHand = createArmoredTacticalArm([0.056, -0.058, 0.10], [0.240, -0.102, 0.24], [0.30, -0.17, 0.30], false);
    sg.add(sgRec, sgTopRail, sgBolt, sgRecPinA, sgRecPinB, sgBar, sgShield, sgTube, sgClamp, sgPumpGroup, sgSaddle, sgBead, sgStock, sgRightHand);
    sg.userData = {
      pumpMesh: sgPumpGroup, pumpRestZ: -0.44,
      leftArm: sgLeftHand, rightArm: sgRightHand, rightArmRestPos: sgRightHand.position.clone(),
      skipBatch: [sgPumpGroup, sgRightHand],
    };

    // [3] Rail-AWP with True 3D PiP Ocular Bell & Lens
    const awp = new THREE.Group();
    const awpBody = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.118, 0.56), fdeAlloy);
    const awpChassisTrim = new THREE.Mesh(new THREE.BoxGeometry(0.094, 0.036, 0.42), gunMetal); awpChassisTrim.position.set(0, 0.025, 0.0);
    const awpBoltHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.058, 8), chromeSteel); awpBoltHandle.rotation.z = Math.PI / 2; awpBoltHandle.position.set(0.064, 0.028, 0.08);
    const awpBoltKnob = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 8), darkPolymer); awpBoltKnob.position.set(0.092, 0.028, 0.08);
    const awpRailTop = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.022, 0.70), gunMetal); awpRailTop.position.set(0, 0.046, -0.59);
    const awpRailBot = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.022, 0.70), gunMetal); awpRailBot.position.set(0, 0.004, -0.59);
    const awpCore = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.014, 0.64), cyanGlow); awpCore.position.set(0, 0.025, -0.58);
    for (let r = 0; r < 4; r++) { const coil = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.074, 0.022), chromeSteel); coil.position.set(0, 0.025, -0.34 - r * 0.14); awp.add(coil); }
    const awpScope = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.040, 0.42, 20), darkPolymer);
    awpScope.rotation.x = Math.PI / 2; awpScope.position.set(0, 0.12, -0.08);
    const awpEyecup = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.006, 8, 24), gunMetal);
    awpEyecup.position.set(0, 0.12, 0.134);
    const awpTurretTop = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.028, 12), gunMetal); awpTurretTop.position.set(0, 0.174, -0.06);
    const awpTurretSide = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.026, 12), gunMetal); awpTurretSide.rotation.z = Math.PI / 2; awpTurretSide.position.set(-0.052, 0.120, -0.06);
    const awpLens = new THREE.Mesh(new THREE.CircleGeometry(0.052, 24), pipScopeMat);
    awpLens.position.set(0, 0.12, 0.132);
    const awpMount = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.048, 0.18), gunMetal); awpMount.position.set(0, 0.075, -0.08);
    const awpLeftHand = createArmoredTacticalArm([-0.042, -0.034, -0.28], [-0.24, -0.28, -0.06], [-0.34, -0.36, 0.18], true);
    const awpRightHand = createArmoredTacticalArm([0.058, -0.060, 0.09], [0.240, -0.102, 0.23], [0.30, -0.17, 0.29], false);
    awp.add(awpBody, awpChassisTrim, awpBoltHandle, awpBoltKnob, awpRailTop, awpRailBot, awpCore, awpScope, awpEyecup, awpTurretTop, awpTurretSide, awpLens, awpMount, awpLeftHand, awpRightHand);
    awp.userData = {
      coreMesh: awpCore, coreRestY: 0.025, lensMesh: awpLens,
      leftArm: awpLeftHand, rightArm: awpRightHand,
      leftArmRestPos: awpLeftHand.position.clone(),
      rightArmRestPos: awpRightHand.position.clone(),
      hipPos: new THREE.Vector3(0.165, -0.155, -0.63),
      adsPos: new THREE.Vector3(0.0, -0.12, -0.34),
      skipBatch: [awpCore, awpLens, awpLeftHand, awpRightHand],
    };

    // [4] M32 GL
    const gl = new THREE.Group();
    const glRec = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.12, 0.32), darkPolymer);
    const glTopBridge = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.56), lowerAlloy); glTopBridge.position.set(0, 0.086, -0.22);
    const glDrum = new THREE.Group(); glDrum.position.set(0, -0.01, -0.21);
    const drumCore = new THREE.Mesh(new THREE.CylinderGeometry(0.112, 0.112, 0.19, 14), gunMetal); drumCore.rotation.x = Math.PI / 2; glDrum.add(drumCore);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const round = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.21, 10), amberGlow);
      round.rotation.x = Math.PI / 2; round.position.set(Math.cos(a) * 0.068, Math.sin(a) * 0.068, 0); glDrum.add(round);
    }
    const glBar = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.44, 14), gunMetal); glBar.rotation.x = Math.PI / 2; glBar.position.set(0, 0.025, -0.52);
    const glMuzzleRing = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.008, 8, 16), chromeSteel); glMuzzleRing.position.set(0, 0.025, -0.73);
    const glGrip = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.13, 0.048), darkPolymer); glGrip.position.set(0, -0.09, -0.49);
    const glLeftHand = createArmoredTacticalArm([-0.038, -0.056, -0.40], [-0.24, -0.29, -0.14], [-0.34, -0.37, 0.18], true);
    const glRightHand = createArmoredTacticalArm([0.060, -0.060, 0.08], [0.240, -0.100, 0.22], [0.30, -0.17, 0.29], false);
    gl.add(glRec, glTopBridge, glDrum, glBar, glMuzzleRing, glGrip, glLeftHand, glRightHand);
    gl.userData = {
      drumMesh: glDrum, drumRestRotZ: 0,
      leftArm: glLeftHand, rightArm: glRightHand, rightArmRestPos: glRightHand.position.clone(),
      skipBatch: [glDrum, glLeftHand, glRightHand],
    };

    const models = { 1: m4, 2: sg, 3: awp, 4: gl };
    const _skipSet = new Set();
    Object.values(models).forEach((m) => {
      for (const sn of m.userData.skipBatch || []) _skipSet.add(sn);
    });
    Object.entries(models).forEach(([slotStr, m]) => {
      const slot = Number(slotStr);
      m.position.set(0.165, -0.155, -0.63);
      m.visible = false;
      const modRoot = new THREE.Group();
      m.add(modRoot);
      m.userData.modRoot = modRoot;
      m.userData.attachedModIds = [];
      _skipSet.add(modRoot);
      buildWeaponModMeshes(slot, m, modMats);
      weaponRig.add(m);
      batchGroupMeshes(m, 2, (node) => _skipSet.has(node));
    });
    models[1].visible = true;
    for (let s = 1; s <= 4; s++) {
      models[s].updateMatrixWorld(true);
      const active = (s === 1);
      models[s].traverse((n) => { n.matrixAutoUpdate = active; });
    }
    return models;
  }

  const weaponModels = buildWeaponModels();
  const raycaster = new THREE.Raycaster();
  const activeHitables = [];
  const activeColliders = [];
  let lastHitSector = null;
  const _rayVec2 = new THREE.Vector2();
  const _tmpV1 = new THREE.Vector3();
  const _tmpV2 = new THREE.Vector3();
  const _tmpDir = new THREE.Vector3();
  const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _planeHit = new THREE.Vector3();
  const _modCatalog = biome?.weapon_mods || [
    { id: 'mod_suppressor', name: '消音制动器', slot_target: 'all', attach_point: 'muzzle' },
    { id: 'mod_drum_mag', name: '扩容弹鼓', slot_target: 'all', attach_point: 'mag' },
    { id: 'mod_cryo_coils', name: '液氮电磁线圈', slot_target: 'all', attach_point: 'barrel' },
    { id: 'mod_thermal_shroud', name: '热能散热护罩', slot_target: 'all', attach_point: 'barrel' },
    { id: 'mod_laser_sight', name: '战术激光指示', slot_target: 'all', attach_point: 'underbarrel' },
  ];

  function hasWeaponMod(modId) {
    return state.activeMods.some((m) => m && m.id === modId && m.meshAttached);
  }

  function syncModVisuals() {
    const activeIds = new Set(state.activeMods.filter((m) => m && m.meshAttached).map((m) => m.id));
    for (let s = 1; s <= 4; s++) {
      const wm = weaponModels[s];
      if (!wm?.userData?.modGroups) continue;
      const mg = wm.userData.modGroups;
      for (const [id, grp] of Object.entries(mg)) {
        grp.visible = activeIds.has(id);
      }
      if (wm.userData.flashHider) wm.userData.flashHider.visible = !activeIds.has('mod_suppressor');
      if (s === 1 && wm.userData.magMesh) wm.userData.magMesh.visible = !activeIds.has('mod_drum_mag');
      wm.userData.attachedModIds = Array.from(activeIds);
    }
    state.player.stats.cryoRounds = Boolean(state.player.stats.cryoPerkUnlocked || activeIds.has('mod_cryo_coils'));
  }

  function attachWeaponMod(modId, enabled = true) {
    if (!modId) return false;
    const def = _modCatalog.find((m) => m.id === modId) || { id: modId, name: modId, slot_target: 'all', attach_point: 'barrel' };
    const idx = state.activeMods.findIndex((m) => m && m.id === modId);
    if (enabled) {
      const entry = {
        id: def.id,
        name: def.name,
        slotTarget: def.slot_target ?? 'all',
        attachPoint: def.attach_point ?? 'barrel',
        meshAttached: true,
      };
      if (idx >= 0) state.activeMods[idx] = entry;
      else state.activeMods.push(entry);
    } else if (idx >= 0) {
      state.activeMods.splice(idx, 1);
    }
    syncModVisuals();
    return true;
  }

  function clearAllWeaponMods() {
    state.activeMods.length = 0;
    syncModVisuals();
  }

  function syncOpticPill() {
    const pill = document.getElementById('optic-mode-pill');
    if (pill) {
      const mode = state.pipScope.mode || 'standard';
      pill.textContent = SCOPE_LABELS[mode] || SCOPE_LABELS.standard;
      pill.dataset.mode = mode;
    }
  }

  let pipDirty = true;
  let pipFrameTick = 0;
  const lastPipPos = new THREE.Vector3(1e9, 1e9, 1e9);
  const lastPipQuat = new THREE.Quaternion(0, 0, 0, 1);
  let lastPipFov = 0;
  let prevLookYaw = 0;
  let prevLookPitch = 0;
  let lookVelX = 0;
  let lookVelY = 0;

  function setPipScopeMode(enabled, mode = 'standard') {
    const nextMode = SCOPE_MODES.includes(mode) ? mode : 'standard';
    const isAdsNow = state.phase === 'playing' && state.player.activeSlot === 3 && (state.player.ads || state.scopeLerp > 0.05);
    state.pipScope.active = Boolean(enabled) && isAdsNow;
    state.pipScope.mode = nextMode;
    pipScopeMat.uniforms.uMode.value = SCOPE_MODE_MAP[nextMode] ?? 0;
    pipDirty = true;
    syncOpticPill();
  }

  function cyclePipScopeMode() {
    const isAdsNow = state.phase === 'playing' && state.player.activeSlot === 3 && (state.player.ads || state.scopeLerp > 0.05);
    if (!isAdsNow) return state.pipScope.mode || 'standard';
    const cur = SCOPE_MODES.indexOf(state.pipScope.mode || 'standard');
    const next = SCOPE_MODES[(cur + 1) % SCOPE_MODES.length];
    setPipScopeMode(true, next);
    return next;
  }

  // Register Gated 3D PiP Scope Renderer (zero cost outside Rail-AWP ADS; camera-delta + 30Hz stationary cadence)
  renderPipeline.setPipScopeRenderer((forceWarm = false) => {
    const activeAds = state.phase === 'playing' && state.player.activeSlot === 3 && (state.player.ads || state.scopeLerp > 0.03);
    if (!forceWarm && !activeAds) {
      state.pipScope.renderTargetActive = false;
      pipDirty = true;
      return;
    }
    const w = getActiveWeapon();
    const nextPipFov = (w && w.pipFov) || 13;
    const dx = Math.abs(camera.position.x - lastPipPos.x);
    const dy = Math.abs(camera.position.y - lastPipPos.y);
    const dz = Math.abs(camera.position.z - lastPipPos.z);
    const camMoved = dx > 1e-4 || dy > 1e-4 || dz > 1e-4;
    const rapidMove = dx > 0.15 || dy > 0.15 || dz > 0.15;
    const qDot = Math.abs(
      camera.quaternion.x * lastPipQuat.x +
      camera.quaternion.y * lastPipQuat.y +
      camera.quaternion.z * lastPipQuat.z +
      camera.quaternion.w * lastPipQuat.w
    );
    const rotDelta = 1.0 - Math.min(1.0, qDot);
    const camRotated = rotDelta > 1e-7;
    const rapidRot = rotDelta > 1e-4;
    if (rapidMove || rapidRot || Math.abs(nextPipFov - lastPipFov) > 1e-3) {
      pipDirty = true;
    }
    pipFrameTick++;
    const microChanged = camMoved || camRotated;
    if (!forceWarm && !pipDirty && (!microChanged || (pipFrameTick % 2 !== 0))) {
      state.pipScope.renderTargetActive = true;
      return;
    }
    pipDirty = false;
    if (!forceWarm) {
      lastPipPos.copy(camera.position);
      lastPipQuat.copy(camera.quaternion);
      lastPipFov = nextPipFov;
    }
    pipCamera.position.copy(camera.position);
    pipCamera.quaternion.copy(camera.quaternion);
    pipCamera.fov = nextPipFov;
    pipCamera.updateProjectionMatrix();

    const prevRig = weaponRig.visible;
    const prevRain = renderPipeline.getRainVisible ? renderPipeline.getRainVisible() : false;
    const prevTarget = renderer.getRenderTarget();
    weaponRig.visible = false;
    if (prevRain) renderPipeline.setRainVisible?.(false);
    renderer.setRenderTarget(pipTarget);
    renderer.clear();
    renderer.render(scene, pipCamera);
    renderer.setRenderTarget(prevTarget);
    if (prevRain) renderPipeline.setRainVisible?.(true);
    weaponRig.visible = prevRig;
    if (!forceWarm) state.pipScope.renderTargetActive = true;
  });

  function getActiveWeapon() {
    return state.weapons.find((w) => w.slot === state.player.activeSlot) || state.weapons[0];
  }

  function resetWeaponViewmodelPoses() {
    const m1 = weaponModels[1]?.userData;
    if (m1?.magMesh) m1.magMesh.position.y = m1.magRestY;
    if (m1?.modGroups?.mod_drum_mag) m1.modGroups.mod_drum_mag.position.y = m1.magRestY;
    if (m1?.leftHand) m1.leftHand.position.y = m1.leftHandRestY;
    const m2 = weaponModels[2]?.userData;
    if (m2?.pumpMesh) m2.pumpMesh.position.z = m2.pumpRestZ;
    const m3 = weaponModels[3]?.userData;
    if (m3?.coreMesh) m3.coreMesh.position.y = m3.coreRestY;
    if (m3?.adsPos && m3?.hipPos) weaponModels[3].position.copy(m3.hipPos);
    if (m3?.leftArm && m3?.leftArmRestPos) m3.leftArm.position.copy(m3.leftArmRestPos);
    if (m3?.rightArm && m3?.rightArmRestPos) m3.rightArm.position.copy(m3.rightArmRestPos);
    const m4 = weaponModels[4]?.userData;
    if (m4?.drumMesh) m4.drumMesh.rotation.z = m4.drumRestRotZ ?? 0;
    prevLookYaw = state.player.yaw || 0;
    prevLookPitch = state.player.pitch || 0;
    lookVelX = 0;
    lookVelY = 0;
    const rf = document.getElementById('reload-fill');
    if (rf) rf.style.transform = 'scaleX(0)';
  }

  function selectWeapon(slot, updateHudFn) {
    if (slot < 1 || slot > 4) return;
    const prev = getActiveWeapon();
    if (prev && prev.slot !== slot) {
      if (prev.reloading) prev.reloading = false;
      if (prev.slot === 2) state.pumpAnim = 0;
      resetWeaponViewmodelPoses();
    }
    if (state.player.activeSlot !== slot) state.equipAnim = 1.0;
    state.player.activeSlot = slot;
    if (slot !== 3) state.player.ads = false;
    for (let s = 1; s <= 4; s++) {
      const vis = (s === slot);
      weaponModels[s].visible = vis;
      weaponModels[s].traverse((n) => { n.matrixAutoUpdate = vis; });
      if (vis) weaponModels[s].updateMatrixWorld(true);
    }
    const w = getActiveWeapon();
    if (w && w.muzzlePos) {
      muzzleFlashGroup.position.set(w.muzzlePos[0], w.muzzlePos[1], w.muzzlePos[2]);
    }
    document.querySelectorAll('.wslot').forEach((el) => el.classList.toggle('active', Number(el.dataset.slot) === slot));
    if (updateHudFn) updateHudFn();
  }

  function startReload(updateHudFn) {
    const w = getActiveWeapon();
    if (!w || w.reloading || w.ammo >= w.magSize || w.reserve <= 0) return;
    const nowMs = state.simTimeMs || 0;
    const durMs = (w.reloadSec / state.player.stats.reloadMult) * 1000;
    w.reloading = true;
    w.reloadStartMs = nowMs;
    w.reloadEndMs = nowMs + durMs;
    sfx.playReload(w.id);
    if (updateHudFn) updateHudFn();
  }

  function spawnShellCasing(isShotgun) {
    let slot = null;
    for (let i = 0; i < pools.shellPool.length; i++) {
      if (!pools.shellPool[i].inUse && pools.shellPool[i].isSg === isShotgun) { slot = pools.shellPool[i]; break; }
    }
    if (!slot) return;
    slot.inUse = true;
    const mesh = slot.mesh;
    _tmpV1.set(0.24, -0.13, -0.63).applyMatrix4(camera.matrixWorld);
    mesh.position.copy(_tmpV1);
    mesh.rotation.set(vfxPrng.next() * Math.PI, vfxPrng.next() * Math.PI, vfxPrng.next() * Math.PI);
    mesh.scale.setScalar(1);
    mesh.visible = true;
    if (!slot.vel) slot.vel = new THREE.Vector3();
    slot.vel.set(1.0, 0.55, -0.22).applyQuaternion(camera.quaternion).normalize().multiplyScalar(3.6 + vfxPrng.next() * 1.4);
    state.particles.push({ mesh, poolSlot: slot, vel: slot.vel, life: 0.48, maxLife: 0.48 });
  }

  function rebuildHitables(activeSector, enemies) {
    if (!activeSector) return;
    activeHitables.length = 0;
    for (let i = 0; i < enemies.length; i++) {
      const en = enemies[i];
      if (en.alive && en.hitables) {
        for (let j = 0; j < en.hitables.length; j++) {
          const hm = en.hitables[j];
          const hud = hm.userData;
          if (hud?.hitType === 'enemy_riot_shield' && en.riotShieldBroken) continue;
          if (hud?.weakpointId && en.weakpoints) {
            let wpDead = false;
            for (let wi = 0; wi < en.weakpoints.length; wi++) {
              if (en.weakpoints[wi].id === hud.weakpointId && en.weakpoints[wi].destroyed) { wpDead = true; break; }
            }
            if (wpDead) continue;
          }
          activeHitables.push(hm);
        }
      }
    }
    for (let i = 0; i < activeSector.barrels.length; i++) {
      const b = activeSector.barrels[i];
      if (!b.exploded && b.hitables) {
        for (let j = 0; j < b.hitables.length; j++) activeHitables.push(b.hitables[j]);
      }
    }
    for (let i = 0; i < activeSector.relays.length; i++) {
      const r = activeSector.relays[i];
      if (!r.destroyed && r.hitables) {
        for (let j = 0; j < r.hitables.length; j++) activeHitables.push(r.hitables[j]);
      }
    }
    for (let i = 0; i < activeSector.destructibles.length; i++) {
      const d = activeSector.destructibles[i];
      if (!d.broken && !d.exploded && d.hitables && d.kind !== 'explosive_canister' && d.kind !== 'cryo_canister' && d.kind !== 'plasma_canister') {
        for (let j = 0; j < d.hitables.length; j++) activeHitables.push(d.hitables[j]);
      }
    }

    activeColliders.length = 0;
    for (let i = 0; i < activeSector.worldColliders.length; i++) {
      const wc = activeSector.worldColliders[i];
      if (!wc.userData?.disabled) activeColliders.push(wc);
    }
    state.hitablesDirty = false;
    lastHitSector = activeSector;
  }

  function warmRaycaster(activeSector, enemies) {
    if (!activeSector) return;
    rebuildHitables(activeSector, enemies);
    _rayVec2.set(0, 0);
    raycaster.setFromCamera(_rayVec2, camera);
    raycaster.intersectObjects(activeHitables, false);
    raycaster.intersectObjects(activeColliders, false);
  }

  function fireActiveWeapon(activeSector, enemies, combatApi) {
    const w = getActiveWeapon();
    const nowMs = state.simTimeMs || 0;
    if (!w || w.reloading || nowMs < w.cooldownUntilMs) return;
    if (w.ammo <= 0) { startReload(combatApi.updateHud); return; }

    const suppressed = hasWeaponMod('mod_suppressor');
    const cryoMod = hasWeaponMod('mod_cryo_coils') || state.player.stats.cryoRounds;
    const thermalMod = hasWeaponMod('mod_thermal_shroud');
    const laserMod = hasWeaponMod('mod_laser_sight');
    const hasCryoElem = hasWeaponMod('mod_cryo_coils') || state.player.stats.cryoRounds;
    const shotElem = (hasCryoElem && !thermalMod)
      ? 'cryo'
      : (thermalMod && !hasCryoElem)
        ? 'fire'
        : (hasCryoElem && thermalMod)
          ? ((w.slot === 4 || w.slot === 2) ? 'fire' : 'cryo')
          : (w.elementDefault || 'kinetic');

    const adrenBoost = state.player.adrenalineTimer > 0 ? 1.3 : 1.0;
    w.ammo--;
    w.cooldownUntilMs = nowMs + ((60 / w.rpm) / (state.player.stats.fireRateMult * adrenBoost)) * 1000;
    sfx.playShot(w.id, { suppressed, element: shotElem });

    const kick = w.kick * state.player.stats.recoilMult * (suppressed ? 0.85 : 1.0);
    state.recoilKick = Math.min(0.18, state.recoilKick + kick * 1.4);
    state.player.pitch = Math.min(1.44, state.player.pitch + kick * 0.38);
    state.muzzleTimer = 0.036;
    muzzleFlashGroup.scale.setScalar(suppressed ? 0.38 : 1.0);
    muzzleFlashGroup.visible = !state.player.ads;
    muzzleFlashGroup.rotation.z = vfxPrng.next() * Math.PI * 2;

    if (w.id === 'm4a1') spawnShellCasing(false);
    if (w.id === 'm870') { state.pumpAnim = 1.0; spawnShellCasing(true); }
    if (w.id === 'm32_gl' && weaponModels[4].userData.drumMesh) weaponModels[4].userData.drumMesh.rotation.z += Math.PI / 3;

    const muzzleWorld = _tmpV2.set(w.muzzlePos[0], w.muzzlePos[1], w.muzzlePos[2]).applyMatrix4(weaponRig.matrixWorld);
    const shotColor = cryoMod ? 0x7dd3fc : (thermalMod ? 0xff7b20 : w.color);
    renderPipeline.acquireDynamicLight({
      pos: muzzleWorld,
      color: Number(shotColor) || 0xffa840,
      intensity: suppressed ? 18 : 38,
      distance: suppressed ? 10 : 16,
      duration: 0.10,
      priority: 0,
      flashBoost: suppressed ? 0.35 : 0.65,
    });

    const dmgMult = state.player.stats.damageMult * (thermalMod ? 1.12 : 1.0);
    if (w.type === 'grenade') {
      const gSlot = pools.acquirePoolSlot(pools.grenadePool);
      if (gSlot) {
        _tmpDir.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
        gSlot.mesh.position.copy(muzzleWorld);
        gSlot.mesh.visible = true;
        state.projectiles.push({
          fromPlayer: true, mesh: gSlot.mesh, poolSlot: gSlot,
          vel: _tmpDir.clone().multiplyScalar(30).add(new THREE.Vector3(0, 4.2, 0)),
          gravity: 16.5, splash: w.splash, damage: w.damage * dmgMult, element: shotElem, life: 3.5,
        });
      }
      if (w.ammo <= 0 && w.reserve > 0 && state.phase === 'playing') startReload(combatApi.updateHud);
      else combatApi.updateHud();
      return;
    }

    if (state.hitablesDirty || lastHitSector !== activeSector) {
      rebuildHitables(activeSector, enemies);
    }

    const pellets = w.pellets + (w.id === 'm870' ? state.player.stats.extraPellets : 0);
    const spread = (state.player.ads ? w.spread * 0.12 : w.spread) * (laserMod ? 0.72 : 1.0);
    const sparkColor = cryoMod ? 0x38bdf8 : (thermalMod ? 0xff8c24 : 0xff7b1c);
    const pickPreferredBossWeakpointHit = (hits, wallDist) => {
      let first = null;
      for (let hi = 0; hi < hits.length; hi++) {
        if (hits[hi].distance <= wallDist + 0.05) { first = hits[hi]; break; }
      }
      if (!first) return null;
      const fud = first.object?.userData;
      if (fud?.hitType === 'enemy' && fud.enemy?.isBoss && !fud.weakpointId) {
        const targetBoss = fud.enemy;
        for (let hi = 0; hi < hits.length; hi++) {
          const h = hits[hi];
          if (h.distance > wallDist + 0.05) break;
          const ud = h.object?.userData;
          if (ud?.hitType === 'enemy' && ud.enemy === targetBoss && ud.weakpointId) {
            const wp = targetBoss.weakpoints?.find((wkp) => wkp.id === ud.weakpointId && !wkp.destroyed);
            if (wp) return h;
          }
        }
      }
      return first;
    };

    for (let p = 0; p < pellets; p++) {
      _rayVec2.set(simPrng.signed(spread), simPrng.signed(spread));
      raycaster.setFromCamera(_rayVec2, camera);
      const hits = raycaster.intersectObjects(activeHitables, false);
      const worldHits = raycaster.intersectObjects(activeColliders, false);
      const wallDist = worldHits.length > 0 ? worldHits[0].distance : 180;

      let endPt = _tmpV1.copy(raycaster.ray.origin).addScaledVector(raycaster.ray.direction, Math.min(120, wallDist));

      if (w.type === 'rail') {
        _groundPlane.constant = -activeSector.bounds.floor_y;
        if (raycaster.ray.intersectPlane(_groundPlane, _planeHit)) {
          const hitDist = _planeHit.distanceTo(raycaster.ray.origin);
          if (hitDist <= wallDist + 0.5) {
            for (const pd of activeSector.puddles) {
              const ex = (_planeHit.x - pd.x) / Math.max(0.5, pd.rx);
              const ez = (_planeHit.z - pd.z) / Math.max(0.5, pd.rz);
              if (ex * ex + ez * ez <= 1.25) {
                combatApi.electrifyPuddle(pd, 'rail_awp', activeSector);
              }
            }
          }
        }

        const hitEnemies = new Set();
        for (const h of hits) {
          if (h.distance > wallDist + 0.05) break;
          const ud = h.object.userData;
          if (ud?.hitType === 'barrel' && !ud.barrel.exploded) {
            combatApi.detonateBarrel(ud.barrel, activeSector);
          } else if (ud?.hitType === 'destructible' && !ud.destructible.broken) {
            combatApi.damageDestructible(ud.destructible, w.damage * dmgMult, h.point, activeSector);
          } else if (ud?.hitType === 'relay' && !ud.relay.destroyed) {
            ud.relay.hp -= w.damage * dmgMult;
            combatApi.triggerHitmarker('shield');
            combatApi.spawnDamagePop(h.point, w.damage, 'emp');
            if (ud.relay.hp <= 0) combatApi.destroyRelay(ud.relay, activeSector);
          } else if (ud?.hitType === 'enemy_riot_shield' && ud.enemy.alive && !ud.enemy.riotShieldBroken) {
            hitEnemies.add(ud.enemy.id);
            combatApi.damageEnemyRiotShield?.(ud.enemy, w.damage * dmgMult, h.point, activeSector, { element: shotElem });
          } else if (ud?.hitType === 'enemy' && ud.enemy.alive && !hitEnemies.has(ud.enemy.id)) {
            let chosenHit = h;
            if (ud.enemy.isBoss && !ud.weakpointId) {
              for (let hi2 = 0; hi2 < hits.length; hi2++) {
                const h2 = hits[hi2];
                if (h2.distance > wallDist + 0.05) break;
                const ud2 = h2.object?.userData;
                if (ud2?.hitType === 'enemy' && ud2.enemy === ud.enemy && ud2.weakpointId) {
                  const wp = ud.enemy.weakpoints?.find((wkp) => wkp.id === ud2.weakpointId && !wkp.destroyed);
                  if (wp) { chosenHit = h2; break; }
                }
              }
            }
            const cud = chosenHit.object.userData;
            hitEnemies.add(cud.enemy.id);
            const dmg = w.damage * dmgMult * (cud.isHead ? w.hsMult : 1.0);
            if (cryoMod) cud.enemy.slowTimer = Math.max(cud.enemy.slowTimer, 3.0);
            combatApi.damageEnemy(cud.enemy, dmg, cud.isHead, chosenHit.point, activeSector, {
              element: shotElem, isCrit: Boolean(cud.isHead || cud.weakpointId), weakpointId: cud.weakpointId || null,
            });
            combatApi.spawnParticles(chosenHit.point, cryoMod ? 0x38bdf8 : sparkColor, 8, 9, 0.10, true);
          }
        }
        combatApi.spawnTracer(muzzleWorld, endPt, shotColor, true);
      } else {
        const first = pickPreferredBossWeakpointHit(hits, wallDist);
        if (first) {
          endPt = first.point;
          const ud = first.object.userData;
          if (ud?.hitType === 'barrel' && !ud.barrel.exploded) {
            const bDmg = w.damage * dmgMult;
            ud.barrel.hp -= bDmg;
            combatApi.triggerHitmarker('body');
            combatApi.spawnDamagePop(first.point, bDmg, '');
            combatApi.spawnParticles(first.point, 0xff9f1c, 6, 8, 0.09, true);
            if (ud.barrel.hp <= 0) combatApi.detonateBarrel(ud.barrel, activeSector);
          } else if (ud?.hitType === 'destructible' && !ud.destructible.broken) {
            combatApi.damageDestructible(ud.destructible, w.damage * dmgMult, first.point, activeSector);
          } else if (ud?.hitType === 'relay' && !ud.relay.destroyed) {
            const dmg = w.damage * dmgMult;
            ud.relay.hp -= dmg;
            combatApi.triggerHitmarker('shield');
            combatApi.spawnDamagePop(first.point, dmg, 'emp');
            combatApi.spawnParticles(first.point, 0x38bdf8, 7, 8, 0.09, true);
            if (ud.relay.hp <= 0) combatApi.destroyRelay(ud.relay, activeSector);
          } else if (ud?.hitType === 'enemy_riot_shield' && ud.enemy.alive && !ud.enemy.riotShieldBroken) {
            combatApi.damageEnemyRiotShield?.(ud.enemy, w.damage * dmgMult, first.point, activeSector, { element: shotElem });
          } else if (ud?.hitType === 'enemy' && ud.enemy.alive) {
            const dmg = w.damage * dmgMult * (ud.isHead ? w.hsMult : 1.0);
            if (cryoMod) ud.enemy.slowTimer = Math.max(ud.enemy.slowTimer, 3.0);
            combatApi.damageEnemy(ud.enemy, dmg, ud.isHead, first.point, activeSector, {
              element: shotElem, isCrit: Boolean(ud.isHead || ud.weakpointId), weakpointId: ud.weakpointId || null,
            });
            combatApi.spawnParticles(first.point, ud.isHead ? 0xfbbf24 : sparkColor, 3, 7, 0.08, true);
          }
        } else if (worldHits.length > 0) {
          combatApi.spawnParticles(worldHits[0].point, cryoMod ? 0x7dd3fc : 0xfde68a, 2, 5, 0.07, true);
        }
        combatApi.spawnTracer(muzzleWorld, endPt, shotColor, false);
      }
    }
    if (w.ammo <= 0 && w.reserve > 0 && state.phase === 'playing') startReload(combatApi.updateHud);
    else combatApi.updateHud();
  }

  function updateWeaponRigAndOptics(dt, realDt, moving, sprinting, activeSector, enemies) {
    const p = state.player;
    const w = getActiveWeapon();
    const nowMs = state.simTimeMs || 0;
    let reloadTiltZ = 0, reloadOffsetY = 0;

    if (w.reloading) {
      const pct = Math.max(0, Math.min(1, (nowMs - w.reloadStartMs) / Math.max(1, w.reloadEndMs - w.reloadStartMs)));
      const rf = document.getElementById('reload-fill');
      if (rf) rf.style.transform = `scaleX(${pct.toFixed(3)})`;
      if (w.id === 'm4a1') {
        const drop = Math.sin(pct * Math.PI) * 0.16;
        if (weaponModels[1].userData.magMesh) weaponModels[1].userData.magMesh.position.y = weaponModels[1].userData.magRestY - drop;
        if (weaponModels[1].userData.modGroups?.mod_drum_mag) weaponModels[1].userData.modGroups.mod_drum_mag.position.y = weaponModels[1].userData.magRestY - drop;
        weaponModels[1].userData.leftHand.position.y = weaponModels[1].userData.leftHandRestY - drop * 0.65;
        reloadTiltZ = Math.sin(pct * Math.PI) * 0.24;
        reloadOffsetY = -0.07;
      } else if (w.id === 'm870') {
        reloadTiltZ = Math.sin(pct * Math.PI) * 0.36;
        reloadOffsetY = -0.06 + Math.abs(Math.sin(pct * Math.PI * 3)) * 0.03;
      } else if (w.id === 'rail_awp' && weaponModels[3].userData.coreMesh) {
        const coreDrop = Math.sin(pct * Math.PI) * 0.06;
        weaponModels[3].userData.coreMesh.position.y = weaponModels[3].userData.coreRestY + coreDrop;
        reloadTiltZ = Math.sin(pct * Math.PI) * 0.18;
        reloadOffsetY = -0.06;
      } else if (w.id === 'm32_gl' && weaponModels[4].userData.drumMesh) {
        weaponModels[4].userData.drumMesh.rotation.z = pct * Math.PI * 2;
        reloadTiltZ = Math.sin(pct * Math.PI) * 0.32;
        reloadOffsetY = -0.08;
      }
      if (nowMs >= w.reloadEndMs) {
        const take = Math.min(w.magSize - w.ammo, w.reserve);
        w.ammo += take; w.reserve -= take; w.reloading = false;
        resetWeaponViewmodelPoses();
        return { reloadJustFinished: true, showScope: false };
      }
    }

    const mobFov = p.dashing ? 84 : (p.sliding ? 79 : (sprinting ? 80 : 74));
    const targetFov = p.ads ? w.adsFov : mobFov;
    p.fov += (targetFov - p.fov) * (1 - Math.exp(-22 * dt));
    if (Math.abs(camera.fov - p.fov) > 1e-4) {
      camera.fov = p.fov;
      camera.updateProjectionMatrix();
    }

    const showScope = p.ads && w.slot === 3;
    state.scopeLerp += ((showScope ? 1.0 : 0.0) - state.scopeLerp) * (1 - Math.exp(-26 * dt));
    renderPipeline.visorPass.uniforms.uScopeActive.value = 0.0;

    state.pipScope.active = showScope || state.scopeLerp > 0.05;
    state.pipScope.hudBleedFree = true;
    pipScopeMat.uniforms.uActive.value = state.scopeLerp;
    pipScopeMat.uniforms.uTime.value = (state.simTimeMs || 0) * 0.001;
    pipScopeMat.uniforms.uRecoil.value = state.recoilKick;

    if (state.hudCache.showScope !== showScope) {
      state.hudCache.showScope = showScope;
      const hudEl = document.getElementById('hud');
      if (hudEl) hudEl.classList.toggle('sniper-ads', showScope);
      const ch = document.getElementById('crosshair');
      if (ch) ch.style.opacity = showScope ? '0.002' : '1';
      syncOpticPill();
    }
    weaponRig.visible = (state.phase === 'playing');

    // Lerp Rail-AWP cleanly into centered 3D PiP eye alignment while preserving both arms
    const awpModel = weaponModels[3];
    if (awpModel?.userData?.hipPos && awpModel?.userData?.adsPos) {
      awpModel.position.lerpVectors(awpModel.userData.hipPos, awpModel.userData.adsPos, state.scopeLerp);
      if (awpModel.userData.leftArm && awpModel.userData.leftArmRestPos) {
        const lr = awpModel.userData.leftArmRestPos;
        awpModel.userData.leftArm.position.set(
          lr.x + 0.11 * state.scopeLerp,
          lr.y + 0.055 * state.scopeLerp,
          lr.z - 0.08 * state.scopeLerp
        );
      }
      if (awpModel.userData.rightArm && awpModel.userData.rightArmRestPos) {
        const rr = awpModel.userData.rightArmRestPos;
        awpModel.userData.rightArm.position.set(
          rr.x + 0.005 * state.scopeLerp,
          rr.y + 0.045 * state.scopeLerp,
          rr.z - 0.16 * state.scopeLerp
        );
      }
    }

    // Dynamic laser dot distance when mod_laser_sight is active (hidden in Sniper ADS)
    const activeModel = weaponModels[w.slot];
    if (activeModel?.userData?.laserDot && activeModel?.userData?.laserBeam) {
      const showLaser = hasWeaponMod('mod_laser_sight') && !showScope;
      activeModel.userData.laserBeam.visible = showLaser;
      activeModel.userData.laserDot.visible = showLaser;
      if (showLaser && (state.simTick % 2 === 0)) {
        _rayVec2.set(0, 0);
        raycaster.setFromCamera(_rayVec2, camera);
        activeColliders.length = 0;
        for (let i = 0; i < activeSector.worldColliders.length; i++) {
          const wc = activeSector.worldColliders[i];
          if (!wc.userData?.disabled) activeColliders.push(wc);
        }
        const wh = raycaster.intersectObjects(activeColliders, false);
        const dist = wh.length > 0 ? Math.min(35, Math.max(1.2, wh[0].distance - 0.5)) : 12.0;
        const orig = activeModel.userData.laserOriginLocal;
        activeModel.userData.laserDot.position.set(orig.x, orig.y, orig.z - Math.min(4.0, dist));
      }
    }

    state.recoilKick = Math.max(0, state.recoilKick - dt * 0.58);
    if (state.equipAnim > 0) state.equipAnim = Math.max(0, state.equipAnim - dt / 0.22);
    if (state.pumpAnim > 0) {
      state.pumpAnim = Math.max(0, state.pumpAnim - dt * 3.4);
      const pm = weaponModels[2].userData.pumpMesh;
      if (pm) pm.position.z = weaponModels[2].userData.pumpRestZ + Math.sin(state.pumpAnim * Math.PI) * 0.14;
    }
    if (moving && p.grounded && !p.sliding) state.bobPhase += dt * (sprinting ? 13 : 9);
    const adsDamp = w.slot === 3 ? (1.0 - state.scopeLerp * 0.82) : 1.0;
    const bobX = Math.cos(state.bobPhase) * (moving && !p.sliding ? 0.012 : 0.002) * adsDamp;
    const bobY = Math.abs(Math.sin(state.bobPhase)) * (moving && !p.sliding ? 0.014 : 0.002) * adsDamp;
    const equipDrop = state.equipAnim * state.equipAnim * 0.18;
    const slideTilt = p.sliding ? -0.18 * adsDamp : 0;
    const parrySwing = p.parrying ? Math.sin((1 - p.parryTimer / 0.26) * Math.PI) * 0.65 : 0;
    let dYaw = (p.yaw || 0) - prevLookYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const dPitch = (p.pitch || 0) - prevLookPitch;
    prevLookYaw = p.yaw || 0;
    prevLookPitch = p.pitch || 0;
    const safeDt = Math.max(1 / 120, dt || 1 / 60);
    const rawVX = Math.max(-4.0, Math.min(4.0, dYaw / safeDt));
    const rawVY = Math.max(-4.0, Math.min(4.0, dPitch / safeDt));
    const damp = 1.0 - Math.exp(-18 * safeDt);
    lookVelX += (rawVX - lookVelX) * damp;
    lookVelY += (rawVY - lookVelY) * damp;
    const lookDeltaX = Math.max(-0.18, Math.min(0.18, lookVelX * 0.045));
    const lookDeltaY = Math.max(-0.18, Math.min(0.18, lookVelY * 0.045));

    weaponRig.position.set(bobX - parrySwing * 0.15, -bobY + reloadOffsetY - equipDrop - (p.sliding ? 0.04 : 0), state.recoilKick * 0.65 - parrySwing * 0.12);
    weaponRig.rotation.set(state.recoilKick * 0.88 - equipDrop * 1.4, parrySwing * 0.85, reloadTiltZ + slideTilt);
    parallaxHoloMat.uniforms.uParallax.value.set(bobX * 14.0 + lookDeltaX * 0.9, -bobY * 14.0 - state.recoilKick * 1.8 + lookDeltaY * 0.9);
    pipScopeMat.uniforms.uParallax.value.set(bobX * 8.0 + lookDeltaX, -bobY * 8.0 - state.recoilKick * 1.2 + lookDeltaY);

    if (state.muzzleTimer > 0) {
      state.muzzleTimer -= dt;
      if (state.muzzleTimer <= 0) { muzzleFlashGroup.visible = false; }
    }
    return { reloadJustFinished: false, showScope };
  }

  return {
    weaponRig,
    weaponModels,
    muzzleFlashGroup,
    parallaxHoloMat,
    pipScopeMat,
    pipTarget,
    getActiveWeapon,
    resetWeaponViewmodelPoses,
    selectWeapon,
    startReload,
    fireActiveWeapon,
    warmRaycaster,
    updateWeaponRigAndOptics,
    attachWeaponMod,
    clearAllWeaponMods,
    hasWeaponMod,
    setPipScopeMode,
    cyclePipScopeMode,
  };
}
