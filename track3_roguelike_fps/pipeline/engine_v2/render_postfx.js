// ============================================================================
// MODULE 2: RENDERER, COMPOSER, SECTOR ATMOSPHERE, TEXTURES & OBJECT POOLS
// ============================================================================
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/Pass.js';

export function createRenderPipeline({ canvas, worldUiCanvas, biome, worldPrng }) {
  const worldUiCtx = worldUiCanvas.getContext('2d', { willReadFrequently: true });
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  const glCtx = renderer.getContext();
  const dbgExt = glCtx ? glCtx.getExtension('WEBGL_debug_renderer_info') : null;
  const glRendererStr = String((glCtx && (dbgExt ? glCtx.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) : glCtx.getParameter(glCtx.RENDERER))) || '');
  const isSoftwareGl = /swiftshader|llvmpipe|software/i.test(glRendererStr);
  const computeRenderScale = (w) => isSoftwareGl
    ? Math.min(1.0, Math.max(0.40, 576 / Math.max(w, 1)))
    : Math.min(window.devicePixelRatio || 1, 1.0);
  const initScale = computeRenderScale(window.innerWidth);
  renderer.setPixelRatio(initScale);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = THREE.BasicShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.16;

  function syncWorldUiSize() {
    worldUiCanvas.width = Math.max(320, Math.floor(window.innerWidth));
    worldUiCanvas.height = Math.max(180, Math.floor(window.innerHeight));
    worldUiCanvas.style.width = '100vw';
    worldUiCanvas.style.height = '100vh';
    if (worldUiCtx) {
      worldUiCtx.setTransform(1, 0, 0, 1, 0, 0);
      worldUiCtx.fillStyle = '#38bdf8';
      worldUiCtx.strokeStyle = '#fbbf24';
      worldUiCtx.beginPath();
      worldUiCtx.arc(48, 48, 16, 0, Math.PI * 2);
      worldUiCtx.fill();
      worldUiCtx.stroke();
      worldUiCtx.beginPath();
      worldUiCtx.moveTo(20, 20);
      worldUiCtx.lineTo(40, 30);
      worldUiCtx.lineTo(24, 44);
      worldUiCtx.closePath();
      worldUiCtx.fill();
      const warmFonts = [
        'bold 10px monospace',
        '900 16px "Segoe UI", sans-serif',
        '900 18px "Segoe UI", sans-serif',
        '900 22px "Segoe UI", sans-serif',
      ];
      for (let i = 0; i < warmFonts.length; i++) {
        worldUiCtx.font = warmFonts[i];
        worldUiCtx.fillText('0123456789m!+-感电破盾碎裂热震盾牌暴击杀连火冰甲', 24, 48 + i * 28);
      }
      worldUiCtx.clearRect(0, 0, worldUiCanvas.width, worldUiCanvas.height);
      worldUiCtx.fillStyle = 'rgba(0, 0, 0, 0.01)';
      worldUiCtx.fillRect(0, 0, 2, 2);
    }
  }
  syncWorldUiSize();

  const scene = new THREE.Scene();
  const skyPal = biome.aesthetic.sky_palette;
  scene.fog = new THREE.FogExp2(Number(skyPal.fog), biome.aesthetic.fog_density || 0.0066);

  function createProceduralEnvMap() {
    const W = 64, H = 32;
    const data = new Uint8Array(W * H * 4);
    const envAz = ((biome.aesthetic.sun_azimuth_deg ?? -141.0) * Math.PI) / 180;
    const cZen = new THREE.Color(Number(skyPal.zenith) || 0x0b1628);
    const cMid = new THREE.Color(Number(skyPal.mid_sky) || 0x1e3a5f);
    const cHor = new THREE.Color(Number(skyPal.horizon) || 0xff7b36);
    const cSun = new THREE.Color(Number(skyPal.sunset_bright) || 0xffcc88);
    const cGnd = new THREE.Color(0x141b26);
    const tmpC = new THREE.Color();
    for (let y = 0; y < H; y++) {
      const v = y / (H - 1);
      for (let x = 0; x < W; x++) {
        const az = (x / W - 0.5) * Math.PI * 2;
        const sunAlign = Math.max(0, Math.cos(az - envAz));
        if (v >= 0.5) {
          const h = (v - 0.5) * 2.0;
          tmpC.copy(cHor).lerp(cMid, Math.min(1, h * 2.2));
          tmpC.lerp(cZen, Math.pow(h, 0.85));
          tmpC.lerp(cSun, Math.pow(sunAlign, 4) * Math.exp(-Math.pow((h - 0.14) * 5.0, 2)) * 0.72);
        } else {
          const g = (0.5 - v) * 2.0;
          tmpC.copy(cHor).lerp(cGnd, Math.min(1, Math.pow(g, 0.45) * 1.15));
        }
        const idx = (y * W + x) * 4;
        data[idx + 0] = Math.max(0, Math.min(255, Math.round(tmpC.r * 255)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(tmpC.g * 255)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(tmpC.b * 255)));
        data[idx + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRt = pmrem.fromEquirectangular(tex);
    tex.dispose();
    pmrem.dispose();
    return envRt.texture;
  }
  scene.environment = createProceduralEnvMap();
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.08, 460);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  const pp = biome.aesthetic.postprocessing;
  const postfxState = {
    ssao: pp.ssao_enabled !== false,
    ssr: pp.ssr_enabled !== false,
    godrays: pp.godrays_enabled !== false,
  };

  function createSceneTarget(w, h) {
    const dtTex = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    dtTex.minFilter = THREE.NearestFilter;
    dtTex.magFilter = THREE.NearestFilter;
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      depthTexture: dtTex,
    });
  }

  let initW = Math.max(320, Math.floor(window.innerWidth * initScale));
  let initH = Math.max(180, Math.floor(window.innerHeight * initScale));
  let sceneTarget = createSceneTarget(initW, initH);
  const initHalfW = Math.max(160, Math.floor(initW * 0.5));
  const initHalfH = Math.max(90, Math.floor(initH * 0.5));
  const ssaoHalfTarget = new THREE.WebGLRenderTarget(
    initHalfW,
    initHalfH,
    { type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }
  );
  const initQtrW = Math.max(80, Math.floor(initW * 0.25));
  const initQtrH = Math.max(45, Math.floor(initH * 0.25));
  const bloomDownTarget = new THREE.WebGLRenderTarget(
    initQtrW,
    initQtrH,
    { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }
  );
  const bloomBlurTarget = new THREE.WebGLRenderTarget(
    initQtrW,
    initQtrH,
    { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }
  );

  const ssaoHalfMat = new THREE.ShaderMaterial({
    uniforms: {
      tDepth: { value: sceneTarget.depthTexture },
      uInvProj: { value: new THREE.Matrix4() },
      uProj: { value: new THREE.Matrix4() },
      uTexel: { value: new THREE.Vector2(1 / initW, 1 / initH) },
      uRadius: { value: 0.85 },
      uBias: { value: 0.036 },
    },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tDepth;
      uniform mat4 uInvProj, uProj;
      uniform vec2 uTexel;
      uniform float uRadius, uBias;
      varying vec2 vUv;

      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }
      vec3 getViewPos(vec2 uv) {
        float d = texture2D(tDepth, clamp(uv, vec2(0.001), vec2(0.999))).r;
        vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        vec4 vp = uInvProj * clip;
        return vp.xyz / (abs(vp.w) > 1e-5 ? vp.w : 1.0);
      }
      float ssaoTap(vec2 dir2, float radFrac, float nBias, vec3 viewPos, vec3 T, vec3 B, vec3 N) {
        float rad = uRadius * radFrac;
        vec3 hemiDir = normalize(T * (dir2.x * 0.72) + B * (dir2.y * 0.72) + N * nBias);
        vec3 sPos = viewPos + hemiDir * rad;
        vec4 oClip = uProj * vec4(sPos, 1.0);
        vec2 sUv = (oClip.xy / max(0.0001, oClip.w)) * 0.5 + 0.5;
        float inB = step(0.002, sUv.x) * step(sUv.x, 0.998) * step(0.002, sUv.y) * step(sUv.y, 0.998);
        vec2 cUv = clamp(sUv, vec2(0.002), vec2(0.998));
        float tapD = texture2D(tDepth, cUv).r;
        vec4 tapClip = vec4(cUv * 2.0 - 1.0, tapD * 2.0 - 1.0, 1.0);
        vec4 tapVp = uInvProj * tapClip;
        float tapZ = tapVp.z / (abs(tapVp.w) > 1e-5 ? tapVp.w : 1.0);
        float rangeCheck = smoothstep(0.0, 1.0, uRadius / max(0.001, abs(viewPos.z - tapZ)));
        float effBias = uBias + (-viewPos.z) * 0.0055;
        return (tapZ >= sPos.z + effBias ? 1.0 : 0.0) * rangeCheck * inB;
      }
      void main() {
        float rawD = texture2D(tDepth, vUv).r;
        if (rawD >= 0.9995) { gl_FragColor = vec4(1.0); return; }
        vec3 viewPos = getViewPos(vUv);
        float viewZ = -viewPos.z;
        float vmFade = smoothstep(1.35, 2.25, viewZ);
        float distFade = 1.0 - smoothstep(32.0, 76.0, viewZ);
        if (vmFade < 0.02 || distFade < 0.02) { gl_FragColor = vec4(1.0); return; }

        vec3 pL = getViewPos(vUv - vec2(uTexel.x, 0.0));
        vec3 pR = getViewPos(vUv + vec2(uTexel.x, 0.0));
        vec3 pD = getViewPos(vUv - vec2(0.0, uTexel.y));
        vec3 pU = getViewPos(vUv + vec2(0.0, uTexel.y));
        vec3 dPdx = (abs(pR.z - viewPos.z) < abs(viewPos.z - pL.z)) ? (pR - viewPos) : (viewPos - pL);
        vec3 dPdy = (abs(pU.z - viewPos.z) < abs(viewPos.z - pD.z)) ? (pU - viewPos) : (viewPos - pD);
        vec3 N = normalize(cross(dPdx, dPdy));
        if (dot(N, -viewPos) < 0.0) N = -N;

        vec3 refVec = abs(N.x) > 0.88 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(refVec - N * dot(refVec, N));
        vec3 B = cross(N, T);

        float occ = 0.0;
        occ += ssaoTap(vec2( 1.0,  0.0), 0.50, 0.42, viewPos, T, B, N);
        occ += ssaoTap(vec2(-1.0,  0.0), 0.72, 0.62, viewPos, T, B, N);
        occ += ssaoTap(vec2( 0.0,  1.0), 0.88, 0.50, viewPos, T, B, N);
        occ += ssaoTap(vec2( 0.0, -1.0), 1.00, 0.76, viewPos, T, B, N);
        float ao = 1.0 - clamp((occ * 0.25) * vmFade * distFade, 0.0, 1.0);
        gl_FragColor = vec4(ao, ao, ao, 1.0);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });

  const elRad = ((biome.aesthetic.sun_elevation_deg ?? 12.5) * Math.PI) / 180;
  const azRad = ((biome.aesthetic.sun_azimuth_deg ?? -141.0) * Math.PI) / 180;
  const sunDir = new THREE.Vector3(
    Math.cos(elRad) * Math.sin(azRad),
    Math.sin(elRad),
    Math.cos(elRad) * Math.cos(azRad)
  ).normalize();

  const wetUniforms = {
    uWetTime: { value: 0 },
    uSunDir: { value: sunDir },
    uHorizonGlow: { value: new THREE.Color(Number(skyPal.horizon)) },
    uFlashPos: { value: new THREE.Vector3(0, 2, 0) },
    uFlashCol: { value: new THREE.Color(0xff9a38) },
    uFlashInt: { value: 0.0 },
    uSectorLightAPos: { value: new THREE.Vector3(-22, 13.5, -20) },
    uSectorLightACol: { value: new THREE.Color(0xff9230) },
    uSectorLightBPos: { value: new THREE.Vector3(16, 11.5, 8) },
    uSectorLightBCol: { value: new THREE.Color(0xff9e3c) },
    uPuddleZone: { value: Array.from({ length: 6 }, () => new THREE.Vector4(9999, 9999, 1, 1)) },
    uPuddleShock: { value: Array.from({ length: 6 }, () => new THREE.Vector4(9999, 9999, 1, 0)) },
    uHasPuddleShock: { value: 0.0 },
  };

  const bloomPass = {
    enabled: true,
    strength: pp.bloom_strength ?? 0.34,
    radius: 0.48,
    threshold: Math.max(0.96, pp.bloom_threshold ?? 0.96),
    setSize: () => {},
  };

  const bloomDownMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: sceneTarget.texture },
      uTexel: { value: new THREE.Vector2(1 / initW, 1 / initH) },
      uBloomThresh: { value: bloomPass.threshold },
    },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tScene;
      uniform vec2 uTexel;
      uniform float uBloomThresh;
      varying vec2 vUv;
      void main() {
        vec2 h = uTexel * 0.75;
        vec3 c = (
          texture2D(tScene, clamp(vUv + vec2(-h.x, -h.y), 0.001, 0.999)).rgb +
          texture2D(tScene, clamp(vUv + vec2( h.x, -h.y), 0.001, 0.999)).rgb +
          texture2D(tScene, clamp(vUv + vec2(-h.x,  h.y), 0.001, 0.999)).rgb +
          texture2D(tScene, clamp(vUv + vec2( h.x,  h.y), 0.001, 0.999)).rgb
        ) * 0.25;
        float l = max(c.r, max(c.g, c.b));
        float knee = uBloomThresh * 0.85;
        float soft = smoothstep(knee, uBloomThresh * 1.40, l);
        vec3 hi = min(c * (max(0.0, l - knee) / max(0.0001, l)) * soft, vec3(3.5));
        gl_FragColor = vec4(hi, 1.0);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });

  const bloomBlurMat = new THREE.ShaderMaterial({
    uniforms: {
      tBloom: { value: bloomDownTarget.texture },
      uTexel: { value: new THREE.Vector2(1 / initQtrW, 1 / initQtrH) },
    },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tBloom;
      uniform vec2 uTexel;
      varying vec2 vUv;
      void main() {
        vec2 d = uTexel * 1.35;
        vec3 c = texture2D(tBloom, vUv).rgb * 0.36;
        c += texture2D(tBloom, clamp(vUv + vec2(-d.x, -d.y), 0.001, 0.999)).rgb * 0.16;
        c += texture2D(tBloom, clamp(vUv + vec2( d.x, -d.y), 0.001, 0.999)).rgb * 0.16;
        c += texture2D(tBloom, clamp(vUv + vec2(-d.x,  d.y), 0.001, 0.999)).rgb * 0.16;
        c += texture2D(tBloom, clamp(vUv + vec2( d.x,  d.y), 0.001, 0.999)).rgb * 0.16;
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });

  const fusedPostMat = new THREE.ShaderMaterial({
    toneMapped: true,
    uniforms: {
      tScene: { value: sceneTarget.texture },
      tDepth: { value: sceneTarget.depthTexture },
      tSsao: { value: ssaoHalfTarget.texture },
      tBloom: { value: bloomBlurTarget.texture },
      uTexel: { value: new THREE.Vector2(1 / initW, 1 / initH) },
      uSsaoStrength: { value: pp.ssao_strength ?? 0.52 },
      uSsaoEnabled: { value: postfxState.ssao ? 1.0 : 0.0 },
      uInvViewProj: { value: new THREE.Matrix4() },
      uViewProj: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uFloorY: { value: 0.0 },
      uWetTime: wetUniforms.uWetTime,
      uSsrStrength: { value: pp.ssr_strength ?? 0.68 },
      uSsrEnabled: { value: postfxState.ssr ? 1.0 : 0.0 },
      uPuddleZone: wetUniforms.uPuddleZone,
      uGodrayUv: { value: new THREE.Vector2(0.5, 0.5) },
      uGodrayCol: { value: new THREE.Color(0xff9b4e) },
      uFacingFade: { value: 0.0 },
      uGodraysStrength: { value: pp.godrays_strength ?? 0.36 },
      uGodraysEnabled: { value: postfxState.godrays ? 1.0 : 0.0 },
      uIndoorMode: { value: 0.0 },
      uNear: { value: 0.08 },
      uFar: { value: 460.0 },
      maxLum: { value: biome.aesthetic.postprocessing.max_hdr_luminance || 5.5 },
      uBloomStr: { value: pp.bloom_strength ?? 0.34 },
      uBloomThresh: { value: pp.bloom_threshold ?? 0.94 },
      toneMappingExposure: { value: renderer.toneMappingExposure },
      uTime: { value: 0 },
      uChroma: { value: 0.0010 },
      uVignette: { value: 0.24 },
      uDmgVig: { value: 0.0 },
      uShieldVig: { value: 0.0 },
      uScopeActive: { value: 0.0 },
      uScopeRadius: { value: 264.0 },
      uScopeScale: { value: Math.max(initW / 1280, initH / 720) },
      uRes: { value: new THREE.Vector2(initW, initH) },
    },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform sampler2D tScene, tDepth, tSsao, tBloom;
      uniform vec2 uTexel, uGodrayUv, uRes;
      uniform float uSsaoStrength, uSsaoEnabled, uNear, uFar;
      uniform mat4 uInvViewProj, uViewProj;
      uniform vec3 uCamPos, uGodrayCol;
      uniform float uFloorY, uWetTime, uSsrStrength, uSsrEnabled;
      uniform float uFacingFade, uGodraysStrength, uGodraysEnabled, uIndoorMode, maxLum;
      uniform float uBloomStr, uBloomThresh, uTime, uChroma, uVignette, uDmgVig, uShieldVig, uScopeActive, uScopeRadius, uScopeScale;
      uniform vec4 uPuddleZone[6];
      varying vec2 vUv;

      float linearZ(float rawD) {
        return (2.0 * uNear * uFar) / max(0.001, (uFar + uNear) - (rawD * 2.0 - 1.0) * (uFar - uNear));
      }
      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }
      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      float ssrHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.12);
        return fract(p.x * p.y);
      }
      float ssrNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(ssrHash(i), ssrHash(i + vec2(1.0, 0.0)), f.x),
                   mix(ssrHash(i + vec2(0.0, 1.0)), ssrHash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      vec3 getWorldPos(vec2 uv, float rawD) {
        vec4 clip = vec4(uv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
        vec4 wp = uInvViewProj * clip;
        return wp.xyz / (abs(wp.w) > 1e-5 ? wp.w : 1.0);
      }

      void ssrStep(float fi, vec3 wPos, vec3 R, inout float prevT, inout float hitFound, inout float hitLo, inout float hitHi) {
        float t = 0.72 + fi * (1.65 + fi * 0.95);
        vec3 P = wPos + R * t;
        vec4 clip = uViewProj * vec4(P, 1.0);
        float wOk = step(0.05, clip.w);
        vec3 ndc = clip.xyz / max(0.05, clip.w);
        vec2 sUv = ndc.xy * 0.5 + 0.5;
        float uvOk = step(0.01, sUv.x) * step(sUv.x, 0.99) * step(0.01, sUv.y) * step(sUv.y, 0.99);
        vec2 cUv = clamp(sUv, vec2(0.01), vec2(0.99));
        float sceneRawD = texture2D(tDepth, cUv).r;
        float rayZ = linearZ(ndc.z * 0.5 + 0.5);
        float sceneZ = linearZ(sceneRawD);
        float diff = rayZ - sceneZ;
        float isHit = (1.0 - hitFound) * wOk * uvOk * step(0.02, diff) * step(diff, 2.8) * step(sceneRawD, 0.9994);
        hitLo = mix(hitLo, prevT, isHit);
        hitHi = mix(hitHi, t, isHit);
        hitFound = max(hitFound, isHit);
        prevT = t;
      }

      void grStep(vec2 delta, inout vec2 guv, inout float decay, inout float accum) {
        guv += delta;
        float inUv = step(0.0, guv.x) * step(guv.x, 1.0) * step(0.0, guv.y) * step(guv.y, 1.0);
        vec2 cUv = clamp(guv, vec2(0.001), vec2(0.999));
        vec3 tapCol = texture2D(tScene, cUv).rgb;
        float tapZ = linearZ(texture2D(tDepth, cUv).r);
        float lum = luma(tapCol);
        float occ = uIndoorMode < 0.5
          ? (smoothstep(125.0, 225.0, tapZ) * smoothstep(0.26, 0.86, lum))
          : (smoothstep(4.5, 11.5, tapZ) * smoothstep(0.58, 1.42, lum));
        accum += occ * decay * inUv;
        decay *= 0.78;
      }

      void main() {
        vec2 d = vUv - 0.5;
        float r2 = dot(d, d);
        vec2 pxDelta = d * uRes;
        float rNorm = length(pxDelta) / max(1.0, uScopeRadius * uScopeScale);
        float inLens = uScopeActive * (1.0 - smoothstep(0.97, 1.01, rNorm));
        float scopeRimCA = smoothstep(0.68, 1.0, rNorm) * inLens;
        vec2 caOff = d * (uChroma * (0.65 + r2 * 2.8) + scopeRimCA * 0.0042);

        vec4 baseCol = texture2D(tScene, vUv);
        float rawD = texture2D(tDepth, vUv).r;
        vec3 outRgb = baseCol.rgb;
        if (uChroma > 0.0001 || scopeRimCA > 0.0001) {
          outRgb.r = texture2D(tScene, clamp(vUv + caOff, 0.001, 0.999)).r;
          outRgb.b = texture2D(tScene, clamp(vUv - caOff, 0.001, 0.999)).b;
        }

        if (uSsaoEnabled > 0.5 && rawD < 0.9995) {
          float cz = linearZ(rawD);
          vec2 suv0 = clamp(vUv, vec2(0.001), vec2(0.999));
          vec2 suv1 = clamp(vUv + vec2(-uTexel.x * 1.5, -uTexel.y * 1.5), vec2(0.001), vec2(0.999));
          vec2 suv2 = clamp(vUv + vec2(uTexel.x * 1.5, uTexel.y * 1.5), vec2(0.001), vec2(0.999));
          float w1 = exp(-abs(cz - linearZ(texture2D(tDepth, suv1).r)) * 0.45);
          float w2 = exp(-abs(cz - linearZ(texture2D(tDepth, suv2).r)) * 0.45);
          float ao = (texture2D(tSsao, suv0).r + texture2D(tSsao, suv1).r * w1 + texture2D(tSsao, suv2).r * w2) / max(0.0001, 1.0 + w1 + w2);
          float skyFade = 1.0 - smoothstep(0.9985, 0.9995, rawD);
          outRgb *= mix(1.0, ao, uSsaoStrength * skyFade);
        }

        if (uSsrEnabled > 0.5 && rawD < 0.9994 && uSsrStrength > 0.01 && uCamPos.y > uFloorY - 0.5) {
          vec3 wPos = getWorldPos(vUv, rawD);
          if (abs(wPos.y - uFloorY) <= 0.16) {
            float pN = ssrNoise(wPos.xz * 0.11 + vec2(2.4, -1.7));
            float puddleMask = smoothstep(0.50, 0.62, pN);
            for (int k = 0; k < 6; k++) {
              vec2 pz = uPuddleZone[k].xy;
              vec2 pr = max(vec2(0.25), uPuddleZone[k].zw);
              float dZone = length((wPos.xz - pz) / pr);
              puddleMask = max(puddleMask, smoothstep(1.02, 0.68, dZone));
            }
            if (puddleMask >= 0.08) {
              vec3 V = normalize(wPos - uCamPos);
              float ripX = sin(wPos.x * 4.5 + uWetTime * 2.6) * cos(wPos.z * 4.1 - uWetTime * 2.1);
              float ripZ = cos(wPos.z * 4.7 + uWetTime * 2.3) * sin(wPos.x * 3.9 + uWetTime * 1.9);
              vec3 N = normalize(vec3(ripX * 0.018 * puddleMask, 1.0, ripZ * 0.018 * puddleMask));
              vec3 R = reflect(V, N);
              R.y = max(0.02, R.y);
              R = normalize(R);

              float prevT = 0.40;
              float hitFound = 0.0;
              float hitLo = 0.40;
              float hitHi = 0.72;
              ssrStep(0.0, wPos, R, prevT, hitFound, hitLo, hitHi);
              ssrStep(1.5, wPos, R, prevT, hitFound, hitLo, hitHi);

              if (hitFound > 0.5) {
                float mid = 0.5 * (hitLo + hitHi);
                vec4 fClip = uViewProj * vec4(wPos + R * mid, 1.0);
                vec2 hitUv = (fClip.xy / max(0.001, fClip.w)) * 0.5 + 0.5;
                vec3 reflCol = texture2D(tScene, clamp(hitUv, 0.002, 0.998)).rgb;
                float edgeFade = smoothstep(0.0, 0.12, min(min(hitUv.x, 1.0 - hitUv.x), min(hitUv.y, 1.0 - hitUv.y)));
                float fresnel = 0.08 + 0.76 * pow(1.0 - max(dot(N, -V), 0.0), 3.6);
                float wetVis = clamp(puddleMask * fresnel * edgeFade * uSsrStrength, 0.0, 0.88);
                outRgb = mix(outRgb, max(outRgb, reflCol * 1.15), wetVis);
              }
            }
          }
        }

        if (uGodraysEnabled > 0.5 && uFacingFade > 0.01 && uGodraysStrength > 0.01) {
          vec2 delta = (uGodrayUv - vUv) * (0.90 / 3.0);
          vec2 guv = vUv - delta * 0.35;
          float decay = 1.0;
          float accum = 0.0;
          grStep(delta, guv, decay, accum);
          grStep(delta, guv, decay, accum);
          grStep(delta, guv, decay, accum);
          vec3 rays = uGodrayCol * (accum / 3.0) * uGodraysStrength * uFacingFade * 1.45;
          outRgb += rays;
        }

        if (!(outRgb.r == outRgb.r)) outRgb.r = 0.0;
        if (!(outRgb.g == outRgb.g)) outRgb.g = 0.0;
        if (!(outRgb.b == outRgb.b)) outRgb.b = 0.0;
        outRgb = clamp(outRgb, vec3(0.0), vec3(maxLum));

        vec3 blm = uBloomStr > 0.001 ? texture2D(tBloom, vUv).rgb * (uBloomStr * 0.88) : vec3(0.0);
        gl_FragColor = vec4(outRgb + blm, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        vec3 col = gl_FragColor.rgb;

        float lum = luma(col);
        vec3 shadowTint = vec3(0.92, 0.98, 1.09);
        vec3 highTint = vec3(1.06, 1.00, 0.93);
        col *= mix(shadowTint, highTint, smoothstep(0.18, 0.72, lum));
        col = mix(col, smoothstep(0.0, 1.0, col), 0.14);

        if (uScopeActive > 0.005) {
          vec2 texel = 1.5 / max(vec2(1.0), uRes);
          float lumL = luma(texture2D(tScene, clamp(vUv - vec2(texel.x, 0.0), 0.001, 0.999)).rgb);
          float lumR = luma(texture2D(tScene, clamp(vUv + vec2(texel.x, 0.0), 0.001, 0.999)).rgb);
          float lumD = luma(texture2D(tScene, clamp(vUv - vec2(0.0, texel.y), 0.001, 0.999)).rgb);
          float lumU = luma(texture2D(tScene, clamp(vUv + vec2(0.0, texel.y), 0.001, 0.999)).rgb);
          float edge = length(vec2(lumR - lumL, lumU - lumD));

          vec3 lifted = (col / (col + vec3(0.46))) * 1.24 + vec3(0.02, 0.055, 0.065);
          float nvgLum = luma(lifted);
          vec3 nvg = mix(lifted, vec3(nvgLum) * vec3(0.32, 1.12, 1.02), 0.34);
          nvg += vec3(0.14, 0.86, 0.78) * smoothstep(0.07, 0.28, edge) * 0.42;
          nvg = min(nvg, vec3(0.92));
          col = mix(col, nvg, inLens);

          float periph = uScopeActive * smoothstep(0.98, 1.02, rNorm);
          vec3 pBase = (col / (col + vec3(0.56))) * 1.28 + vec3(0.015, 0.032, 0.058);
          vec3 pCol = mix(pBase, vec3(luma(pBase)) * vec3(0.74, 0.92, 1.16), 0.34);
          col = mix(col, pCol, periph);
        }

        float effVig = mix(uVignette, 0.08, uScopeActive);
        float vig = 1.0 - smoothstep(0.28, 0.92, r2) * effVig;
        col *= vig;
        float distEdge = length(d) * 2.0;
        if (uShieldVig > 0.005) {
          float sv = smoothstep(0.58, 1.05, distEdge) * clamp(uShieldVig, 0.0, 1.0) * 0.45;
          col = mix(col, vec3(0.22, 0.74, 0.97), sv);
        }
        if (uDmgVig > 0.005) {
          float dv = smoothstep(0.52, 1.02, distEdge) * clamp(uDmgVig, 0.0, 1.0) * 0.65;
          col = mix(col, vec3(0.86, 0.15, 0.15), dv);
        }
        float grain = (hash12(vUv * 960.0 + fract(uTime * 13.7)) - 0.5) * 0.014;
        col = clamp(col + grain, 0.0, 1.0);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });

  const wetSsrPass = {
    enabled: postfxState.ssr,
    uniforms: {
      tDepth: fusedPostMat.uniforms.tDepth,
      uInvViewProj: fusedPostMat.uniforms.uInvViewProj,
      uViewProj: fusedPostMat.uniforms.uViewProj,
      uCamPos: fusedPostMat.uniforms.uCamPos,
      uTexel: fusedPostMat.uniforms.uTexel,
      uFloorY: fusedPostMat.uniforms.uFloorY,
      uWetTime: fusedPostMat.uniforms.uWetTime,
      uSsrStrength: fusedPostMat.uniforms.uSsrStrength,
      uPuddleZone: fusedPostMat.uniforms.uPuddleZone,
      uNear: fusedPostMat.uniforms.uNear,
      uFar: fusedPostMat.uniforms.uFar,
    },
  };

  const godraysPass = {
    enabled: postfxState.godrays,
    uniforms: {
      tDepth: fusedPostMat.uniforms.tDepth,
      uGodrayUv: fusedPostMat.uniforms.uGodrayUv,
      uGodrayCol: fusedPostMat.uniforms.uGodrayCol,
      uFacingFade: fusedPostMat.uniforms.uFacingFade,
      uGodraysStrength: fusedPostMat.uniforms.uGodraysStrength,
      uIndoorMode: fusedPostMat.uniforms.uIndoorMode,
      uNear: fusedPostMat.uniforms.uNear,
      uFar: fusedPostMat.uniforms.uFar,
      maxLum: fusedPostMat.uniforms.maxLum,
    },
  };

  const visorPass = {
    material: fusedPostMat,
    uniforms: fusedPostMat.uniforms,
  };

  const fsQuad = new FullScreenQuad(fusedPostMat);
  function renderDirectPipeline() {
    renderer.setRenderTarget(sceneTarget);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);

    ssaoHalfMat.uniforms.tDepth.value = sceneTarget.depthTexture;
    fusedPostMat.uniforms.tScene.value = sceneTarget.texture;
    fusedPostMat.uniforms.tDepth.value = sceneTarget.depthTexture;
    fusedPostMat.uniforms.tSsao.value = ssaoHalfTarget.texture;
    fusedPostMat.uniforms.uSsaoEnabled.value = postfxState.ssao ? 1.0 : 0.0;
    fusedPostMat.uniforms.uSsrEnabled.value = (postfxState.ssr && wetSsrPass.enabled) ? 1.0 : 0.0;
    fusedPostMat.uniforms.uGodraysEnabled.value = (postfxState.godrays && godraysPass.enabled) ? 1.0 : 0.0;

    if (postfxState.ssao) {
      renderer.setRenderTarget(ssaoHalfTarget);
      fsQuad.material = ssaoHalfMat;
      fsQuad.render(renderer);
    }

    if (bloomPass.enabled && bloomPass.strength > 0.001) {
      bloomDownMat.uniforms.tScene.value = sceneTarget.texture;
      bloomDownMat.uniforms.uBloomThresh.value = bloomPass.threshold;
      renderer.setRenderTarget(bloomDownTarget);
      fsQuad.material = bloomDownMat;
      fsQuad.render(renderer);

      bloomBlurMat.uniforms.tBloom.value = bloomDownTarget.texture;
      renderer.setRenderTarget(bloomBlurTarget);
      fsQuad.material = bloomBlurMat;
      fsQuad.render(renderer);

      fusedPostMat.uniforms.tBloom.value = bloomBlurTarget.texture;
      fusedPostMat.uniforms.uBloomStr.value = bloomPass.strength;
      fusedPostMat.uniforms.uBloomThresh.value = bloomPass.threshold;
    } else {
      fusedPostMat.uniforms.uBloomStr.value = 0.0;
    }

    renderer.setRenderTarget(null);
    fsQuad.material = fusedPostMat;
    fsQuad.render(renderer);
  }
  const composer = {
    render: renderDirectPipeline,
    setSize: () => {},
  };

  let pipScopeRenderer = null;

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir },
      uZenith: { value: new THREE.Color(Number(skyPal.zenith)) },
      uMidSky: { value: new THREE.Color(Number(skyPal.mid_sky)) },
      uSunset: { value: new THREE.Color(Number(skyPal.horizon)) },
      uSunsetBright: { value: new THREE.Color(Number(skyPal.sunset_bright)) },
      uHorizonCool: { value: new THREE.Color(Number(skyPal.mid_sky)).lerp(new THREE.Color(Number(skyPal.fog)), 0.45) },
      uLightning: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime, uLightning;
      uniform vec3 uSunDir, uZenith, uMidSky, uSunset, uSunsetBright, uHorizonCool;
      varying vec3 vWorldDir;
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
                   mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.62;
        mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 2; i++) {
          v += a * vnoise(p);
          p = m * p * 2.08 + vec2(13.1, 7.7);
          a *= 0.45;
        }
        return v;
      }
      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 sDir = normalize(uSunDir);
        float sunDot = max(dot(d, sDir), 0.0);
        float azimWarm = smoothstep(-0.35, 0.85, dot(normalize(vec2(d.x, d.z)), normalize(vec2(sDir.x, sDir.z))));

        vec3 horizonCol = mix(uHorizonCool, uSunset, 0.35 + azimWarm * 0.65);
        vec3 sky = mix(horizonCol, uMidSky, smoothstep(0.0, 0.24, h));
        sky = mix(sky, uZenith, smoothstep(0.18, 0.78, h));

        float riftBand = exp(-pow((h - 0.065) * 11.0, 2.0)) * (0.45 + 0.55 * azimWarm);
        sky += uSunset * riftBand * 0.88 + uSunsetBright * pow(sunDot, 10.0) * 0.65;
        sky += uSunsetBright * pow(sunDot, 220.0) * 1.45;

        if (d.y > 0.01) {
          vec2 planeUv = d.xz / (d.y + 0.18);
          vec2 drift = vec2(uTime * 0.014, -uTime * 0.008);
          float n1 = fbm(planeUv * 0.88 + drift);
          float n2 = vnoise(planeUv * 2.35 - drift * 1.5 + vec2(n1 * 0.85));
          float stormDeck = smoothstep(0.36, 0.76, n1 * 0.65 + n2 * 0.42);
          float cloudMask = stormDeck * smoothstep(0.015, 0.14, d.y) * smoothstep(0.96, 0.28, d.y);

          float rimFire = clamp((1.0 - n2 * 1.05) * (0.35 + pow(sunDot, 1.8) * 1.2), 0.0, 1.0);
          vec3 cloudBelly = uHorizonCool * 0.34;
          vec3 cloudMid = mix(uMidSky * 0.92, uSunset * 0.58, azimWarm * 0.65);
          vec3 cloudEdge = mix(uSunset * 1.05, uSunsetBright * 1.15, pow(sunDot, 2.5));
          vec3 cloudCol = mix(cloudBelly, cloudMid, clamp(n1 * 1.15, 0.0, 1.0));
          cloudCol = mix(cloudCol, cloudEdge, rimFire * smoothstep(0.46, 0.05, h));
          sky = mix(sky, cloudCol, cloudMask * 0.88);
        }

        sky += vec3(0.55, 0.78, 1.15) * uLightning;
        float mist = exp(-abs(d.y) * 13.5);
        sky = mix(sky, mix(uHorizonCool * 0.58, uSunset * 0.55, azimWarm * 0.55), mist * 0.58);
        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(320, 24, 14), skyMat);
  skyMesh.renderOrder = 10;
  skyMesh.matrixAutoUpdate = false;
  scene.add(skyMesh);

  const ambientFill = new THREE.AmbientLight(0x607898, 0.38);
  scene.add(ambientFill);

  const hemi = new THREE.HemisphereLight(0x5d88bd, 0x1c2534, 1.45);
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(0xff9b4e, 2.45);
  sunLight.position.copy(sunDir).multiplyScalar(92);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(512, 512);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 230;
  const sc = 56;
  sunLight.shadow.camera.left = -sc;
  sunLight.shadow.camera.right = sc;
  sunLight.shadow.camera.top = sc;
  sunLight.shadow.camera.bottom = -sc;
  sunLight.shadow.bias = -0.0028;
  sunLight.shadow.normalBias = 0.08;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const sectorLightA = { position: new THREE.Vector3(-22, 13.5, -20), color: new THREE.Color(0xff9230), intensity: 88, updateMatrixWorld: () => {} };

  const sectorLightB = { position: new THREE.Vector3(16, 11.5, 8), color: new THREE.Color(0xff9e3c), intensity: 64 };

  const pooledLightSlots = Array.from({ length: 1 }, () => {
    const light = { position: new THREE.Vector3(), color: new THREE.Color(0xff9a38), intensity: 0, distance: 32, updateMatrixWorld: () => {} };
    return { light, maxIntensity: 0, life: 0, maxLife: 0.1, priority: 0, flashBoost: 0 };
  });
  const blastBounceLight = pooledLightSlots[0].light;

  function acquireDynamicLight({ pos, color = 0xff8a2b, intensity = 90, distance = 30, duration = 0.45, priority = 1, flashBoost = 1.6 } = {}) {
    let chosen = null;
    for (let i = 0; i < pooledLightSlots.length; i++) {
      if (pooledLightSlots[i].life <= 0) { chosen = pooledLightSlots[i]; break; }
    }
    if (!chosen) {
      chosen = pooledLightSlots[0];
      for (let i = 1; i < pooledLightSlots.length; i++) {
        const s = pooledLightSlots[i];
        if (s.priority < chosen.priority || (s.priority === chosen.priority && s.life < chosen.life)) {
          chosen = s;
        }
      }
    }
    if (pos) {
      chosen.light.position.copy(pos);
      chosen.light.updateMatrixWorld(true);
    }
    chosen.light.color.setHex(color);
    chosen.light.distance = distance;
    chosen.light.intensity = intensity;
    chosen.maxIntensity = intensity;
    chosen.life = Math.max(0.04, duration);
    chosen.maxLife = chosen.life;
    chosen.priority = priority;
    chosen.flashBoost = flashBoost;
  }

  function updateDynamicLights(dt) {
    let bestFlash = null;
    let bestScore = 0;
    for (let i = 0; i < pooledLightSlots.length; i++) {
      const s = pooledLightSlots[i];
      if (s.life > 0) {
        s.life = Math.max(0, s.life - dt);
        const f = s.life / Math.max(0.01, s.maxLife);
        s.light.intensity = s.maxIntensity * f * f;
        const score = s.light.intensity * s.flashBoost;
        if (score > bestScore) { bestScore = score; bestFlash = s; }
      } else {
        s.light.intensity = 0;
      }
    }
    if (bestFlash && bestFlash.light.intensity > 0.5) {
      wetUniforms.uFlashPos.value.copy(bestFlash.light.position);
      wetUniforms.uFlashCol.value.copy(bestFlash.light.color).multiplyScalar(1.35);
      wetUniforms.uFlashInt.value = Math.min(2.2, (bestFlash.light.intensity / 75.0) * bestFlash.flashBoost);
    } else {
      wetUniforms.uFlashInt.value = 0.0;
    }
  }

  function getPooledLightsActive() {
    let cnt = 0;
    for (let i = 0; i < pooledLightSlots.length; i++) {
      if (pooledLightSlots[i].light.intensity > 0.05) cnt++;
    }
    return cnt;
  }

  let shadowCadenceTimer = 0;
  let lastUrgentShadowMs = -1000;
  let shadowPending = false;
  function scheduleShadowUpdate(urgent = false, bypassCooldown = false) {
    if (!renderer.shadowMap.enabled || !sunLight.castShadow) {
      renderer.shadowMap.needsUpdate = false;
      shadowPending = false;
      return;
    }
    if (urgent) {
      if (bypassCooldown) {
        lastUrgentShadowMs = performance.now();
        renderer.shadowMap.needsUpdate = true;
        shadowCadenceTimer = 0;
        shadowPending = false;
        return;
      }
      shadowPending = true;
    }
  }
  function tickShadowCadence(dt, hasMovingCasters = true) {
    if (!renderer.shadowMap.enabled || !sunLight.castShadow) {
      renderer.shadowMap.needsUpdate = false;
      shadowPending = false;
      return;
    }
    if (!hasMovingCasters) return;
    if (shadowPending) {
      const nowMs = performance.now();
      if ((nowMs - lastUrgentShadowMs) >= 1500) {
        lastUrgentShadowMs = nowMs;
        shadowPending = false;
        shadowCadenceTimer = 0;
        renderer.shadowMap.needsUpdate = true;
        return;
      }
    }
    shadowCadenceTimer += dt;
    if (shadowCadenceTimer >= 10.0) {
      shadowCadenceTimer = 0;
      lastUrgentShadowMs = performance.now();
      renderer.shadowMap.needsUpdate = true;
    }
  }

  function bakeNormalAndRoughnessFromHeightCanvas(heightCanvas, strength = 2.4, roughBase = 0.45, roughAmp = 0.25, repeat = null) {
    const w = heightCanvas.width;
    const h = heightCanvas.height;
    const ctx = heightCanvas.getContext('2d');
    const src = ctx.getImageData(0, 0, w, h).data;
    const normCanvas = document.createElement('canvas'); normCanvas.width = w; normCanvas.height = h;
    const nCtx = normCanvas.getContext('2d');
    const nImg = nCtx.createImageData(w, h);
    const roughCanvas = document.createElement('canvas'); roughCanvas.width = w; roughCanvas.height = h;
    const rCtx = roughCanvas.getContext('2d');
    const rImg = rCtx.createImageData(w, h);

    const sampleH = (x, y) => {
      const xx = ((x % w) + w) % w;
      const yy = ((y % h) + h) % h;
      const idx = (yy * w + xx) * 4;
      return (src[idx] * 0.299 + src[idx + 1] * 0.587 + src[idx + 2] * 0.114) / 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tl = sampleH(x - 1, y - 1), t = sampleH(x, y - 1), tr = sampleH(x + 1, y - 1);
        const l = sampleH(x - 1, y), c = sampleH(x, y), r = sampleH(x + 1, y);
        const bl = sampleH(x - 1, y + 1), b = sampleH(x, y + 1), br = sampleH(x + 1, y + 1);
        const dX = (tr + 2 * r + br) - (tl + 2 * l + bl);
        const dY = (bl + 2 * b + br) - (tl + 2 * t + tr);
        let nx = -dX * strength;
        let ny = -dY * strength;
        let nz = 1.0;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        const idx = (y * w + x) * 4;
        nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        nImg.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        nImg.data[idx + 3] = 255;

        const rv = Math.max(0, Math.min(255, Math.round((roughBase + (1.0 - c) * roughAmp) * 255)));
        rImg.data[idx] = rv; rImg.data[idx + 1] = rv; rImg.data[idx + 2] = rv; rImg.data[idx + 3] = 255;
      }
    }
    nCtx.putImageData(nImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const maxAniso = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    const normalMap = new THREE.CanvasTexture(normCanvas);
    normalMap.anisotropy = maxAniso;
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    roughnessMap.anisotropy = maxAniso;
    if (repeat) {
      normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
      normalMap.repeat.set(repeat[0], repeat[1]);
      roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
      roughnessMap.repeat.set(repeat[0], repeat[1]);
    }
    return { normalMap, roughnessMap };
  }

  // =========================================================================
  // WET TARMAC & CONDUCTIVE PUDDLE SHADER (uPuddleZone + uPuddleShock[6])
  // =========================================================================

  function makeWetTarmacTextures() {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 1024;
    const g = c.getContext('2d');
    const b = document.createElement('canvas'); b.width = 512; b.height = 512;
    const bg = b.getContext('2d');
    g.fillStyle = '#29303b'; g.fillRect(0, 0, 1024, 1024);
    bg.fillStyle = '#808080'; bg.fillRect(0, 0, 512, 512);

    for (let i = 0; i < 9000; i++) {
      const x = worldPrng.next() * 1024, y = worldPrng.next() * 1024;
      const w = 1.0 + worldPrng.next() * 3.8, h = 1.0 + worldPrng.next() * 3.8;
      const v = 30 + Math.floor(worldPrng.next() * 34);
      g.fillStyle = `rgba(${v},${v + 4},${v + 9},0.28)`; g.fillRect(x, y, w, h);
      const bv = 78 + Math.floor(worldPrng.next() * 98);
      bg.fillStyle = `rgba(${bv},${bv},${bv},0.44)`; bg.fillRect(x * 0.5, y * 0.5, w * 0.5, h * 0.5);
    }

    g.fillStyle = 'rgba(10, 13, 18, 0.42)';
    g.fillRect(452, 140, 22, 700); g.fillRect(550, 140, 22, 700);
    g.strokeStyle = 'rgba(12, 16, 22, 0.72)'; g.lineWidth = 1.6;
    bg.strokeStyle = '#222222'; bg.lineWidth = 2;
    for (let k = 0; k <= 1024; k += 64) {
      g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 1024); g.stroke();
      g.beginPath(); g.moveTo(0, k); g.lineTo(1024, k); g.stroke();
      bg.beginPath(); bg.moveTo(k * 0.5, 0); bg.lineTo(k * 0.5, 512); bg.stroke();
      bg.beginPath(); bg.moveTo(0, k * 0.5); bg.lineTo(512, k * 0.5); bg.stroke();
    }

    g.fillStyle = 'rgba(176, 188, 204, 0.76)';
    for (let y = 70; y < 960; y += 92) g.fillRect(498, y, 28, 52);
    for (let x = 350; x <= 674; x += 28) {
      if (Math.abs(x - 512) < 24) continue;
      g.fillRect(x, 860, 16, 86); g.fillRect(x, 70, 16, 86);
    }
    g.fillStyle = 'rgba(218, 158, 32, 0.84)';
    g.fillRect(322, 0, 10, 1024); g.fillRect(692, 0, 10, 1024);

    g.strokeStyle = 'rgba(226, 168, 36, 0.84)'; g.lineWidth = 8;
    g.beginPath(); g.arc(835, 512, 68, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(226, 168, 36, 0.86)'; g.font = '900 78px "Segoe UI", Arial, sans-serif'; g.textAlign = 'center'; g.fillText('H', 835, 540);
    g.fillStyle = 'rgba(182, 194, 210, 0.80)'; g.font = '900 66px "Segoe UI", Arial, sans-serif'; g.fillText('28L', 512, 822);
    g.fillStyle = 'rgba(226, 164, 42, 0.80)'; g.font = '800 28px "Segoe UI", Arial, sans-serif'; g.fillText('FORT ZANCUDO', 512, 235);
    for (let s = 0; s < 220; s++) {
      g.fillStyle = 'rgba(30, 36, 46, 0.34)';
      g.fillRect(430 + worldPrng.next() * 165, 765 + worldPrng.next() * 64, 2 + worldPrng.next() * 5, 1.5 + worldPrng.next() * 3);
    }

    const maxAniso = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = maxAniso;
    const bumpMap = new THREE.CanvasTexture(b); bumpMap.anisotropy = maxAniso;
    const { normalMap, roughnessMap } = bakeNormalAndRoughnessFromHeightCanvas(b, 2.2, 0.48, 0.36);
    return { map, bumpMap, normalMap, roughnessMap };
  }

  function makeReactorFloorTextures() {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 1024;
    const g = c.getContext('2d');
    const b = document.createElement('canvas'); b.width = 512; b.height = 512;
    const bg = b.getContext('2d');
    g.fillStyle = '#151d28'; g.fillRect(0, 0, 1024, 1024);
    bg.fillStyle = '#909090'; bg.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 4000; i++) {
      const x = worldPrng.next() * 1024, y = worldPrng.next() * 1024;
      const v = 18 + Math.floor(worldPrng.next() * 24);
      g.fillStyle = `rgba(${v},${v + 6},${v + 14},0.3)`;
      g.fillRect(x, y, 3, 3);
      const bv = 110 + Math.floor(worldPrng.next() * 70);
      bg.fillStyle = `rgba(${bv},${bv},${bv},0.3)`;
      bg.fillRect(x * 0.5, y * 0.5, 2, 2);
    }
    g.strokeStyle = 'rgba(56, 189, 248, 0.24)'; g.lineWidth = 2;
    bg.strokeStyle = '#242424'; bg.lineWidth = 3;
    for (let k = 0; k <= 1024; k += 128) {
      g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 1024); g.stroke();
      g.beginPath(); g.moveTo(0, k); g.lineTo(1024, k); g.stroke();
      bg.beginPath(); bg.moveTo(k * 0.5, 0); bg.lineTo(k * 0.5, 512); bg.stroke();
      bg.beginPath(); bg.moveTo(0, k * 0.5); bg.lineTo(512, k * 0.5); bg.stroke();
    }
    g.strokeStyle = 'rgba(234, 179, 8, 0.48)'; g.lineWidth = 10;
    g.strokeRect(42, 42, 940, 940);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    const { normalMap, roughnessMap } = bakeNormalAndRoughnessFromHeightCanvas(b, 2.0, 0.35, 0.35);
    return { map, bumpMap: null, normalMap, roughnessMap };
  }

  function makeOrbitalHelipadTextures() {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 1024;
    const g = c.getContext('2d');
    const b = document.createElement('canvas'); b.width = 512; b.height = 512;
    const bg = b.getContext('2d');

    g.fillStyle = '#334155'; g.fillRect(0, 0, 1024, 1024);
    bg.fillStyle = '#808080'; bg.fillRect(0, 0, 512, 512);

    for (let i = 0; i < 6500; i++) {
      const x = worldPrng.next() * 1024, y = worldPrng.next() * 1024;
      const v = 42 + Math.floor(worldPrng.next() * 32);
      g.fillStyle = `rgba(${v},${v + 8},${v + 18},0.28)`;
      g.fillRect(x, y, 2 + worldPrng.next() * 3, 2 + worldPrng.next() * 3);
      const bv = 82 + Math.floor(worldPrng.next() * 88);
      bg.fillStyle = `rgba(${bv},${bv},${bv},0.36)`;
      bg.fillRect(x * 0.5, y * 0.5, 2, 2);
    }

    // Steel deck grid panels
    g.strokeStyle = 'rgba(10, 15, 24, 0.72)'; g.lineWidth = 2.5;
    bg.strokeStyle = '#303030'; bg.lineWidth = 2;
    for (let k = 0; k <= 1024; k += 128) {
      g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 1024); g.stroke();
      g.beginPath(); g.moveTo(0, k); g.lineTo(1024, k); g.stroke();
      bg.beginPath(); bg.moveTo(k * 0.5, 0); bg.lineTo(k * 0.5, 512); bg.stroke();
      bg.beginPath(); bg.moveTo(0, k * 0.5); bg.lineTo(512, k * 0.5); bg.stroke();
    }

    // Outer hazard chevron border
    g.fillStyle = '#eab308';
    g.fillRect(0, 0, 1024, 28); g.fillRect(0, 996, 1024, 28);
    g.fillRect(0, 0, 28, 1024); g.fillRect(996, 0, 28, 1024);
    g.fillStyle = '#111827';
    for (let x = -40; x < 1080; x += 48) {
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 24, 0); g.lineTo(x + 6, 28); g.lineTo(x - 18, 28); g.fill();
      g.beginPath(); g.moveTo(x, 996); g.lineTo(x + 24, 996); g.lineTo(x + 6, 1024); g.lineTo(x - 18, 1024); g.fill();
    }

    // Center Helipad landing ring & crisp 'H'
    g.strokeStyle = 'rgba(250, 204, 21, 0.92)'; g.lineWidth = 18;
    g.beginPath(); g.arc(512, 512, 236, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(56, 189, 248, 0.72)'; g.lineWidth = 7;
    g.setLineDash([36, 22]);
    g.beginPath(); g.arc(512, 512, 276, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);

    g.fillStyle = 'rgba(250, 204, 21, 0.94)';
    g.fillRect(422, 376, 38, 272);
    g.fillRect(564, 376, 38, 272);
    g.fillRect(422, 492, 180, 40);

    // Orbital S3 Stencils (zero Fort Zancudo / 28L!)
    g.fillStyle = 'rgba(226, 232, 240, 0.88)';
    g.font = '900 32px "Segoe UI", Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('ORBITAL HELIPAD // S3', 512, 146);
    g.fillStyle = 'rgba(56, 189, 248, 0.86)';
    g.font = '800 24px monospace';
    g.fillText('UPLINK PAD-03 · ELEV +18M', 512, 896);

    const maxAniso = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = maxAniso;
    const bumpMap = new THREE.CanvasTexture(b); bumpMap.anisotropy = maxAniso;
    const { normalMap, roughnessMap } = bakeNormalAndRoughnessFromHeightCanvas(b, 2.0, 0.34, 0.32);
    return { map, bumpMap, normalMap, roughnessMap };
  }

  function createWetPuddleTarmacMaterial(tarmacTex, isReactor = false, variant = null) {
    const cacheTag = variant || (isReactor ? 'r' : 't');
    const mat = new THREE.MeshLambertMaterial({
      map: tarmacTex.map,
    });
    mat.customProgramCacheKey = () => `wet_puddle_lambert_${cacheTag}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWetTime = wetUniforms.uWetTime;
      shader.uniforms.uSunDir = wetUniforms.uSunDir;
      shader.uniforms.uHorizonGlow = wetUniforms.uHorizonGlow;
      shader.uniforms.uFlashPos = wetUniforms.uFlashPos;
      shader.uniforms.uFlashCol = wetUniforms.uFlashCol;
      shader.uniforms.uFlashInt = wetUniforms.uFlashInt;
      shader.uniforms.uSectorLightAPos = wetUniforms.uSectorLightAPos;
      shader.uniforms.uSectorLightACol = wetUniforms.uSectorLightACol;
      shader.uniforms.uSectorLightBPos = wetUniforms.uSectorLightBPos;
      shader.uniforms.uSectorLightBCol = wetUniforms.uSectorLightBCol;
      shader.uniforms.uPuddleZone = wetUniforms.uPuddleZone;
      shader.uniforms.uPuddleShock = wetUniforms.uPuddleShock;
      shader.uniforms.uHasPuddleShock = wetUniforms.uHasPuddleShock;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWetWorldPos;')
        .replace('#include <project_vertex>', 'vWetWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#include <project_vertex>');

      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `
          #include <common>
          uniform float uWetTime;
          uniform vec3 uSunDir, uHorizonGlow;
          uniform vec3 uFlashPos, uFlashCol;
          uniform float uFlashInt;
          uniform vec3 uSectorLightAPos, uSectorLightACol, uSectorLightBPos, uSectorLightBCol;
          uniform vec4 uPuddleZone[6];
          uniform vec4 uPuddleShock[6];
          uniform float uHasPuddleShock;
          varying vec3 vWetWorldPos;

          float wetHash(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.12);
            return fract(p.x * p.y);
          }
          float wetNoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), f.x),
                       mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          vec2 puddleRippleGrad(vec2 wp, float t) {
            vec2 p = wp * 0.85;
            vec2 cell = floor(p);
            vec2 f = fract(p) - 0.5;
            float rnd = wetHash(cell);
            float phase = fract(t * (0.75 + rnd * 0.55) + rnd * 6.2831);
            vec2 center = (vec2(wetHash(cell + 1.7), wetHash(cell + 5.3)) - 0.5) * 0.55;
            vec2 dv = f - center;
            float dist = length(dv) + 0.0001;
            float ringR = phase * 0.48;
            float env = exp(-pow((dist - ringR) * 18.0, 2.0)) * (1.0 - phase);
            float wave = sin((dist - ringR) * 42.0) * env;
            return (dv / dist) * wave;
          }
        `)
        .replace('#include <color_fragment>', `
          #include <color_fragment>
          float pN = wetNoise(vWetWorldPos.xz * 0.092 + vec2(2.4, -1.7));
          float pFine = wetNoise(vWetWorldPos.xz * 0.38);
          float wetnessField = pN * 0.78 + pFine * 0.24;
          float puddleMask = smoothstep(0.51, 0.62, wetnessField);
          for (int k = 0; k < 6; k++) {
            vec2 pz = uPuddleZone[k].xy;
            vec2 pr = max(vec2(0.25), uPuddleZone[k].zw);
            float dZone = length((vWetWorldPos.xz - pz) / pr);
            float edgeJit = (pFine - 0.5) * 0.16;
            puddleMask = max(puddleMask, smoothstep(1.02 + edgeJit, 0.68, dZone));
          }
          float dampRim = smoothstep(0.41, 0.53, wetnessField);
          float wetDarken = clamp(dampRim * 0.36 + puddleMask * 0.64, 0.0, 1.0);
          diffuseColor.rgb *= mix(1.06, 0.24, wetDarken);
        `)
        .replace('#include <emissivemap_fragment>', `
          #include <emissivemap_fragment>
          if (puddleMask > 0.04) {
            float camDistWet = length(cameraPosition - vWetWorldPos);
            vec2 ripG = camDistWet < 16.0 ? puddleRippleGrad(vWetWorldPos.xz, uWetTime) * puddleMask : vec2(0.0);
            vec3 Vw = normalize(cameraPosition - vWetWorldPos);
            vec3 Nw = normalize(vec3(ripG.x * 0.20, 1.0, ripG.y * 0.20));
            vec3 Rw = reflect(-Vw, Nw);
            float ndv = max(dot(Nw, Vw), 0.0);
            float fresnel = pow(1.0 - ndv, 3.8);
            float wetReflect = puddleMask * (0.05 + 0.58 * fresnel);

            vec3 sunVec = normalize(uSunDir);
            float sunRef = pow(max(dot(Rw, sunVec), 0.0), 18.0);
            float horzBand = exp(-pow(abs(Rw.y) * 5.8, 2.0));
            float azimWarm = smoothstep(-0.15, 0.80, dot(normalize(Rw.xz + vec2(0.0001)), normalize(sunVec.xz + vec2(0.0001))));
            vec3 skyRef = mix(vec3(0.015, 0.032, 0.075), uHorizonGlow * 0.72, horzBand * azimWarm * (0.35 + sunRef * 1.4));
            skyRef += uHorizonGlow * 1.15 * sunRef * 0.95;

            vec3 reflAcc = skyRef * 0.48;
            vec3 p1 = uSectorLightAPos - vWetWorldPos;
            reflAcc += uSectorLightACol * 1.35 * pow(max(dot(Rw, normalize(p1)), 0.0), 48.0) * (24.0 / (length(p1) + 8.0));
            vec3 p2 = uSectorLightBPos - vWetWorldPos;
            reflAcc += uSectorLightBCol * 1.25 * pow(max(dot(Rw, normalize(p2)), 0.0), 52.0) * (20.0 / (length(p2) + 8.0));

            if (uFlashInt > 0.01) {
              vec3 pf = uFlashPos - vWetWorldPos;
              reflAcc += uFlashCol * uFlashInt * pow(max(dot(Rw, normalize(pf)), 0.0), 26.0) * (22.0 / (length(pf) + 5.0));
            }
            totalEmissiveRadiance += reflAcc * wetReflect;
          }

          // Conductive electrified puddle arcs driven by uPuddleShock[6]
          if (uHasPuddleShock > 0.5) {
            for (int k = 0; k < 6; k++) {
              float shockT = uPuddleShock[k].w;
              if (shockT > 0.01) {
                float dShock = length(vWetWorldPos.xz - uPuddleShock[k].xy);
                float rad = max(1.0, uPuddleShock[k].z);
                if (dShock < rad * 1.15) {
                  float maskS = puddleMask * smoothstep(rad * 1.15, rad * 0.45, dShock);
                  float ringWave = 0.5 + 0.5 * sin(dShock * 5.2 - uWetTime * 22.0);
                  float arcNoise = wetNoise(vWetWorldPos.xz * 2.4 + vec2(uWetTime * 7.5, -uWetTime * 6.2));
                  float spark = smoothstep(0.62, 0.94, arcNoise) * 1.45 + pow(ringWave, 4.0) * 0.65;
                  float pulseFade = clamp(shockT, 0.0, 1.0);
                  totalEmissiveRadiance += vec3(0.22, 1.10, 1.75) * spark * maskS * pulseFade;
                }
              }
            }
          }
        `);
    };
    return mat;
  }

  function makeCorduraSleeveTex() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#1d2430'; g.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 6) { g.fillStyle = 'rgba(255,255,255,0.035)'; g.fillRect(0, y, 256, 1); }
    for (let x = 0; x < 256; x += 6) { g.fillStyle = 'rgba(255,255,255,0.03)'; g.fillRect(x, 0, 1, 256); }
    for (let f = 0; f < 16; f++) {
      const y0 = f * 17 + (worldPrng.next() - 0.5) * 6;
      const grad = g.createLinearGradient(0, y0 - 8, 256, y0 + 26);
      grad.addColorStop(0.0, 'rgba(6,9,14,0.0)');
      grad.addColorStop(0.32, 'rgba(6,9,14,0.52)');
      grad.addColorStop(0.54, 'rgba(130,148,172,0.16)');
      grad.addColorStop(1.0, 'rgba(6,9,14,0.0)');
      g.fillStyle = grad;
      g.beginPath(); g.moveTo(0, y0); g.lineTo(256, y0 + 18); g.lineTo(256, y0 + 30); g.lineTo(0, y0 + 12); g.closePath(); g.fill();
    }
    g.strokeStyle = 'rgba(92,108,128,0.22)'; g.setLineDash([4, 4]); g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 256); g.moveTo(192, 0); g.lineTo(192, 256); g.stroke();
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(2, 2);
    return tex;
  }

  function makeTacticalWeaveTexture() {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#686868'; g.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 4) {
      for (let x = 0; x < 128; x += 4) {
        g.fillStyle = ((x + y) / 4) % 2 === 0 ? '#868686' : '#4a4a4a';
        g.fillRect(x, y, 3, 3);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(6, 10);
    return tex;
  }

  function makeWornGunmetalMaps() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#5c5c5c'; g.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) {
      const a = 0.06 + worldPrng.next() * 0.10;
      g.fillStyle = worldPrng.next() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
      g.fillRect(0, y, 256, 1 + worldPrng.next());
    }
    for (let s = 0; s < 90; s++) {
      g.strokeStyle = worldPrng.next() > 0.4 ? 'rgba(215,225,240,0.18)' : 'rgba(18,22,28,0.22)';
      g.lineWidth = 0.8 + worldPrng.next() * 0.9;
      const x0 = worldPrng.next() * 256, y0 = worldPrng.next() * 256;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0 + (worldPrng.next() - 0.5) * 32, y0 + (worldPrng.next() - 0.5) * 14); g.stroke();
    }
    for (let d = 0; d < 45; d++) {
      g.fillStyle = 'rgba(20,20,20,0.45)';
      g.beginPath(); g.arc(worldPrng.next() * 256, worldPrng.next() * 256, 1.2 + worldPrng.next() * 2.2, 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    const { normalMap } = bakeNormalAndRoughnessFromHeightCanvas(c, 1.8, 0.25, 0.35, [1, 1]);
    return { tex, normalMap };
  }

  function makeRockCliffNormalMap() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#787878'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2400; i++) {
      const v = 50 + Math.floor(worldPrng.next() * 140);
      g.fillStyle = `rgba(${v},${v},${v},0.35)`;
      g.fillRect(worldPrng.next() * 256, worldPrng.next() * 256, 2 + worldPrng.next() * 8, 1 + worldPrng.next() * 4);
    }
    for (let y = 0; y < 256; y += 14) {
      g.strokeStyle = 'rgba(24,24,24,0.42)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, y); g.lineTo(256, y + (worldPrng.next() - 0.5) * 10); g.stroke();
    }
    return bakeNormalAndRoughnessFromHeightCanvas(c, 2.8, 0.80, 0.16, [8, 8]);
  }

  function makeConcretePbrMaps() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#848484'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3200; i++) {
      const v = 70 + Math.floor(worldPrng.next() * 110);
      g.fillStyle = `rgba(${v},${v},${v},0.30)`;
      g.fillRect(worldPrng.next() * 256, worldPrng.next() * 256, 2 + worldPrng.next() * 4, 2 + worldPrng.next() * 4);
    }
    return bakeNormalAndRoughnessFromHeightCanvas(c, 2.2, 0.72, 0.22, [2, 2]);
  }

  function makeHumveeArmorTex() {
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#6f6249'; g.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 2400; i++) {
      const v = 78 + Math.floor(worldPrng.next() * 44);
      g.fillStyle = `rgba(${v},${v - 10},${v - 28},0.16)`; g.fillRect(worldPrng.next() * 512, worldPrng.next() * 256, 4, 4);
    }
    g.strokeStyle = 'rgba(20,22,26,0.58)'; g.lineWidth = 3;
    g.strokeRect(18, 18, 224, 210); g.strokeRect(256, 18, 236, 210);
    g.fillStyle = 'rgba(24,26,30,0.65)';
    for (let x = 28; x < 490; x += 28) { g.fillRect(x, 26, 4, 4); g.fillRect(x, 218, 4, 4); }
    const mud = g.createLinearGradient(0, 175, 0, 256);
    mud.addColorStop(0, 'rgba(32,26,20,0)'); mud.addColorStop(1, 'rgba(28,22,17,0.72)');
    g.fillStyle = mud; g.fillRect(0, 175, 512, 81);
    g.fillStyle = 'rgba(230,224,205,0.78)'; g.font = 'bold 20px monospace'; g.fillText('USAF-SEC 07', 42, 138);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    return tex;
  }

  function makeCorrugatedMetalTex(hexColor, labelText = 'USAF-FZ 042') {
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#' + new THREE.Color(hexColor).getHexString(); g.fillRect(0, 0, 512, 256);
    for (let x = 0; x < 512; x += 12) {
      g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(x, 14, 5, 228);
      g.fillStyle = 'rgba(255,255,255,0.16)'; g.fillRect(x + 5, 14, 3, 228);
    }
    for (let i = 0; i < 68; i++) {
      g.fillStyle = 'rgba(8,12,18,0.20)';
      g.fillRect(worldPrng.next() * 512, 14, 3 + worldPrng.next() * 8, 55 + worldPrng.next() * 170);
    }
    const rust = g.createLinearGradient(0, 188, 0, 256);
    rust.addColorStop(0, 'rgba(110,48,18,0)'); rust.addColorStop(1, 'rgba(92,38,14,0.62)');
    g.fillStyle = rust; g.fillRect(0, 188, 512, 68);
    g.fillStyle = 'rgba(0,0,0,0.48)'; g.fillRect(0, 0, 512, 16); g.fillRect(0, 240, 512, 16);
    if (labelText) { g.fillStyle = 'rgba(232,238,246,0.86)'; g.font = 'bold 22px monospace'; g.fillText(labelText, 26, 52); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    return tex;
  }

  function makePerimeterWallTex() {
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#4f5866'; g.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 2600; i++) {
      const v = 64 + Math.floor(worldPrng.next() * 38);
      g.fillStyle = `rgba(${v},${v + 4},${v + 10},0.20)`; g.fillRect(worldPrng.next() * 512, worldPrng.next() * 256, 5, 5);
    }
    for (let i = 0; i < 48; i++) {
      g.fillStyle = 'rgba(12,16,24,0.22)'; g.fillRect(worldPrng.next() * 512, 16, 4 + worldPrng.next() * 9, 80 + worldPrng.next() * 140);
    }
    g.strokeStyle = 'rgba(20,26,34,0.55)'; g.lineWidth = 3;
    for (let x = 0; x <= 512; x += 128) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 256); g.stroke(); }
    for (let x = 0; x < 512; x += 32) {
      g.fillStyle = (x / 32) % 2 === 0 ? '#b91c1c' : '#cbd5e1'; g.fillRect(x, 0, 32, 15);
    }
    g.fillStyle = '#ca8a04'; g.fillRect(0, 222, 512, 26);
    g.fillStyle = '#111827';
    for (let x = -40; x < 560; x += 34) {
      g.beginPath(); g.moveTo(x, 222); g.lineTo(x + 17, 222); g.lineTo(x + 4, 248); g.lineTo(x - 13, 248); g.fill();
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping; tex.repeat.set(8, 1);
    tex.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    return tex;
  }

  function makeBurlapTexture() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#857050'; g.fillRect(0, 0, 256, 128);
    for (let y = 0; y < 128; y += 6) { g.fillStyle = y % 12 === 0 ? 'rgba(42,32,20,0.26)' : 'rgba(220,200,168,0.08)'; g.fillRect(0, y, 256, 3); }
    for (let x = 0; x < 256; x += 8) { g.fillStyle = 'rgba(38,28,18,0.22)'; g.fillRect(x, 0, 2, 128); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    return tex;
  }

  function makeHazardTexture() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#5e6674'; g.fillRect(0, 0, 256, 128);
    g.fillStyle = '#d49a18'; g.fillRect(0, 88, 256, 26);
    g.fillStyle = '#111827';
    for (let x = -40; x < 300; x += 32) { g.beginPath(); g.moveTo(x, 88); g.lineTo(x + 16, 88); g.lineTo(x + 4, 114); g.lineTo(x - 12, 114); g.fill(); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(2, renderer.capabilities.getMaxAnisotropy() || 2);
    return tex;
  }

  function makeMuzzleFlashTexture() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d'); g.clearRect(0, 0, 256, 256);
    const rad = g.createRadialGradient(128, 128, 4, 128, 128, 122);
    rad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
    rad.addColorStop(0.22, 'rgba(255,224,120,0.96)');
    rad.addColorStop(0.55, 'rgba(255,126,24,0.56)');
    rad.addColorStop(1.0, 'rgba(255,68,0,0.0)');
    g.fillStyle = rad; g.fillRect(0, 0, 256, 256);
    g.save(); g.translate(128, 128);
    for (let i = 0; i < 6; i++) {
      g.rotate(Math.PI / 3);
      const sg = g.createLinearGradient(0, 0, 122, 0);
      sg.addColorStop(0, 'rgba(255,248,200,0.96)');
      sg.addColorStop(0.5, 'rgba(255,148,30,0.55)');
      sg.addColorStop(1, 'rgba(255,88,0,0)');
      g.fillStyle = sg;
      g.beginPath(); g.moveTo(0, -9); g.lineTo(122, 0); g.lineTo(0, 9); g.closePath(); g.fill();
    }
    g.restore();
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeScorchDecalTexture() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    const rad = g.createRadialGradient(128, 128, 6, 128, 128, 122);
    rad.addColorStop(0.0, 'rgba(6, 5, 6, 0.92)');
    rad.addColorStop(0.38, 'rgba(18, 15, 14, 0.78)');
    rad.addColorStop(0.70, 'rgba(38, 28, 22, 0.36)');
    rad.addColorStop(1.0, 'rgba(16, 14, 14, 0.0)');
    g.fillStyle = rad; g.fillRect(0, 0, 256, 256);
    g.save(); g.translate(128, 128);
    for (let i = 0; i < 18; i++) {
      g.rotate((Math.PI * 2) / 18 + (worldPrng.next() - 0.5) * 0.2);
      g.fillStyle = 'rgba(10, 8, 8, 0.38)'; g.fillRect(20, -3, 60 + worldPrng.next() * 40, 5);
    }
    g.restore();
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function createVolumetricConeMaterial(hexColor, opacity = 0.14) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(hexColor) }, uOpacity: { value: opacity } },
      vertexShader: `
        varying vec2 vUv; varying vec3 vNormalV, vViewDir;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor; uniform float uOpacity;
        varying vec2 vUv; varying vec3 vNormalV, vViewDir;
        void main() {
          float edge = pow(abs(dot(normalize(vNormalV), normalize(vViewDir))), 2.35);
          float vertFade = smoothstep(0.0, 0.52, vUv.y) * smoothstep(1.0, 0.76, vUv.y);
          float a = edge * vertFade * uOpacity;
          if (a < 0.002) discard;
          gl_FragColor = vec4(uColor * 1.42, a);
        }
      `,
    });
  }

  function createFireballMaterial(seed) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uAge: { value: 0.0 }, uSeed: { value: seed } },
      vertexShader: `
        uniform float uAge, uSeed;
        varying vec3 vLocalPos, vNormalW, vViewDir;
        float triNoise(vec3 p) {
          return sin(p.x * 2.1 + uSeed) * cos(p.y * 2.3 - uSeed) * sin(p.z * 2.0 + uSeed * 0.7) * 0.5 +
                 sin(p.x * 4.7 - p.z * 3.8) * cos(p.y * 4.4 + p.x * 3.1) * 0.25 +
                 sin(p.z * 8.1 + p.y * 7.2) * 0.12;
        }
        void main() {
          vLocalPos = position;
          float disp = triNoise(position * 1.9 + vec3(0.0, -uAge * 2.8, 0.0));
          vec3 displaced = position + normal * (disp * (0.28 + uAge * 0.36));
          vec4 wp = modelMatrix * vec4(displaced, 1.0);
          vNormalW = normalize(mat3(modelMatrix) * normal);
          vViewDir = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uAge, uSeed;
        varying vec3 vLocalPos, vNormalW, vViewDir;
        float h3(vec3 p) { p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float noise3(vec3 x) {
          vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h3(i+vec3(0,0,0)), h3(i+vec3(1,0,0)), f.x), mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y),
                     mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x), mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm3(vec3 p) {
          return noise3(p) * 0.72 + 0.18;
        }
        void main() {
          float n = fbm3(vLocalPos * 2.6 + vec3(uSeed, -uAge * 3.4, uSeed * 0.5));
          float fresnel = pow(1.0 - clamp(abs(dot(normalize(vNormalW), normalize(vViewDir))), 0.0, 1.0), 1.65);
          float heat = clamp(0.96 - uAge * 0.98 + (n - 0.50) * 1.25 - fresnel * 0.62, 0.0, 1.0);
          vec3 smokeCol = vec3(0.06, 0.06, 0.08);
          vec3 crimson  = vec3(0.95, 0.12, 0.02);
          vec3 orange   = vec3(1.85, 0.50, 0.04);
          vec3 coreHot  = vec3(2.65, 1.65, 0.42);
          vec3 col = mix(smokeCol, crimson, smoothstep(0.18, 0.42, heat));
          col = mix(col, orange, smoothstep(0.42, 0.68, heat));
          col = mix(col, coreHot, smoothstep(0.70, 0.94, heat));
          float erode = smoothstep(0.18, 0.50, n + (1.0 - uAge) * 0.58 - fresnel * 0.26);
          float alpha = clamp(erode * smoothstep(1.0, 0.68, uAge) * 0.96, 0.0, 1.0);
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  function createShockwaveMaterial(isEmp = false) {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: {
        uAge: { value: 0.0 },
        uAlpha: { value: isEmp ? 0.38 : 1.0 },
        uColA: { value: new THREE.Color(isEmp ? 0x0284c7 : 0xc23208) },
        uColB: { value: new THREE.Color(isEmp ? 0x7dd3fc : 0xffaa2b) },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uAge, uAlpha; uniform vec3 uColA, uColB; varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0; float r = length(p); float ang = atan(p.y, p.x);
          float ripple = 0.024 * sin(ang * 14.0 + uAge * 18.0);
          float radius = mix(0.12, 0.94, pow(uAge, 0.72));
          float ring = exp(-pow((r + ripple - radius) / 0.080, 2.0));
          float innerGlow = smoothstep(radius, radius - 0.20, r) * 0.16 * (1.0 - uAge);
          float mask = smoothstep(1.0, 0.88, r) * (1.0 - uAge);
          vec3 col = mix(uColA, uColB, ring) * 1.65;
          float alpha = clamp((ring * 0.82 + innerGlow) * mask * uAlpha, 0.0, 1.0);
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  function createEmpSphereMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uAge: { value: 0.0 }, uCol: { value: new THREE.Color(0x38bdf8) } },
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
        uniform float uAge; uniform vec3 uCol;
        varying vec2 vUv;
        varying vec3 vNormalV, vViewDir;
        void main() {
          float band = sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265);
          float fres = pow(1.0 - abs(dot(normalize(vNormalV), normalize(vViewDir))), 1.8);
          float fade = (1.0 - uAge) * (1.0 - uAge * 0.45);
          float a = clamp(band * (0.08 + fres * 0.12) * fade, 0.0, 0.14);
          if (a < 0.005) discard;
          gl_FragColor = vec4(uCol * 0.95, a);
        }
      `,
    });
  }

  function applyTacticalRimLight(mat, rimHex = 0x5cc8ff, rimPow = 2.0, rimStr = 0.85) {
    const c = new THREE.Color(rimHex);
    mat.customProgramCacheKey = () => `rim_v3_${rimHex}_${rimPow}_${rimStr}`;
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         float _trNdv = max(dot(normalize(normal), normalize(vViewPosition)), 0.0);
         float _trRim = pow(1.0 - _trNdv, ${rimPow.toFixed(2)});
         float _trEdge = smoothstep(0.38, 0.94, 1.0 - _trNdv);
         totalEmissiveRadiance += vec3(${c.r.toFixed(3)}, ${c.g.toFixed(3)}, ${c.b.toFixed(3)}) * ((_trRim * 0.60 + _trEdge * 0.22) * ${rimStr.toFixed(2)});`
      );
    };
    return mat;
  }

  const scorchTex = makeScorchDecalTexture();
  const gunmetalMaps = makeWornGunmetalMaps();
  const brushedRoughTex = gunmetalMaps.tex;
  const brushedNormalTex = gunmetalMaps.normalMap;
  const rockMaps = makeRockCliffNormalMap();
  const concreteMaps = makeConcretePbrMaps();
  const humveeArmorTex = makeHumveeArmorTex();
  const corduraFoldTex = makeCorduraSleeveTex();
  const weaveBumpTex = makeTacticalWeaveTexture();
  const polymerNormalTex = bakeNormalAndRoughnessFromHeightCanvas(weaveBumpTex.image, 1.6, 0.62, 0.24, [6, 10]).normalMap;
  const hazardTex = makeHazardTexture();
  const burlapTex = makeBurlapTexture();
  const perimeterWallTex = makePerimeterWallTex();
  const wallMaps = bakeNormalAndRoughnessFromHeightCanvas(perimeterWallTex.image, 1.9, 0.68, 0.24, [8, 1]);
  const corrugatedBaseTex = makeCorrugatedMetalTex(0x667080, '');
  const corrugatedMaps = bakeNormalAndRoughnessFromHeightCanvas(corrugatedBaseTex.image, 2.4, 0.36, 0.30);
  const muzzleFlashTex = makeMuzzleFlashTexture();
  const tarmacTex = makeWetTarmacTextures();
  const reactorFloorTex = makeReactorFloorTextures();
  const helipadTex = makeOrbitalHelipadTextures();
  const wetTarmacMat = createWetPuddleTarmacMaterial(tarmacTex, false, 't');
  const wetReactorMat = createWetPuddleTarmacMaterial(reactorFloorTex, true, 'r');
  const wetHelipadMat = createWetPuddleTarmacMaterial(helipadTex, false, 'h');

  const enemyShieldMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    uniforms: { uTime: { value: 0 }, uCol: { value: new THREE.Color(0x38bdf8) } },
    vertexShader: `
      varying vec3 vNormalV, vViewDir;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormalV = normalize(normalMatrix * normal);
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime; uniform vec3 uCol;
      varying vec3 vNormalV, vViewDir;
      void main() {
        float ndv = max(dot(normalize(vNormalV), normalize(vViewDir)), 0.0);
        float fres = pow(1.0 - ndv, 3.6);
        float scan = 0.80 + 0.20 * sin(uTime * 7.0 + vNormalV.y * 12.0);
        float a = clamp(fres * 0.22 * scan, 0.0, 0.16);
        if (a < 0.005) discard;
        gl_FragColor = vec4(uCol * 0.65, a);
      }
    `,
  });

  const SHIELD_SPHERE_GEO = new THREE.SphereGeometry(1, 16, 12);
  const enemyLaserMat = new THREE.MeshBasicMaterial({ color: 0xff2a20, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false });
  const bossSearchConeMat = createVolumetricConeMaterial(0xffe0a6, 0.045);
  const empSpireConeMat = createVolumetricConeMaterial(0x38bdf8, 0.18);

  const SHARED_RESOURCES = new Set([
    scorchTex, brushedRoughTex, humveeArmorTex, corduraFoldTex, weaveBumpTex,
    hazardTex, burlapTex, perimeterWallTex, muzzleFlashTex, enemyShieldMat,
    SHIELD_SPHERE_GEO, enemyLaserMat, bossSearchConeMat, empSpireConeMat,
  ]);
  const regGeo = (g) => { if (g && g.userData) g.userData.__sharedGeo = true; SHARED_RESOURCES.add(g); return g; };
  const regMat = (m) => { SHARED_RESOURCES.add(m); return m; };

  // GPU Rain & Splash shaders (seeded via worldPrng)
  const wCfg = biome.aesthetic.weather;
  const RAIN_COUNT = wCfg.rain_enabled ? Math.min(240, wCfg.rain_count || 240) : 0;
  const rainPositions = new Float32Array(Math.max(1, RAIN_COUNT) * 6);
  const rainFracs = new Float32Array(Math.max(1, RAIN_COUNT) * 2);
  const rainMetaAttr = new Float32Array(Math.max(1, RAIN_COUNT) * 8);
  for (let i = 0; i < RAIN_COUNT; i++) {
    const mx = (worldPrng.next() - 0.5) * 66;
    const my = worldPrng.next() * 26;
    const mz = (worldPrng.next() - 0.5) * 66;
    const mSpd = 24 + worldPrng.next() * 16;
    rainMetaAttr[i * 8 + 0] = mx; rainMetaAttr[i * 8 + 1] = my; rainMetaAttr[i * 8 + 2] = mz; rainMetaAttr[i * 8 + 3] = mSpd;
    rainMetaAttr[i * 8 + 4] = mx; rainMetaAttr[i * 8 + 5] = my; rainMetaAttr[i * 8 + 6] = mz; rainMetaAttr[i * 8 + 7] = mSpd;
    rainFracs[i * 2 + 0] = 1.0;
    rainFracs[i * 2 + 1] = 0.0;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  rainGeo.setAttribute('aFrac', new THREE.BufferAttribute(rainFracs, 1));
  rainGeo.setAttribute('aMeta', new THREE.BufferAttribute(rainMetaAttr, 4));
  const rainMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uBaseY: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uSlant: { value: new THREE.Vector2(-0.22, 0.09) },
    },
    vertexShader: `
      attribute float aFrac;
      attribute vec4 aMeta;
      uniform float uTime, uBaseY;
      uniform vec3 uCamPos;
      uniform vec2 uSlant;
      varying float vFrac, vDist;
      varying vec3 vWorldP;
      void main() {
        vFrac = aFrac;
        float ry = uBaseY + mod(aMeta.y - uTime * aMeta.w, 26.0);
        float rx = uCamPos.x + mod(aMeta.x - uCamPos.x + 33.0, 66.0) - 33.0;
        float rz = uCamPos.z + mod(aMeta.z - uCamPos.z + 33.0, 66.0) - 33.0;
        float tail = (1.0 - aFrac) * 1.45;
        vec3 wp = vec3(rx + uSlant.x * tail, ry + tail, rz + uSlant.y * tail);
        vWorldP = wp;
        vDist = length(cameraPosition - wp);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: `
      varying float vFrac, vDist;
      varying vec3 vWorldP;
      void main() {
        float streakAlpha = pow(vFrac, 1.75) * smoothstep(1.0, 0.84, vFrac);
        float distFade = smoothstep(3.2, 7.5, vDist) * smoothstep(38.0, 14.0, vDist);
        float warmHangar = exp(-length(vWorldP.xz - vec2(-22.0, -20.0)) * 0.055);
        vec3 col = mix(vec3(0.58, 0.74, 0.92), vec3(1.05, 0.72, 0.42), warmHangar * 0.65);
        float a = streakAlpha * distFade * 0.26;
        if (a < 0.004) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  rainLines.visible = RAIN_COUNT > 0;
  rainLines.matrixAutoUpdate = false;
  rainLines.updateMatrix();
  scene.add(rainLines);

  const SPLASH_COUNT = wCfg.rain_enabled ? (wCfg.splash_count || 85) : 0;
  const splashPos = new Float32Array(Math.max(1, SPLASH_COUNT) * 3);
  const splashSeed = new Float32Array(Math.max(1, SPLASH_COUNT) * 3);
  for (let i = 0; i < SPLASH_COUNT; i++) {
    splashSeed[i * 3 + 0] = (worldPrng.next() - 0.5) * 38;
    splashSeed[i * 3 + 1] = (worldPrng.next() - 0.5) * 38;
    splashSeed[i * 3 + 2] = worldPrng.next();
  }
  const splashGeo = new THREE.BufferGeometry();
  splashGeo.setAttribute('position', new THREE.BufferAttribute(splashPos, 3));
  splashGeo.setAttribute('aSeed', new THREE.BufferAttribute(splashSeed, 3));
  const splashMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uBaseY: { value: 0 }, uCamPos: { value: new THREE.Vector3() } },
    vertexShader: `
      attribute vec3 aSeed;
      uniform float uTime, uBaseY;
      uniform vec3 uCamPos;
      varying float vPhase, vDist;
      void main() {
        float ph = fract(uTime * 3.2 + aSeed.z);
        vPhase = ph;
        float sx = uCamPos.x + mod(aSeed.x - uCamPos.x + 19.0, 38.0) - 19.0;
        float sz = uCamPos.z + mod(aSeed.y - uCamPos.z + 19.0, 38.0) - 19.0;
        float sy = uBaseY + 0.04 + sin(ph * 3.14159265) * 0.14;
        vec4 mv = viewMatrix * vec4(sx, sy, sz, 1.0);
        vDist = -mv.z;
        gl_PointSize = clamp((28.0 + ph * 34.0) / max(3.0, vDist), 2.0, 14.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying float vPhase, vDist;
      void main() {
        vec2 p = gl_PointCoord - 0.5;
        float r = length(p);
        if (r > 0.5) discard;
        float core = smoothstep(0.48, 0.04, r) * (1.0 - vPhase);
        float ring = smoothstep(0.10, 0.01, abs(r - (0.14 + vPhase * 0.28))) * (1.0 - vPhase);
        float distFade = smoothstep(3.5, 8.0, vDist) * smoothstep(34.0, 14.0, vDist);
        float a = (core * 0.14 + ring * 0.18) * distFade;
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(0.68, 0.80, 0.94), a);
      }
    `,
  });
  const rainSplashes = new THREE.Points(splashGeo, splashMat);
  rainSplashes.frustumCulled = false;
  rainSplashes.visible = SPLASH_COUNT > 0;
  rainSplashes.matrixAutoUpdate = false;
  rainSplashes.updateMatrix();
  scene.add(rainSplashes);

  // Zero-allocation object pools
  const poolGroup = new THREE.Group();
  scene.add(poolGroup);

  const fireballGeo = new THREE.SphereGeometry(1.0, 16, 12);
  const shockPlaneGeo = new THREE.PlaneGeometry(2.2, 2.2);
  const UNIT_CYL_GEO = new THREE.CylinderGeometry(1, 1, 1, 6);
  const SPARK_GEO = new THREE.BoxGeometry(0.02, 0.22, 0.02);
  const CUBE_PART_GEO = new THREE.BoxGeometry(0.11, 0.08, 0.12);
  const SMOKE_GEO = new THREE.IcosahedronGeometry(0.46, 1);
  const SHELL_556_GEO = new THREE.CylinderGeometry(0.0042, 0.0042, 0.022, 6);
  const SHELL_12G_GEO = new THREE.CylinderGeometry(0.008, 0.008, 0.036, 6);
  const SHELL_556_MAT = new THREE.MeshStandardMaterial({ color: 0xc2983a, metalness: 0.80, roughness: 0.24 });
  const SHELL_12G_MAT = new THREE.MeshStandardMaterial({ color: 0xb91c1c, metalness: 0.55, roughness: 0.36 });
  const ENEMY_BOLT_GEO = new THREE.CylinderGeometry(0.036, 0.036, 0.78, 6);
  const GRENADE_GEO = new THREE.SphereGeometry(0.19, 10, 10);
  const GRENADE_MAT = new THREE.MeshBasicMaterial({ color: 0xf97316 });
  const DECAL_GEO = new THREE.PlaneGeometry(1, 1);
  const EMP_SPHERE_GEO = new THREE.CylinderGeometry(1.0, 1.04, 0.50, 32, 1, true);
  const TELEGRAPH_BEAM_GEO = new THREE.CylinderGeometry(0.014, 0.014, 1, 6);
  const LEAP_ARC_PTS = 16;

  const makeInstPool = (geo, mat, cap) => {
    const inst = new THREE.InstancedMesh(geo, mat, cap);
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    inst.frustumCulled = false;
    inst.setColorAt(0, new THREE.Color(0xffffff));
    inst.count = 0;
    poolGroup.add(inst);
    return inst;
  };
  const tracerInstMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88, depthWrite: false });
  const sparkInstMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.94, depthWrite: false });
  const cubeInstMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.94 });
  const boltInstMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const tracerInst = makeInstPool(UNIT_CYL_GEO, tracerInstMat, 48);
  const sparkInst = makeInstPool(SPARK_GEO, sparkInstMat, 72);
  const cubeInst = makeInstPool(CUBE_PART_GEO, cubeInstMat, 72);
  const boltInst = makeInstPool(ENEMY_BOLT_GEO, boltInstMat, 48);
  const smokePool = Array.from({ length: 32 }, () => {
    const mat = new THREE.MeshBasicMaterial({ color: 0x161820, transparent: true, opacity: 0.36, depthWrite: false });
    const mesh = new THREE.Mesh(SMOKE_GEO, mat);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat, inUse: false };
  });
  const shellPool = Array.from({ length: 24 }, (_, idx) => {
    const isSg = idx >= 16;
    const mesh = new THREE.Mesh(isSg ? SHELL_12G_GEO : SHELL_556_GEO, isSg ? SHELL_12G_MAT : SHELL_556_MAT);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, isSg, inUse: false };
  });
  const grenadePool = Array.from({ length: 12 }, () => {
    const mesh = new THREE.Mesh(GRENADE_GEO, GRENADE_MAT);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, inUse: false };
  });
  const fireballPool = Array.from({ length: 8 }, (_, idx) => {
    const mat = createFireballMaterial(idx * 17.3 + 1.0);
    const mesh = new THREE.Mesh(fireballGeo, mat);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat, inUse: false };
  });
  const shockPool = Array.from({ length: 8 }, () => {
    const mat = createShockwaveMaterial(false);
    const mesh = new THREE.Mesh(shockPlaneGeo, mat);
    mesh.rotation.x = -Math.PI / 2; mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat, inUse: false };
  });
  const empSpherePool = Array.from({ length: 6 }, () => {
    const mat = createEmpSphereMaterial();
    const mesh = new THREE.Mesh(EMP_SPHERE_GEO, mat);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat, inUse: false };
  });
  const decalPool = Array.from({ length: 16 }, () => {
    const mat = new THREE.MeshBasicMaterial({ map: scorchTex, transparent: true, opacity: 0.88, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const mesh = new THREE.Mesh(DECAL_GEO, mat);
    mesh.rotation.x = -Math.PI / 2; mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat, inUse: false };
  });
  const telegraphBeamPool = Array.from({ length: 16 }, () => {
    const mat = new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.Mesh(TELEGRAPH_BEAM_GEO, mat);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat };
  });
  const leapArcPool = Array.from({ length: 6 }, () => {
    const arr = new Float32Array(LEAP_ARC_PTS * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0xff453a, transparent: true, opacity: 0.88 });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false; line.visible = false; poolGroup.add(line);
    return { line, geo, arr, mat };
  });
  const droneTetherPool = Array.from({ length: 4 }, () => {
    const mat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.Mesh(UNIT_CYL_GEO, mat);
    mesh.visible = false; poolGroup.add(mesh);
    return { mesh, mat };
  });

  // Pooled 3D Tactical Grapple Cable & Deployable Holo-Barrier
  const grappleCableMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.92 });
  const grappleCableMesh = new THREE.Mesh(UNIT_CYL_GEO, grappleCableMat);
  grappleCableMesh.visible = false;
  poolGroup.add(grappleCableMesh);

  const holoBarrierMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8, transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const holoBarrierMesh = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.75, 0.14), holoBarrierMat);
  holoBarrierMesh.visible = false;
  poolGroup.add(holoBarrierMesh);

  poolGroup.matrixAutoUpdate = false;
  poolGroup.updateMatrixWorld(true);
  poolGroup.updateMatrixWorld = function (force) {
    if (force) {
      THREE.Group.prototype.updateMatrixWorld.call(this, true);
      return;
    }
    const ch = this.children;
    for (let i = 0; i < ch.length; i++) {
      if (ch[i].visible) ch[i].updateMatrixWorld(false);
    }
  };

  function acquirePoolSlot(pool) {
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].inUse) { pool[i].inUse = true; return pool[i]; }
    }
    return null;
  }

  const _instMat = new THREE.Matrix4();
  const _instQuat = new THREE.Quaternion();
  const _instScale = new THREE.Vector3();
  const _instCol = new THREE.Color();
  const _instEuler = new THREE.Euler();

  function syncInstancedPools(tracers, particles, projectiles) {
    let tN = 0;
    for (let i = 0; i < tracers.length && tN < 48; i++) {
      const tr = tracers[i];
      if (!tr.isInst) continue;
      const fade = Math.max(0.05, tr.life / (tr.maxLife || 0.11));
      const rad = tr.radius * (0.25 + 0.75 * fade);
      _instScale.set(rad, tr.len, rad);
      _instMat.compose(tr.pos, tr.quat, _instScale);
      tracerInst.setMatrixAt(tN, _instMat);
      _instCol.setHex(tr.color);
      tracerInst.setColorAt(tN, _instCol);
      tN++;
    }
    if (tN > 0 || tracerInst.count > 0) {
      tracerInst.count = tN;
      tracerInst.visible = tN > 0;
      if (tN > 0) {
        tracerInst.instanceMatrix.needsUpdate = true;
        if (tracerInst.instanceColor) tracerInst.instanceColor.needsUpdate = true;
      }
    } else {
      tracerInst.visible = false;
    }

    let sN = 0, cN = 0;
    for (let i = 0; i < particles.length; i++) {
      const pt = particles[i];
      if (!pt.isSparkInst && !pt.isCubeInst) continue;
      const age = 1 - Math.max(0, pt.life) / (pt.maxLife || 0.4);
      const sc = pt.scale * Math.max(0.05, 1.0 - age * 0.72);
      if (pt.isSparkInst && sN < 72) {
        _instScale.set(sc, sc, sc);
        _instMat.compose(pt.pos, pt.quat, _instScale);
        sparkInst.setMatrixAt(sN, _instMat);
        _instCol.setHex(pt.color);
        sparkInst.setColorAt(sN, _instCol);
        sN++;
      } else if (pt.isCubeInst && cN < 72) {
        _instEuler.set(pt.rx, 0, pt.rz);
        _instQuat.setFromEuler(_instEuler);
        _instScale.set(sc, sc, sc);
        _instMat.compose(pt.pos, _instQuat, _instScale);
        cubeInst.setMatrixAt(cN, _instMat);
        _instCol.setHex(pt.color);
        cubeInst.setColorAt(cN, _instCol);
        cN++;
      }
    }
    if (sN > 0 || sparkInst.count > 0) {
      sparkInst.count = sN;
      sparkInst.visible = sN > 0;
      if (sN > 0) {
        sparkInst.instanceMatrix.needsUpdate = true;
        if (sparkInst.instanceColor) sparkInst.instanceColor.needsUpdate = true;
      }
    } else {
      sparkInst.visible = false;
    }
    if (cN > 0 || cubeInst.count > 0) {
      cubeInst.count = cN;
      cubeInst.visible = cN > 0;
      if (cN > 0) {
        cubeInst.instanceMatrix.needsUpdate = true;
        if (cubeInst.instanceColor) cubeInst.instanceColor.needsUpdate = true;
      }
    } else {
      cubeInst.visible = false;
    }

    let bN = 0;
    for (let i = 0; i < projectiles.length && bN < 48; i++) {
      const pr = projectiles[i];
      if (!pr.isBoltInst || !pr.visible) continue;
      _instScale.setScalar(pr.scale);
      _instMat.compose(pr.pos, pr.quat, _instScale);
      boltInst.setMatrixAt(bN, _instMat);
      _instCol.setHex(pr.color);
      boltInst.setColorAt(bN, _instCol);
      bN++;
    }
    if (bN > 0 || boltInst.count > 0) {
      boltInst.count = bN;
      boltInst.visible = bN > 0;
      if (bN > 0) {
        boltInst.instanceMatrix.needsUpdate = true;
        if (boltInst.instanceColor) boltInst.instanceColor.needsUpdate = true;
      }
    } else {
      boltInst.visible = false;
    }
  }

  function releaseAllPools() {
    tracerInst.count = 0; tracerInst.instanceMatrix.needsUpdate = true;
    sparkInst.count = 0; sparkInst.instanceMatrix.needsUpdate = true;
    cubeInst.count = 0; cubeInst.instanceMatrix.needsUpdate = true;
    boltInst.count = 0; boltInst.instanceMatrix.needsUpdate = true;
    for (const p of smokePool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of shellPool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of grenadePool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of fireballPool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of shockPool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of empSpherePool) { p.inUse = false; p.mesh.visible = false; }
    for (const p of decalPool) { p.inUse = false; p.mesh.visible = false; }
    for (const tb of telegraphBeamPool) tb.mesh.visible = false;
    for (const la of leapArcPool) la.line.visible = false;
    for (const dt of droneTetherPool) dt.mesh.visible = false;
    grappleCableMesh.visible = false;
    holoBarrierMesh.visible = false;
  }

  function updateRainSystem(tSec, playerVel, activeSector) {
    const secDef = activeSector?.def || activeSector;
    const indoor = Boolean(secDef?.atmosphere_override?.indoor_enclosed);
    const showWeather = !indoor && RAIN_COUNT > 0;
    rainLines.visible = showWeather;
    rainSplashes.visible = !indoor && SPLASH_COUNT > 0;
    if (!showWeather) return;
    const baseY = secDef?.bounds?.floor_y ?? 0;
    rainMat.uniforms.uTime.value = tSec;
    rainMat.uniforms.uBaseY.value = baseY;
    rainMat.uniforms.uCamPos.value.copy(camera.position);
    rainMat.uniforms.uSlant.value.set(-0.22 - playerVel.x * 0.012, 0.09 - playerVel.z * 0.012);
    splashMat.uniforms.uTime.value = tSec;
    splashMat.uniforms.uBaseY.value = baseY;
    splashMat.uniforms.uCamPos.value.copy(camera.position);
  }

  function applySectorAtmosphere(sector) {
    const atm = sector.atmosphere_override || {};
    const b = sector.bounds;
    const cx = (b.min_x + b.max_x) * 0.5;
    const cz = (b.min_z + b.max_z) * 0.5;
    const cy = b.floor_y || 0;

    skyMesh.position.set(cx, cy, cz);
    skyMesh.updateMatrix();
    skyMesh.updateMatrixWorld(true);
    skyMesh.visible = !atm.indoor_enclosed;
    const castShad = !atm.indoor_enclosed;
    renderer.shadowMap.enabled = castShad;
    sunLight.castShadow = castShad;
    if (!castShad) renderer.shadowMap.needsUpdate = false;

    const fogHex = atm.fog_color ? Number(atm.fog_color) : Number(skyPal.fog);
    scene.fog.color.setHex(fogHex);
    scene.fog.density = atm.fog_density ?? biome.aesthetic.fog_density ?? 0.0066;

    if (atm.ambient_color) hemi.color.setHex(Number(atm.ambient_color));
    if (atm.ground_color) hemi.groundColor.setHex(Number(atm.ground_color));
    hemi.intensity = atm.indoor_enclosed ? 2.15 : 1.45;
    ambientFill.intensity = atm.indoor_enclosed ? 0.78 : 0.38;
    if (atm.indoor_enclosed) hemi.groundColor.lerp(hemi.color, 0.35);
    if (atm.key_light_color) sunLight.color.setHex(Number(atm.key_light_color));
    if (atm.key_light_intensity !== undefined) sunLight.intensity = atm.key_light_intensity;

    sunLight.target.position.set(cx, cy, cz);
    sunLight.position.set(cx + sunDir.x * 92, cy + sunDir.y * 92, cz + sunDir.z * 92);
    sunLight.updateMatrixWorld(true);
    sunLight.target.updateMatrixWorld(true);
    const scTight = sector.biome_archetype === 'coastal_airbase' ? 52 : 44;
    sunLight.shadow.camera.left = -scTight;
    sunLight.shadow.camera.right = scTight;
    sunLight.shadow.camera.top = scTight;
    sunLight.shadow.camera.bottom = -scTight;
    sunLight.shadow.camera.updateProjectionMatrix();

    const arch = sector.biome_archetype || 'coastal_airbase';
    if (arch === 'emp_reactor_vault') {
      sectorLightA.color.setHex(0x38bdf8);
      sectorLightA.intensity = 96;
      sectorLightA.position.set(cx, cy + 12.0, cz);
      sectorLightB.color.setHex(0xff8c24);
      sectorLightB.intensity = 68;
      sectorLightB.position.set(cx - 16, cy + 9.0, cz + 12);
    } else if (arch === 'rooftop_uplinks') {
      sectorLightA.color.setHex(0xffad42);
      sectorLightA.intensity = 96;
      sectorLightA.position.set(cx, cy + 14.0, cz - 14);
      sectorLightB.color.setHex(0x38bdf8);
      sectorLightB.intensity = 72;
      sectorLightB.position.set(cx + 18, cy + 10.0, cz);
    } else {
      sectorLightA.color.setHex(0xff9230);
      sectorLightA.intensity = 88;
      sectorLightA.position.set(cx - 22, cy + 13.5, cz - 20);
      sectorLightB.color.setHex(0xff9e3c);
      sectorLightB.intensity = 64;
      sectorLightB.position.set(cx + 16, cy + 11.5, cz + 8);
    }
    wetUniforms.uSectorLightAPos.value.copy(sectorLightA.position);
    wetUniforms.uSectorLightACol.value.copy(sectorLightA.color);
    wetUniforms.uSectorLightBPos.value.copy(sectorLightB.position);
    wetUniforms.uSectorLightBCol.value.copy(sectorLightB.color);
    sectorLightA.updateMatrixWorld(true);
    if (typeof sectorLightB.updateMatrixWorld === 'function') sectorLightB.updateMatrixWorld(true);
    scheduleShadowUpdate(true, true);
  }

  const _invViewProj = new THREE.Matrix4();
  const _viewProj = new THREE.Matrix4();
  const _camFwd = new THREE.Vector3();
  const _toLight = new THREE.Vector3();
  const _godrayWorld = new THREE.Vector3();
  const _godrayProj = new THREE.Vector3();
  const _sunGlowCol = new THREE.Color(Number(skyPal.sun_glow) || 0xffad60);
  const _lightningTintCol = new THREE.Color(0x7dd3fc);

  function updatePostFxFrame(tSec, activeSector, forceWarm = false) {
    let anyShock = 0.0;
    for (let i = 0; i < 6; i++) {
      if (wetUniforms.uPuddleShock.value[i].w > 0.01) { anyShock = 1.0; break; }
    }
    wetUniforms.uHasPuddleShock.value = anyShock;
    camera.updateMatrixWorld();
    _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _invViewProj.copy(_viewProj).invert();

    ssaoHalfMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    ssaoHalfMat.uniforms.uProj.value.copy(camera.projectionMatrix);

    wetSsrPass.enabled = postfxState.ssr;
    wetSsrPass.uniforms.tDepth.value = sceneTarget.depthTexture;
    wetSsrPass.uniforms.uInvViewProj.value.copy(_invViewProj);
    wetSsrPass.uniforms.uViewProj.value.copy(_viewProj);
    wetSsrPass.uniforms.uCamPos.value.copy(camera.position);
    wetSsrPass.uniforms.uFloorY.value = activeSector?.bounds?.floor_y ?? 0;

    godraysPass.enabled = postfxState.godrays;
    godraysPass.uniforms.tDepth.value = sceneTarget.depthTexture;
    const isIndoor = Boolean(activeSector?.def?.atmosphere_override?.indoor_enclosed);
    const arch = activeSector?.def?.biome_archetype || 'coastal_airbase';
    if (isIndoor || arch === 'emp_reactor_vault') {
      const b = activeSector.bounds;
      _godrayWorld.set((b.min_x + b.max_x) * 0.5, (b.floor_y || 0) + 6.5, (b.min_z + b.max_z) * 0.5);
      godraysPass.uniforms.uGodrayCol.value.setHex(0x38bdf8);
      godraysPass.uniforms.uIndoorMode.value = 1.0;
    } else if (arch === 'rooftop_uplinks') {
      _godrayWorld.copy(camera.position).addScaledVector(sunDir, 240);
      const lightningBoost = skyMat.uniforms.uLightning.value;
      godraysPass.uniforms.uGodrayCol.value.copy(_sunGlowCol).lerp(_lightningTintCol, Math.min(1, lightningBoost * 0.8));
      godraysPass.uniforms.uIndoorMode.value = 0.0;
    } else {
      _godrayWorld.copy(camera.position).addScaledVector(sunDir, 260);
      godraysPass.uniforms.uGodrayCol.value.setHex(Number(skyPal.sun_glow) || 0xff9b4e);
      godraysPass.uniforms.uIndoorMode.value = 0.0;
    }

    _camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    _toLight.subVectors(_godrayWorld, camera.position).normalize();
    const dotFwd = _camFwd.dot(_toLight);
    _godrayProj.copy(_godrayWorld).project(camera);
    const uvX = _godrayProj.x * 0.5 + 0.5;
    const uvY = _godrayProj.y * 0.5 + 0.5;
    godraysPass.uniforms.uGodrayUv.value.set(uvX, uvY);
    const distFromCenter = Math.hypot(uvX - 0.5, uvY - 0.5);
    const facingFade = forceWarm
      ? 1.0
      : Math.max(0, Math.min(1, (dotFwd + 0.18) / 0.46)) * Math.max(0, Math.min(1, 1.4 - distFromCenter * 0.7));
    godraysPass.uniforms.uFacingFade.value = facingFade;
    visorPass.uniforms.uScopeActive.value = 0.0;
  }

  function handleResize() {
    const cssW = Math.max(320, Math.floor(window.innerWidth));
    const cssH = Math.max(180, Math.floor(window.innerHeight));
    const sc = computeRenderScale(cssW);
    const W = Math.max(320, Math.floor(cssW * sc));
    const H = Math.max(180, Math.floor(cssH * sc));
    const halfW = Math.max(160, Math.floor(W * 0.5));
    const halfH = Math.max(90, Math.floor(H * 0.5));
    camera.aspect = cssW / cssH;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(sc);
    renderer.setSize(cssW, cssH);
    composer.setSize(cssW, cssH);
    if (sceneTarget.width !== W || sceneTarget.height !== H) {
      sceneTarget.depthTexture?.dispose();
      sceneTarget.dispose();
      sceneTarget = createSceneTarget(W, H);
    }
    const qtrW = Math.max(80, Math.floor(W * 0.25));
    const qtrH = Math.max(45, Math.floor(H * 0.25));
    ssaoHalfTarget.setSize(halfW, halfH);
    bloomDownTarget.setSize(qtrW, qtrH);
    bloomBlurTarget.setSize(qtrW, qtrH);
    ssaoHalfMat.uniforms.uTexel.value.set(1 / W, 1 / H);
    bloomDownMat.uniforms.uTexel.value.set(1 / W, 1 / H);
    bloomBlurMat.uniforms.uTexel.value.set(1 / qtrW, 1 / qtrH);
    fusedPostMat.uniforms.uTexel.value.set(1 / W, 1 / H);
    visorPass.uniforms.uRes.value.set(W, H);
    visorPass.uniforms.uScopeScale.value = Math.max(W / 1280, H / 720);
    syncWorldUiSize();
  }

  return {
    renderer, scene, camera, composer, bloomPass, visorPass, worldUiCtx,
    skyMesh, skyMat, hemi, sunLight, blastBounceLight, wetUniforms,
    postfxState, acquireDynamicLight, updateDynamicLights, getPooledLightsActive,
    scheduleShadowUpdate, tickShadowCadence, updatePostFxFrame,
    makeCorrugatedMetalTex,
    sharedTextures: {
      scorchTex, brushedRoughTex, brushedNormalTex, polymerNormalTex,
      rockNormalTex: rockMaps.normalMap, rockRoughTex: rockMaps.roughnessMap,
      concreteNormalTex: concreteMaps.normalMap, concreteRoughTex: concreteMaps.roughnessMap,
      wallNormalTex: wallMaps.normalMap, wallRoughTex: wallMaps.roughnessMap,
      corrugatedNormalTex: corrugatedMaps.normalMap, corrugatedRoughTex: corrugatedMaps.roughnessMap,
      humveeArmorTex, corduraFoldTex, weaveBumpTex,
      hazardTex, burlapTex, perimeterWallTex, muzzleFlashTex, tarmacTex, helipadTex,
      wetTarmacMat, wetReactorMat, wetHelipadMat,
    },
    SHARED_RESOURCES, regGeo, regMat,
    enemyShieldMat, SHIELD_SPHERE_GEO, enemyLaserMat, bossSearchConeMat, empSpireConeMat,
    createVolumetricConeMaterial, createFireballMaterial, createShockwaveMaterial, createEmpSphereMaterial, applyTacticalRimLight,
    pools: {
      tracerInst, sparkInst, cubeInst, boltInst, smokePool, shellPool, grenadePool,
      fireballPool, shockPool, empSpherePool, decalPool, telegraphBeamPool, leapArcPool,
      droneTetherPool, grappleCableMesh, holoBarrierMesh,
      acquirePoolSlot, releaseAllPools, syncInstancedPools,
    },
    poolGeo: {
      UNIT_CYL_GEO, SPARK_GEO, CUBE_PART_GEO, SMOKE_GEO, SHELL_556_GEO, SHELL_12G_GEO,
      ENEMY_BOLT_GEO, GRENADE_GEO, DECAL_GEO, EMP_SPHERE_GEO, SHIELD_SPHERE_GEO, TELEGRAPH_BEAM_GEO, LEAP_ARC_PTS,
    },
    updateRainSystem,
    getRainVisible: () => rainLines.visible || rainSplashes.visible,
    setRainVisible: (v) => {
      rainLines.visible = Boolean(v) && RAIN_COUNT > 0;
      rainSplashes.visible = Boolean(v) && SPLASH_COUNT > 0;
    },
    applySectorAtmosphere,
    handleResize,
    get depthTarget() { return sceneTarget; },
    setPipScopeRenderer: (fn) => { pipScopeRenderer = fn; },
    getPipScopeRenderer: () => pipScopeRenderer,
  };
}
