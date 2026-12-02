// ============================================================================
// MODULE 3: 3-BIOME MULTI-FLOOR WORLD, FBM CLIFFS, DESTRUCTIBLES & 3D COLLISION
// ============================================================================
import * as THREE from 'three';

export function batchGroupMeshes(root, minCount = 2, skipFn = null) {
  root.traverse((node) => {
    if (node.isMesh && node.geometry && node.material && !Array.isArray(node.material)) {
      const targetMat = node.material.userData?.__vcolTarget;
      if (targetMat) {
        const col = node.material.color;
        if (!node.geometry.attributes.color) {
          const g = node.geometry.clone();
          const cnt = g.attributes.position.count;
          const arr = new Float32Array(cnt * 3);
          for (let i = 0; i < cnt; i++) {
            arr[i * 3] = col.r;
            arr[i * 3 + 1] = col.g;
            arr[i * 3 + 2] = col.b;
          }
          g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
          if (!node.geometry.userData?.__sharedGeo) node.geometry.dispose();
          node.geometry = g;
        }
        node.material = targetMat;
      }
    }
  });
  root.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const walk = (node) => {
    if (skipFn && skipFn(node)) return;
    if (node.isMesh && node.geometry && node.material && !Array.isArray(node.material)) {
      const mat = node.material;
      if (!mat.wireframe) {
        const key = `${mat.uuid}|${node.castShadow ? 1 : 0}|${node.receiveShadow ? 1 : 0}`;
        let list = buckets.get(key);
        if (!list) { list = []; buckets.set(key, list); }
        list.push(node);
      }
    }
    const ch = node.children;
    for (let i = 0; i < ch.length; i++) walk(ch[i]);
  };
  walk(root);

  const relMat = new THREE.Matrix4();
  const normMat = new THREE.Matrix3();
  const vTmp = new THREE.Vector3();
  for (const list of buckets.values()) {
    if (list.length < minCount) continue;
    const first = list[0];
    const parts = [];
    let allHaveUv = true;
    let allHaveColor = true;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) allHaveUv = false;
      if (!g.attributes.color) allHaveColor = false;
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
      parts.push(g);
    }
    let totalVerts = 0;
    for (let i = 0; i < parts.length; i++) totalVerts += parts[i].attributes.position.count;
    const posArr = new Float32Array(totalVerts * 3);
    const normArr = new Float32Array(totalVerts * 3);
    const uvArr = allHaveUv ? new Float32Array(totalVerts * 2) : null;
    const colArr = allHaveColor ? new Float32Array(totalVerts * 3) : null;
    let vOff = 0;
    for (let i = 0; i < parts.length; i++) {
      const g = parts[i];
      const cnt = g.attributes.position.count;
      const pA = g.attributes.position, nA = g.attributes.normal;
      const uA = allHaveUv ? g.attributes.uv : null;
      const cA = allHaveColor ? g.attributes.color : null;
      for (let k = 0; k < cnt; k++) {
        const idx3 = (vOff + k) * 3;
        posArr[idx3] = pA.getX(k); posArr[idx3 + 1] = pA.getY(k); posArr[idx3 + 2] = pA.getZ(k);
        normArr[idx3] = nA.getX(k); normArr[idx3 + 1] = nA.getY(k); normArr[idx3 + 2] = nA.getZ(k);
        if (uvArr && uA) { const idx2 = (vOff + k) * 2; uvArr[idx2] = uA.getX(k); uvArr[idx2 + 1] = uA.getY(k); }
        if (colArr && cA) { colArr[idx3] = cA.getX(k); colArr[idx3 + 1] = cA.getY(k); colArr[idx3 + 2] = cA.getZ(k); }
      }
      vOff += cnt;
      g.dispose();
    }
    const mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    mergedGeo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    if (uvArr) mergedGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    if (colArr) mergedGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    mergedGeo.computeBoundingSphere();
    const mergedMesh = new THREE.Mesh(mergedGeo, first.material);
    mergedMesh.castShadow = first.castShadow;
    mergedMesh.receiveShadow = first.receiveShadow;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      while (m.children.length > 0) root.attach(m.children[0]);
      if (m.parent) m.parent.remove(m);
      if (!m.geometry.userData?.__sharedGeo) m.geometry.dispose();
    }
    root.add(mergedMesh);
  }
}

export function rampHeightAt(r, x, z) {
  const uRaw = r.axis === 'z'
    ? (z - r.minZ) / Math.max(1e-4, r.maxZ - r.minZ)
    : (x - r.minX) / Math.max(1e-4, r.maxX - r.minX);
  const u = Math.max(0, Math.min(1, r.dir === 1 ? uRaw : 1 - uRaw));
  return r.y0 + (r.y1 - r.y0) * u;
}

export function segmentIntersectsAabb3D(p0, p1, b) {
  let t0 = 0, t1 = 1;
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  const checks = [
    [dx, p0.x, b.minX, b.maxX],
    [dy, p0.y, b.minY, b.maxY],
    [dz, p0.z, b.minZ, b.maxZ],
  ];
  for (let i = 0; i < 3; i++) {
    const [d, o, mn, mx] = checks[i];
    if (Math.abs(d) < 1e-8) {
      if (o < mn || o > mx) return false;
    } else {
      const inv = 1 / d;
      let ta = (mn - o) * inv;
      let tb = (mx - o) * inv;
      if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return false;
    }
  }
  return true;
}

export function hasHeadroom(x, baseY, z, radius, targetHeight, sector, ignoreBox = null) {
  const minY = baseY + 0.05;
  const maxY = baseY + targetHeight;
  const ceilY = sector.bounds?.ceiling_y;
  if (ceilY !== null && ceilY !== undefined && maxY > ceilY - 0.02) {
    return false;
  }
  const ramps = sector.ramps || [];
  for (let i = 0; i < ramps.length; i++) {
    const r = ramps[i];
    if (
      x >= r.minX - radius * 0.4 && x <= r.maxX + radius * 0.4 &&
      z >= r.minZ - radius * 0.4 && z <= r.maxZ + radius * 0.4
    ) {
      const ySurf = rampHeightAt(r, x, z);
      const yUnder = ySurf - r.thickness;
      if (baseY < ySurf - 0.05 && maxY > yUnder - 0.02) {
        return false;
      }
    }
  }
  const obs = sector.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const b = obs[i];
    if (!b.active || b === ignoreBox) continue;
    if (maxY <= b.minY + 0.02 || minY >= b.maxY - 0.02) continue;
    const cx = Math.max(b.minX, Math.min(x, b.maxX));
    const cz = Math.max(b.minZ, Math.min(z, b.maxZ));
    if ((x - cx) * (x - cx) + (z - cz) * (z - cz) < (radius - 0.02) * (radius - 0.02)) {
      return false;
    }
  }
  return true;
}

export function resolveEntityCollision3D(pos, prevY, velOrY, radius, height, sector, options = null) {
  let grounded = false;
  const hasVelObj = typeof velOrY === 'object' && velOrY !== null;
  let velY = hasVelObj ? velOrY.y : (Number(velOrY) || 0);
  const floorY = sector.bounds.floor_y;
  const rampSnapUp = options?.sliding ? 0.30 : 0.55;

  if (pos.y <= floorY) {
    pos.y = floorY;
    if (velY < 0) velY = 0;
    grounded = true;
  }

  const ceilingY = sector.bounds.ceiling_y;
  if (ceilingY !== null && ceilingY !== undefined && pos.y + height > ceilingY) {
    pos.y = ceilingY - height;
    if (velY > 0) velY = 0;
  }

  for (let iter = 0; iter < 3; iter++) {
    // 1. Inclined Ramps & Stairs
    const ramps = sector.ramps;
    for (let ri = 0; ri < ramps.length; ri++) {
      const r = ramps[ri];
      if (
        pos.x + radius * 0.45 > r.minX && pos.x - radius * 0.45 < r.maxX &&
        pos.z + radius * 0.45 > r.minZ && pos.z - radius * 0.45 < r.maxZ
      ) {
        const ySurf = rampHeightAt(r, pos.x, pos.z);
        const yUnder = ySurf - r.thickness;
        if (prevY >= ySurf - rampSnapUp && pos.y <= ySurf + 0.12 && velY <= 2.8) {
          pos.y = ySurf;
          if (velY < 0) velY = 0;
          grounded = true;
        } else if (prevY + height <= yUnder + 0.14 && pos.y + height > yUnder && velY > 0) {
          pos.y = yUnder - height;
          velY = 0;
        }
      }
    }

    // 2. Solid AABBs (Static Obstacles, Platforms, Active Destructibles)
    const obs = sector.obstacles;
    for (let bi = 0; bi < obs.length; bi++) {
      const b = obs[bi];
      if (!b.active) continue;
      const inXZ = pos.x + radius > b.minX && pos.x - radius < b.maxX && pos.z + radius > b.minZ && pos.z - radius < b.maxZ;
      if (inXZ && prevY >= b.maxY - 0.22 && pos.y <= b.maxY + 0.04 && velY <= 0.5) {
        pos.y = b.maxY;
        if (velY < 0) velY = 0;
        grounded = true;
        continue;
      }
      if (inXZ && prevY + height <= b.minY + 0.16 && pos.y + height > b.minY && velY > 0) {
        pos.y = b.minY - height;
        velY = 0;
        continue;
      }
      if (
        inXZ && b.maxY > pos.y && (b.maxY - pos.y) <= 0.42 && velY <= 0.8 &&
        hasHeadroom(pos.x, b.maxY, pos.z, radius, height, sector, b)
      ) {
        pos.y = b.maxY;
        if (velY < 0) velY = 0;
        grounded = true;
        continue;
      }
      if (pos.y + height <= b.minY + 0.02 || pos.y >= b.maxY - 0.02) continue;

      const cx = Math.max(b.minX, Math.min(pos.x, b.maxX));
      const cz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
      const dx = pos.x - cx, dz = pos.z - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq < radius * radius) {
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const push = (radius - dist) + 0.002;
          pos.x += (dx / dist) * push;
          pos.z += (dz / dist) * push;
        } else {
          const penL = Math.abs(pos.x - b.minX), penR = Math.abs(b.maxX - pos.x);
          const penT = Math.abs(pos.z - b.minZ), penB = Math.abs(b.maxZ - pos.z);
          const m = Math.min(penL, penR, penT, penB);
          if (m === penL) pos.x = b.minX - radius - 0.002;
          else if (m === penR) pos.x = b.maxX + radius + 0.002;
          else if (m === penT) pos.z = b.minZ - radius - 0.002;
          else pos.z = b.maxZ + radius + 0.002;
        }
      }
    }

    pos.x = Math.max(sector.bounds.min_x + radius + 0.02, Math.min(sector.bounds.max_x - radius - 0.02, pos.x));
    pos.z = Math.max(sector.bounds.min_z + radius + 0.02, Math.min(sector.bounds.max_z - radius - 0.02, pos.z));
  }

  if (hasVelObj) velOrY.y = velY;
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
    pos.set(...sector.player_spawn);
  }
  return grounded;
}

