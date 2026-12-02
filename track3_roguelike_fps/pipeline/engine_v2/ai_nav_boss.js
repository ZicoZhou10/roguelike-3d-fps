// ============================================================================
// MODULE 6: 5 ENEMY ARCHETYPES, BOSS WEAKPOINTS, MULTI-FLOOR NAV & PROJECTILES
// ============================================================================
import * as THREE from 'three';
import {
  batchGroupMeshes, resolveEntityCollision3D, getFloorHeightAt, segmentBlockedByObstacles, rampHeightAt,
} from './world_arena.js';

export function createAISystem({ dynamicGroup, renderPipeline, simPrng, vfxPrng, biome, state, sfx }) {
  const {
    sharedTextures, regGeo, regMat, applyTacticalRimLight,
    enemyShieldMat, SHIELD_SPHERE_GEO, enemyLaserMat, bossSearchConeMat, pools,
  } = renderPipeline;
  const { brushedRoughTex, weaveBumpTex, hazardTex } = sharedTextures;

  const ENEMY_TYPES = {};
  for (const e of biome.enemies) {
    ENEMY_TYPES[e.id] = {
      id: e.id, name: e.name, isBoss: e.is_boss, role: e.role,
      hp: e.hp, speed: e.speed, radius: e.radius, height: e.height,
      hoverY: e.hover_altitude, dmg: e.damage, fireInt: e.fire_interval_sec,
      score: e.score_value, weakpoints: e.weakpoints || [],
    };
  }

  const trooperArmorMetalVColMat = regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.28, metalness: 0.26, roughnessMap: brushedRoughTex, envMapIntensity: 0.85, emissive: 0x7cb4e0, emissiveIntensity: 0.28 }), 0x67e8f9, 1.75, 0.90));
  const trooperFabricVColMat = regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.60, metalness: 0.10, bumpMap: weaveBumpTex, bumpScale: 0.012, envMapIntensity: 0.42, emissive: 0x5c82a8, emissiveIntensity: 0.22 }), 0x67e8f9, 1.80, 0.86));
  const houndArmorVColMat = regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.26, metalness: 0.28, roughnessMap: brushedRoughTex, envMapIntensity: 0.88, emissive: 0x82bae6, emissiveIntensity: 0.28 }), 0x67e8f9, 1.75, 0.92));
  const droneGunmetalVColMat = regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.26, metalness: 0.25, roughnessMap: brushedRoughTex, envMapIntensity: 0.88, emissive: 0x88c2ec, emissiveIntensity: 0.30 }), 0x67e8f9, 1.75, 0.94));
  const juggCrimVColMat = regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.30, metalness: 0.32, roughnessMap: brushedRoughTex, envMapIntensity: 0.68, emissive: 0x9e3028, emissiveIntensity: 0.22 }), 0xffa94d, 1.85, 0.84));
  const tagVCol = (mat, targetMat) => { mat.userData.__vcolTarget = targetMat; return mat; };

  const TROOPER_MAT = {
    suit: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x3d5470 })), trooperFabricVColMat),
    plate: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xc2d8f0 })), trooperArmorMetalVColMat),
    trimSteel: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xe2effc })), trooperArmorMetalVColMat),
    kevlar: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x5d7694 })), trooperFabricVColMat),
    gunM: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x1e293b })), trooperArmorMetalVColMat),
    nvgGlow: regMat(new THREE.MeshBasicMaterial({ color: 0x38f2ff })),
    coreAmber: regMat(new THREE.MeshBasicMaterial({ color: 0xff9f24 })),
    iffRed: regMat(new THREE.MeshBasicMaterial({ color: 0xff3b30 })),
    visor: regMat(new THREE.MeshStandardMaterial({ color: 0x082f49, roughness: 0.08, metalness: 0.92, emissive: 0x0284c7, emissiveIntensity: 0.55 })),
  };
  const TROOPER_GEO = {
    thigh: regGeo(new THREE.CapsuleGeometry(0.115, 0.36, 8, 12)),
    thighPlate: regGeo(new THREE.BoxGeometry(0.18, 0.28, 0.22)),
    kneeCap: regGeo(new THREE.CylinderGeometry(0.085, 0.095, 0.14, 10)),
    kneeBolt: regGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.22, 8)),
    greave: regGeo(new THREE.CylinderGeometry(0.105, 0.088, 0.32, 10)),
    boot: regGeo(new THREE.BoxGeometry(0.20, 0.20, 0.32)),
    pelvis: regGeo(new THREE.CylinderGeometry(0.27, 0.25, 0.22, 12)),
    beltBuckle: regGeo(new THREE.BoxGeometry(0.14, 0.09, 0.08)),
    chest: regGeo(new THREE.CylinderGeometry(0.32, 0.28, 0.62, 12)),
    carrierFront: regGeo(new THREE.CylinderGeometry(0.27, 0.25, 0.46, 10)),
    sternumPlate: regGeo(new THREE.BoxGeometry(0.42, 0.19, 0.09)),
    chestTrim: regGeo(new THREE.BoxGeometry(0.42, 0.04, 0.06)),
    chestCore: regGeo(new THREE.BoxGeometry(0.22, 0.055, 0.06)),
    iffChest: regGeo(new THREE.BoxGeometry(0.14, 0.04, 0.06)),
    pouch: regGeo(new THREE.BoxGeometry(0.11, 0.16, 0.08)),
    collar: regGeo(new THREE.CylinderGeometry(0.20, 0.29, 0.16, 12)),
    pack: regGeo(new THREE.BoxGeometry(0.42, 0.50, 0.24)),
    packTrim: regGeo(new THREE.BoxGeometry(0.36, 0.08, 0.05)),
    antenna: regGeo(new THREE.CylinderGeometry(0.012, 0.016, 0.72, 6)),
    sh: regGeo(new THREE.CylinderGeometry(0.14, 0.19, 0.24, 12)),
    shLower: regGeo(new THREE.BoxGeometry(0.09, 0.20, 0.24)),
    shRim: regGeo(new THREE.BoxGeometry(0.06, 0.18, 0.24)),
    shPatch: regGeo(new THREE.BoxGeometry(0.04, 0.07, 0.18)),
    arm: regGeo(new THREE.CapsuleGeometry(0.088, 0.36, 6, 10)),
    bracer: regGeo(new THREE.CylinderGeometry(0.096, 0.084, 0.22, 10)),
    gauntlet: regGeo(new THREE.BoxGeometry(0.11, 0.09, 0.13)),
    rifle: regGeo(new THREE.BoxGeometry(0.082, 0.115, 0.48)),
    rifleHandguard: regGeo(new THREE.BoxGeometry(0.074, 0.092, 0.34)),
    rifleBarrel: regGeo(new THREE.CylinderGeometry(0.018, 0.020, 0.36, 8)),
    rifleMag: regGeo(new THREE.BoxGeometry(0.052, 0.19, 0.082)),
    rifleStock: regGeo(new THREE.BoxGeometry(0.064, 0.125, 0.22)),
    rifleOptic: regGeo(new THREE.BoxGeometry(0.055, 0.06, 0.16)),
    peqBox: regGeo(new THREE.BoxGeometry(0.048, 0.036, 0.09)),
    laserEmitter: regGeo(new THREE.SphereGeometry(0.042, 8, 8)),
    dome: regGeo(new THREE.SphereGeometry(0.26, 18, 14)),
    helmetRail: regGeo(new THREE.BoxGeometry(0.04, 0.06, 0.28)),
    earCup: regGeo(new THREE.CylinderGeometry(0.075, 0.075, 0.06, 12)),
    visorStrip: regGeo(new THREE.CylinderGeometry(0.23, 0.22, 0.11, 18, 1, false, -0.78, 1.56)),
    mask: regGeo(new THREE.CylinderGeometry(0.17, 0.14, 0.14, 12)),
    nvgMount: regGeo(new THREE.BoxGeometry(0.30, 0.08, 0.12)),
    nvgTube: regGeo(new THREE.CylinderGeometry(0.027, 0.027, 0.12, 8)),
    nvgLens: regGeo(new THREE.CircleGeometry(0.024, 8)),
  };

  const HOUND_MAT = {
    titanium: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xc8dcf0 })), houndArmorVColMat),
    carbon: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x5c7592 })), trooperFabricVColMat),
    piston: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xdeecfa })), houndArmorVColMat),
    lidarCrimson: regMat(new THREE.MeshBasicMaterial({ color: 0xff2820 })),
    ventAmber: regMat(new THREE.MeshBasicMaterial({ color: 0xff9f24 })),
  };
  const HOUND_GEO = {
    coreHull: regGeo(new THREE.CylinderGeometry(0.28, 0.32, 1.32, 6)),
    sideSkirt: regGeo(new THREE.BoxGeometry(0.10, 0.24, 1.08)),
    sideGlow: regGeo(new THREE.BoxGeometry(0.03, 0.045, 0.72)),
    dorsalStrip: regGeo(new THREE.BoxGeometry(0.22, 0.04, 0.84)),
    fin: regGeo(new THREE.BoxGeometry(0.32, 0.07, 0.06)),
    rearWhip: regGeo(new THREE.CylinderGeometry(0.012, 0.022, 0.62, 6)),
    browTop: regGeo(new THREE.BoxGeometry(0.44, 0.09, 0.48)),
    jawBot: regGeo(new THREE.BoxGeometry(0.36, 0.09, 0.36)),
    sideCheek: regGeo(new THREE.BoxGeometry(0.07, 0.22, 0.42)),
    visorCavity: regGeo(new THREE.BoxGeometry(0.34, 0.14, 0.30)),
    lidarSlit: regGeo(new THREE.BoxGeometry(0.32, 0.036, 0.06)),
    pod: regGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.08, 8)),
    lens: regGeo(new THREE.SphereGeometry(0.026, 8, 8)),
    lidarLaser: regGeo(new THREE.CylinderGeometry(0.006, 0.010, 3.0, 6)),
    hipPod: regGeo(new THREE.CylinderGeometry(0.11, 0.11, 0.14, 10)),
    hipLed: regGeo(new THREE.SphereGeometry(0.038, 6, 6)),
    femur: regGeo(new THREE.BoxGeometry(0.095, 0.36, 0.13)),
    piston: regGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 6)),
    kneeJoint: regGeo(new THREE.CylinderGeometry(0.065, 0.065, 0.13, 8)),
    tibia: regGeo(new THREE.CylinderGeometry(0.044, 0.030, 0.42, 8)),
    paw: regGeo(new THREE.BoxGeometry(0.11, 0.06, 0.18)),
  };

  const DRONE_MAT = {
    hull: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xd4e5f7 })), droneGunmetalVColMat),
    trim: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xe8f3fe })), trooperArmorMetalVColMat),
    dark: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x26354a })), droneGunmetalVColMat),
    opticGlass: regMat(new THREE.MeshStandardMaterial({ color: 0x060b14, roughness: 0.08, metalness: 0.92 })),
    crimsonCore: regMat(new THREE.MeshBasicMaterial({ color: 0xff2e24 })),
    amberLed: regMat(new THREE.MeshBasicMaterial({ color: 0xffa624 })),
    cyanRing: regMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 })),
  };
  const DRONE_GEO = {
    core: regGeo(new THREE.CylinderGeometry(0.40, 0.46, 0.54, 6)),
    brow: regGeo(new THREE.BoxGeometry(0.68, 0.10, 0.54)),
    fin: regGeo(new THREE.BoxGeometry(0.06, 0.22, 0.44)),
    housing: regGeo(new THREE.CylinderGeometry(0.20, 0.22, 0.16, 14)),
    bezel: regGeo(new THREE.TorusGeometry(0.18, 0.032, 8, 16)),
    lens: regGeo(new THREE.CircleGeometry(0.16, 14)),
    pupil: regGeo(new THREE.SphereGeometry(0.072, 10, 8)),
    statusLed: regGeo(new THREE.SphereGeometry(0.026, 6, 6)),
    pod: regGeo(new THREE.BoxGeometry(0.10, 0.10, 0.34)),
    bar: regGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.32, 6)),
    wing: regGeo(new THREE.BoxGeometry(0.86, 0.08, 0.24)),
    duct: regGeo(new THREE.CylinderGeometry(0.36, 0.34, 0.16, 16, 1, true)),
    thrRing: regGeo(new THREE.TorusGeometry(0.28, 0.035, 8, 16)),
    hub: regGeo(new THREE.CylinderGeometry(0.08, 0.06, 0.20, 8)),
    spinPart: regGeo(new THREE.BoxGeometry(1.96, 0.03, 0.10)),
  };

  const JUGG_MAT = {
    darkSteel: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x38485e })), trooperArmorMetalVColMat),
    crim: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xdc2626 })), juggCrimVColMat),
    pistonSteel: tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xb0c4dc })), trooperArmorMetalVColMat),
    amberCore: regMat(new THREE.MeshBasicMaterial({ color: 0xffc040 })),
    hotOrange: regMat(new THREE.MeshBasicMaterial({ color: 0xff5a1f })),
    shieldStripe: regMat(new THREE.MeshStandardMaterial({ map: hazardTex, roughness: 0.58, metalness: 0.25, emissive: 0x221a0a, emissiveIntensity: 0.08 })),
  };
  const JUGG_GEO = {
    th: regGeo(new THREE.CylinderGeometry(0.20, 0.18, 0.46, 10)),
    kn: regGeo(new THREE.BoxGeometry(0.28, 0.22, 0.32)),
    sh: regGeo(new THREE.CylinderGeometry(0.18, 0.22, 0.44, 10)),
    pist: regGeo(new THREE.CylinderGeometry(0.035, 0.035, 0.56, 8)),
    torso: regGeo(new THREE.CylinderGeometry(0.66, 0.56, 1.06, 12)),
    chestBevel: regGeo(new THREE.BoxGeometry(0.84, 0.64, 0.26)),
    reactorRing: regGeo(new THREE.TorusGeometry(0.22, 0.045, 8, 16)),
    reactor: regGeo(new THREE.CylinderGeometry(0.18, 0.18, 0.10, 12)),
    pad: regGeo(new THREE.SphereGeometry(0.44, 14, 12)),
    padGlow: regGeo(new THREE.BoxGeometry(0.14, 0.10, 0.48)),
    shield: regGeo(new THREE.BoxGeometry(0.94, 1.44, 0.14)),
    shieldWing: regGeo(new THREE.BoxGeometry(0.28, 1.38, 0.12)),
    shieldFrame: regGeo(new THREE.BoxGeometry(0.66, 0.18, 0.15)),
    shieldStripe: regGeo(new THREE.BoxGeometry(0.96, 0.24, 0.16)),
    shieldSlit: regGeo(new THREE.BoxGeometry(0.54, 0.09, 0.17)),
    cannon: regGeo(new THREE.CylinderGeometry(0.12, 0.15, 1.20, 12)),
    cannonRing: regGeo(new THREE.TorusGeometry(0.15, 0.038, 8, 14)),
    dome: regGeo(new THREE.SphereGeometry(0.33, 18, 14)),
    visor: regGeo(new THREE.CylinderGeometry(0.32, 0.32, 0.15, 18, 1, false, -0.85, 1.7)),
  };

  const BOSS_MAT = {
    stealthMat: regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0x05080d, roughness: 0.78, metalness: 0.14, envMapIntensity: 0.18, emissive: 0x020306, emissiveIntensity: 0.04 }), 0x38bdf8, 2.80, 0.12)),
    trimMat: regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.50, metalness: 0.24, envMapIntensity: 0.24, emissive: 0xff4d1a, emissiveIntensity: 0.28 }), 0xff7b36, 2.40, 0.22)),
    darkMat: regMat(applyTacticalRimLight(new THREE.MeshStandardMaterial({ color: 0x04070b, roughness: 0.80, metalness: 0.14, envMapIntensity: 0.16, emissive: 0x010204, emissiveIntensity: 0.03 }), 0x38bdf8, 2.80, 0.12)),
    exhaustGlow: regMat(new THREE.MeshBasicMaterial({ color: 0xff5a1f })),
    turbineCyan: regMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 })),
    canopyGoldMat: regMat(new THREE.MeshStandardMaterial({ color: 0x0b121c, roughness: 0.22, metalness: 0.42, envMapIntensity: 0.18, emissive: 0x1e3a5f, emissiveIntensity: 0.22 })),
    missileBodyMat: regMat(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.48, metalness: 0.24, envMapIntensity: 0.20, emissive: 0xff4d1a, emissiveIntensity: 0.22 })),
    warheadRedMat: regMat(new THREE.MeshBasicMaterial({ color: 0xff4d1a })),
    navL: regMat(new THREE.MeshBasicMaterial({ color: 0xff2a20 })),
    navR: regMat(new THREE.MeshBasicMaterial({ color: 0x22c55e })),
    blurDisc: regMat(new THREE.MeshBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false })),
    searchBulb: regMat(new THREE.MeshBasicMaterial({ color: 0xffe8b0 })),
  };
  const BOSS_GEO = {
    hull: regGeo(new THREE.CylinderGeometry(1.42, 1.72, 7.2, 6)),
    nose: regGeo(new THREE.ConeGeometry(1.40, 3.1, 6)),
    noseSensor: regGeo(new THREE.CylinderGeometry(0.32, 0.36, 0.52, 10)),
    noseOptic: regGeo(new THREE.SphereGeometry(0.18, 10, 8)),
    tailBoom: regGeo(new THREE.CylinderGeometry(0.42, 0.74, 5.8, 6)),
    tailFin: regGeo(new THREE.BoxGeometry(0.20, 2.25, 1.45)),
    tailRotor: regGeo(new THREE.BoxGeometry(0.14, 1.85, 0.26)),
    nac: regGeo(new THREE.CylinderGeometry(0.54, 0.60, 3.8, 8)),
    intakeRing: regGeo(new THREE.TorusGeometry(0.42, 0.07, 8, 16)),
    intakeCore: regGeo(new THREE.CircleGeometry(0.36, 12)),
    intakeCenter: regGeo(new THREE.CircleGeometry(0.16, 10)),
    ventRing: regGeo(new THREE.TorusGeometry(0.44, 0.08, 8, 16)),
    wings: regGeo(new THREE.BoxGeometry(9.8, 0.34, 1.85)),
    nav: regGeo(new THREE.SphereGeometry(0.32, 10, 8)),
    pod: regGeo(new THREE.CylinderGeometry(0.52, 0.52, 2.35, 14)),
    podRing: regGeo(new THREE.TorusGeometry(0.50, 0.06, 8, 16)),
    podBack: regGeo(new THREE.CircleGeometry(0.46, 12)),
    podRear: regGeo(new THREE.CircleGeometry(0.38, 12)),
    cTube: regGeo(new THREE.CircleGeometry(0.11, 8)),
    tDot: regGeo(new THREE.CircleGeometry(0.095, 8)),
    pylon: regGeo(new THREE.BoxGeometry(0.14, 0.36, 0.90)),
    msl: regGeo(new THREE.CylinderGeometry(0.12, 0.12, 1.95, 8)),
    tip: regGeo(new THREE.ConeGeometry(0.12, 0.38, 8)),
    chinTurret: regGeo(new THREE.SphereGeometry(0.56, 12, 10)),
    chinLens: regGeo(new THREE.SphereGeometry(0.24, 10, 8)),
    chinGun: regGeo(new THREE.CylinderGeometry(0.13, 0.15, 2.55, 8)),
    cockpit: regGeo(new THREE.BoxGeometry(1.98, 1.12, 2.75)),
    canopySpine: regGeo(new THREE.BoxGeometry(2.06, 0.14, 0.24)),
    canopyFront: regGeo(new THREE.BoxGeometry(2.02, 0.12, 2.82)),
    hub: regGeo(new THREE.CylinderGeometry(0.46, 0.56, 0.56, 10)),
    b1: regGeo(new THREE.BoxGeometry(12.2, 0.08, 0.40)),
    b2: regGeo(new THREE.BoxGeometry(0.40, 0.08, 12.2)),
    blurDisc: regGeo(new THREE.RingGeometry(0.8, 6.1, 32)),
    searchBulb: regGeo(new THREE.SphereGeometry(0.32, 10, 8)),
    searchCone: regGeo(new THREE.CylinderGeometry(0.24, 0.78, 2.0, 16, 1, true)),
    shieldTrimRing: regGeo(new THREE.TorusGeometry(2.1, 0.055, 8, 28)),
  };

  const protoCache = {};
  const enemyBasicVColMat = regMat(new THREE.MeshBasicMaterial({ vertexColors: true }));

  function batchBasicVertexColors(root, skipFn = null) {
    root.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const list = [];
    const walk = (node) => {
      if (skipFn && skipFn(node)) return;
      if (
        node.isMesh && node.geometry && node.material && !Array.isArray(node.material) &&
        node.material.isMeshBasicMaterial && !node.material.transparent && !node.material.map &&
        node.material !== BOSS_MAT.exhaustGlow && node.material !== BOSS_MAT.turbineCyan &&
        node.userData?.__role !== 'strobe' && !node.userData?.__noHit
      ) {
        list.push(node);
      }
      const ch = node.children;
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    };
    walk(root);
    if (list.length < 2) return;

    const relMat = new THREE.Matrix4();
    const normMat = new THREE.Matrix3();
    const vTmp = new THREE.Vector3();
    const parts = [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      if (!g.attributes.normal) g.computeVertexNormals();
      relMat.multiplyMatrices(rootInv, m.matrixWorld);
      const posAttr = g.attributes.position;
      for (let k = 0; k < posAttr.count; k++) {
        vTmp.fromBufferAttribute(posAttr, k).applyMatrix4(relMat);
        posAttr.setXYZ(k, vTmp.x, vTmp.y, vTmp.z);
      }
      const normAttr = g.attributes.normal;
      normMat.getNormalMatrix(relMat);
      for (let k = 0; k < normAttr.count; k++) {
        vTmp.fromBufferAttribute(normAttr, k).applyMatrix3(normMat).normalize();
        normAttr.setXYZ(k, vTmp.x, vTmp.y, vTmp.z);
      }
      parts.push({ g, col: m.material.color });
    }
    let totalVerts = 0;
    for (let i = 0; i < parts.length; i++) totalVerts += parts[i].g.attributes.position.count;
    const posArr = new Float32Array(totalVerts * 3);
    const normArr = new Float32Array(totalVerts * 3);
    const colArr = new Float32Array(totalVerts * 3);
    let vOff = 0;
    for (let i = 0; i < parts.length; i++) {
      const { g, col } = parts[i];
      const cnt = g.attributes.position.count;
      const pA = g.attributes.position, nA = g.attributes.normal;
      for (let k = 0; k < cnt; k++) {
        const idx3 = (vOff + k) * 3;
        posArr[idx3] = pA.getX(k); posArr[idx3 + 1] = pA.getY(k); posArr[idx3 + 2] = pA.getZ(k);
        normArr[idx3] = nA.getX(k); normArr[idx3 + 1] = nA.getY(k); normArr[idx3 + 2] = nA.getZ(k);
        colArr[idx3] = col.r; colArr[idx3 + 1] = col.g; colArr[idx3 + 2] = col.b;
      }
      vOff += cnt;
      g.dispose();
    }
    const mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    mergedGeo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    mergedGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    mergedGeo.computeBoundingSphere();
    const mergedMesh = new THREE.Mesh(mergedGeo, enemyBasicVColMat);
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      while (m.children.length > 0) root.attach(m.children[0]);
      if (m.parent) m.parent.remove(m);
    }
    root.add(mergedMesh);
  }

  function batchCeramicVertexColors(root, skipFn = null) {
    root.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const buckets = new Map();
    const walk = (node) => {
      if (skipFn && skipFn(node)) return;
      if (node.isMesh && node.geometry && node.material && !Array.isArray(node.material) && node.material.userData?.__vcolTarget) {
        const tgt = node.material.userData.__vcolTarget;
        const key = `${tgt.uuid}|${node.receiveShadow ? 1 : 0}`;
        let list = buckets.get(key);
        if (!list) { list = { tgt, nodes: [] }; buckets.set(key, list); }
        list.nodes.push(node);
      }
      const ch = node.children;
      for (let i = 0; i < ch.length; i++) walk(ch[i]);
    };
    walk(root);

    const relMat = new THREE.Matrix4();
    const normMat = new THREE.Matrix3();
    const vTmp = new THREE.Vector3();
    for (const bucket of buckets.values()) {
      const list = bucket.nodes;
      if (list.length < 2) continue;
      const first = list[0];
      const parts = [];
      let allHaveUv = true;
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) allHaveUv = false;
        relMat.multiplyMatrices(rootInv, m.matrixWorld);
        const posAttr = g.attributes.position;
        for (let k = 0; k < posAttr.count; k++) {
          vTmp.fromBufferAttribute(posAttr, k).applyMatrix4(relMat);
          posAttr.setXYZ(k, vTmp.x, vTmp.y, vTmp.z);
        }
        const normAttr = g.attributes.normal;
        normMat.getNormalMatrix(relMat);
        for (let k = 0; k < normAttr.count; k++) {
          vTmp.fromBufferAttribute(normAttr, k).applyMatrix3(normMat).normalize();
          normAttr.setXYZ(k, vTmp.x, vTmp.y, vTmp.z);
        }
        parts.push({ g, col: m.material.color });
      }
      let totalVerts = 0;
      for (let i = 0; i < parts.length; i++) totalVerts += parts[i].g.attributes.position.count;
      const posArr = new Float32Array(totalVerts * 3);
      const normArr = new Float32Array(totalVerts * 3);
      const colArr = new Float32Array(totalVerts * 3);
      const uvArr = allHaveUv ? new Float32Array(totalVerts * 2) : null;
      let vOff = 0;
      for (let i = 0; i < parts.length; i++) {
        const { g, col } = parts[i];
        const cnt = g.attributes.position.count;
        const pA = g.attributes.position, nA = g.attributes.normal;
        const uA = uvArr ? g.attributes.uv : null;
        for (let k = 0; k < cnt; k++) {
          const idx3 = (vOff + k) * 3;
          posArr[idx3] = pA.getX(k); posArr[idx3 + 1] = pA.getY(k); posArr[idx3 + 2] = pA.getZ(k);
          normArr[idx3] = nA.getX(k); normArr[idx3 + 1] = nA.getY(k); normArr[idx3 + 2] = nA.getZ(k);
          colArr[idx3] = col.r; colArr[idx3 + 1] = col.g; colArr[idx3 + 2] = col.b;
          if (uvArr && uA) { const idx2 = (vOff + k) * 2; uvArr[idx2] = uA.getX(k); uvArr[idx2 + 1] = uA.getY(k); }
        }
        vOff += cnt;
        g.dispose();
      }
      const mergedGeo = new THREE.BufferGeometry();
      mergedGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      mergedGeo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
      mergedGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      if (uvArr) mergedGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      mergedGeo.computeBoundingSphere();
      const mergedMesh = new THREE.Mesh(mergedGeo, bucket.tgt);
      let anyCastShadow = false;
      for (let i = 0; i < list.length; i++) {
        if (list[i].castShadow) { anyCastShadow = true; break; }
      }
      mergedMesh.castShadow = anyCastShadow;
      mergedMesh.receiveShadow = first.receiveShadow;
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        while (m.children.length > 0) root.attach(m.children[0]);
        if (m.parent) m.parent.remove(m);
      }
      root.add(mergedMesh);
    }
  }

  function buildRawEnemyPrototype(typeDef) {
    const g = new THREE.Group();
    const addShieldShell = (cx, cy, cz, rx, ry, rz) => {
      const sm = new THREE.Mesh(SHIELD_SPHERE_GEO, enemyShieldMat);
      sm.position.set(cx, cy, cz); sm.scale.set(rx, ry, rz);
      sm.userData = { __role: 'shieldMesh', __noHit: true };
      g.add(sm);
      return sm;
    };

    if (typeDef.id === 'trooper') {
      const { suit, plate, trimSteel, kevlar, gunM, nvgGlow, coreAmber, iffRed, visor } = TROOPER_MAT;
      const legL = new THREE.Group(); legL.position.set(-0.18, 0.84, 0);
      legL.userData = { __role: 'legL' };
      const thighL = new THREE.Mesh(TROOPER_GEO.thigh, suit); thighL.position.y = -0.24; thighL.castShadow = true;
      const thighPlateL = new THREE.Mesh(TROOPER_GEO.thighPlate, kevlar); thighPlateL.position.set(-0.02, -0.22, 0.02);
      const kneeCapL = new THREE.Mesh(TROOPER_GEO.kneeCap, plate); kneeCapL.rotation.z = Math.PI / 2; kneeCapL.position.set(0, -0.40, 0.07);
      const kneeBoltL = new THREE.Mesh(TROOPER_GEO.kneeBolt, trimSteel); kneeBoltL.rotation.z = Math.PI / 2; kneeBoltL.position.set(0, -0.40, 0.02);
      const greaveL = new THREE.Mesh(TROOPER_GEO.greave, plate); greaveL.position.set(0, -0.56, 0.02);
      const bootL = new THREE.Mesh(TROOPER_GEO.boot, gunM); bootL.position.set(0, -0.73, 0.05);
      legL.add(thighL, thighPlateL, kneeCapL, kneeBoltL, greaveL, bootL);
      const legR = legL.clone(); legR.position.x = 0.18; legR.userData = { __role: 'legR' };

      const pelvis = new THREE.Mesh(TROOPER_GEO.pelvis, kevlar); pelvis.scale.set(1.08, 1.0, 0.74); pelvis.position.y = 0.88;
      const beltBuckle = new THREE.Mesh(TROOPER_GEO.beltBuckle, trimSteel); beltBuckle.position.set(0, 0.94, 0.20);
      const chest = new THREE.Mesh(TROOPER_GEO.chest, suit); chest.scale.set(1.12, 1.0, 0.74); chest.position.y = 1.24; chest.castShadow = true;
      const carrierFront = new THREE.Mesh(TROOPER_GEO.carrierFront, plate); carrierFront.scale.set(1.10, 1.0, 0.88); carrierFront.position.set(0, 1.26, 0.04);
      const sternumPlate = new THREE.Mesh(TROOPER_GEO.sternumPlate, plate); sternumPlate.position.set(0, 1.41, 0.23); sternumPlate.rotation.x = -0.18;
      const chestTrim = new THREE.Mesh(TROOPER_GEO.chestTrim, trimSteel); chestTrim.position.set(0, 1.44, 0.27);
      const chestCore = new THREE.Mesh(TROOPER_GEO.chestCore, nvgGlow); chestCore.position.set(0, 1.38, 0.275);
      const iffChest = new THREE.Mesh(TROOPER_GEO.iffChest, coreAmber); iffChest.position.set(0, 1.31, 0.275);
      [-0.14, 0, 0.14].forEach((px) => {
        const pouch = new THREE.Mesh(TROOPER_GEO.pouch, kevlar); pouch.position.set(px, 1.12, 0.25); g.add(pouch);
      });
      const collar = new THREE.Mesh(TROOPER_GEO.collar, plate); collar.position.y = 1.57;
      const pack = new THREE.Mesh(TROOPER_GEO.pack, kevlar); pack.position.set(0, 1.26, -0.30);
      const packTrim = new THREE.Mesh(TROOPER_GEO.packTrim, coreAmber); packTrim.position.set(0, 1.42, -0.43);
      const antenna = new THREE.Mesh(TROOPER_GEO.antenna, trimSteel); antenna.position.set(-0.18, 1.80, -0.32);

      const shL = new THREE.Mesh(TROOPER_GEO.sh, plate); shL.position.set(-0.44, 1.46, 0); shL.rotation.z = 0.28;
      const shR = shL.clone(); shR.position.x = 0.44; shR.rotation.z = -0.28;
      const shLowerL = new THREE.Mesh(TROOPER_GEO.shLower, plate); shLowerL.position.set(-0.49, 1.33, 0); shLowerL.rotation.z = 0.16;
      const shLowerR = shLowerL.clone(); shLowerR.position.x = 0.49; shLowerR.rotation.z = -0.16;
      const shRimL = new THREE.Mesh(TROOPER_GEO.shRim, trimSteel); shRimL.position.set(-0.55, 1.46, 0); shRimL.rotation.z = 0.28;
      const shRimR = shRimL.clone(); shRimR.position.x = 0.55; shRimR.rotation.z = -0.28;
      const shPatchL = new THREE.Mesh(TROOPER_GEO.shPatch, iffRed); shPatchL.position.set(-0.58, 1.47, 0);
      const shPatchR = shPatchL.clone(); shPatchR.position.x = 0.58;
      const armL = new THREE.Mesh(TROOPER_GEO.arm, suit); armL.position.set(-0.38, 1.20, 0.22); armL.rotation.x = 1.05; armL.rotation.z = -0.35;
      const armR = new THREE.Mesh(TROOPER_GEO.arm, suit); armR.position.set(0.40, 1.20, 0.18); armR.rotation.x = 1.15;
      const bracerL = new THREE.Mesh(TROOPER_GEO.bracer, plate); bracerL.position.set(-0.27, 1.13, 0.39); bracerL.rotation.x = 1.05; bracerL.rotation.z = -0.35;
      const bracerR = new THREE.Mesh(TROOPER_GEO.bracer, plate); bracerR.position.set(0.39, 1.13, 0.37); bracerR.rotation.x = 1.15;
      const gauntletL = new THREE.Mesh(TROOPER_GEO.gauntlet, kevlar); gauntletL.position.set(-0.18, 1.11, 0.50);
      const gauntletR = new THREE.Mesh(TROOPER_GEO.gauntlet, kevlar); gauntletR.position.set(0.35, 1.12, 0.46);
      const rifle = new THREE.Mesh(TROOPER_GEO.rifle, gunM); rifle.position.set(0.28, 1.18, 0.44);
      const rifleHandguard = new THREE.Mesh(TROOPER_GEO.rifleHandguard, trimSteel); rifleHandguard.position.set(0.28, 1.185, 0.72);
      const rifleBarrel = new THREE.Mesh(TROOPER_GEO.rifleBarrel, gunM); rifleBarrel.rotation.x = Math.PI / 2; rifleBarrel.position.set(0.28, 1.19, 0.96);
      const rifleMag = new THREE.Mesh(TROOPER_GEO.rifleMag, gunM); rifleMag.position.set(0.28, 1.05, 0.52); rifleMag.rotation.x = 0.18;
      const rifleStock = new THREE.Mesh(TROOPER_GEO.rifleStock, kevlar); rifleStock.position.set(0.28, 1.17, 0.16);
      const rifleOptic = new THREE.Mesh(TROOPER_GEO.rifleOptic, trimSteel); rifleOptic.position.set(0.28, 1.27, 0.38);
      const peqBox = new THREE.Mesh(TROOPER_GEO.peqBox, kevlar); peqBox.position.set(0.28, 1.24, 0.80);
      const laserEmitter = new THREE.Mesh(TROOPER_GEO.laserEmitter, iffRed); laserEmitter.position.set(0.28, 1.24, 0.86);

      const headGroup = new THREE.Group(); headGroup.position.set(0, 1.80, 0);
      headGroup.userData = { __isHead: true };
      const dome = new THREE.Mesh(TROOPER_GEO.dome, plate); dome.scale.set(0.96, 1.02, 1.12); dome.castShadow = true;
      const helmetRailL = new THREE.Mesh(TROOPER_GEO.helmetRail, trimSteel); helmetRailL.position.set(-0.25, 0.02, -0.02);
      const helmetRailR = helmetRailL.clone(); helmetRailR.position.x = 0.25;
      const earCupL = new THREE.Mesh(TROOPER_GEO.earCup, gunM); earCupL.rotation.z = Math.PI / 2; earCupL.position.set(-0.26, -0.07, -0.02);
      const earCupR = earCupL.clone(); earCupR.position.x = 0.26;
      const visorStrip = new THREE.Mesh(TROOPER_GEO.visorStrip, visor); visorStrip.position.set(0, -0.02, 0.05);
      const mask = new THREE.Mesh(TROOPER_GEO.mask, gunM); mask.position.set(0, -0.14, 0.09);
      const nvgMount = new THREE.Mesh(TROOPER_GEO.nvgMount, gunM); nvgMount.position.set(0, 0.04, 0.24);
      [-0.105, -0.036, 0.036, 0.105].forEach((nx) => {
        const tube = new THREE.Mesh(TROOPER_GEO.nvgTube, gunM); tube.rotation.x = Math.PI / 2; tube.position.set(nx, 0.03, 0.28);
        const lens = new THREE.Mesh(TROOPER_GEO.nvgLens, nvgGlow); lens.position.set(nx, 0.03, 0.344);
        headGroup.add(tube, lens);
      });
      headGroup.add(dome, helmetRailL, helmetRailR, earCupL, earCupR, visorStrip, mask, nvgMount);
      const shieldMesh = addShieldShell(0, 1.12, 0.05, 0.78, 1.18, 0.78);
      g.add(legL, legR, pelvis, beltBuckle, chest, carrierFront, sternumPlate, chestTrim, chestCore, iffChest, collar, pack, packTrim, antenna, shL, shR, shLowerL, shLowerR, shRimL, shRimR, shPatchL, shPatchR, armL, armR, bracerL, bracerR, gauntletL, gauntletR, rifle, rifleHandguard, rifleBarrel, rifleMag, rifleStock, rifleOptic, peqBox, laserEmitter, headGroup);
      batchCeramicVertexColors(legL);
      batchGroupMeshes(legL, 2);
      batchCeramicVertexColors(legR);
      batchGroupMeshes(legR, 2);
      batchBasicVertexColors(headGroup);
      batchCeramicVertexColors(headGroup);
      batchGroupMeshes(headGroup, 2);
      const tSkip = (n) => n === legL || n === legR || n === headGroup || n === shieldMesh;
      batchBasicVertexColors(g, tSkip);
      batchCeramicVertexColors(g, tSkip);
      batchGroupMeshes(g, 2, tSkip);
      g.userData = { __headOffset: 1.82 };
    } else if (typeDef.id === 'hound') {
      const { titanium: titaniumMat, carbon: carbonMat, piston: pistonMat, lidarCrimson, ventAmber } = HOUND_MAT;
      const coreHull = new THREE.Mesh(HOUND_GEO.coreHull, titaniumMat);
      coreHull.rotation.x = Math.PI / 2; coreHull.scale.set(1.18, 1.0, 0.64); coreHull.position.set(0, 0.72, 0.0); coreHull.castShadow = true;
      const sideSkirtL = new THREE.Mesh(HOUND_GEO.sideSkirt, carbonMat); sideSkirtL.position.set(-0.32, 0.72, -0.02); sideSkirtL.rotation.z = 0.24;
      const sideSkirtR = sideSkirtL.clone(); sideSkirtR.position.x = 0.32; sideSkirtR.rotation.z = -0.24;
      const sideGlowL = new THREE.Mesh(HOUND_GEO.sideGlow, ventAmber); sideGlowL.position.set(-0.37, 0.74, -0.02);
      const sideGlowR = sideGlowL.clone(); sideGlowR.position.x = 0.37;
      const dorsalStrip = new THREE.Mesh(HOUND_GEO.dorsalStrip, pistonMat); dorsalStrip.position.set(0, 0.91, -0.08);
      for (let f = 0; f < 6; f++) { const fin = new THREE.Mesh(HOUND_GEO.fin, titaniumMat); fin.position.set(0, 0.94, -0.44 + f * 0.14); g.add(fin); }
      const rearWhip = new THREE.Mesh(HOUND_GEO.rearWhip, pistonMat); rearWhip.position.set(-0.12, 1.06, -0.64); rearWhip.rotation.x = -0.45;

      const headGroup = new THREE.Group(); headGroup.position.set(0, 0.76, 0.76);
      headGroup.userData = { __isHead: true };
      const browTop = new THREE.Mesh(HOUND_GEO.browTop, titaniumMat); browTop.position.set(0, 0.115, 0.06); browTop.rotation.x = 0.22; browTop.castShadow = true;
      const jawBot = new THREE.Mesh(HOUND_GEO.jawBot, carbonMat); jawBot.position.set(0, -0.09, 0.04); jawBot.rotation.x = -0.10;
      const sideCheekL = new THREE.Mesh(HOUND_GEO.sideCheek, titaniumMat); sideCheekL.position.set(-0.20, 0.01, 0.05);
      const sideCheekR = sideCheekL.clone(); sideCheekR.position.x = 0.20;
      const visorCavity = new THREE.Mesh(HOUND_GEO.visorCavity, carbonMat); visorCavity.position.set(0, 0.01, 0.02);
      const lidarSlit = new THREE.Mesh(HOUND_GEO.lidarSlit, lidarCrimson); lidarSlit.position.set(0, 0.015, 0.20);
      [-0.09, 0.09].forEach((ox) => {
        const pod = new THREE.Mesh(HOUND_GEO.pod, pistonMat); pod.rotation.x = Math.PI / 2; pod.position.set(ox, 0.015, 0.20);
        const lens = new THREE.Mesh(HOUND_GEO.lens, lidarCrimson); lens.position.set(ox, 0.015, 0.242);
        headGroup.add(pod, lens);
      });
      const lidarLaser = new THREE.Mesh(HOUND_GEO.lidarLaser, enemyLaserMat);
      lidarLaser.rotation.x = Math.PI / 2; lidarLaser.position.set(0, 0.015, 1.72);
      lidarLaser.userData = { __noHit: true };
      headGroup.add(browTop, jawBot, sideCheekL, sideCheekR, visorCavity, lidarSlit, lidarLaser);

      const makeLeg = (lx, lz, role) => {
        const lg = new THREE.Group(); lg.position.set(lx, 0.68, lz);
        lg.userData = { __role: role };
        const hipPod = new THREE.Mesh(HOUND_GEO.hipPod, titaniumMat); hipPod.rotation.z = Math.PI / 2;
        const hipLed = new THREE.Mesh(HOUND_GEO.hipLed, ventAmber); hipLed.position.set(lx > 0 ? 0.08 : -0.08, 0, 0);
        const femur = new THREE.Mesh(HOUND_GEO.femur, titaniumMat); femur.position.set(0, -0.15, -0.07); femur.rotation.x = -0.38; femur.castShadow = true;
        const piston = new THREE.Mesh(HOUND_GEO.piston, pistonMat); piston.position.set(0, -0.17, 0.03); piston.rotation.x = -0.22;
        const kneeJoint = new THREE.Mesh(HOUND_GEO.kneeJoint, carbonMat); kneeJoint.rotation.z = Math.PI / 2; kneeJoint.position.set(0, -0.31, -0.14);
        const tibia = new THREE.Mesh(HOUND_GEO.tibia, carbonMat); tibia.position.set(0, -0.49, -0.02); tibia.rotation.x = 0.44;
        const paw = new THREE.Mesh(HOUND_GEO.paw, titaniumMat); paw.position.set(0, -0.65, 0.09);
        lg.add(hipPod, hipLed, femur, piston, kneeJoint, tibia, paw);
        batchCeramicVertexColors(lg);
        batchGroupMeshes(lg, 2);
        return lg;
      };
      const legFL = makeLeg(-0.34, 0.44, 'legFL'), legFR = makeLeg(0.34, 0.44, 'legFR'), legRL = makeLeg(-0.34, -0.44, 'legRL'), legRR = makeLeg(0.34, -0.44, 'legRR');
      g.add(coreHull, sideSkirtL, sideSkirtR, sideGlowL, sideGlowR, dorsalStrip, rearWhip, legFL, legFR, legRL, legRR, headGroup);
      batchBasicVertexColors(headGroup, (n) => n === lidarLaser);
      batchCeramicVertexColors(headGroup, (n) => n === lidarLaser);
      batchGroupMeshes(headGroup, 2, (n) => n === lidarLaser);
      const hSkip = (n) => n === headGroup || n === legFL || n === legFR || n === legRL || n === legRR;
      batchBasicVertexColors(g, hSkip);
      batchCeramicVertexColors(g, hSkip);
      batchGroupMeshes(g, 2, hSkip);
      g.userData = { __headOffset: 0.80 };
    } else if (typeDef.id === 'drone') {
      const { hull: hullMat, trim: trimMat, dark: darkMat, opticGlass, crimsonCore, amberLed, cyanRing: cyanRingMat } = DRONE_MAT;
      const core = new THREE.Mesh(DRONE_GEO.core, hullMat); core.rotation.x = Math.PI / 2; core.scale.set(1.18, 1.0, 0.72); core.castShadow = true;
      const brow = new THREE.Mesh(DRONE_GEO.brow, trimMat); brow.position.set(0, 0.22, 0.16); brow.rotation.x = 0.22;
      const fin = new THREE.Mesh(DRONE_GEO.fin, trimMat); fin.position.set(0, 0.34, -0.14);
      const gimbal = new THREE.Group(); gimbal.position.set(0, -0.02, 0.40);
      gimbal.userData = { __isHead: true };
      const housing = new THREE.Mesh(DRONE_GEO.housing, darkMat); housing.rotation.x = Math.PI / 2;
      const bezel = new THREE.Mesh(DRONE_GEO.bezel, trimMat); bezel.position.z = 0.075;
      const lens = new THREE.Mesh(DRONE_GEO.lens, opticGlass); lens.position.z = 0.082;
      const pupil = new THREE.Mesh(DRONE_GEO.pupil, crimsonCore); pupil.position.z = 0.070;
      const statusLed = new THREE.Mesh(DRONE_GEO.statusLed, amberLed); statusLed.position.set(0.14, 0.10, 0.08);
      gimbal.add(housing, bezel, lens, pupil, statusLed);
      [-0.28, 0.28].forEach((gx) => {
        const pod = new THREE.Mesh(DRONE_GEO.pod, darkMat); pod.position.set(gx, -0.22, 0.18);
        const bar = new THREE.Mesh(DRONE_GEO.bar, trimMat); bar.rotation.x = Math.PI / 2; bar.position.set(gx, -0.22, 0.44);
        g.add(pod, bar);
      });
      const wingL = new THREE.Mesh(DRONE_GEO.wing, darkMat); wingL.position.set(-0.66, 0.06, 0);
      const wingR = wingL.clone(); wingR.position.x = 0.66;
      const ductL = new THREE.Mesh(DRONE_GEO.duct, trimMat); ductL.position.set(-0.98, 0.06, 0);
      const ductR = ductL.clone(); ductR.position.x = 0.98;
      const thrRingL = new THREE.Mesh(DRONE_GEO.thrRing, cyanRingMat); thrRingL.rotation.x = Math.PI / 2; thrRingL.position.set(-0.98, -0.02, 0);
      const thrRingR = thrRingL.clone(); thrRingR.position.x = 0.98;
      const hubL = new THREE.Mesh(DRONE_GEO.hub, darkMat); hubL.position.set(-0.98, 0.06, 0);
      const hubR = hubL.clone(); hubR.position.x = 0.98;
      const spinPart = new THREE.Mesh(DRONE_GEO.spinPart, trimMat); spinPart.position.y = 0.38;
      spinPart.userData = { __role: 'spinPart' };
      const shieldMesh = addShieldShell(0, 0.04, 0.05, 1.38, 0.62, 0.85);
      g.add(core, brow, fin, gimbal, wingL, wingR, ductL, ductR, thrRingL, thrRingR, hubL, hubR, spinPart);
      batchBasicVertexColors(gimbal);
      batchCeramicVertexColors(gimbal);
      batchGroupMeshes(gimbal, 2);
      const dSkip = (n) => n === gimbal || n === spinPart || n === shieldMesh;
      batchBasicVertexColors(g, dSkip);
      batchCeramicVertexColors(g, dSkip);
      batchGroupMeshes(g, 2, dSkip);
      g.userData = { __headOffset: 0.04 };
    } else if (typeDef.id === 'juggernaut') {
      const { darkSteel, crim, pistonSteel, amberCore, hotOrange, shieldStripe: shieldStripeMat } = JUGG_MAT;
      const legL = new THREE.Group(); legL.position.set(-0.32, 0.92, 0);
      legL.userData = { __role: 'legL' };
      const thL = new THREE.Mesh(JUGG_GEO.th, darkSteel); thL.position.y = -0.24; legL.add(thL);
      const knL = new THREE.Mesh(JUGG_GEO.kn, crim); knL.position.set(0, -0.46, 0.08); legL.add(knL);
      const shL = new THREE.Mesh(JUGG_GEO.sh, darkSteel); shL.position.y = -0.68; legL.add(shL);
      const pistL = new THREE.Mesh(JUGG_GEO.pist, pistonSteel); pistL.position.set(-0.20, -0.46, -0.06); legL.add(pistL);
      const legR = legL.clone(); legR.position.x = 0.32; legR.userData = { __role: 'legR' };
      const torso = new THREE.Mesh(JUGG_GEO.torso, darkSteel); torso.scale.set(1.06, 1.0, 0.78); torso.position.y = 1.40; torso.castShadow = true;
      const chestBevel = new THREE.Mesh(JUGG_GEO.chestBevel, crim); chestBevel.position.set(0, 1.46, 0.38);
      const reactorRing = new THREE.Mesh(JUGG_GEO.reactorRing, pistonSteel); reactorRing.position.set(0, 1.46, 0.52);
      const reactor = new THREE.Mesh(JUGG_GEO.reactor, amberCore); reactor.rotation.x = Math.PI / 2; reactor.position.set(0, 1.46, 0.50);
      const padL = new THREE.Mesh(JUGG_GEO.pad, crim); padL.scale.set(0.95, 1.05, 1.1); padL.position.set(-0.80, 1.72, 0);
      const padR = padL.clone(); padR.position.x = 0.80;
      const padGlowL = new THREE.Mesh(JUGG_GEO.padGlow, amberCore); padGlowL.position.set(-1.00, 1.88, 0);
      const padGlowR = padGlowL.clone(); padGlowR.position.x = 1.00;
      const riotShieldGroup = new THREE.Group();
      riotShieldGroup.userData = { __role: 'riotShield' };
      const shield = new THREE.Mesh(JUGG_GEO.shield, crim); shield.position.set(-0.22, 1.24, 0.66);
      const shieldWingL = new THREE.Mesh(JUGG_GEO.shieldWing, darkSteel); shieldWingL.position.set(-0.76, 1.24, 0.56); shieldWingL.rotation.y = 0.42;
      const shieldWingR = new THREE.Mesh(JUGG_GEO.shieldWing, darkSteel); shieldWingR.position.set(0.32, 1.24, 0.56); shieldWingR.rotation.y = -0.42;
      const shieldFrame = new THREE.Mesh(JUGG_GEO.shieldFrame, darkSteel); shieldFrame.position.set(-0.22, 1.56, 0.66);
      const shieldStripe = new THREE.Mesh(JUGG_GEO.shieldStripe, shieldStripeMat); shieldStripe.position.set(-0.22, 0.78, 0.66);
      const shieldSlit = new THREE.Mesh(JUGG_GEO.shieldSlit, amberCore); shieldSlit.position.set(-0.22, 1.56, 0.67);
      riotShieldGroup.add(shield, shieldWingL, shieldWingR, shieldFrame, shieldStripe, shieldSlit);
      const cannon = new THREE.Mesh(JUGG_GEO.cannon, darkSteel); cannon.rotation.x = Math.PI / 2; cannon.position.set(0.68, 1.26, 0.58);
      const cannonRing = new THREE.Mesh(JUGG_GEO.cannonRing, hotOrange); cannonRing.position.set(0.68, 1.26, 1.08);
      const headGroup = new THREE.Group(); headGroup.position.set(0, 2.12, 0);
      headGroup.userData = { __isHead: true };
      const dome = new THREE.Mesh(JUGG_GEO.dome, crim); dome.scale.set(1.02, 0.96, 1.10); dome.castShadow = true;
      const visor = new THREE.Mesh(JUGG_GEO.visor, amberCore); visor.position.set(0, 0.02, 0.04);
      headGroup.add(dome, visor);
      const shieldMesh = addShieldShell(0, 1.32, 0.08, 1.25, 1.48, 1.15);
      g.add(legL, legR, torso, chestBevel, reactorRing, reactor, padL, padR, padGlowL, padGlowR, riotShieldGroup, cannon, cannonRing, headGroup);
      batchCeramicVertexColors(legL);
      batchGroupMeshes(legL, 2);
      batchCeramicVertexColors(legR);
      batchGroupMeshes(legR, 2);
      batchCeramicVertexColors(headGroup);
      batchGroupMeshes(headGroup, 2);
      const jSkip = (n) => n === legL || n === legR || n === headGroup || n === shieldMesh || n === riotShieldGroup;
      batchBasicVertexColors(g, jSkip);
      batchCeramicVertexColors(g, jSkip);
      batchGroupMeshes(g, 2, jSkip);
      g.userData = { __headOffset: 2.14 };
    } else {
      const { stealthMat, trimMat, darkMat, exhaustGlow, turbineCyan, canopyGoldMat, missileBodyMat, warheadRedMat, navL: navLMat, navR: navRMat, blurDisc: blurDiscMat, searchBulb: searchBulbMat } = BOSS_MAT;
      const hull = new THREE.Mesh(BOSS_GEO.hull, stealthMat); hull.rotation.x = Math.PI / 2; hull.scale.set(1.06, 1.0, 0.76); hull.castShadow = true;
      const nose = new THREE.Mesh(BOSS_GEO.nose, stealthMat); nose.rotation.x = Math.PI / 2; nose.scale.set(1.02, 1.0, 0.68); nose.position.set(0, -0.10, 4.90);
      const noseSensor = new THREE.Mesh(BOSS_GEO.noseSensor, darkMat); noseSensor.rotation.x = Math.PI / 2; noseSensor.position.set(0, -0.10, 6.28);
      const noseOptic = new THREE.Mesh(BOSS_GEO.noseOptic, turbineCyan); noseOptic.position.set(0, -0.10, 6.54);
      const tailBoom = new THREE.Mesh(BOSS_GEO.tailBoom, stealthMat); tailBoom.rotation.x = Math.PI / 2; tailBoom.position.set(0, 0.38, -5.85);
      const tailFin = new THREE.Mesh(BOSS_GEO.tailFin, trimMat); tailFin.position.set(0, 1.32, -8.3); tailFin.rotation.x = -0.24;
      const tailRotor = new THREE.Mesh(BOSS_GEO.tailRotor, darkMat); tailRotor.position.set(0.32, 1.32, -8.2);
      tailRotor.userData = { __role: 'tailRotor' };
      [-1.44, 1.44].forEach((ex) => {
        const nac = new THREE.Mesh(BOSS_GEO.nac, stealthMat); nac.rotation.x = Math.PI / 2; nac.position.set(ex, 0.76, -0.5); g.add(nac);
        const intakeRing = new THREE.Mesh(BOSS_GEO.intakeRing, turbineCyan); intakeRing.position.set(ex, 0.76, 1.44); g.add(intakeRing);
        const intakeCore = new THREE.Mesh(BOSS_GEO.intakeCore, darkMat); intakeCore.position.set(ex, 0.76, 1.41); g.add(intakeCore);
        const intakeCenter = new THREE.Mesh(BOSS_GEO.intakeCenter, exhaustGlow); intakeCenter.position.set(ex, 0.76, 1.43); g.add(intakeCenter);
        const ventRing = new THREE.Mesh(BOSS_GEO.ventRing, exhaustGlow); ventRing.position.set(ex, 0.76, -2.42); g.add(ventRing);
      });
      const wings = new THREE.Mesh(BOSS_GEO.wings, stealthMat); wings.position.set(0, 0.12, 0.35);
      const navL = new THREE.Mesh(BOSS_GEO.nav, navLMat); navL.position.set(-4.95, 0.16, 0.35); navL.userData = { __role: 'strobe' };
      const navR = new THREE.Mesh(BOSS_GEO.nav, navRMat); navR.position.set(4.95, 0.16, 0.35); navR.userData = { __role: 'strobe' };

      const wpLeftPod = new THREE.Group(); wpLeftPod.userData = { __wpId: 'left_pod' };
      const wpRightPod = new THREE.Group(); wpRightPod.userData = { __wpId: 'right_pod' };
      const podL = new THREE.Mesh(BOSS_GEO.pod, darkMat); podL.rotation.x = Math.PI / 2; podL.position.set(-3.32, -0.44, 0.78);
      const podR = podL.clone(); podR.position.x = 3.32;
      wpLeftPod.add(podL);
      wpRightPod.add(podR);
      [-3.32, 3.32].forEach((px) => {
        const targetPodGrp = px < 0 ? wpLeftPod : wpRightPod;
        const podRing = new THREE.Mesh(BOSS_GEO.podRing, trimMat); podRing.position.set(px, -0.44, 1.97);
        const podBack = new THREE.Mesh(BOSS_GEO.podBack, darkMat); podBack.position.set(px, -0.44, 1.96);
        const podRear = new THREE.Mesh(BOSS_GEO.podRear, exhaustGlow); podRear.rotation.y = Math.PI; podRear.position.set(px, -0.44, -0.42);
        targetPodGrp.add(podRing, podBack, podRear);
        const cTube = new THREE.Mesh(BOSS_GEO.cTube, exhaustGlow); cTube.position.set(px, -0.44, 1.99); targetPodGrp.add(cTube);
        for (let rt = 0; rt < 6; rt++) {
          const a = (rt / 6) * Math.PI * 2;
          const tDot = new THREE.Mesh(BOSS_GEO.tDot, exhaustGlow);
          tDot.position.set(px + Math.cos(a) * 0.28, -0.44 + Math.sin(a) * 0.28, 1.99);
          targetPodGrp.add(tDot);
        }
      });
      [-4.38, -2.18, 2.18, 4.38].forEach((mx) => {
        const targetPodGrp = mx < 0 ? wpLeftPod : wpRightPod;
        const pylon = new THREE.Mesh(BOSS_GEO.pylon, darkMat); pylon.position.set(mx, -0.18, 0.60);
        const msl = new THREE.Mesh(BOSS_GEO.msl, missileBodyMat); msl.rotation.x = Math.PI / 2; msl.position.set(mx, -0.44, 0.85);
        const tip = new THREE.Mesh(BOSS_GEO.tip, warheadRedMat); tip.rotation.x = Math.PI / 2; tip.position.set(mx, -0.44, 1.98);
        targetPodGrp.add(pylon, msl, tip);
      });

      const wpChinTurret = new THREE.Group(); wpChinTurret.userData = { __wpId: 'chin_turret' };
      const chinTurret = new THREE.Mesh(BOSS_GEO.chinTurret, darkMat); chinTurret.position.set(0, -1.04, 3.45);
      const chinLens = new THREE.Mesh(BOSS_GEO.chinLens, turbineCyan); chinLens.position.set(0, -1.08, 3.92);
      const chinGun = new THREE.Mesh(BOSS_GEO.chinGun, darkMat); chinGun.rotation.x = Math.PI / 2; chinGun.position.set(0, -1.24, 4.82);
      wpChinTurret.add(chinTurret, chinLens, chinGun);

      const cockpit = new THREE.Mesh(BOSS_GEO.cockpit, canopyGoldMat); cockpit.position.set(0, 0.44, 3.18); cockpit.rotation.x = 0.22;
      cockpit.userData = { __isHead: true };
      const canopySpine = new THREE.Mesh(BOSS_GEO.canopySpine, darkMat); canopySpine.position.set(0, 0.90, 3.10); canopySpine.rotation.x = 0.22;
      const canopyFront = new THREE.Mesh(BOSS_GEO.canopyFront, darkMat); canopyFront.position.set(0, 0.98, 3.18); canopyFront.rotation.x = 0.22;

      const wpRotorCore = new THREE.Group(); wpRotorCore.userData = { __wpId: 'rotor_core' };
      const rotorCollar = new THREE.Mesh(BOSS_GEO.intakeRing, turbineCyan);
      rotorCollar.rotation.x = Math.PI / 2; rotorCollar.position.set(0, 1.38, 0.2); rotorCollar.scale.setScalar(1.35);
      rotorCollar.userData = { __role: 'rotorFragile' };
      const rotorIntakeL = new THREE.Mesh(BOSS_GEO.intakeRing, turbineCyan);
      rotorIntakeL.position.set(-1.44, 1.28, 0.2); rotorIntakeL.scale.setScalar(0.95);
      rotorIntakeL.userData = { __role: 'rotorFragile' };
      const rotorIntakeR = rotorIntakeL.clone();
      rotorIntakeR.position.x = 1.44;
      rotorIntakeR.userData = { __role: 'rotorFragile' };
      const rotor = new THREE.Group(); rotor.position.set(0, 1.66, 0.2);
      rotor.userData = { __role: 'spinPart' };
      const hub = new THREE.Mesh(BOSS_GEO.hub, darkMat);
      const b1 = new THREE.Mesh(BOSS_GEO.b1, darkMat);
      const b2 = new THREE.Mesh(BOSS_GEO.b2, darkMat); b2.userData = { __role: 'rotorFragile' };
      const blurDisc = new THREE.Mesh(BOSS_GEO.blurDisc, blurDiscMat); blurDisc.rotation.x = -Math.PI / 2; blurDisc.userData = { __role: 'rotorFragile', __noHit: true };
      rotor.add(hub, b1, b2, blurDisc);
      wpRotorCore.add(rotorCollar, rotorIntakeL, rotorIntakeR, rotor);

      const searchPivot = new THREE.Group(); searchPivot.position.set(0, -1.42, 3.15);
      searchPivot.userData = { __role: 'searchPivot' };
      const searchBulb = new THREE.Mesh(BOSS_GEO.searchBulb, searchBulbMat); searchBulb.scale.setScalar(0.55);
      const searchCone = new THREE.Mesh(BOSS_GEO.searchCone, bossSearchConeMat); searchCone.position.set(0, -1.0, 0);
      searchBulb.userData = { __noHit: true };
      searchCone.userData = { __noHit: true };
      searchPivot.add(searchBulb, searchCone); searchPivot.rotation.x = 0.24;

      const shieldMesh = new THREE.Mesh(BOSS_GEO.shieldTrimRing, enemyShieldMat);
      shieldMesh.position.set(0, 1.40, 0.20);
      shieldMesh.rotation.x = Math.PI / 2;
      shieldMesh.userData = { __role: 'shieldMesh', __noHit: true };
      g.add(hull, nose, noseSensor, noseOptic, tailBoom, tailFin, tailRotor, wings, navL, navR, wpLeftPod, wpRightPod, wpChinTurret, cockpit, canopySpine, canopyFront, wpRotorCore, searchPivot, shieldMesh);
      batchGroupMeshes(wpLeftPod, 2);
      batchGroupMeshes(wpRightPod, 2);
      batchGroupMeshes(rotor, 2, (n) => n === blurDisc || n === b2);
      batchGroupMeshes(g, 2, (n) => n === wpRotorCore || n === wpLeftPod || n === wpRightPod || n === wpChinTurret || n === tailRotor || n === searchPivot || n === navL || n === navR || n === cockpit || n === shieldMesh);
      g.scale.setScalar(1.56);
      g.userData = { __headOffset: 0.55 };
    }
    return g;
  }

  function syncBossBiomePalette(isIndoor) {
    if (isIndoor) {
      BOSS_MAT.stealthMat.color.setHex(0x8ea6c2);
      BOSS_MAT.stealthMat.emissive.setHex(0x26415e);
      BOSS_MAT.stealthMat.emissiveIntensity = 0.36;
      BOSS_MAT.stealthMat.roughness = 0.44;
      BOSS_MAT.stealthMat.metalness = 0.45;
      BOSS_MAT.darkMat.color.setHex(0x475c75);
      BOSS_MAT.darkMat.emissive.setHex(0x16283c);
      BOSS_MAT.darkMat.emissiveIntensity = 0.24;
      BOSS_MAT.trimMat.color.setHex(0xd8ecff);
      BOSS_MAT.trimMat.emissive.setHex(0x38bdf8);
      BOSS_MAT.trimMat.emissiveIntensity = 0.22;
      BOSS_MAT.missileBodyMat.color.setHex(0xd8ecff);
      BOSS_MAT.missileBodyMat.emissive.setHex(0x38bdf8);
    } else {
      BOSS_MAT.stealthMat.color.setHex(0x05080d);
      BOSS_MAT.stealthMat.emissive.setHex(0x020306);
      BOSS_MAT.stealthMat.emissiveIntensity = 0.04;
      BOSS_MAT.stealthMat.roughness = 0.78;
      BOSS_MAT.stealthMat.metalness = 0.14;
      BOSS_MAT.darkMat.color.setHex(0x04070b);
      BOSS_MAT.darkMat.emissive.setHex(0x010204);
      BOSS_MAT.darkMat.emissiveIntensity = 0.03;
      BOSS_MAT.trimMat.color.setHex(0x1e293b);
      BOSS_MAT.trimMat.emissive.setHex(0xff4d1a);
      BOSS_MAT.trimMat.emissiveIntensity = 0.28;
      BOSS_MAT.missileBodyMat.color.setHex(0x1e293b);
      BOSS_MAT.missileBodyMat.emissive.setHex(0xff4d1a);
    }
  }

  function buildEnemyMesh(typeDef, enemyObj) {
    if (typeDef.id === 'valkyrie_boss') {
      syncBossBiomePalette(Boolean(enemyObj._isIndoor));
      BOSS_MAT.canopyGoldMat.color.setHex(0x0b121c);
      BOSS_MAT.canopyGoldMat.emissive.setHex(0x1e3a5f);
      BOSS_MAT.canopyGoldMat.emissiveIntensity = 0.22;
      BOSS_MAT.exhaustGlow.color.setHex(0xff5a1f);
      BOSS_MAT.turbineCyan.color.setHex(0x38bdf8);
    }
    if (!protoCache[typeDef.id]) {
      protoCache[typeDef.id] = buildRawEnemyPrototype(typeDef);
    }
    const g = protoCache[typeDef.id].clone(true);
    enemyObj.hitables = [];
    const ud = { headOffset: g.userData.__headOffset ?? 1.4, wpGroups: {}, rotorFragile: [] };
    const hLegs = [null, null, null, null];
    const strobes = [];
    const walkClone = (node, inHead, inWpId, inRiotShield) => {
      const isHead = inHead || Boolean(node.userData?.__isHead);
      const role = node.userData?.__role;
      const wpId = node.userData?.__wpId || inWpId;
      const isRiotShield = inRiotShield || role === 'riotShield';
      if (node.userData?.__wpId) ud.wpGroups[node.userData.__wpId] = node;
      if (role === 'legL') ud.legL = node;
      else if (role === 'legR') ud.legR = node;
      else if (role === 'legFL') hLegs[0] = node;
      else if (role === 'legFR') hLegs[1] = node;
      else if (role === 'legRL') hLegs[2] = node;
      else if (role === 'legRR') hLegs[3] = node;
      else if (role === 'spinPart') ud.spinPart = node;
      else if (role === 'tailRotor') ud.tailRotor = node;
      else if (role === 'searchPivot') ud.searchPivot = node;
      else if (role === 'riotShield') ud.riotShieldGroup = node;
      else if (role === 'rotorFragile') ud.rotorFragile.push(node);
      else if (role === 'strobe') strobes.push(node);
      else if (role === 'shieldMesh') {
        ud.shieldMesh = node;
        node.visible = enemyObj.shield > 0;
      }
      if (node.isMesh && !node.userData?.__noHit) {
        if (isRiotShield) {
          node.userData = { hitType: 'enemy_riot_shield', enemy: enemyObj, isHead: false };
        } else {
          node.userData = { hitType: 'enemy', enemy: enemyObj, isHead, weakpointId: wpId || null };
        }
        enemyObj.hitables.push(node);
      }
      const ch = node.children;
      for (let i = 0; i < ch.length; i++) walkClone(ch[i], isHead, wpId, isRiotShield);
    };
    walkClone(g, false, null, false);
    if (hLegs[0]) ud.houndLegs = hLegs;
    if (strobes.length > 0) ud.strobes = strobes;
    if (typeDef.id === 'valkyrie_boss') {
      ud.canopyGoldMat = BOSS_MAT.canopyGoldMat;
      ud.exhaustGlow = BOSS_MAT.exhaustGlow;
      ud.turbineCyan = BOSS_MAT.turbineCyan;
    }
    g.userData = ud;
    return g;
  }

  // Zero-GC 2.5D NavGrid + BFS Flow-Field + Capped A* (CELL = 2.0m)
  const NAV_CELL = 2.0;
  const _losA = new THREE.Vector3();
  const _losB = new THREE.Vector3();
  const _astarStep = { x: 0, z: 0, ok: false };

  function ensureNavGrid(sector) {
    if (sector.navGrid && !sector.navGridDirty) return sector.navGrid;
    const b = sector.bounds;
    const cols = Math.max(4, Math.ceil((b.max_x - b.min_x) / NAV_CELL));
    const rows = Math.max(4, Math.ceil((b.max_z - b.min_z) / NAV_CELL));
    const N = cols * rows;
    let g = sector.navGrid;
    if (!g || g.N !== N) {
      g = {
        cols, rows, N, minX: b.min_x, minZ: b.min_z, floorY: b.floor_y,
        blocked: new Uint8Array(N),
        elevY: new Float32Array(N),
        rampMask: new Uint8Array(N),
        coverScore: new Uint8Array(N),
        flowDist: new Int16Array(N),
        flowDirX: new Float32Array(N),
        flowDirZ: new Float32Array(N),
        bfsQueue: new Int32Array(N),
        gScore: new Float32Array(N),
        fScore: new Float32Array(N),
        cameFrom: new Int32Array(N),
        closed: new Uint8Array(N),
        openList: new Int32Array(N),
        inOpen: new Uint8Array(N),
        astarStamp: new Uint32Array(N),
        astarEpoch: 1,
        coverCells: new Int32Array(N),
        coverCellCount: 0,
        lastPlayerCell: -1,
        flowCounter: 0,
      };
      sector.navGrid = g;
    }

    const { blocked, elevY, rampMask, coverScore } = g;
    blocked.fill(0);
    rampMask.fill(0);
    coverScore.fill(0);
    g.lastPlayerCell = -1;

    const ramps = sector.ramps || [];
    const platforms = sector.platforms || [];
    const obs = sector.obstacles || [];

    for (let r = 0; r < rows; r++) {
      const cz = g.minZ + (r + 0.5) * NAV_CELL;
      for (let c = 0; c < cols; c++) {
        const cx = g.minX + (c + 0.5) * NAV_CELL;
        const idx = r * cols + c;
        let y = b.floor_y;
        let onRamp = 0;
        for (let ri = 0; ri < ramps.length; ri++) {
          const rm = ramps[ri];
          if (cx >= rm.minX && cx <= rm.maxX && cz >= rm.minZ && cz <= rm.maxZ) {
            onRamp = 1;
            const ry = rampHeightAt(rm, cx, cz);
            if (ry > y) y = ry;
          }
        }
        for (let pi = 0; pi < platforms.length; pi++) {
          const pl = platforms[pi];
          if (cx >= pl.minX && cx <= pl.maxX && cz >= pl.minZ && cz <= pl.maxZ) {
            if (pl.minY <= y + 2.2 && pl.maxY > y && pl.maxY <= y + 1.45) y = pl.maxY;
          }
        }
        for (let oi = 0; oi < obs.length; oi++) {
          const ob = obs[oi];
          if (!ob.active || !ob.walkableTop) continue;
          if (cx >= ob.minX && cx <= ob.maxX && cz >= ob.minZ && cz <= ob.maxZ && ob.maxY <= y + 1.45 && ob.maxY > y) {
            y = ob.maxY;
          }
        }
        elevY[idx] = y;
        rampMask[idx] = onRamp;

        const pad = 0.52;
        for (let oi = 0; oi < obs.length; oi++) {
          const ob = obs[oi];
          if (!ob.active) continue;
          if (cx >= ob.minX - pad && cx <= ob.maxX + pad && cz >= ob.minZ - pad && cz <= ob.maxZ + pad) {
            if (ob.walkableTop && y >= ob.maxY - 0.18) continue;
            if (ob.maxY > y + 0.35 && ob.minY < y + 1.85) {
              blocked[idx] = 1;
              break;
            }
          }
        }
      }
    }

    let cc = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        if (blocked[idx]) continue;
        let cs = 0;
        if (c > 0 && blocked[idx - 1]) cs++;
        if (c + 1 < cols && blocked[idx + 1]) cs++;
        if (r > 0 && blocked[idx - cols]) cs++;
        if (r + 1 < rows && blocked[idx + cols]) cs++;
        coverScore[idx] = cs;
        if (cs > 0) g.coverCells[cc++] = idx;
      }
    }
    g.coverCellCount = cc;
    sector.navGridDirty = false;
    return g;
  }

  function worldToNavIdx(g, x, z) {
    const c = Math.max(0, Math.min(g.cols - 1, Math.floor((x - g.minX) / NAV_CELL)));
    const r = Math.max(0, Math.min(g.rows - 1, Math.floor((z - g.minZ) / NAV_CELL)));
    return r * g.cols + c;
  }

  function findNearestUnblockedIdx(g, idx) {
    if (!g.blocked[idx]) return idx;
    const c0 = idx % g.cols;
    const r0 = (idx / g.cols) | 0;
    for (let rad = 1; rad <= 4; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const c = c0 + dc, r = r0 + dr;
          if (c < 0 || c >= g.cols || r < 0 || r >= g.rows) continue;
          const ni = r * g.cols + c;
          if (!g.blocked[ni]) return ni;
        }
      }
    }
    return idx;
  }

  function navCanStep(g, a, b) {
    if (g.blocked[b]) return false;
    const maxStep = (g.rampMask[a] || g.rampMask[b]) ? 2.1 : 1.35;
    return Math.abs(g.elevY[b] - g.elevY[a]) <= maxStep;
  }

  function updateFlowField(g, px, pz) {
    const pCell = findNearestUnblockedIdx(g, worldToNavIdx(g, px, pz));
    g.flowCounter++;
    if (pCell === g.lastPlayerCell) return;
    g.lastPlayerCell = pCell;
    const { cols, rows, N, flowDist, flowDirX, flowDirZ, bfsQueue } = g;
    flowDist.fill(-1);
    flowDirX.fill(0);
    flowDirZ.fill(0);
    let head = 0, tail = 0;
    flowDist[pCell] = 0;
    bfsQueue[tail++] = pCell;
    while (head < tail) {
      const cur = bfsQueue[head++];
      const d = flowDist[cur] + 1;
      const c = cur % cols;
      const r = (cur / cols) | 0;
      if (c > 0) { const ni = cur - 1; if (flowDist[ni] < 0 && navCanStep(g, cur, ni)) { flowDist[ni] = d; bfsQueue[tail++] = ni; } }
      if (c + 1 < cols) { const ni = cur + 1; if (flowDist[ni] < 0 && navCanStep(g, cur, ni)) { flowDist[ni] = d; bfsQueue[tail++] = ni; } }
      if (r > 0) { const ni = cur - cols; if (flowDist[ni] < 0 && navCanStep(g, cur, ni)) { flowDist[ni] = d; bfsQueue[tail++] = ni; } }
      if (r + 1 < rows) { const ni = cur + cols; if (flowDist[ni] < 0 && navCanStep(g, cur, ni)) { flowDist[ni] = d; bfsQueue[tail++] = ni; } }
    }
    for (let i = 0; i < N; i++) {
      if (g.blocked[i] || flowDist[i] <= 0) continue;
      const c = i % cols, r = (i / cols) | 0;
      let bestD = flowDist[i], bestC = c, bestR = r;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dc === 0 && dr === 0) continue;
          const nc = c + dc, nr = r + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          if (dc !== 0 && dr !== 0 && (g.blocked[r * cols + nc] || g.blocked[nr * cols + c])) continue;
          const ni = nr * cols + nc;
          if (flowDist[ni] >= 0 && flowDist[ni] < bestD && navCanStep(g, i, ni)) {
            bestD = flowDist[ni]; bestC = nc; bestR = nr;
          }
        }
      }
      const vx = bestC - c, vz = bestR - r;
      if (vx !== 0 || vz !== 0) {
        const inv = (vx !== 0 && vz !== 0) ? 0.70710678 : 1.0;
        flowDirX[i] = vx * inv;
        flowDirZ[i] = vz * inv;
      }
    }
  }

  function findAStarNextStep(g, sx, sz, tx, tz) {
    _astarStep.ok = false;
    const startIdx = findNearestUnblockedIdx(g, worldToNavIdx(g, sx, sz));
    const goalIdx = findNearestUnblockedIdx(g, worldToNavIdx(g, tx, tz));
    if (startIdx === goalIdx) {
      _astarStep.x = g.minX + ((goalIdx % g.cols) + 0.5) * NAV_CELL;
      _astarStep.z = g.minZ + (((goalIdx / g.cols) | 0) + 0.5) * NAV_CELL;
      _astarStep.ok = true;
      return _astarStep;
    }
    const { cols, rows, gScore, fScore, cameFrom, closed, openList, inOpen, astarStamp } = g;
    let epoch = (g.astarEpoch + 1) >>> 0;
    if (epoch === 0) {
      astarStamp.fill(0);
      epoch = 1;
    }
    g.astarEpoch = epoch;
    const touchNode = (idx) => {
      if (astarStamp[idx] !== epoch) {
        astarStamp[idx] = epoch;
        gScore[idx] = 1e9;
        fScore[idx] = 1e9;
        cameFrom[idx] = -1;
        closed[idx] = 0;
        inOpen[idx] = 0;
      }
    };

    const gc = goalIdx % cols, gr = (goalIdx / cols) | 0;
    const hFn = (idx) => Math.hypot((idx % cols) - gc, ((idx / cols) | 0) - gr);

    let openCount = 0;
    touchNode(startIdx);
    gScore[startIdx] = 0;
    fScore[startIdx] = hFn(startIdx);
    openList[openCount++] = startIdx;
    inOpen[startIdx] = 1;

    let bestClose = startIdx;
    let bestH = hFn(startIdx);
    let expansions = 0;
    let reached = false;

    while (openCount > 0 && expansions < 256) {
      let bestPos = 0;
      for (let i = 1; i < openCount; i++) {
        if (fScore[openList[i]] < fScore[openList[bestPos]]) bestPos = i;
      }
      const cur = openList[bestPos];
      openList[bestPos] = openList[--openCount];
      inOpen[cur] = 0;
      if (cur === goalIdx) { reached = true; bestClose = goalIdx; break; }
      closed[cur] = 1;
      expansions++;
      const ch = hFn(cur);
      if (ch < bestH) { bestH = ch; bestClose = cur; }

      const c = cur % cols, r = (cur / cols) | 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dc === 0 && dr === 0) continue;
          const nc = c + dc, nr = r + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          if (dc !== 0 && dr !== 0 && (g.blocked[r * cols + nc] || g.blocked[nr * cols + c])) continue;
          const ni = nr * cols + nc;
          if (!navCanStep(g, cur, ni)) continue;
          touchNode(ni);
          if (closed[ni]) continue;
          const stepCost = (dc !== 0 && dr !== 0) ? 1.414 : 1.0;
          const tentG = gScore[cur] + stepCost;
          if (tentG < gScore[ni]) {
            cameFrom[ni] = cur;
            gScore[ni] = tentG;
            fScore[ni] = tentG + hFn(ni);
            if (!inOpen[ni]) { openList[openCount++] = ni; inOpen[ni] = 1; }
          }
        }
      }
    }
    let trace = reached ? goalIdx : bestClose;
    if (trace === startIdx) return _astarStep;
    let prev = cameFrom[trace];
    while (prev >= 0 && prev !== startIdx) {
      trace = prev;
      prev = cameFrom[trace];
    }
    _astarStep.x = g.minX + ((trace % cols) + 0.5) * NAV_CELL;
    _astarStep.z = g.minZ + (((trace / cols) | 0) + 0.5) * NAV_CELL;
    _astarStep.ok = true;
    return _astarStep;
  }

  function findBestCoverCell(g, en, playerX, playerY, playerZ, sector, enemies = null) {
    let bestScore = -1e9;
    let bestX = en.x, bestZ = en.z, found = false;
    _losB.set(playerX, playerY + 1.35, playerZ);
    const { cols, coverCells, coverCellCount, coverScore, elevY } = g;
    let losChecks = 0;
    for (let i = 0; i < coverCellCount; i += 2) {
      const idx = coverCells[i];
      const c = idx % cols;
      const r = (idx / cols) | 0;
      const cx = g.minX + (c + 0.5) * NAV_CELL;
      const cz = g.minZ + (r + 0.5) * NAV_CELL;
      const dp = Math.hypot(cx - playerX, cz - playerZ);
      if (dp < 6.0 || dp > 22.0) continue;
      if (enemies) {
        let claimed = false;
        for (let oi = 0; oi < enemies.length; oi++) {
          const other = enemies[oi];
          if (!other.alive || other === en || !other.coverTarget) continue;
          if (Math.hypot(other.coverTarget.x - cx, other.coverTarget.z - cz) < 2.6) { claimed = true; break; }
        }
        if (claimed) continue;
      }
      const de = Math.hypot(cx - en.x, cz - en.z);
      const preScore = coverScore[idx] * 4.0 - de * 0.55 - Math.abs(dp - 13.0) * 0.35;
      if (preScore <= bestScore) continue;
      if (++losChecks > 16) break;
      _losA.set(cx, elevY[idx] + 1.35, cz);
      if (!segmentBlockedByObstacles(_losA, _losB, sector)) continue;
      bestScore = preScore; bestX = cx; bestZ = cz; found = true;
    }
    return found ? { x: bestX, z: bestZ, holdTimer: 0 } : null;
  }

  function syncBossWeakpointsAndSalvo(boss) {
    if (!boss || !boss.isBoss) return;
    const yaw = boss.mesh?.rotation?.y || 0;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const scale = 1.56;
    let leftBroken = false, rightBroken = false, chinBroken = false, rotorBroken = false;
    for (let i = 0; i < boss.weakpoints.length; i++) {
      const wp = boss.weakpoints[i];
      const off = wp.offset || [0, 0, 0];
      wp.x = boss.x + (off[0] * cosY + off[2] * sinY) * scale;
      wp.y = boss.y + off[1] * scale;
      wp.z = boss.z + (-off[0] * sinY + off[2] * cosY) * scale;
      if (wp.destroyed) {
        if (wp.id === 'left_pod') leftBroken = true;
        else if (wp.id === 'right_pod') rightBroken = true;
        else if (wp.id === 'chin_turret') chinBroken = true;
        else if (wp.id === 'rotor_core') rotorBroken = true;
      }
    }
    const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 1;
    boss.bossPhase = hpRatio <= 0.30 ? 3 : (hpRatio <= 0.65 ? 2 : 1);
    boss.phase2 = boss.bossPhase >= 2;
    boss._leftBroken = leftBroken;
    boss._rightBroken = rightBroken;
    boss._chinBroken = chinBroken;
    boss._rotorBroken = rotorBroken;
    boss._anyBroken = leftBroken || rightBroken || chinBroken || rotorBroken;
    const salvoKey = (boss.bossPhase << 4) | (leftBroken ? 1 : 0) | (rightBroken ? 2 : 0) | (chinBroken ? 4 : 0) | (rotorBroken ? 8 : 0);
    if (boss._lastSalvoKey !== salvoKey) {
      boss._lastSalvoKey = salvoKey;
      const rockets = (leftBroken ? 0 : 2) + (rightBroken ? 0 : 2) + (boss.bossPhase >= 2 ? 1 : 0) + (boss.bossPhase === 3 ? 1 : 0);
      boss.salvoCount = Math.max(1, rockets);
      boss.salvoType = (leftBroken && rightBroken && chinBroken)
        ? (boss.bossPhase === 3 ? 'overload_ram' : 'emergency_pulse')
        : (leftBroken && rightBroken)
          ? 'chin_autocannon_only'
          : (boss.bossPhase === 3 ? 'overdrive_barrage' : (chinBroken ? 'wing_rockets_only' : 'hybrid_salvo'));
      boss.salvoRate = Number((boss.fireInt * (rotorBroken ? 1.45 : 1.0) * (boss.bossPhase === 3 ? 0.78 : boss.bossPhase === 2 ? 0.88 : 1.0)).toFixed(2));
      const pTag = boss.bossPhase === 3 ? 'p3_overload' : (boss.bossPhase === 2 ? 'p2_assault' : 'p1_standard');
      boss.salvoPattern = pTag +
        (leftBroken ? '_no_L' : '') +
        (rightBroken ? '_no_R' : '') +
        (chinBroken ? '_no_chin' : '') +
        (rotorBroken ? '_core_exposed' : '');
    }
  }

  function findSafeSpawnPoint(sector, enemies, minDistFromPlayer = 16, preferNorth = true) {
    const b = sector.bounds;
    const spanX = (b.max_x - b.min_x) * 0.65;
    const spanZ = (b.max_z - b.min_z) * 0.65;
    const cx = (b.min_x + b.max_x) * 0.5;
    const cz = (b.min_z + b.max_z) * 0.5;
    for (let tries = 0; tries < 60; tries++) {
      const x = cx + (simPrng.next() - 0.5) * spanX;
      const z = preferNorth ? (cz - spanZ * 0.42 + simPrng.next() * spanZ * 0.52) : (cz + (simPrng.next() - 0.5) * spanZ);
      if (Math.hypot(x - state.player.pos.x, z - state.player.pos.z) < minDistFromPlayer) continue;
      let blocked = false;
      for (const ob of sector.obstacles) {
        if (!ob.active) continue;
        if (x > ob.minX - 1.6 && x < ob.maxX + 1.6 && z > ob.minZ - 1.6 && z < ob.maxZ + 1.6) { blocked = true; break; }
      }
      if (!blocked && tries < 40) {
        for (const e of enemies) {
          if (e.alive && Math.hypot(x - e.x, z - e.z) < 6.5) { blocked = true; break; }
        }
      }
      if (!blocked) {
        const y = getFloorHeightAt(x, z, b.floor_y + 0.5, sector);
        return { x, y, z };
      }
    }
    return { x: cx, y: b.floor_y, z: cz - 14 };
  }

  function findBossSpawnPoint(activeSector) {
    const bnd = activeSector.bounds;
    const scx = (bnd.min_x + bnd.max_x) * 0.5;
    const scz = (bnd.min_z + bnd.max_z) * 0.5;
    const fy = bnd.floor_y;
    const indoor = Boolean(activeSector.def.atmosphere_override?.indoor_enclosed);
    const bx = Math.max(bnd.min_x + 8, Math.min(bnd.max_x - 8, scx + (indoor ? 8 : 2)));
    const dirZ = state.player.pos.z >= scz - 6 ? -1 : 1;
    const rawZ = state.player.pos.z + dirZ * 24;
    const bz = Math.max(bnd.min_z + 14, Math.min(bnd.max_z - 14, rawZ));
    return { x: bx, y: fy, z: bz };
  }

  function spawnWave(waveNum, activeSector, enemies, updateHudFn, pushKillFeedFn) {
    state.wave = waveNum;
    const bt = document.getElementById('boss-title');
    if (bt) bt.textContent = '女武神武装直升机';
    document.getElementById('boss-bar-wrap').classList.remove('phase2');
    const def = biome.waves[Math.min(waveNum - 1, biome.waves.length - 1)];
    state.wantedStars = def.wanted_stars;
    state.waveGraceTimer = waveNum === 1 ? 2.2 : 1.8;
    const empStripFactor = waveNum >= 2 ? Math.max(0, 1 - state.relaysDestroyed * 0.35) : 0;
    const isIndoorSector = Boolean(activeSector.def.atmosphere_override?.indoor_enclosed);
    const fy = activeSector.bounds.floor_y;

    for (const spDef of def.spawns) {
      const t = ENEMY_TYPES[spDef.enemy_id];
      if (!t) continue;
      state.codex?.recordEnemySeen?.(t.id);
      for (let i = 0; i < spDef.count; i++) {
        const sp = t.isBoss ? findBossSpawnPoint(activeSector) : findSafeSpawnPoint(activeSector, enemies, 16, true);
        const hpScale = 1 + (waveNum - 1) * 0.14;
        const baseSh = waveNum >= 2 ? (t.isBoss ? 180 : t.id === 'juggernaut' ? 75 : t.id === 'trooper' ? 36 : t.id === 'drone' ? 28 : 0) : 0;
        const initShield = Math.round(baseSh * empStripFactor);
        const maxHp = Math.round(t.hp * (t.isBoss ? 1 : hpScale));
        const weakpoints = (t.weakpoints || []).map((wp) => ({
          id: wp.id, name: wp.name, hp: Math.round(maxHp * wp.hp_ratio), maxHp: Math.round(maxHp * wp.hp_ratio),
          destroyed: false, disablesAttack: wp.disables_attack,
          offset: wp.offset || [0, 0, 0], radius: wp.radius || 0.85,
          x: sp.x, y: sp.y, z: sp.z,
        }));
        const initAiState = t.isBoss
          ? 'boss_overwatch'
          : (t.role === 'suppress' ? 'seek_cover' : t.role === 'flank' ? 'flank' : t.role === 'spot_shield' ? 'spot_shield' : 'breach_advance');
        const en = {
          id: `e_${state.enemyIdSeq++}`,
          type: t.id, name: t.name, isBoss: t.isBoss, role: t.role, aiState: initAiState,
          x: sp.x, y: t.hoverY > 0 ? (fy + t.hoverY) : sp.y, z: sp.z,
          hp: maxHp, maxHp,
          shield: initShield, maxShield: baseSh,
          riotShieldHp: t.id === 'juggernaut' ? 110 : 0,
          riotShieldMaxHp: t.id === 'juggernaut' ? 110 : 0,
          riotShieldBroken: false,
          speed: t.speed, radius: t.radius, height: t.height, hoverY: t.hoverY,
          dmg: t.dmg, fireInt: t.fireInt, fireTimer: 0.9 + simPrng.next() * 1.1,
          telegraphTimer: 0, telegraphMax: 0.55, staggerTimer: 0,
          leapState: 'idle', leapTimer: 0, leapCooldown: 1.5 + simPrng.next() * 2.0,
          leapStartX: sp.x, leapStartY: sp.y, leapStartZ: sp.z, leapEndX: sp.x, leapEndZ: sp.z,
          phase2: false, bossPhase: 1, bossSmokeTimer: 0,
          salvoPattern: 'p1_standard', salvoCount: t.isBoss ? 4 : 1, salvoRate: t.fireInt, salvoType: t.isBoss ? 'hybrid_salvo' : 'single',
          strafeDir: simPrng.next() < 0.5 ? -1 : 1, strafeTimer: 1.5 + simPrng.next() * 2.0,
          coverTarget: null, coverHoldTimer: 0, peekTimer: 0, peekSide: simPrng.next() < 0.5 ? -1 : 1,
          astarX: sp.x, astarZ: sp.z, astarOk: false, astarTimer: 0, coverSearchCooldown: 0,
          tetherTargetId: null,
          slowTimer: 0, cryoTimer: 0, thermalTimer: 0, shockTimer: 0, reactionLockTimer: 0,
          score: t.score, alive: true, mesh: null, hitables: [],
          weakpoints,
          _isIndoor: isIndoorSector,
          stuckTimer: 0, lastCheckX: sp.x, lastCheckZ: sp.z,
        };
        en.mesh = buildEnemyMesh(t, en);
        en.mesh.position.set(en.x, en.y, en.z);
        if (en.isBoss) syncBossWeakpointsAndSalvo(en);
        dynamicGroup.add(en.mesh);
        enemies.push(en);
      }
    }
    if (pushKillFeedFn) pushKillFeedFn(`第 ${waveNum} 波敌军抵达 · 通缉 ${'★'.repeat(state.wantedStars)}`, 'crit');
    state.hitablesDirty = true;
    renderPipeline.scheduleShadowUpdate(true);
    if (updateHudFn) updateHudFn();
  }

  function relocateEnemiesToSector(enemies, activeSector) {
    const fy = activeSector.bounds.floor_y;
    const isIndoorSector = Boolean(activeSector.def.atmosphere_override?.indoor_enclosed);
    for (const en of enemies) {
      if (!en.alive) continue;
      const sp = en.isBoss ? findBossSpawnPoint(activeSector) : findSafeSpawnPoint(activeSector, enemies, 14, true);
      if (en.isBoss) {
        en._isIndoor = isIndoorSector;
        syncBossBiomePalette(isIndoorSector);
      }
      en.x = sp.x;
      en.z = sp.z;
      en.y = en.hoverY > 0 ? (fy + en.hoverY) : sp.y;
      en.leapState = 'idle';
      en.telegraphTimer = 0;
      if (en.mesh) en.mesh.position.set(en.x, en.y, en.z);
    }
  }

  const _nextPos = new THREE.Vector3();
  const _origin = new THREE.Vector3();
  const _origin2 = new THREE.Vector3();
  const _playerEye = new THREE.Vector3();
  const _pDir = new THREE.Vector3();
  const _tmpDir = new THREE.Vector3();
  const _tmpMid = new THREE.Vector3();
  const _tmpV1 = new THREE.Vector3();
  const _fwd = new THREE.Vector3();
  const _upVec = new THREE.Vector3(0, 1, 0);

  const _boltPool = Array.from({ length: 48 }, () => ({
    fromPlayer: false, isBoltInst: true, parried: false,
    pos: new THREE.Vector3(), quat: new THREE.Quaternion(), vel: new THREE.Vector3(),
    scale: 1, color: 0xff453a, visible: true, gravity: 0, damage: 10, life: 0,
  }));
  let _boltRing = 0;

  function spawnEnemyBolt(origin, dir, speed, colorHex, isBoss, dmg) {
    let slot = null;
    for (let k = 0; k < _boltPool.length; k++) {
      const idx = (_boltRing + k) % _boltPool.length;
      if (_boltPool[idx].life <= 0) { slot = _boltPool[idx]; _boltRing = (idx + 1) % _boltPool.length; break; }
    }
    if (!slot) return;
    slot.fromPlayer = false; slot.parried = false;
    slot.pos.copy(origin);
    slot.quat.setFromUnitVectors(_upVec, dir);
    slot.scale = isBoss ? 1.45 : 0.92;
    slot.color = colorHex;
    slot.visible = true;
    slot.vel.copy(dir).multiplyScalar(speed);
    slot.gravity = 0; slot.damage = dmg; slot.life = 3.0;
    state.projectiles.push(slot);
  }

  function updateEnemiesAndProjectiles(dt, now, tSec, activeSector, enemies, combatApi, camera) {
    const simNow = state.simTimeMs || 0;
    const p = state.player;
    const bnd = activeSector.bounds;
    const fy = bnd.floor_y;

    for (let i = 0; i < pools.telegraphBeamPool.length; i++) pools.telegraphBeamPool[i].mesh.visible = false;
    for (let i = 0; i < pools.leapArcPool.length; i++) pools.leapArcPool[i].line.visible = false;
    if (pools.droneTetherPool) {
      for (let i = 0; i < pools.droneTetherPool.length; i++) pools.droneTetherPool[i].mesh.visible = false;
    }
    let tbIdx = 0, laIdx = 0, tetherIdx = 0;

    const gridWasDirty = Boolean(activeSector.navGridDirty);
    const navGrid = ensureNavGrid(activeSector);
    updateFlowField(navGrid, p.pos.x, p.pos.z);

    const empDebuffMult = 1 + state.relaysDestroyed * 0.14;
    _playerEye.set(p.pos.x, p.pos.y + Math.max(0.7, p.eyeHeight - 0.25), p.pos.z);

    for (let ei = 0; ei < enemies.length; ei++) {
      const en = enemies[ei];
      if (!en.alive) continue;
      if (en.slowTimer > 0) en.slowTimer = Math.max(0, en.slowTimer - dt);
      if (en.cryoTimer > 0) en.cryoTimer = Math.max(0, en.cryoTimer - dt);
      if (en.thermalTimer > 0) en.thermalTimer = Math.max(0, en.thermalTimer - dt);
      if (en.shockTimer > 0) en.shockTimer = Math.max(0, en.shockTimer - dt);
      if (en.reactionLockTimer > 0) en.reactionLockTimer = Math.max(0, en.reactionLockTimer - dt);
      if (en.staggerTimer > 0) en.staggerTimer = Math.max(0, en.staggerTimer - dt);
      if (en.leapCooldown > 0) en.leapCooldown = Math.max(0, en.leapCooldown - dt);
      if (en.astarTimer > 0) en.astarTimer = Math.max(0, en.astarTimer - dt);
      if (en.coverSearchCooldown > 0) en.coverSearchCooldown = Math.max(0, en.coverSearchCooldown - dt);

      const dx = p.pos.x - en.x, dz = p.pos.z - en.z, dist = Math.hypot(dx, dz) || 1;
      const cryoActive = en.cryoTimer > 0 || en.slowTimer > 0;
      const spd = en.speed * (cryoActive ? 0.55 : 1.0) * (en.shockTimer > 0 ? 0.65 : 1.0) * (en.staggerTimer > 0 ? 0.25 : 1.0);

      if (en.type === 'hound' && en.leapState === 'windup') {
        en.aiState = 'leap_windup';
        en.leapTimer -= dt;
        en.mesh.position.set(en.x, en.y - 0.14, en.z);
        en.mesh.rotation.y = Math.atan2(en.leapEndX - en.x, en.leapEndZ - en.z);
        if (laIdx < pools.leapArcPool.length) {
          const arc = pools.leapArcPool[laIdx++];
          for (let k = 0; k < renderPipeline.poolGeo.LEAP_ARC_PTS; k++) {
            const u = k / (renderPipeline.poolGeo.LEAP_ARC_PTS - 1);
            arc.arr[k * 3 + 0] = en.leapStartX + (en.leapEndX - en.leapStartX) * u;
            arc.arr[k * 3 + 1] = en.leapStartY + 0.25 + 4 * 2.2 * u * (1 - u);
            arc.arr[k * 3 + 2] = en.leapStartZ + (en.leapEndZ - en.leapStartZ) * u;
          }
          arc.geo.attributes.position.needsUpdate = true;
          arc.mat.color.setHex(en.leapTimer < 0.18 ? 0xfbbf24 : 0xff453a);
          arc.line.visible = true;
        }
        if (en.leapTimer <= 0) { en.leapState = 'leaping'; en.leapTimer = 0.42; }
        continue;
      } else if (en.type === 'hound' && en.leapState === 'leaping') {
        en.aiState = 'leap';
        en.leapTimer -= dt;
        const u = Math.max(0, Math.min(1, 1 - en.leapTimer / 0.42));
        _nextPos.set(
          en.leapStartX + (en.leapEndX - en.leapStartX) * u,
          en.leapStartY + 4 * 2.2 * u * (1 - u),
          en.leapStartZ + (en.leapEndZ - en.leapStartZ) * u
        );
        resolveEntityCollision3D(_nextPos, en.y, 0, en.radius, en.height, activeSector);
        en.x = _nextPos.x; en.z = _nextPos.z; en.y = _nextPos.y;
        en.mesh.position.set(en.x, en.y, en.z);
        if (en.leapTimer <= 0) {
          en.leapState = 'idle';
          en.y = getFloorHeightAt(en.x, en.z, en.y, activeSector);
          en.leapCooldown = 4.5;
          en.mesh.position.set(en.x, en.y, en.z);
          if (Math.hypot(p.pos.x - en.x, p.pos.z - en.z) < 1.9 && Math.abs(p.pos.y - en.y) < 1.8) {
            _origin.set(en.x, en.y + 0.8, en.z);
            combatApi.applyDamageToPlayer(10, _origin);
          }
        }
        continue;
      }

      en.strafeTimer -= dt;
      if (en.strafeTimer <= 0) {
        en.strafeDir *= -1;
        en.strafeTimer = en.type === 'hound' ? (0.9 + simPrng.next() * 1.1) : (1.6 + simPrng.next() * 2.2);
      }

      const nx = dx / dist, nz = dz / dist, sxDir = -nz * en.strafeDir, szDir = nx * en.strafeDir;
      const preferDist = en.isBoss ? 21.5 : (en.type === 'hound' ? 7.5 : (en.type === 'drone' ? 15 : (en.type === 'juggernaut' && !en.riotShieldBroken ? 7.5 : 12)));
      let moveDirX = 0, moveDirZ = 0;
      let fdx = 0, fdz = 0, hasFlow = false;

      if (en.hoverY === 0) {
        if (gridWasDirty) { en.astarTimer = 0; en.coverSearchCooldown = 0; }
        const curIdx = worldToNavIdx(navGrid, en.x, en.z);
        fdx = navGrid.flowDirX[curIdx]; fdz = navGrid.flowDirZ[curIdx];
        hasFlow = Math.hypot(fdx, fdz) > 0.1;

        if (en.role === 'suppress') {
          if (gridWasDirty) { en.coverTarget = null; en.aiState = 'seek_cover'; }
          if (!en.coverTarget && en.coverSearchCooldown <= 0 && (ei + state.simTick) % 4 === 0) {
            en.coverTarget = findBestCoverCell(navGrid, en, p.pos.x, p.pos.y, p.pos.z, activeSector, enemies);
            if (!en.coverTarget) en.coverSearchCooldown = 0.55;
          }
          if (en.coverTarget) {
            const dc = Math.hypot(en.coverTarget.x - en.x, en.coverTarget.z - en.z);
            if (en.aiState === 'cover_hold') {
              en.coverHoldTimer -= dt;
              moveDirX = sxDir * 0.12; moveDirZ = szDir * 0.12;
              if (en.coverHoldTimer <= 0) { en.aiState = 'peek_suppress'; en.peekTimer = 1.4; }
            } else if (en.aiState === 'peek_suppress') {
              en.peekTimer -= dt;
              moveDirX = sxDir * en.peekSide * 0.72 + nx * 0.18;
              moveDirZ = szDir * en.peekSide * 0.72 + nz * 0.18;
              if (en.peekTimer <= 0) {
                en.aiState = dc > 3.5 ? 'seek_cover' : 'cover_hold';
                en.coverHoldTimer = 1.05;
              }
            } else {
              en.aiState = 'seek_cover';
              if (dc <= 1.35) {
                en.aiState = 'cover_hold';
                en.coverHoldTimer = 1.05;
              } else {
                if (en.astarTimer <= 0 || (en.astarOk && Math.hypot(en.astarX - en.x, en.astarZ - en.z) < 1.1)) {
                  const step = findAStarNextStep(navGrid, en.x, en.z, en.coverTarget.x, en.coverTarget.z);
                  en.astarX = step.x; en.astarZ = step.z; en.astarOk = step.ok;
                  en.astarTimer = 0.22;
                }
                if (en.astarOk) {
                  const tx = en.astarX - en.x, tz = en.astarZ - en.z, tl = Math.hypot(tx, tz) || 1;
                  moveDirX = tx / tl; moveDirZ = tz / tl;
                } else {
                  moveDirX = (en.coverTarget.x - en.x) / dc;
                  moveDirZ = (en.coverTarget.z - en.z) / dc;
                }
              }
            }
          } else {
            en.aiState = 'advance';
            const approach = dist > preferDist ? 0.78 : (dist < preferDist * 0.55 ? -0.42 : 0.18);
            moveDirX = (hasFlow && dist > preferDist ? fdx * 0.78 : nx * approach) + sxDir * 0.55;
            moveDirZ = (hasFlow && dist > preferDist ? fdz * 0.78 : nz * approach) + szDir * 0.55;
          }
        } else if (en.role === 'flank') {
          en.aiState = 'flank';
          if (dist > 9.5) {
            if (en.astarTimer <= 0 || (en.astarOk && Math.hypot(en.astarX - en.x, en.astarZ - en.z) < 1.1)) {
              const flankX = Math.max(bnd.min_x + 3, Math.min(bnd.max_x - 3, p.pos.x + Math.cos(p.yaw) * 7.5 * en.strafeDir));
              const flankZ = Math.max(bnd.min_z + 3, Math.min(bnd.max_z - 3, p.pos.z - Math.sin(p.yaw) * 7.5 * en.strafeDir));
              const step = findAStarNextStep(navGrid, en.x, en.z, flankX, flankZ);
              en.astarX = step.x; en.astarZ = step.z; en.astarOk = step.ok;
              en.astarTimer = 0.22;
            }
          } else {
            en.astarOk = false;
          }
          if (dist > 9.5 && en.astarOk) {
            const tx = en.astarX - en.x, tz = en.astarZ - en.z, tl = Math.hypot(tx, tz) || 1;
            moveDirX = (tx / tl) * 0.85 + sxDir * 0.35;
            moveDirZ = (tz / tl) * 0.85 + szDir * 0.35;
          } else {
            const approach = dist > preferDist ? 0.92 : (dist < preferDist * 0.55 ? -0.45 : 0.20);
            moveDirX = (hasFlow && dist > preferDist ? fdx * 0.85 : nx * approach) + sxDir * 0.58;
            moveDirZ = (hasFlow && dist > preferDist ? fdz * 0.85 : nz * approach) + szDir * 0.58;
          }
        } else {
          en.aiState = en.riotShieldBroken ? 'shield_broken' : 'breach_advance';
          const approach = dist > preferDist ? 0.84 : (dist < preferDist * 0.55 ? -0.35 : 0.20);
          moveDirX = (hasFlow && dist > preferDist ? fdx * 0.84 : nx * approach) + sxDir * (en.riotShieldBroken ? 0.55 : 0.28);
          moveDirZ = (hasFlow && dist > preferDist ? fdz * 0.84 : nz * approach) + szDir * (en.riotShieldBroken ? 0.55 : 0.28);
        }
      } else {
        if (en.role === 'spot_shield') en.aiState = 'spot_shield';
        else if (en.isBoss) en.aiState = en.bossPhase >= 3 ? 'boss_overload' : (en.bossPhase === 2 ? 'boss_phase2' : 'boss_overwatch');
        const approach = dist > preferDist ? 0.76 : (dist < (en.isBoss ? 16.0 : preferDist * 0.55) ? -0.45 : 0.16);
        const strafeWt = 0.65;
        moveDirX = nx * approach + sxDir * strafeWt;
        moveDirZ = nz * approach + szDir * strafeWt;
      }

      _nextPos.set(en.x + moveDirX * spd * dt, en.y, en.z + moveDirZ * spd * dt);
      if (en.hoverY === 0) {
        for (let oi = 0; oi < enemies.length; oi++) {
          const other = enemies[oi];
          if (!other.alive || other === en || other.hoverY > 0) continue;
          const sdx = _nextPos.x - other.x, sdz = _nextPos.z - other.z;
          const minSep = en.radius + other.radius + 0.55;
          const d2 = sdx * sdx + sdz * sdz;
          if (d2 > 1e-4 && d2 < minSep * minSep) {
            const sd = Math.sqrt(d2);
            const push = (minSep - sd) * 0.45;
            _nextPos.x += (sdx / sd) * push; _nextPos.z += (sdz / sd) * push;
          }
        }
        const prevEx = en.x, prevEz = en.z, prevEy = en.y;
        _nextPos.y = Math.max(fy, getFloorHeightAt(_nextPos.x, _nextPos.z, en.y + 0.4, activeSector));
        resolveEntityCollision3D(_nextPos, prevEy, 0, en.radius, en.height, activeSector);
        en.x = _nextPos.x; en.z = _nextPos.z; en.y = _nextPos.y;
        const stepMoved = Math.hypot(en.x - prevEx, en.z - prevEz);
        if (stepMoved < spd * dt * 0.22 && en.staggerTimer <= 0 && spd > 0.8) {
          if (en.aiState === 'peek_suppress') en.peekSide *= -1;
          else if (hasFlow) {
            _nextPos.set(prevEx + fdx * spd * dt, en.y, prevEz + fdz * spd * dt);
            resolveEntityCollision3D(_nextPos, prevEy, 0, en.radius, en.height, activeSector);
            en.x = _nextPos.x; en.z = _nextPos.z; en.y = _nextPos.y;
          }
          en.astarTimer = 0;
        }

        // Bounded NavGrid stall escape (only during active locomotion)
        const activelyMoving = en.aiState !== 'cover_hold' && en.aiState !== 'peek_suppress' && en.staggerTimer <= 0 && dist > preferDist * 0.7 && spd > 0.8;
        if (activelyMoving) {
          en.stuckTimer += dt;
          if (en.stuckTimer >= 0.85) {
            const moved = Math.hypot(en.x - en.lastCheckX, en.z - en.lastCheckZ);
            if (moved < spd * 0.10) {
              state.navStuckCount++;
              en.strafeDir *= -1;
              en.strafeTimer = 1.2;
              en.coverTarget = null;
              const curIdx = findNearestUnblockedIdx(navGrid, worldToNavIdx(navGrid, en.x, en.z));
              const c0 = curIdx % navGrid.cols, r0 = (curIdx / navGrid.cols) | 0;
              let bestIdx = curIdx, bestFd = navGrid.flowDist[curIdx] >= 0 ? navGrid.flowDist[curIdx] : 9999;
              for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                  const nc = c0 + dc, nr = r0 + dr;
                  if (nc < 0 || nc >= navGrid.cols || nr < 0 || nr >= navGrid.rows) continue;
                  const ni = nr * navGrid.cols + nc;
                  if (!navGrid.blocked[ni] && navGrid.flowDist[ni] >= 0 && navGrid.flowDist[ni] < bestFd) {
                    bestFd = navGrid.flowDist[ni]; bestIdx = ni;
                  }
                }
              }
              const tx = navGrid.minX + ((bestIdx % navGrid.cols) + 0.5) * NAV_CELL;
              const tz = navGrid.minZ + (((bestIdx / navGrid.cols) | 0) + 0.5) * NAV_CELL;
              en.x += Math.max(-0.9, Math.min(0.9, tx - en.x));
              en.z += Math.max(-0.9, Math.min(0.9, tz - en.z));
            }
            en.stuckTimer = 0;
            en.lastCheckX = en.x;
            en.lastCheckZ = en.z;
          }
        } else {
          en.stuckTimer = 0;
          en.lastCheckX = en.x;
          en.lastCheckZ = en.z;
        }
      } else {
        en.x = Math.max(bnd.min_x + 4, Math.min(bnd.max_x - 4, _nextPos.x));
        en.z = Math.max(bnd.min_z + 4, Math.min(bnd.max_z - 4, _nextPos.z));
        const bossSkyLift = (en.isBoss && !activeSector.def.atmosphere_override?.indoor_enclosed) ? 1.2 : 0;
        en.y = fy + en.hoverY + bossSkyLift + Math.sin(simNow * 0.003 + en.x) * 0.32;
      }

      en.mesh.position.set(en.x, en.y, en.z);
      en.mesh.rotation.y = Math.atan2(dx, dz);

      if (en.role === 'spot_shield' && en.shockTimer <= 0 && en.staggerTimer <= 0) {
        let bestAlly = null, bestAllyD = 16.0;
        for (let oi = 0; oi < enemies.length; oi++) {
          const other = enemies[oi];
          if (!other.alive || other === en || other.isBoss || other.hoverY > 0) continue;
          const ad = Math.hypot(other.x - en.x, other.z - en.z);
          if (ad < bestAllyD) { bestAllyD = ad; bestAlly = other; }
        }
        if (bestAlly) {
          en.tetherTargetId = bestAlly.id;
          bestAlly.maxShield = Math.max(bestAlly.maxShield, 45);
          bestAlly.shield = Math.min(bestAlly.maxShield, bestAlly.shield + 12 * dt);
          if (bestAlly.mesh?.userData?.shieldMesh) bestAlly.mesh.userData.shieldMesh.visible = bestAlly.shield > 0;
          if (pools.droneTetherPool && tetherIdx < pools.droneTetherPool.length) {
            const tb = pools.droneTetherPool[tetherIdx++];
            _origin.set(en.x, en.y + 0.05, en.z);
            _origin2.set(bestAlly.x, bestAlly.y + bestAlly.height * 0.62, bestAlly.z);
            _tmpDir.subVectors(_origin2, _origin);
            const tLen = Math.max(0.2, _tmpDir.length());
            _tmpMid.addVectors(_origin, _origin2).multiplyScalar(0.5);
            tb.mesh.position.copy(_tmpMid);
            tb.mesh.scale.set(0.038, tLen, 0.038);
            tb.mesh.quaternion.setFromUnitVectors(_upVec, _tmpDir.normalize());
            tb.mesh.visible = true;
          }
        } else {
          en.tetherTargetId = null;
        }
      }

      if (en.isBoss) {
        syncBossWeakpointsAndSalvo(en);
      }

      const rotorBroken = Boolean(en._rotorBroken);
      if (en.mesh.userData.spinPart) en.mesh.userData.spinPart.rotation.y += dt * (rotorBroken ? 10 : (en.phase2 ? 30 : 22));
      if (en.mesh.userData.tailRotor) en.mesh.userData.tailRotor.rotation.x += dt * (rotorBroken ? 12 : 26);
      if (en.mesh.userData.searchPivot) en.mesh.userData.searchPivot.rotation.z = Math.sin(tSec * 1.4) * 0.32;
      if (en.mesh.userData.strobes) {
        const stOn = (tSec * 2.2) % 1.0 < 0.34;
        const sc = stOn ? 1.35 : 0.72;
        for (let si = 0; si < en.mesh.userData.strobes.length; si++) en.mesh.userData.strobes[si].scale.setScalar(sc);
      }
      if (en.mesh.userData.legL) {
        const stride = Math.sin(simNow * 0.011 + en.x) * 0.45;
        en.mesh.userData.legL.rotation.x = stride; en.mesh.userData.legR.rotation.x = -stride;
      }
      if (en.mesh.userData.houndLegs) {
        const hl = en.mesh.userData.houndLegs;
        const g1 = Math.sin(simNow * 0.018 + en.x) * 0.58;
        const g2 = Math.sin(simNow * 0.018 + en.x + Math.PI * 0.85) * 0.58;
        hl[0].rotation.x = g1; hl[1].rotation.x = g1 * 0.85;
        hl[2].rotation.x = g2; hl[3].rotation.x = g2 * 0.85;
      }

      if (en.isBoss) {
        const anyBroken = Boolean(en._anyBroken);
        if (en.phase2 || anyBroken) {
          en.bossSmokeTimer -= dt;
          if (en.bossSmokeTimer <= 0) {
            en.bossSmokeTimer = 0.18;
            if (en.phase2) {
              _origin.set(en.x + (vfxPrng.next() - 0.5) * 2.5, en.y + 0.5, en.z);
              combatApi.spawnSmokePuffs(_origin, 1);
            }
            for (let wi = 0; wi < en.weakpoints.length; wi++) {
              const wp = en.weakpoints[wi];
              if (!wp.destroyed) continue;
              _origin.set(wp.x, wp.y, wp.z);
              combatApi.spawnSmokePuffs(_origin, 1);
              combatApi.spawnParticles(_origin, 0xff9f1c, 2, 7, 0.09, true);
            }
          }
        }
      }

      if (en.type === 'hound' && en.staggerTimer <= 0 && state.waveGraceTimer <= 0 && en.leapCooldown <= 0 && dist >= 6.0 && dist <= 15.0) {
        _origin.set(en.x, en.y + 0.85, en.z);
        if (!segmentBlockedByObstacles(_origin, _playerEye, activeSector)) {
          en.leapState = 'windup'; en.leapTimer = 0.55;
          en.leapStartX = en.x; en.leapStartY = en.y; en.leapStartZ = en.z;
          en.leapEndX = Math.max(bnd.min_x + 1.5, Math.min(bnd.max_x - 1.5, p.pos.x - nx * 1.1));
          en.leapEndZ = Math.max(bnd.min_z + 1.5, Math.min(bnd.max_z - 1.5, p.pos.z - nz * 1.1));
          continue;
        }
      }

      if (en.telegraphTimer > 0) {
        en.telegraphTimer -= dt;
        _origin.set(en.x, en.y + (en.isBoss ? -0.5 : (en.type === 'hound' ? 0.85 : 1.3)), en.z);
        const flicker = en.telegraphTimer < 0.18 ? (Math.sin(tSec * 55) > 0 ? 0.95 : 0.35) : 0.72;
        const leftBroken = Boolean(en._leftBroken);
        const rightBroken = Boolean(en._rightBroken);
        const chinBroken = Boolean(en._chinBroken);
        const sideCount = en.isBoss ? ((!leftBroken ? 1 : 0) + (!rightBroken ? 1 : 0)) : 1;
        const loopCount = Math.max(1, sideCount);
        for (let bi = 0; bi < loopCount; bi++) {
          if (tbIdx >= pools.telegraphBeamPool.length) break;
          const tb = pools.telegraphBeamPool[tbIdx++];
          if (en.isBoss) {
            const sideOff = sideCount === 0 ? 0 : (sideCount === 2 ? (bi === 0 ? -3.3 : 3.3) : (!leftBroken ? -3.3 : 3.3));
            _origin2.set(en.x + Math.cos(en.mesh.rotation.y) * sideOff, en.y - 0.4, en.z - Math.sin(en.mesh.rotation.y) * sideOff);
          } else _origin2.copy(_origin);
          _tmpDir.subVectors(_playerEye, _origin2);
          const bLen = Math.max(0.5, _tmpDir.length());
          _tmpMid.addVectors(_origin2, _playerEye).multiplyScalar(0.5);
          tb.mat.opacity = flicker;
          tb.mesh.position.copy(_tmpMid);
          tb.mesh.scale.set(en.isBoss ? 1.5 : 1.0, bLen, en.isBoss ? 1.5 : 1.0);
          tb.mesh.quaternion.setFromUnitVectors(_upVec, _tmpDir.normalize());
          tb.mesh.visible = true;
        }
        if (en.telegraphTimer <= 0) {
          const baseInt = en.isBoss ? en.salvoRate : en.fireInt;
          en.fireTimer = baseInt * empDebuffMult * (0.9 + simPrng.next() * 0.35);
          if (!segmentBlockedByObstacles(_origin, _playerEye, activeSector)) {
            const salvoCount = en.isBoss ? en.salvoCount : 1;
            const spread = en.isBoss ? ((en.phase2 ? 0.12 : 0.085) + (chinBroken ? 0.05 : 0)) : 0.09;
            const boltCol = en.isBoss ? (en.bossPhase >= 3 ? 0xff2a20 : (en.phase2 ? 0xff3b30 : 0xf97316)) : (en.type === 'hound' ? 0xfbbf24 : 0xff453a);
            const boltSpd = en.isBoss ? (en.phase2 ? 25 : 23) : 19;
            const rawBoltDmg = en.isBoss && en.phase2 ? 7 : en.dmg;
            const boltDmg = chinBroken ? Math.max(4, rawBoltDmg - 3) : rawBoltDmg;
            for (let si = 0; si < salvoCount; si++) {
              _pDir.subVectors(_playerEye, _origin).normalize();
              _pDir.x += (simPrng.next() - 0.5) * spread;
              _pDir.y += (simPrng.next() - 0.5) * spread * 0.65;
              _pDir.z += (simPrng.next() - 0.5) * spread;
              _pDir.normalize();
              spawnEnemyBolt(_origin, _pDir, boltSpd, boltCol, en.isBoss, boltDmg);
            }
          }
        }
      } else {
        en.fireTimer -= dt;
        if (state.waveGraceTimer <= 0 && en.staggerTimer <= 0 && en.fireTimer <= 0 && dist < 44) {
          _origin.set(en.x, en.y + (en.isBoss ? -0.5 : (en.type === 'hound' ? 0.85 : 1.3)), en.z);
          if (!segmentBlockedByObstacles(_origin, _playerEye, activeSector)) {
            en.telegraphMax = en.isBoss ? 0.85 : 0.55;
            en.telegraphTimer = en.telegraphMax;
          } else {
            en.fireTimer = 0.4;
          }
        }
      }
    }

    // Update Projectiles (Player Grenades, Parried Bolts, Enemy Bolts)
    const projectiles = state.projectiles;
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const pr = projectiles[i];
      pr.life -= dt;
      pr.vel.y -= pr.gravity * dt;
      const pos = pr.isBoltInst ? pr.pos : pr.mesh.position;
      pos.addScaledVector(pr.vel, dt);
      let remove = pr.life <= 0;

      if (!pr.fromPlayer) {
        const vis = pos.distanceToSquared(camera.position) > 2.25;
        if (pr.isBoltInst) pr.visible = vis;
        else pr.mesh.visible = vis;
      }
      if (pos.y <= fy + 0.1 || pos.x < bnd.min_x || pos.x > bnd.max_x || pos.z < bnd.min_z || pos.z > bnd.max_z) {
        remove = true;
      } else {
        for (let bi = 0; bi < activeSector.obstacles.length; bi++) {
          const b = activeSector.obstacles[bi];
          if (!b.active) continue;
          if (pos.x > b.minX && pos.x < b.maxX && pos.y > b.minY && pos.y < b.maxY && pos.z > b.minZ && pos.z < b.maxZ) {
            remove = true;
            break;
          }
        }
      }

      if (pr.fromPlayer) {
        for (let ei = 0; ei < enemies.length; ei++) {
          const en = enemies[ei];
          if (en.alive && Math.hypot(pos.x - en.x, pos.y - (en.y + en.height * 0.5), pos.z - en.z) < en.radius + 0.55) {
            remove = true;
            if (pr.parried) {
              combatApi.damageEnemy(en, pr.damage, false, pos, activeSector, { element: 'kinetic' });
            }
            break;
          }
        }
        if (remove && !pr.parried) {
          _tmpV1.copy(pos);
          combatApi.triggerExplosion(_tmpV1, pr.splash, pr.damage, pr.element || 'fire', activeSector);
        }
      } else {
        // Active 0.26s Parry window deflects incoming bolts
        if (!remove && p.parrying) {
          _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
          const distEye = pos.distanceTo(_playerEye);
          const distBody = Math.hypot(pos.x - p.pos.x, pos.y - (p.pos.y + 1.0), pos.z - p.pos.z);
          _tmpDir.subVectors(pos, _playerEye).normalize();
          const inFront = distEye <= 3.2 && _fwd.dot(_tmpDir) > 0.15;
          if (inFront || distEye <= 2.2 || distBody <= 2.2) {
            pr.fromPlayer = true;
            pr.parried = true;
            pr.damage = Math.max(45, (pr.damage || 10) * 3.0);
            pr.vel.copy(_fwd).multiplyScalar(32.0);
            pr.life = 2.5;
            if (pr.isBoltInst) {
              pr.color = 0x38bdf8;
              pr.quat.setFromUnitVectors(_upVec, _fwd);
              pr.visible = true;
            } else {
              if (pr.poolSlot?.mat) pr.poolSlot.mat.color.setHex(0x38bdf8);
              if (pr.poolSlot?.mesh) pr.poolSlot.mesh.quaternion.setFromUnitVectors(_upVec, _fwd);
              pr.mesh.visible = true;
            }
            p.parriedCount = (p.parriedCount || 0) + 1;
            state.score += 100;
            sfx?.playMobility?.('parry');
            renderPipeline.acquireDynamicLight({ pos, color: 0x38bdf8, intensity: 72, distance: 18, duration: 0.22, priority: 2, flashBoost: 1.2 });
            combatApi.spawnParticles(pos, 0x38bdf8, 8, 9, 0.09, true);
            combatApi.spawnDamagePop(pos, 'PARRY!', 'emp');
            combatApi.pushKillFeed('近战弹反 +100!', 'emp');
            combatApi.updateHud();
            continue;
          }
        }
        // Holo-Barrier intercepts enemy bolts
        if (!remove && p.holoBarrierTimer > 0 && pos.distanceTo(p.holoBarrierPos) < 1.65) {
          remove = true;
          combatApi.spawnParticles(pos, 0x38bdf8, 5, 7, 0.08, true);
        } else if (!remove && p.invulnTimer <= 0 && Math.hypot(pos.x - p.pos.x, pos.y - (p.pos.y + 1.0), pos.z - p.pos.z) < 0.72) {
          remove = true;
          combatApi.applyDamageToPlayer(pr.damage, pos);
        }
      }

      if (remove) {
        if (pr.isBoltInst) { pr.life = 0; }
        else if (pr.poolSlot) { pr.poolSlot.inUse = false; pr.mesh.visible = false; }
        else dynamicGroup.remove(pr.mesh);
        projectiles.splice(i, 1);
      }
    }
  }

  return {
    ENEMY_TYPES,
    buildEnemyMesh,
    findSafeSpawnPoint,
    spawnWave,
    relocateEnemiesToSector,
    syncBossWeakpointsAndSalvo,
    updateEnemiesAndProjectiles,
  };
}