export function getFloorHeightAt(x, z, curY, sector) {
  let best = sector.bounds.floor_y;
  for (let i = 0; i < sector.ramps.length; i++) {
    const r = sector.ramps[i];
    if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) {
      const ys = rampHeightAt(r, x, z);
      if (ys <= curY + 0.65 && ys > best) best = ys;
    }
  }
  for (let i = 0; i < sector.obstacles.length; i++) {
    const b = sector.obstacles[i];
    if (!b.active || !b.walkableTop) continue;
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
      if (b.maxY <= curY + 0.65 && b.maxY > best) best = b.maxY;
    }
  }
  return best;
}

export function segmentBlockedByObstacles(p0, p1, sector) {
  const obs = sector.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const b = obs[i];
    if (!b.active) continue;
    if (segmentIntersectsAabb3D(p0, p1, b)) return true;
  }
  return false;
}

export function buildWorldFromBiome({ scene, biome, renderPipeline, worldPrng, dynamicGroup }) {
  const {
    sharedTextures, regGeo, regMat, createVolumetricConeMaterial,
    empSpireConeMat, makeCorrugatedMetalTex, wetUniforms,
  } = renderPipeline;
  const {
    brushedRoughTex, rockNormalTex, rockRoughTex, concreteNormalTex, concreteRoughTex,
    wallNormalTex, wallRoughTex, corrugatedNormalTex, corrugatedRoughTex,
    humveeArmorTex, hazardTex, burlapTex, perimeterWallTex,
    helipadTex, wetTarmacMat, wetReactorMat, wetHelipadMat,
  } = sharedTextures;

  const sharedFlatStdMat = regMat(new THREE.MeshLambertMaterial({ vertexColors: true }));
  const sharedFlatBasicMat = regMat(new THREE.MeshBasicMaterial({ vertexColors: true }));
  const tagVCol = (mat, targetMat) => { mat.userData.__vcolTarget = targetMat; return mat; };

  const colliderMat = regMat(new THREE.MeshBasicMaterial({ visible: false }));
  const wallMat = regMat(new THREE.MeshLambertMaterial({ map: perimeterWallTex }));
  const plainWallMat = tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x525d6d })), sharedFlatStdMat);
  const stripeMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.55 })), sharedFlatStdMat);
  const fenceSteel = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x2b3442, roughness: 0.45, metalness: 0.72 })), sharedFlatStdMat);
  const sodiumBulbMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0xffb347 })), sharedFlatBasicMat);
  const sodiumConeMat = regMat(createVolumetricConeMaterial(0xff9b38, 0.13));
  const strobeRedMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0xff2d20 })), sharedFlatBasicMat);
  const watchWinMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0xffa640 })), sharedFlatBasicMat);
  const rwyPostMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x263140, roughness: 0.55, metalness: 0.65 })), sharedFlatStdMat);
  const rwyAmberMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0xffaa2b })), sharedFlatBasicMat);
  const rwyCyanMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 })), sharedFlatBasicMat);
  const cCornerMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x1a212b, roughness: 0.38, metalness: 0.82 })), sharedFlatStdMat);
  const cRodMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x8a97a8, roughness: 0.28, metalness: 0.90 })), sharedFlatStdMat);
  const bagMat = regMat(new THREE.MeshLambertMaterial({ map: burlapTex }));
  const hazardMat = regMat(new THREE.MeshLambertMaterial({ map: hazardTex }));
  const glassMat = regMat(new THREE.MeshStandardMaterial({
    color: 0x38bdf8, roughness: 0.08, metalness: 0.15, transparent: true, opacity: 0.42,
  }));
  const concreteMat = regMat(new THREE.MeshLambertMaterial({ color: 0x64748b }));
  const concreteDamagedMat = regMat(new THREE.MeshLambertMaterial({ color: 0x3b4452 }));
  const crackMat = regMat(new THREE.MeshBasicMaterial({ color: 0x111827 }));
  const catwalkMat = tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x3b495e })), sharedFlatStdMat);
  const railMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.78 })), sharedFlatStdMat);
  const jumpPadMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 })), sharedFlatBasicMat);
  const anchorMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x22d3ee })), sharedFlatBasicMat);
  const gateRingMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x34d399 })), sharedFlatBasicMat);
  const helipadDeckMat = regMat(new THREE.MeshLambertMaterial({ map: helipadTex.map }));
  const laserBeamMat = regMat(new THREE.MeshBasicMaterial({ color: 0xff2d20, transparent: true, opacity: 0.82 }));
  const coolantGlowMat = regMat(new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.65 }));

  const ribMatCache = new Map();
  const getRibMat = (col) => {
    let m = ribMatCache.get(col);
    if (!m) { m = regMat(new THREE.MeshStandardMaterial({ color: col, roughness: 0.44, metalness: 0.60 })); ribMatCache.set(col, m); }
    return m;
  };
  const towerMatCache = new Map();
  const getTowerMat = (colHex, label) => {
    const key = `${colHex}_${label}`;
    let m = towerMatCache.get(key);
    if (!m) {
      const tex = makeCorrugatedMetalTex(colHex, label);
      m = regMat(new THREE.MeshLambertMaterial({ map: tex }));
      towerMatCache.set(key, m);
    }
    return m;
  };
  const pillarMatCache = new Map();
  const getPillarMat = (colHex) => {
    let m = pillarMatCache.get(colHex);
    if (!m) {
      m = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: colHex, roughness: 0.42, metalness: 0.72 })), sharedFlatStdMat);
      pillarMatCache.set(colHex, m);
    }
    return m;
  };
  const containerMatCache = new Map();
  const getContainerMat = (colHex, label) => {
    const key = `${colHex}_${label}`;
    let m = containerMatCache.get(key);
    if (!m) {
      const tex = makeCorrugatedMetalTex(colHex, label);
      m = regMat(new THREE.MeshLambertMaterial({ map: tex }));
      containerMatCache.set(key, m);
    }
    return m;
  };
  const hangarCorrugatedMat = regMat(new THREE.MeshLambertMaterial({
    map: makeCorrugatedMetalTex(0x3a4350, ''), side: THREE.DoubleSide,
  }));
  const jeepTanMat = regMat(new THREE.MeshLambertMaterial({ map: humveeArmorTex }));
  const jeepTrimMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x222730, roughness: 0.58, metalness: 0.56 })), sharedFlatStdMat);
  const jeepTireMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x101318, roughness: 0.90 })), sharedFlatStdMat);
  const jetStealthMat = tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x4b5563 })), sharedFlatStdMat);
  const jetCanopyMat = regMat(new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.06, metalness: 0.92, emissive: 0x451a03, emissiveIntensity: 0.45 }));
  const towerGlassMat = tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x52c4ff })), sharedFlatBasicMat);
  const towerMastMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.48 })), sharedFlatStdMat);
  const towerDishMat = tagVCol(regMat(new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.36, metalness: 0.65 })), sharedFlatStdMat);

  // Shared entity geometries for canisters, relays, pickups
  const CANISTER_GEO = {
    body: regGeo(new THREE.CylinderGeometry(0.42, 0.42, 1.24, 16)),
    band: regGeo(new THREE.CylinderGeometry(0.435, 0.435, 0.22, 16)),
    rim: regGeo(new THREE.TorusGeometry(0.42, 0.035, 8, 16)),
  };
  const CANISTER_MATS = {
    explosive_canister: {
      body: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0xdc2626 })), sharedFlatStdMat),
      band: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0xeab308 })), sharedFlatStdMat),
      rim: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x450a0a })), sharedFlatStdMat),
    },
    cryo_canister: {
      body: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x0ea5e9 })), sharedFlatStdMat),
      band: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0xe0f2fe })), sharedFlatStdMat),
      rim: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x0c4a6e })), sharedFlatStdMat),
    },
    plasma_canister: {
      body: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x9333ea })), sharedFlatStdMat),
      band: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x38bdf8 })), sharedFlatStdMat),
      rim: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x3b0764 })), sharedFlatStdMat),
    },
  };

  const RELAY_MAT = {
    darkSteel: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x2b3749 })), sharedFlatStdMat),
    cyanCore: tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 })), sharedFlatBasicMat),
    dish: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x8fa0b8 })), sharedFlatStdMat),
    hit: regMat(new THREE.MeshBasicMaterial({ visible: false })),
  };
  const RELAY_GEO = {
    plinth: regGeo(new THREE.BoxGeometry(1.6, 1.0, 1.6)),
    core: regGeo(new THREE.CylinderGeometry(0.42, 0.46, 0.92, 12)),
    leg: regGeo(new THREE.CylinderGeometry(0.055, 0.085, 2.9, 6)),
    dish: regGeo(new THREE.CylinderGeometry(0.92, 0.25, 0.34, 14)),
    beacon: regGeo(new THREE.SphereGeometry(0.24, 12, 10)),
    holoRing: regGeo(new THREE.TorusGeometry(0.84, 0.042, 8, 22)),
    beam: regGeo(new THREE.CylinderGeometry(0.18, 0.75, 11.0, 12, 1, true)),
    hitCyl: regGeo(new THREE.CylinderGeometry(0.90, 0.94, 4.0, 10)),
  };

  const PICKUP_MAT = {
    medBox: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0xcbd5e1 })), sharedFlatStdMat),
    ammoBox: tagVCol(regMat(new THREE.MeshLambertMaterial({ color: 0x3f5734 })), sharedFlatStdMat),
    medGlow: tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0x22c55e })), sharedFlatBasicMat),
    ammoGlow: tagVCol(regMat(new THREE.MeshBasicMaterial({ color: 0xfbbf24 })), sharedFlatBasicMat),
  };
  const PICKUP_GEO = {
    box: regGeo(new THREE.BoxGeometry(0.85, 0.52, 0.65)),
    medBar: regGeo(new THREE.BoxGeometry(0.44, 0.14, 0.16)),
    ammoBar: regGeo(new THREE.BoxGeometry(0.52, 0.14, 0.16)),
    medCross: regGeo(new THREE.BoxGeometry(0.16, 0.14, 0.44)),
  };

  // CPU 4-octave FBM noise for rugged coastal cliffs (zero runtime cost!)
  function hash2Cpu(ix, iz) {
    const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }
  function vnoiseCpu(x, z) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2Cpu(ix, iz), b = hash2Cpu(ix + 1, iz);
    const c = hash2Cpu(ix, iz + 1), d = hash2Cpu(ix + 1, iz + 1);
    return (a + (b - a) * ux) + (c - a + (a - b - c + d) * ux) * uz;
  }
  function fbm2Cpu(x, z, octaves = 4) {
    let val = 0, amp = 0.52, freq = 1.0;
    for (let o = 0; o < octaves; o++) {
      val += amp * vnoiseCpu(x * freq, z * freq);
      freq *= 2.08;
      amp *= 0.5;
    }
    return val;
  }

  const worldRoot = new THREE.Group();
  worldRoot.matrixAutoUpdate = false;
  worldRoot.updateMatrixWorld = function (force) {
    if (force) { THREE.Group.prototype.updateMatrixWorld.call(this, true); return; }
    for (let i = 0; i < this.children.length; i++) {
      const ch = this.children[i];
      if (ch.visible) ch.updateMatrixWorld(false);
    }
  };
  scene.add(worldRoot);

  // Build shared exterior coastal cliffs + ocean + harbor beacons (skipped when all sectors are indoor_enclosed)
  const allIndoor = biome.sectors.every((s) => Boolean(s.atmosphere_override?.indoor_enclosed));
  const exteriorGroup = new THREE.Group();
  worldRoot.add(exteriorGroup);
  const beaconLights = [];
  let lighthousePivot = null;
  if (!allIndoor) {
    const cliffLowHex = Number(biome.aesthetic.cliff_palette?.low_hex || 0x2b3e58);
    const cliffHighHex = Number(biome.aesthetic.cliff_palette?.high_hex || 0x111926);
    const coastGround = new THREE.Mesh(
      new THREE.PlaneGeometry(620, 620),
      new THREE.MeshLambertMaterial({ color: new THREE.Color(cliffLowHex).multiplyScalar(0.65) })
    );
    coastGround.rotation.x = -Math.PI / 2;
    coastGround.position.set(0, -0.18, -40);
    exteriorGroup.add(coastGround);

    if (biome.aesthetic.cliff_palette.ocean_enabled) {
      const ocean = new THREE.Mesh(
        new THREE.PlaneGeometry(620, 260),
        new THREE.MeshLambertMaterial({ color: Number(biome.aesthetic.cliff_palette.ocean_hex) })
      );
      ocean.rotation.x = -Math.PI / 2;
      ocean.position.set(0, -0.10, -185);
      exteriorGroup.add(ocean);
    }

    // Multi-Octave Ridged-Multifractal Coastal Cliffs (Lambert vertexColors LOD)
    const cliffMat = regMat(new THREE.MeshLambertMaterial({
      vertexColors: true,
    }));
    const cBaseLow = new THREE.Color(cliffLowHex);
    const cBaseHigh = new THREE.Color(cliffHighHex);
    const ridgeLayers = [
      { rIn: 94, rOut: 155, segT: 32, segR: 3, baseH: 14, mult: 1.0, seed: 1.2 },
      { rIn: 148, rOut: 235, segT: 28, segR: 3, baseH: 26, mult: 1.08, seed: 4.8 },
      { rIn: 225, rOut: 320, segT: 24, segR: 2, baseH: 39, mult: 1.15, seed: 8.7 },
    ];
    for (const L of ridgeLayers) {
      const geo = new THREE.RingGeometry(L.rIn, L.rOut, L.segT, L.segR);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      const cols = new Float32Array(pos.count * 3);
      const cLow = cBaseLow.clone().multiplyScalar(L.mult);
      const cHigh = cBaseHigh.clone().multiplyScalar(L.mult);
      const cTmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z), ang = Math.atan2(z, x);
        const profile = Math.sin(Math.max(0, Math.min(1, (r - L.rIn) / (L.rOut - L.rIn))) * Math.PI);
        const f = fbm2Cpu(x * 0.022 + L.seed, z * 0.022 - L.seed, 4);
        const ridged = 1.0 - Math.abs(vnoiseCpu(x * 0.048 - L.seed, z * 0.048 + L.seed) * 2.0 - 1.0);
        const rawH = L.baseH * (0.38 + f * 1.15 + ridged * ridged * 0.65);
        const strataH = rawH * 0.74 + Math.floor(rawH * 0.25) * 4.0 * 0.26;
        const oceanDip = Math.max(0.08, 1.0 - Math.exp(-Math.pow(ang + 2.15, 2) * 3.0) * 0.92);
        const s3Clear = Math.hypot(x, z + 118) < 58 ? 0.15 : 1.0;
        const y = Math.max(-0.4, profile * strataH * oceanDip * s3Clear);
        pos.setY(i, y);
        const hNorm = Math.max(0, Math.min(1, y / (L.baseH * 1.4)));
        cTmp.copy(cLow).lerp(cHigh, Math.pow(hNorm, 0.8));
        cols[i * 3] = cTmp.r; cols[i * 3 + 1] = cTmp.g; cols[i * 3 + 2] = cTmp.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, cliffMat);
      m.position.set(0, 0, -25);
      exteriorGroup.add(m);
    }

    // Harbor Beacon Pylons + Distant Harbor Light Clusters + Lighthouse Sweep
    const harborPylons = [[-68, -160], [-36, -182], [28, -178], [72, -162], [-96, -135], [98, -138], [-116, -174], [114, -182]];
    const extBeaconGroup = new THREE.Group();
    const harborSkip = new Set([extBeaconGroup]);
    exteriorGroup.add(extBeaconGroup);
    for (let i = 0; i < harborPylons.length; i++) {
      const [hx, hz] = harborPylons[i];
      const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.65, 7.5, 8), fenceSteel);
      pylon.position.set(hx, 3.6, hz);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 8), i % 2 === 0 ? strobeRedMat : rwyAmberMat);
      bulb.position.set(hx, 7.7, hz);
      extBeaconGroup.add(bulb);
      exteriorGroup.add(pylon);
    }
    batchGroupMeshes(extBeaconGroup, 2);
    beaconLights.push(extBeaconGroup);
    lighthousePivot = new THREE.Group();
    lighthousePivot.position.set(-108, 12.0, -192);
    const lhTower = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.4, 14.0, 10), fenceSteel);
    lhTower.position.set(-108, 6.0, -192);
    const lhBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.85, 10, 8), rwyAmberMat);
    const lhSweep = new THREE.Mesh(new THREE.ConeGeometry(7.0, 56.0, 16, 1, true), createVolumetricConeMaterial(0xffb347, 0.18));
    lhSweep.rotation.z = Math.PI / 2;
    lhSweep.position.set(28.0, 0, 0);
    lighthousePivot.add(lhBeacon, lhSweep);
    harborSkip.add(lighthousePivot);
    exteriorGroup.add(lhTower, lighthousePivot);
    batchGroupMeshes(exteriorGroup, 2, (node) => harborSkip.has(node));
    exteriorGroup.updateMatrixWorld(true);
    exteriorGroup.traverse((n) => {
      if (n === lighthousePivot || lighthousePivot.children.includes(n)) return;
      n.matrixAutoUpdate = false;
    });
    exteriorGroup.updateMatrixWorld = function (force) {
      if (force) {
        THREE.Group.prototype.updateMatrixWorld.call(this, true);
        return;
      }
      if (lighthousePivot) lighthousePivot.updateMatrixWorld(false);
    };
  } else {
    exteriorGroup.visible = false;
  }

  const sectorStates = new Map();
  let radarDishGroup = null;
  const orbitalDishGroups = [];

  for (const sDef of biome.sectors) {
    const sGroup = new THREE.Group();
    const staticGroup = new THREE.Group();
    const entityGroup = new THREE.Group();
    sGroup.add(staticGroup, entityGroup);
    worldRoot.add(sGroup);

    const b = sDef.bounds;
    const w = b.max_x - b.min_x;
    const d = b.max_z - b.min_z;
    const cx = (b.min_x + b.max_x) * 0.5;
    const cz = (b.min_z + b.max_z) * 0.5;
    const fy = b.floor_y;

    const obstacles = [];
    const platforms = [];
    const ramps = [];
    const jumpPads = [];
    const grappleAnchors = [];
    const destructibles = [];
    const barrels = [];
    const puddles = [];
    const hazards = [];
    const relays = [];
    const pickups = [];
    const worldColliders = [];
    const secBeaconGroup = new THREE.Group();
    staticGroup.add(secBeaconGroup);
    const skipBatch = new Set([secBeaconGroup]);
    const secAnimNodes = [];
    const secAnimSet = new Set();

    // Floor Slab
    const floorMat = sDef.biome_archetype === 'emp_reactor_vault'
      ? wetReactorMat
      : (sDef.biome_archetype === 'rooftop_uplinks' ? wetHelipadMat : wetTarmacMat);
    const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(cx, fy, cz);
    floorMesh.receiveShadow = true;
    staticGroup.add(floorMesh);

    const floorCol = new THREE.Mesh(new THREE.BoxGeometry(w + 4, 0.4, d + 4), colliderMat);
    floorCol.position.set(cx, fy - 0.2, cz);
    floorCol.updateMatrixWorld(true);
    worldColliders.push(floorCol);

    // Elevated cliff pedestal base + steel buttresses beneath elevated rooftop arenas
    if (fy > 1.0) {
      const pedH = fy - 0.15;
      const cliffPedestal = new THREE.Mesh(
        new THREE.BoxGeometry(w + 2, pedH, d + 2),
        new THREE.MeshLambertMaterial({ color: 0x222c3a })
      );
      cliffPedestal.position.set(cx, pedH * 0.5 - 0.05, cz);
      cliffPedestal.receiveShadow = false;
      staticGroup.add(cliffPedestal);
      for (const [bx, bz] of [[b.min_x + 2, b.max_z + 1.2], [b.max_x - 2, b.max_z + 1.2], [b.min_x - 1.2, cz], [b.max_x + 1.2, cz]]) {
        const buttress = new THREE.Mesh(new THREE.BoxGeometry(1.6, pedH * 0.92, 1.6), fenceSteel);
        buttress.position.set(bx, pedH * 0.46, bz);
        staticGroup.add(buttress);
      }
    }

    // Perimeter Walls (and enclosed basalt ceiling for Sector 2 Vault)
    const wh = b.wall_height;
    const wallSpecs = [
      [cx, fy + wh / 2, b.min_z - 0.6, w + 1.2, wh, 1.2],
      [cx, fy + wh / 2, b.max_z + 0.6, w + 1.2, wh, 1.2],
      [b.min_x - 0.6, fy + wh / 2, cz, 1.2, wh, d + 1.2],
      [b.max_x + 0.6, fy + wh / 2, cz, 1.2, wh, d + 1.2],
    ];
    for (const [wx, wy, wz, wsx, wsy, wsz] of wallSpecs) {
      const wm = new THREE.Mesh(new THREE.BoxGeometry(wsx, wsy, wsz), wallMat);
      wm.position.set(wx, wy, wz); wm.castShadow = true; wm.receiveShadow = true;
      staticGroup.add(wm);
      const wcol = new THREE.Mesh(new THREE.BoxGeometry(wsx, wsy, wsz), colliderMat);
      wcol.position.set(wx, wy, wz); wcol.updateMatrixWorld(true);
      worldColliders.push(wcol);
    }

    if (b.ceiling_y !== null && b.ceiling_y !== undefined) {
      const ceilMesh = new THREE.Mesh(
        new THREE.BoxGeometry(w + 2, 0.8, d + 2),
        tagVCol(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.25 }), sharedFlatStdMat)
      );
      ceilMesh.position.set(cx, b.ceiling_y + 0.4, cz);
      staticGroup.add(ceilMesh);
      // Overhead reactor vault rib beams & cyan strip lights
      for (let z = b.min_z + 10; z <= b.max_z - 10; z += 14) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(w, 0.6, 1.0), fenceSteel);
        beam.position.set(cx, b.ceiling_y - 0.3, z);
        const strip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 0.14, 0.35), rwyCyanMat);
        strip.position.set(cx, b.ceiling_y - 0.65, z);
        staticGroup.add(beam, strip);
      }
    }

    // Biome-specific signature environmental landmarks
    if (sDef.biome_archetype === 'coastal_airbase') {
      for (let z = -38; z <= 38; z += 12.6) {
        [-17.2, 17.2].forEach((rx) => {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.34, 8), rwyPostMat);
          post.position.set(rx, 0.17, z);
          const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), Math.abs(z) > 30 ? rwyAmberMat : rwyCyanMat);
          bulb.position.set(rx, 0.39, z);
          staticGroup.add(post, bulb);
        });
      }
      // Floodlight Masts
      [[-30, -45.5, 0.25, 0], [0, -45.5, 0.25, 0], [30, -45.5, 0.25, 0], [-45.5, 10, 0, -0.25], [45.5, 10, 0, 0.25]].forEach(([px, pz, rx, rz]) => {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.20, 12.2, 8), fenceSteel); pole.position.set(px, 6.1, pz);
        const head = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.55, 0.55), fenceSteel); head.position.set(px, 12.2, pz);
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.30, 0.60), sodiumBulbMat); lamp.position.set(px, 12.0, pz);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(5.6, 12.8, 12, 1, true), sodiumConeMat);
        cone.position.set(px - rz * 6.0, 6.0, pz + rx * 6.0); cone.rotation.set(rx, 0, rz);
        staticGroup.add(pole, head, lamp, cone);
      });
      // Corner Watchtowers
      [[-48, -48], [48, -48], [-48, 48], [48, 48]].forEach(([tx, tz]) => {
        const g = new THREE.Group();
        [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].forEach(([lx, lz]) => {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.36, 12.0, 0.36), fenceSteel); leg.position.set(lx, 6.0, lz); g.add(leg);
        });
        const cab = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.8, 4.4), plainWallMat); cab.position.y = 13.0;
        const win = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.9, 4.5), watchWinMat); win.position.y = 13.3;
        const roof = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.45, 5.2), fenceSteel); roof.position.y = 14.6;
        const bcn = new THREE.Mesh(new THREE.SphereGeometry(0.26, 8, 8), strobeRedMat); bcn.position.set(tx, 15.2, tz);
        secBeaconGroup.add(bcn);
        g.add(cab, win, roof); g.position.set(tx, 0, tz); staticGroup.add(g);
      });
      // Ribbed Steel Hangar Arch & Trusses
      const hangarGroup = new THREE.Group();
      const hangarSpanRadius = 12.6;
      const hangarRoofTex = makeCorrugatedMetalTex(0x363f4c, '');
      hangarRoofTex.wrapS = hangarRoofTex.wrapT = THREE.RepeatWrapping; hangarRoofTex.repeat.set(8, 3);
      const hangarRoof = new THREE.Mesh(
        new THREE.CylinderGeometry(hangarSpanRadius, hangarSpanRadius, 20.4, 20, 1, true, 0, Math.PI),
        new THREE.MeshLambertMaterial({ map: hangarRoofTex, side: THREE.DoubleSide })
      );
      hangarRoof.rotation.z = Math.PI / 2; hangarRoof.rotation.y = Math.PI / 2;
      hangarRoof.position.set(-25.6, 8.9, -24); hangarRoof.castShadow = true; hangarGroup.add(hangarRoof);
      const ribMat = fenceSteel;
      const frontArchMat = hazardMat;
      const hangarLampConeMat = createVolumetricConeMaterial(0xff9b32, 0.17);
      [-14.0, -19.0, -24.0, -29.0, -33.8].forEach((rz, idx) => {
        const ribOut = new THREE.Mesh(new THREE.TorusGeometry(hangarSpanRadius + 0.22, idx === 0 ? 0.44 : 0.30, 6, 18, Math.PI), idx === 0 ? frontArchMat : ribMat);
        ribOut.position.set(-25.6, 8.9, rz); hangarGroup.add(ribOut);
        const ribIn = new THREE.Mesh(new THREE.TorusGeometry(hangarSpanRadius - 0.55, 0.16, 5, 16, Math.PI), ribMat);
        ribIn.position.set(-25.6, 8.9, rz); hangarGroup.add(ribIn);
        if (idx > 0 && idx < 4) {
          const tieBeam = new THREE.Mesh(new THREE.BoxGeometry(22.4, 0.28, 0.28), ribMat);
          tieBeam.position.set(-25.6, 15.2, rz); hangarGroup.add(tieBeam);
        }
      });
      const northGable = new THREE.Mesh(new THREE.CircleGeometry(hangarSpanRadius, 20, 0, Math.PI), hangarCorrugatedMat);
      northGable.position.set(-25.6, 8.9, -33.4); hangarGroup.add(northGable);
      const eastBeam = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 20.4), ribMat); eastBeam.position.set(-13.3, 8.9, -24); hangarGroup.add(eastBeam);
      [-18.5, -24.5, -30.5].forEach((bz) => {
        const housing = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.36, 0.9), ribMat); housing.position.set(-25.6, 16.5, bz);
        const glow = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.22, 0.72), sodiumBulbMat); glow.position.set(-25.6, 16.28, bz);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(8.2, 15.8, 12, 1, true), hangarLampConeMat); cone.position.set(-25.6, 8.3, bz);
        hangarGroup.add(housing, glow, cone);
      });
      staticGroup.add(hangarGroup);
    } else if (sDef.biome_archetype === 'emp_reactor_vault') {
      // Wall structural conduit ribs & illuminated coolant busbars
      for (let z = b.min_z + 10; z <= b.max_z - 10; z += 14) {
        for (const sideX of [b.min_x + 0.35, b.max_x - 0.35]) {
          const rib = new THREE.Mesh(new THREE.BoxGeometry(0.65, wh - 0.6, 0.9), fenceSteel);
          rib.position.set(sideX, fy + (wh - 0.6) * 0.5, z);
          const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, wh - 2.0, 8), rwyCyanMat);
          pipe.position.set(sideX + (sideX < cx ? 0.38 : -0.38), fy + (wh - 2.0) * 0.5 + 0.5, z);
          staticGroup.add(rib, pipe);
        }
      }
      for (const sideZ of [b.min_z + 0.4, b.max_z - 0.4]) {
        const bus = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, 0.24, 0.22), rwyAmberMat);
        bus.position.set(cx, fy + 4.8, sideZ);
        staticGroup.add(bus);
      }
    } else if (sDef.biome_archetype === 'rooftop_uplinks') {
      // Corner strobe antenna spires & helipad perimeter flood markers
      for (const [ax, az] of [[b.min_x + 2.2, b.min_z + 2.2], [b.max_x - 2.2, b.min_z + 2.2], [b.min_x + 2.2, b.max_z - 2.2], [b.max_x - 2.2, b.max_z - 2.2]]) {
        const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.32, 9.5, 8), fenceSteel);
        spire.position.set(ax, fy + wh + 2.2, az);
        const cross = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.16, 0.16), fenceSteel);
        cross.position.set(ax, fy + wh + 5.8, az);
        const strobe = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8), strobeRedMat);
        strobe.position.set(ax, fy + wh + 7.1, az);
        secBeaconGroup.add(strobe);
        staticGroup.add(spire, cross);
      }
    }

    // Obstacles
    for (const o of sDef.obstacles) {
      const [ox, oy, oz] = o.center;
      const [sx, sy, sz] = o.size;
      const colHex = Number(o.color);
      const aabb = {
        id: o.id, kind: o.kind, active: o.collidable, walkableTop: Boolean(o.walkable_top),
        minX: ox - sx / 2, maxX: ox + sx / 2,
        minY: oy - sy / 2, maxY: oy + sy / 2,
        minZ: oz - sz / 2, maxZ: oz + sz / 2,
      };
      obstacles.push(aabb);
      if (o.collidable) {
        const om = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), colliderMat);
        om.position.set(ox, oy, oz); om.updateMatrixWorld(true);
        worldColliders.push(om);
      }

      if (o.kind === 'container' || o.kind === 'container_double') {
        const mat = getContainerMat(colHex, o.label || 'USAF-FZ 042');
        const addRelief = (rcx, rcy, rcz, rsx, rsy, rsz) => {
          const ribMat = fenceSteel;
          [[-1, -1], [-1, 1], [1, -1], [1, 1]].forEach(([ix, iz]) => {
            const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, rsy + 0.05, 0.24), cCornerMat);
            post.position.set(rcx + ix * (rsx / 2 - 0.08), rcy, rcz + iz * (rsz / 2 - 0.08)); staticGroup.add(post);
          });
          const numRibs = Math.floor(rsx / 0.65);
          for (let r = 1; r < numRibs; r++) {
            const rx = rcx - rsx / 2 + r * (rsx / numRibs);
            [-1, 1].forEach((side) => {
              const rib = new THREE.Mesh(new THREE.BoxGeometry(0.11, rsy - 0.34, 0.06), ribMat);
              rib.position.set(rx, rcy, rcz + side * (rsz / 2 + 0.02)); staticGroup.add(rib);
            });
          }
          [-1, 1].forEach((endX) => {
            [-0.45, 0.45].forEach((rz) => {
              const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, rsy - 0.42, 6), cRodMat);
              rod.position.set(rcx + endX * (rsx / 2 + 0.04), rcy, rcz + rz); staticGroup.add(rod);
            });
          });
        };
        if (o.kind === 'container_double') {
          const b1 = new THREE.Mesh(new THREE.BoxGeometry(sx, 2.9, sz), mat); b1.position.set(ox, oy - 1.45, oz); b1.castShadow = true; b1.receiveShadow = true;
          const b2 = new THREE.Mesh(new THREE.BoxGeometry(sx, 2.9, sz), getContainerMat(0x213c56, 'USAF-FZ 089'));
          b2.position.set(ox, oy + 1.45, oz); b2.castShadow = true; b2.receiveShadow = true; staticGroup.add(b1, b2);
          addRelief(ox, oy - 1.45, oz, sx, 2.9, sz, colHex);
          addRelief(ox, oy + 1.45, oz, sx, 2.9, sz, 0x213c56);
        } else {
          const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat); m.position.set(ox, oy, oz); m.castShadow = true; m.receiveShadow = true; staticGroup.add(m);
          addRelief(ox, oy, oz, sx, sy, sz, colHex);
        }
      } else if (o.kind === 'sandbag') {
        const g = new THREE.Group();
        const bagGeo = new THREE.CapsuleGeometry(0.24, 0.48, 2, 6); bagGeo.rotateZ(Math.PI / 2);
        const cols = Math.max(5, Math.round(sx / 0.88));
        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < cols; col++) {
            for (let depth = -1; depth <= 1; depth += 2) {
              const bag = new THREE.Mesh(bagGeo, bagMat);
              const bx = -sx / 2 + 0.5 + col * ((sx - 1.0) / Math.max(1, cols - 1)) + (row % 2 === 1 ? 0.14 : -0.14);
              bag.position.set(Math.max(-sx / 2 + 0.45, Math.min(sx / 2 - 0.45, bx)), 0.24 + row * 0.44, depth * 0.34);
              bag.scale.set(1.0, 0.92, 1.15); bag.receiveShadow = true; g.add(bag);
            }
          }
        }
        g.position.set(ox, oy - sy / 2, oz); staticGroup.add(g);
      } else if (o.kind === 'barrier') {
        const bg = new THREE.Group();
        const base = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.55, sz), hazardMat); base.position.y = 0.28; base.castShadow = true; base.receiveShadow = true;
        const upper = new THREE.Mesh(new THREE.BoxGeometry(sx - 0.06, sy - 0.52, sz * 0.56), plainWallMat); upper.position.y = 0.55 + (sy - 0.52) / 2; upper.castShadow = true; upper.receiveShadow = true;
        bg.add(base, upper); bg.position.set(ox, oy - sy / 2, oz); staticGroup.add(bg);
      } else if (o.kind === 'hangar_wall' || o.kind === 'hangar_pillar') {
        const isPillar = o.kind === 'hangar_pillar';
        const m = new THREE.Mesh(
          new THREE.BoxGeometry(sx, sy, sz),
          isPillar ? getPillarMat(colHex) : hangarCorrugatedMat
        );
        m.position.set(ox, oy, oz); m.castShadow = true; m.receiveShadow = true; staticGroup.add(m);
        if (isPillar) {
          const colBase = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.18, 1.15, sz + 0.18), hazardMat);
          colBase.position.set(ox, oy - sy / 2 + 0.57, oz); staticGroup.add(colBase);
        }
      } else if (o.kind === 'tower_deck' || o.kind === 'tower_core') {
        const towerLabel = o.kind === 'tower_deck'
          ? (sDef.biome_archetype === 'rooftop_uplinks' || o.id.startsWith('s3_') ? 'ORB-S3' : 'RADAR-01')
          : '';
        const towerMat = getTowerMat(colHex, towerLabel);
        const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), towerMat);
        m.position.set(ox, oy, oz); m.castShadow = true; m.receiveShadow = true;
        staticGroup.add(m);
        if (o.kind === 'tower_deck') {
          const baseBand = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.16, 0.72, sz + 0.16), hazardMat);
          baseBand.position.set(ox, oy - sy / 2 + 0.36, oz);
          const capBand = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.18, 0.24, sz + 0.18), fenceSteel);
          capBand.position.set(ox, oy + sy / 2 - 0.12, oz);
          staticGroup.add(baseBand, capBand);
          if (o.id.includes('dish')) {
            const pedMast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.65, 3.4, 10), towerMastMat);
            pedMast.position.set(ox, oy + sy / 2 + 1.7, oz);
            const dishPivot = new THREE.Group();
            dishPivot.position.set(ox, oy + sy / 2 + 3.8, oz);
            const dishBowl = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 0.7, 1.4, 16, 1, true), towerDishMat);
            dishBowl.rotation.x = Math.PI * 0.34;
            const feedRod = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 2.4, 8), rwyCyanMat);
            feedRod.rotation.x = Math.PI * 0.34;
            feedRod.position.set(0, 0.8, 1.0);
            dishPivot.add(dishBowl, feedRod);
            orbitalDishGroups.push(dishPivot);
            skipBatch.add(dishPivot);
            secAnimNodes.push(dishPivot); secAnimSet.add(dishPivot);
            staticGroup.add(pedMast, dishPivot);
          }
        }
        if (o.kind === 'tower_core') {
          const glass = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 3.1, 2.6, 8), towerGlassMat);
          glass.position.set(ox, oy + sy / 2 + 1.0, oz);
          const cap = new THREE.Mesh(new THREE.CylinderGeometry(4.3, 4.3, 0.75, 8), fenceSteel);
          cap.position.set(ox, oy + sy / 2 + 2.6, oz);
          const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.40, 4.8, 8), towerMastMat);
          mast.position.set(ox, oy + sy / 2 + 5.0, oz);
          radarDishGroup = new THREE.Group(); radarDishGroup.position.set(ox, oy + sy / 2 + 7.5, oz);
          const dish = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.4, 0.42), towerDishMat);
          const bar = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.24, 0.24), stripeMat); bar.position.y = 0.85;
          radarDishGroup.add(dish, bar);
          skipBatch.add(radarDishGroup);
          secAnimNodes.push(radarDishGroup); secAnimSet.add(radarDishGroup);
          staticGroup.add(glass, cap, mast, radarDishGroup);
        }
      } else if (o.kind === 'reactor_core') {
        const coreCol = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.8, sy, 12), fenceSteel);
        coreCol.position.set(ox, oy, oz); coreCol.castShadow = true; coreCol.receiveShadow = true;
        const glowRing1 = new THREE.Mesh(new THREE.TorusGeometry(4.1, 0.22, 10, 24), rwyCyanMat);
        glowRing1.rotation.x = Math.PI / 2; glowRing1.position.set(ox, fy + 3.2, oz);
        const glowRing2 = glowRing1.clone(); glowRing2.position.y = fy + 8.5;
        const glowCore = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 6.2, 16), coolantGlowMat);
        glowCore.position.set(ox, fy + 5.8, oz);
        staticGroup.add(coreCol, glowRing1, glowRing2, glowCore);
      } else if (o.kind === 'jeep') {
        const jg = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.BoxGeometry(2.34, 0.64, 4.62), jeepTanMat); hull.position.y = 0.78; hull.castShadow = true;
        const cab = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.84, 2.18), jeepTanMat); cab.position.set(0, 1.52, 0.20); cab.castShadow = true;
        const hood = new THREE.Mesh(new THREE.BoxGeometry(2.14, 0.28, 1.60), jeepTanMat); hood.position.set(0, 1.18, -1.42); hood.rotation.x = 0.09;
        const mg = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 1.22, 8), jeepTrimMat); mg.rotation.x = Math.PI / 2; mg.position.set(0, 2.38, -1.0);
        [[-1.18, 0.5, -1.48], [1.18, 0.5, -1.48], [-1.18, 0.5, 1.48], [1.18, 0.5, 1.48]].forEach(([wx, wy, wz]) => {
          const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.51, 0.51, 0.40, 16), jeepTireMat); tire.rotation.z = Math.PI / 2; tire.position.set(wx, wy, wz);
          jg.add(tire);
        });
        jg.add(hull, cab, hood, mg); jg.position.set(ox, oy - sy / 2, oz); staticGroup.add(jg);
      } else if (o.kind === 'jet') {
        const jg = new THREE.Group();
        const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 1.18, 11.4, 6), jetStealthMat); fuselage.rotation.x = Math.PI / 2; fuselage.scale.set(1.45, 1.0, 0.65); fuselage.position.set(0, 1.62, 0); fuselage.castShadow = true;
        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.95, 3.6, 6), jetStealthMat); nose.rotation.x = Math.PI / 2; nose.scale.set(1.18, 1.0, 0.56); nose.position.set(0, 1.60, 7.4);
        const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.76, 14, 12), jetCanopyMat); canopy.scale.set(0.84, 0.68, 2.55); canopy.position.set(0, 2.18, 2.8);
        const wingL = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.16, 4.2), jetStealthMat); wingL.position.set(-2.9, 1.54, -0.5); wingL.rotation.y = 0.34;
        const wingR = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.16, 4.2), jetStealthMat); wingR.position.set(2.9, 1.54, -0.5); wingR.rotation.y = -0.34;
        jg.add(fuselage, nose, canopy, wingL, wingR); jg.position.set(ox, oy - sy / 2, oz); jg.rotation.y = 0.36; staticGroup.add(jg);
      }
    }

    // Elevated Walkable Platforms (Catwalks, Gantries, Bridges, Helipad, Radar Roof)
    for (const pl of sDef.platforms) {
      const sx = pl.max_x - pl.min_x;
      const sz = pl.max_z - pl.min_z;
      const pcx = (pl.min_x + pl.max_x) * 0.5;
      const pcz = (pl.min_z + pl.max_z) * 0.5;
      const pcy = pl.top_y - pl.thickness * 0.5;
      const aabb = {
        id: pl.id, kind: pl.kind, active: true, walkableTop: true,
        minX: pl.min_x, maxX: pl.max_x,
        minY: pl.top_y - pl.thickness, maxY: pl.top_y,
        minZ: pl.min_z, maxZ: pl.max_z,
      };
      obstacles.push(aabb);
      platforms.push(aabb);

      const deckMat = pl.kind === 'helipad' ? helipadDeckMat : catwalkMat;
      const deckMesh = new THREE.Mesh(new THREE.BoxGeometry(sx, pl.thickness, sz), deckMat);
      deckMesh.position.set(pcx, pcy, pcz); deckMesh.castShadow = true; deckMesh.receiveShadow = true;
      staticGroup.add(deckMesh);

      const pcol = new THREE.Mesh(new THREE.BoxGeometry(sx, pl.thickness, sz), colliderMat);
      pcol.position.set(pcx, pcy, pcz); pcol.updateMatrixWorld(true);
      worldColliders.push(pcol);

      // Structural support columns & glowing edge trim
      if (pl.top_y > fy + 1.0) {
        const trimStrip = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.08, 0.08, sz + 0.08), rwyAmberMat);
        trimStrip.position.set(pcx, pl.top_y - pl.thickness * 0.5, pcz);
        staticGroup.add(trimStrip);
      }
      if (pl.guardrails) {
        const postH = 0.95;
        [[pl.min_x + 0.15, pl.min_z + 0.15], [pl.max_x - 0.15, pl.min_z + 0.15], [pl.min_x + 0.15, pl.max_z - 0.15], [pl.max_x - 0.15, pl.max_z - 0.15]].forEach(([gx, gz]) => {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, postH, 6), railMat);
          post.position.set(gx, pl.top_y + postH * 0.5, gz);
          staticGroup.add(post);
        });
      }
    }

    // Inclined Ramps & Stairs (smooth rampHeightAt collision + non-blocking AABB exclusion)
    for (const r of sDef.ramps) {
      ramps.push({
        id: r.id, kind: r.kind, minX: r.min_x, maxX: r.max_x, minZ: r.min_z, maxZ: r.max_z,
        axis: r.axis, dir: r.dir, y0: r.y0, y1: r.y1, thickness: r.thickness,
      });
      const rcx = (r.min_x + r.max_x) * 0.5;
      const rcz = (r.min_z + r.max_z) * 0.5;
      const spanX = r.max_x - r.min_x;
      const spanZ = r.max_z - r.min_z;
      const run = r.axis === 'z' ? spanZ : spanX;
      const rise = r.y1 - r.y0;
      const slopeLen = Math.hypot(run, rise);
      const slopeAng = Math.atan2(rise, run);
      const rampGeo = new THREE.BoxGeometry(r.axis === 'z' ? spanX : slopeLen, r.thickness, r.axis === 'z' ? slopeLen : spanZ);
      const rampMesh = new THREE.Mesh(rampGeo, catwalkMat);
      rampMesh.position.set(rcx, (r.y0 + r.y1) * 0.5 - r.thickness * 0.5, rcz);
      if (r.axis === 'z') rampMesh.rotation.x = r.dir === 1 ? -slopeAng : slopeAng;
      else rampMesh.rotation.z = r.dir === 1 ? slopeAng : -slopeAng;
      rampMesh.castShadow = false; rampMesh.receiveShadow = true;
      staticGroup.add(rampMesh);
      // Yellow hazard side rails on ramps for clear visual affordance
      const sideEdge = new THREE.Mesh(new THREE.BoxGeometry(r.axis === 'z' ? 0.14 : slopeLen, 0.14, r.axis === 'z' ? slopeLen : 0.14), rwyAmberMat);
      sideEdge.position.set(rcx + (r.axis === 'z' ? spanX * 0.46 : 0), (r.y0 + r.y1) * 0.5 + 0.08, rcz + (r.axis === 'x' ? spanZ * 0.46 : 0));
      sideEdge.rotation.copy(rampMesh.rotation);
      staticGroup.add(sideEdge);
    }

    // Jump Pads
    for (const jp of sDef.jump_pads) {
      const [jx, jy, jz] = jp.pos;
      const base = new THREE.Mesh(new THREE.CylinderGeometry(jp.radius, jp.radius * 1.12, 0.24, 18), fenceSteel);
      base.position.set(jx, jy + 0.12, jz);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(jp.radius * 0.78, 0.09, 8, 22), jumpPadMat);
      ring.rotation.x = Math.PI / 2; ring.position.set(jx, jy + 0.25, jz);
      const col = new THREE.Mesh(new THREE.CylinderGeometry(jp.radius * 0.65, jp.radius * 0.9, 2.2, 12, 1, true), empSpireConeMat);
      col.position.set(jx, jy + 1.2, jz);
      staticGroup.add(base, ring, col);
      jumpPads.push({ id: jp.id, x: jx, y: jy, z: jz, radius: jp.radius, boostVy: jp.boost_vy, boostForward: jp.boost_forward || 0, cooldown: 0 });
    }

    // Grapple Anchors
    for (const ga of sDef.grapple_anchors) {
      const [ax, ay, az] = ga.pos;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.08, 8, 18), anchorMat);
      ring.position.set(ax, ay, az);
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 10), anchorMat);
      orb.position.set(ax, ay, az);
      skipBatch.add(ring);
      secAnimNodes.push(ring); secAnimSet.add(ring);
      staticGroup.add(ring, orb);
      grappleAnchors.push({ id: ga.id, x: ax, y: ay, z: az, label: ga.label || ga.id, rangeMax: ga.range_max || 36, ringMesh: ring });
    }

    // Puddles
    for (const pd of sDef.puddles) {
      puddles.push({
        id: pd.id, shape: pd.shape, x: pd.x, z: pd.z, y: pd.y,
        rx: pd.rx, rz: pd.rz, radius: Math.max(pd.rx, pd.rz),
        conductive: pd.conductive, electrified: false, electrifiedTimer: 0, shockTickTimer: 0,
      });
    }

    // Hazards (Laser Tripgrids, Coolant Channels & Arc Pylons)
    for (const hz of sDef.hazards) {
      if (hz.kind === 'coolant_channel') {
        const len = Math.hypot(hz.p1[0] - hz.p0[0], hz.p1[2] - hz.p0[2]);
        const cxHz = (hz.p0[0] + hz.p1[0]) * 0.5, czHz = (hz.p0[2] + hz.p1[2]) * 0.5;
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(1.6, len), coolantGlowMat);
        strip.rotation.x = -Math.PI / 2;
        strip.position.set(cxHz, hz.p0[1] + 0.02, czHz);
        const curbL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, len + 0.2), fenceSteel);
        curbL.position.set(cxHz - 0.88, hz.p0[1] + 0.07, czHz);
        const curbR = curbL.clone();
        curbR.position.x = cxHz + 0.88;
        staticGroup.add(strip, curbL, curbR);
      } else if (hz.kind === 'laser_tripgrid') {
        const p0 = new THREE.Vector3(...hz.p0), p1 = new THREE.Vector3(...hz.p1);
        for (const ep of [p0, p1]) {
          const stH = Math.max(0.5, ep.y - fy + 0.25);
          const stanchion = new THREE.Mesh(new THREE.BoxGeometry(0.24, stH, 0.24), fenceSteel);
          stanchion.position.set(ep.x, fy + stH * 0.5, ep.z);
          const emitter = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), strobeRedMat);
          emitter.position.copy(ep);
          staticGroup.add(stanchion, emitter);
        }
        const dir = new THREE.Vector3().subVectors(p1, p0);
        const len = dir.length();
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, len, 8), laserBeamMat);
        beam.position.copy(p0).add(p1).multiplyScalar(0.5);
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        skipBatch.add(beam);
        staticGroup.add(beam);
        hazards.push({
          id: hz.id, kind: hz.kind, p0, p1, damagePerSec: hz.damage_per_sec || 18,
          periodSec: hz.period_sec || 4.0, activeDuty: hz.active_duty || 0.6, active: true, mesh: beam,
        });
      } else if (hz.kind === 'arc_pylon') {
        const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, 3.6, 10), fenceSteel);
        pylon.position.set(hz.p0[0], hz.p0[1] + 1.8, hz.p0[2]);
        const coil = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.1, 8, 16), rwyCyanMat);
        coil.rotation.x = Math.PI / 2;
        coil.position.set(hz.p0[0], hz.p0[1] + 3.2, hz.p0[2]);
        staticGroup.add(pylon, coil);
      }
    }

    // Extraction Gate
    const eg = sDef.extraction_gate;
    const gateGroup = new THREE.Group();
    const gRing = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.16, 10, 28), gateRingMat);
    gRing.position.y = 2.2;
    const gPillarL = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.8, 0.45), fenceSteel); gPillarL.position.set(-2.2, 1.9, 0);
    const gPillarR = gPillarL.clone(); gPillarR.position.x = 2.2;
    const gBeam = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.8, 4.2, 16, 1, true), createVolumetricConeMaterial(0x34d399, 0.22));
    gBeam.position.y = 2.1;
    gateGroup.add(gRing, gPillarL, gPillarR, gBeam);
    gateGroup.position.set(eg.pos[0], eg.pos[1], eg.pos[2]);
    skipBatch.add(gRing);
    secAnimNodes.push(gRing); secAnimSet.add(gRing);
    staticGroup.add(gateGroup);

    if (secBeaconGroup.children.length > 0) {
      batchGroupMeshes(secBeaconGroup, 2);
      beaconLights.push(secBeaconGroup);
    } else {
      staticGroup.remove(secBeaconGroup);
    }
    batchGroupMeshes(staticGroup, 2, (node) => skipBatch.has(node));
    staticGroup.updateMatrixWorld(true);
    staticGroup.traverse((n) => {
      if (secAnimSet.has(n)) return;
      let p = n.parent;
      while (p) { if (secAnimSet.has(p)) return; p = p.parent; }
      n.matrixAutoUpdate = false;
    });
    staticGroup.updateMatrixWorld = function (force) {
      if (force) {
        THREE.Group.prototype.updateMatrixWorld.call(this, true);
        return;
      }
      for (let i = 0; i < secAnimNodes.length; i++) secAnimNodes[i].updateMatrixWorld(false);
    };
    sGroup.matrixAutoUpdate = false;
    sGroup.updateMatrix();

    sectorStates.set(sDef.id, {
      def: sDef,
      sectorNum: sDef.sector_num,
      group: sGroup,
      entityGroup,
      bounds: b,
      player_spawn: sDef.player_spawn,
      obstacles,
      platforms,
      ramps,
      jumpPads,
      grappleAnchors,
      destructibles,
      barrels,
      puddles,
      hazards,
      relays,
      pickups,
      worldColliders,
      navGrid: null,
      navGridDirty: true,
      extractionGate: {
        id: eg.id, targetSectorId: eg.target_sector_id,
        x: eg.pos[0], y: eg.pos[1], z: eg.pos[2], radius: eg.radius, unlockRule: eg.unlock_rule, ringMesh: gRing,
      },
    });
  }

  function populateSectorDynamicEntities(sState) {
    sState.navGridDirty = true;
    if (sState.entitiesBuilt) {
      for (let i = 0; i < sState.barrels.length; i++) {
        const b = sState.barrels[i];
        b.hp = b.maxHp;
        b.exploded = false;
        b.broken = false;
        b.mesh.visible = true;
        if (b.mesh.parent !== sState.entityGroup) sState.entityGroup.add(b.mesh);
      }
      for (let i = 0; i < sState.destructibles.length; i++) {
        const d = sState.destructibles[i];
        if (d.kind === 'concrete_barrier' || d.kind === 'hangar_glass') {
          d.hp = d.maxHp;
          d.broken = false;
          if (d.aabb) d.aabb.active = true;
          if (d.colMesh?.userData) d.colMesh.userData.disabled = false;
          if (d.blockMesh) {
            d.blockMesh.visible = true;
            if (d.kind === 'concrete_barrier') d.blockMesh.material = concreteMat;
          }
          if (d.crackMesh) d.crackMesh.visible = false;
          if (d.rubbleMesh) d.rubbleMesh.visible = false;
        }
      }
      for (let i = 0; i < sState.relays.length; i++) {
        const r = sState.relays[i];
        r.hp = r.maxHp;
        r.destroyed = false;
        r.mesh.visible = true;
        if (r.mesh.parent !== sState.entityGroup) sState.entityGroup.add(r.mesh);
      }
      for (let i = 0; i < sState.pickups.length; i++) {
        const pk = sState.pickups[i];
        pk.active = true;
        pk.timer = 0;
        pk.mesh.visible = true;
        pk.mesh.rotation.y = 0;
      }
      for (let i = 0; i < sState.puddles.length; i++) {
        const pd = sState.puddles[i];
        pd.electrified = false;
        pd.electrifiedTimer = 0;
        pd.shockTickTimer = 0;
      }
      return;
    }

    // Clear previous entities in entityGroup
    while (sState.entityGroup.children.length > 0) sState.entityGroup.remove(sState.entityGroup.children[0]);
    sState.destructibles.length = 0;
    sState.barrels.length = 0;
    sState.relays.length = 0;
    sState.pickups.length = 0;

    // Remove previous destructible AABBs from sState.obstacles & sState.worldColliders
    for (let i = sState.obstacles.length - 1; i >= 0; i--) {
      if (sState.obstacles[i].isDestructible) sState.obstacles.splice(i, 1);
    }
    for (let i = sState.worldColliders.length - 1; i >= 0; i--) {
      if (sState.worldColliders[i].userData?.isDestructible) sState.worldColliders.splice(i, 1);
    }

    for (const d of sState.def.destructibles) {
      const [dx, dy, dz] = d.pos;
      const [sx, sy, sz] = d.size;
      if (d.kind === 'explosive_canister' || d.kind === 'cryo_canister' || d.kind === 'plasma_canister') {
        const mats = CANISTER_MATS[d.kind] || CANISTER_MATS.explosive_canister;
        const g = new THREE.Group();
        const body = new THREE.Mesh(CANISTER_GEO.body, mats.body); body.position.y = 0.62; body.castShadow = false; body.receiveShadow = true;
        const band = new THREE.Mesh(CANISTER_GEO.band, mats.band); band.position.y = 0.62;
        const rimT = new THREE.Mesh(CANISTER_GEO.rim, mats.rim); rimT.rotation.x = Math.PI / 2; rimT.position.y = 1.22;
        const rimM = rimT.clone(); rimM.position.y = 0.88; const rimB = rimT.clone(); rimB.position.y = 0.36;
        g.add(body, band, rimT, rimM, rimB);
        batchGroupMeshes(g, 2);
        g.position.set(dx, dy, dz);
        g.updateMatrixWorld(true);
        g.traverse((n) => { n.matrixAutoUpdate = false; });
        sState.entityGroup.add(g);
        const hitables = [];
        const obj = {
          id: d.id, kind: d.kind, element: d.element || 'fire',
          x: dx, y: dy, z: dz, hp: d.hp, maxHp: d.hp,
          blastRadius: d.blast_radius || 7.5, blastDamage: d.blast_damage || 145,
          exploded: false, broken: false, mesh: g, hitables,
        };
        g.traverse((c) => {
          if (c.isMesh) {
            c.userData = { hitType: 'barrel', barrel: obj };
            hitables.push(c);
          }
        });
        sState.barrels.push(obj);
        sState.destructibles.push(obj);
      } else if (d.kind === 'concrete_barrier') {
        const g = new THREE.Group();
        const block = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), concreteMat);
        block.castShadow = true; block.receiveShadow = true;
        const crack = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.72, 0.08, sz + 0.04), crackMat);
        crack.rotation.z = 0.25; crack.visible = false;
        const rubble = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.92, 0.18, sz * 0.95), plainWallMat);
        rubble.position.y = -sy * 0.5 + 0.09; rubble.visible = false;
        g.add(block, crack, rubble);
        g.position.set(dx, dy, dz);
        g.updateMatrixWorld(true);
        g.traverse((n) => { n.matrixAutoUpdate = false; });
        sState.entityGroup.add(g);

        const aabb = {
          id: d.id, kind: 'concrete_barrier', active: true, walkableTop: true, isDestructible: true,
          minX: dx - sx / 2, maxX: dx + sx / 2,
          minY: dy - sy / 2, maxY: dy + sy / 2,
          minZ: dz - sz / 2, maxZ: dz + sz / 2,
        };
        sState.obstacles.push(aabb);
        const colMesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), colliderMat);
        colMesh.position.set(dx, dy, dz); colMesh.updateMatrixWorld(true);
        colMesh.userData = { isDestructible: true };
        sState.worldColliders.push(colMesh);

        const obj = {
          id: d.id, kind: d.kind, x: dx, y: dy, z: dz, sx, sy, sz,
          hp: d.hp, maxHp: d.hp, broken: false, mesh: g, blockMesh: block, crackMesh: crack, rubbleMesh: rubble,
          aabb, colMesh, hitables: [block],
        };
        block.userData = { hitType: 'destructible', destructible: obj };
        sState.destructibles.push(obj);
      } else if (d.kind === 'hangar_glass') {
        const g = new THREE.Group();
        const pane = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), glassMat);
        const frameTop = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.14, 0.10, sz + 0.14), fenceSteel);
        frameTop.position.y = sy * 0.5;
        g.add(pane, frameTop);
        g.position.set(dx, dy, dz);
        g.updateMatrixWorld(true);
        g.traverse((n) => { n.matrixAutoUpdate = false; });
        sState.entityGroup.add(g);

        const aabb = {
          id: d.id, kind: 'hangar_glass', active: true, walkableTop: false, isDestructible: true,
          minX: dx - sx / 2, maxX: dx + sx / 2,
          minY: dy - sy / 2, maxY: dy + sy / 2,
          minZ: dz - sz / 2, maxZ: dz + sz / 2,
        };
        sState.obstacles.push(aabb);
        const colMesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), colliderMat);
        colMesh.position.set(dx, dy, dz); colMesh.updateMatrixWorld(true);
        colMesh.userData = { isDestructible: true };
        sState.worldColliders.push(colMesh);

        const obj = {
          id: d.id, kind: d.kind, x: dx, y: dy, z: dz, sx, sy, sz,
          hp: d.hp, maxHp: d.hp, broken: false, mesh: g, blockMesh: pane, aabb, colMesh, hitables: [pane],
        };
        pane.userData = { hitType: 'destructible', destructible: obj };
        sState.destructibles.push(obj);
      }
    }

    for (const r of sState.def.relays) {
      const g = new THREE.Group();
      const plinth = new THREE.Mesh(RELAY_GEO.plinth, RELAY_MAT.darkSteel); plinth.position.y = 0.5; plinth.castShadow = false; plinth.receiveShadow = true;
      const coreGlow = new THREE.Mesh(RELAY_GEO.core, RELAY_MAT.cyanCore); coreGlow.position.y = 1.45;
      [[-0.48, -0.48], [0.48, -0.48], [-0.48, 0.48], [0.48, 0.48]].forEach(([lx, lz]) => {
        const leg = new THREE.Mesh(RELAY_GEO.leg, RELAY_MAT.darkSteel);
        leg.position.set(lx * 0.72, 2.3, lz * 0.72);
        leg.rotation.z = lx > 0 ? 0.14 : -0.14; leg.rotation.x = lz > 0 ? -0.14 : 0.14;
        g.add(leg);
      });
      const dishGroup = new THREE.Group(); dishGroup.position.y = 3.8;
      const dish = new THREE.Mesh(RELAY_GEO.dish, RELAY_MAT.dish); dish.rotation.x = Math.PI / 2 - 0.35;
      const beacon = new THREE.Mesh(RELAY_GEO.beacon, RELAY_MAT.cyanCore); beacon.position.y = 0.42;
      const holoRing = new THREE.Mesh(RELAY_GEO.holoRing, RELAY_MAT.cyanCore); holoRing.rotation.x = Math.PI / 2; holoRing.position.y = -0.35;
      dishGroup.add(dish, beacon, holoRing);
      const beam = new THREE.Mesh(RELAY_GEO.beam, empSpireConeMat); beam.position.y = 7.2;
      const hitCyl = new THREE.Mesh(RELAY_GEO.hitCyl, RELAY_MAT.hit); hitCyl.position.y = 2.0;
      g.add(plinth, coreGlow, dishGroup, beam, hitCyl);
      batchGroupMeshes(dishGroup, 2);
      batchGroupMeshes(g, 2, (n) => n === dishGroup || n === beam || n === hitCyl);
      g.position.set(r.pos[0], r.pos[1], r.pos[2]);
      g.updateMatrixWorld(true);
      g.traverse((n) => {
        if (n === dishGroup || dishGroup.children.includes(n)) return;
        n.matrixAutoUpdate = false;
      });
      g.updateMatrixWorld = function (force) {
        if (force) { THREE.Group.prototype.updateMatrixWorld.call(this, true); return; }
        dishGroup.updateMatrixWorld(false);
      };
      sState.entityGroup.add(g);

      const hitables = [];
      const obj = { id: r.id, name: r.name, x: r.pos[0], y: r.pos[1], z: r.pos[2], hp: r.hp, maxHp: r.hp, destroyed: false, mesh: g, dishGroup, hitables };
      g.traverse((c) => { if (c.isMesh && c !== beam) { c.userData = { hitType: 'relay', relay: obj }; hitables.push(c); } });
      sState.relays.push(obj);
    }

    for (const pk of sState.def.pickups) {
      const g = new THREE.Group();
      const isMed = pk.kind === 'medkit';
      const box = new THREE.Mesh(PICKUP_GEO.box, isMed ? PICKUP_MAT.medBox : PICKUP_MAT.ammoBox);
      box.position.y = 0.52; box.castShadow = false;
      const glow = new THREE.Mesh(isMed ? PICKUP_GEO.medBar : PICKUP_GEO.ammoBar, isMed ? PICKUP_MAT.medGlow : PICKUP_MAT.ammoGlow);
      glow.position.y = 0.90;
      if (isMed) { const cross2 = new THREE.Mesh(PICKUP_GEO.medCross, PICKUP_MAT.medGlow); cross2.position.y = 0.90; g.add(cross2); }
      g.add(box, glow);
      batchGroupMeshes(g, 2);
      g.position.set(pk.pos[0], pk.pos[1], pk.pos[2]);
      sState.entityGroup.add(g);
      sState.pickups.push({
        id: pk.id, kind: pk.kind, x: pk.pos[0], y: pk.pos[1], z: pk.pos[2],
        amount: pk.amount, respawnSec: pk.respawn_sec, active: true, timer: 0, mesh: g,
      });
    }

    for (const pd of sState.puddles) {
      pd.electrified = false;
      pd.electrifiedTimer = 0;
      pd.shockTickTimer = 0;
    }
    sState.entityGroup.matrixAutoUpdate = false;
    sState.entityGroup.updateMatrixWorld = function (force) {
      if (force) { THREE.Group.prototype.updateMatrixWorld.call(this, true); return; }
      for (let i = 0; i < sState.relays.length; i++) {
        const r = sState.relays[i];
        if (!r.destroyed) r.dishGroup.updateMatrixWorld(false);
      }
      for (let i = 0; i < sState.pickups.length; i++) {
        const pk = sState.pickups[i];
        if (pk.active) pk.mesh.updateMatrixWorld(false);
      }
    };
    sState.entityGroup.updateMatrixWorld(true);
    sState.entitiesBuilt = true;
  }

  function resetAllSectors() {
    for (const sState of sectorStates.values()) {
      populateSectorDynamicEntities(sState);
    }
  }

  function syncPuddleUniforms(sState) {
    for (let i = 0; i < 6; i++) {
      const pd = sState.puddles[i];
      if (pd) {
        wetUniforms.uPuddleZone.value[i].set(pd.x, pd.z, pd.rx, pd.rz);
        wetUniforms.uPuddleShock.value[i].set(pd.x, pd.z, pd.radius, pd.electrifiedTimer);
      } else {
        wetUniforms.uPuddleZone.value[i].set(9999, 9999, 1, 1);
        wetUniforms.uPuddleShock.value[i].set(9999, 9999, 1, 0);
      }
    }
  }

  function activateSectorVisibility(sectorId) {
    const target = sectorStates.get(sectorId) || sectorStates.values().next().value;
    for (const sState of sectorStates.values()) {
      sState.group.visible = (sState === target);
    }
    exteriorGroup.visible = !target.def.atmosphere_override?.indoor_enclosed;
    renderPipeline.applySectorAtmosphere(target.def);
    syncPuddleUniforms(target);
    return target;
  }

  function getSectorByNumber(num) {
    for (const sState of sectorStates.values()) {
      if (sState.sectorNum === num) return sState;
    }
    return sectorStates.values().next().value;
  }

  function getSectorById(id) {
    return sectorStates.get(id) || sectorStates.values().next().value;
  }

  function updateWorldAnimations(tSec, dt, activeSector) {
    if (radarDishGroup && activeSector.def.biome_archetype === 'coastal_airbase') radarDishGroup.rotation.y += dt * 1.15;
    if (activeSector.def.biome_archetype === 'rooftop_uplinks') {
      for (let i = 0; i < orbitalDishGroups.length; i++) orbitalDishGroups[i].rotation.y += dt * 0.55;
    }
    if (lighthousePivot) lighthousePivot.rotation.y += dt * 0.42;
    for (let i = 0; i < activeSector.relays.length; i++) {
      const r = activeSector.relays[i];
      if (!r.destroyed && r.dishGroup) r.dishGroup.rotation.y += dt * 2.2;
    }
    for (let i = 0; i < activeSector.grappleAnchors.length; i++) {
      const ga = activeSector.grappleAnchors[i];
      if (ga.ringMesh) ga.ringMesh.rotation.y += dt * 2.0;
    }
    if (activeSector.extractionGate?.ringMesh) {
      activeSector.extractionGate.ringMesh.rotation.z += dt * 1.4;
    }
    const blink = Math.sin(tSec * 6.0) > 0;
    for (let i = 0; i < beaconLights.length; i++) beaconLights[i].visible = blink;

    // Pulse laser trip-grids in Sector 2
    for (let i = 0; i < activeSector.hazards.length; i++) {
      const hz = activeSector.hazards[i];
      if (hz.kind === 'laser_tripgrid') {
        const phase = (tSec % hz.periodSec) / hz.periodSec;
        hz.active = phase < hz.activeDuty;
        hz.mesh.visible = hz.active;
      }
    }
  }

  return {
    worldRoot,
    exteriorGroup,
    sectorStates,
    concreteMat,
    concreteDamagedMat,
    resetAllSectors,
    activateSectorVisibility,
    getSectorByNumber,
    getSectorById,
    syncPuddleUniforms,
    updateWorldAnimations,
  };
}
