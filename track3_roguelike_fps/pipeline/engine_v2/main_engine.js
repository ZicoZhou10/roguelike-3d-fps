// ============================================================================
// MODULE 8: MAIN ENGINE BOOT, SECTOR SWITCHING, DETERMINISTIC RESET & TELEMETRY
// ============================================================================
import * as THREE from 'three';
import {
  normalizeSeed, parseSeedFromUrl, createSeededStreams, computeStateHash, createTrajectoryRecorder,
} from './prng_replay.js';
import { createRenderPipeline } from './render_postfx.js';
import { buildWorldFromBiome } from './world_arena.js';
import { createPlayerController } from './player_mobility.js';
import { createWeaponSystem } from './weapons_viewmodels.js';
import { createAISystem } from './ai_nav_boss.js';
import { SoundFX, createMetaCodex, createCombatAndHud } from './combat_reactions_codex.js';

export function bootEngine(biome) {
  const canvas = document.getElementById('game-canvas');
  const worldUiCanvas = document.getElementById('world-ui');

  const initialSeed = parseSeedFromUrl(biome.meta.default_seed || 2050);
  const streams = createSeededStreams(initialSeed);
  const trajectory = createTrajectoryRecorder(3600);
  const sfx = new SoundFX(streams.audioPrng);
  const codex = createMetaCodex(biome);

  const elChT = document.getElementById('ch-t');
  const elChB = document.getElementById('ch-b');
  const elChL = document.getElementById('ch-l');
  const elChR = document.getElementById('ch-r');
  const elHitmarker = document.getElementById('hitmarker');
  const elControlsHint = document.getElementById('controls-hint');
  if (elChT) elChT.style.willChange = 'transform';
  if (elChB) elChB.style.willChange = 'transform';
  if (elChL) elChL.style.willChange = 'transform';
  if (elChR) elChR.style.willChange = 'transform';
  if (elHitmarker) elHitmarker.style.willChange = 'transform';

  const renderPipeline = createRenderPipeline({
    canvas, worldUiCanvas, biome, worldPrng: streams.worldPrng,
  });
  const { renderer, scene, camera, composer, visorPass, skyMat, wetUniforms, blastBounceLight, pools } = renderPipeline;

  const dynamicGroup = new THREE.Group();
  dynamicGroup.matrixAutoUpdate = false;
  dynamicGroup.updateMatrixWorld = function (force) {
    if (force) { THREE.Group.prototype.updateMatrixWorld.call(this, true); return; }
    const ch = this.children;
    for (let i = 0; i < ch.length; i++) {
      if (ch[i].visible) ch[i].updateMatrixWorld(false);
    }
  };
  scene.add(dynamicGroup);

  const worldArena = buildWorldFromBiome({
    scene, biome, renderPipeline, worldPrng: streams.worldPrng, dynamicGroup,
  });
  const playerCtrl = createPlayerController({ biome, sfx, renderPipeline, camera });

  let mouseLeftDown = false, dragLooking = false, lastDragX = 0, lastDragY = 0;
  let accum = 0;
  let manualClock = false;
  const FIXED_DT = 1 / 60;
  const keys = {};

  const state = {
    seed: streams.getSeed(),
    simTick: 0,
    simTimeMs: 0,
    phase: 'title',
    aiDemo: false,
    aiDemoPerkTimer: 0,
    playElapsedSec: 0,
    sectorNum: 1,
    activeSector: worldArena.getSectorByNumber(1),
    wave: 1,
    wantedStars: 1,
    score: 0,
    kills: 0,
    headshots: 0,
    combo: 0,
    comboTimer: 0,
    perkChoices: [],
    enemyIdSeq: 1,
    pauseStartedMs: 0,
    waveGraceTimer: 0,
    perkInputLockTimer: 0,
    relaysDestroyed: 0,
    destructiblesBroken: 0,
    puddlesElectrified: 0,
    shockDamageDealt: 0,
    sectorsVisited: [worldArena.getSectorByNumber(1).def.biome_archetype],
    codexReturnPhase: 'playing',
    navStuckCount: 0,
    activeMods: [],
    hitablesDirty: true,
    pendingTrajEvents: [],
    lastTrajScore: 0,
    pipScope: { active: false, mode: 'standard', weaponRigVisible: true, hudBleedFree: true, renderTargetActive: false },
    elementalReactions: { shatter: 0, chainShock: 0, thermalShock: 0, empStrip: 0 },
    codex,
    pushTrajEvent: null,
    getTrajectoryCount: () => trajectory.getCount(),
    onExportRlTrajectory: null,
    player: {
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, pitch: 0,
      hp: 120, maxHp: 120, shield: 65, maxShield: 65,
      timeSinceHit: 99, grounded: true, jumpsUsed: 0, fov: 74, ads: false, activeSlot: 1,
      adrenalineTimer: 0, activePerks: [], stats: {}, height: 1.78, eyeHeight: 1.62, maxElevationReached: 0,
      sliding: false, dashing: false, grappling: false, tacticalCooldown: 0, parrying: false,
      dashCount: 0, slideCount: 0, grappleCount: 0, parryCount: 0, parriedCount: 0,
    },
    weapons: [],
    enemies: [],
    projectiles: [],
    tracers: [],
    particles: [],
    shake: 0, shakeOffX: 0, shakeOffY: 0, recoilKick: 0, pumpAnim: 0, equipAnim: 0, scopeLerp: 0,
    muzzleTimer: 0, hitmarkerTimer: 0, dmgVignette: 0, shieldVignette: 0, bobPhase: 0,
    chromaSpike: 0, blastFlashTimer: 0, hudCache: {},
    onClearInputs: () => { mouseLeftDown = false; dragLooking = false; },
    onPerkPicked: null,
    onOpenSummary: null,
    onSyncBossWeakpoints: null,
    onSelectCodexSeed: null,
  };

  function createFreshStats() {
    return {
      damageMult: 1.0, fireRateMult: 1.0, magMult: 1.0, reloadMult: 1.0,
      recoilMult: 1.0, speedMult: 1.0, blastMult: 1.0, extraPellets: 0,
      healOnKill: 0, bonusMaxHp: 0, doubleJump: false, chainLightning: false,
      explosiveHeadshots: false, adrenalineOnKill: false, cryoPerkUnlocked: false, cryoRounds: false,
    };
  }

  const weaponSys = createWeaponSystem({
    camera, renderPipeline, sfx, simPrng: streams.simPrng, vfxPrng: streams.vfxPrng, state, biome,
  });
  state.onAttachMod = (modId, enabled = true) => {
    if (state.phase === 'title' || (state.phase === 'armory' && state.codexReturnPhase === 'title')) return false;
    const ok = weaponSys.attachWeaponMod(modId, enabled);
    if (ok && enabled) codex.recordModAttached(modId);
    return ok;
  };
  const aiSys = createAISystem({
    dynamicGroup, renderPipeline, simPrng: streams.simPrng, vfxPrng: streams.vfxPrng, biome, state, sfx,
  });
  state.onSyncBossWeakpoints = (boss) => aiSys.syncBossWeakpointsAndSalvo(boss);
  const combatApi = createCombatAndHud({
    biome, sfx, renderPipeline, worldArena, dynamicGroup, simPrng: streams.simPrng, vfxPrng: streams.vfxPrng, state, camera,
  });
  state.pushTrajEvent = (type, data = {}) => {
    if (state.phase !== 'playing' && type !== 'perk_picked') return;
    if (state.pendingTrajEvents.length < 32) {
      state.pendingTrajEvents.push({ type, ...data });
    }
  };
  state.onExportRlTrajectory = () => {
    const jsonl = trajectory.exportJsonl();
    const fname = `track3_rl_trajectory_${biome.meta.id}_seed_${state.seed}.jsonl`;
    try {
      const blob = new Blob([jsonl + (jsonl ? '\n' : '')], { type: 'application/x-ndjson;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {}
    return fname;
  };
  const _rawUpdateHud = combatApi.updateHud;
  const wrappedCombatApi = {
    ...combatApi,
    updateHud: () => _rawUpdateHud(state.activeSector, state.enemies),
    damageEnemy: (en, dmg, isHead, hitPt, sec, opts) => combatApi.damageEnemy(en, dmg, isHead, hitPt, sec || state.activeSector, opts),
    damageEnemyRiotShield: (en, dmg, hitPt, sec, opts) => combatApi.damageEnemyRiotShield(en, dmg, hitPt, sec || state.activeSector, opts),
    detonateBarrel: (b, sec) => combatApi.detonateBarrel(b, sec || state.activeSector),
    destroyRelay: (r, sec) => combatApi.destroyRelay(r, sec || state.activeSector),
    damageDestructible: (d, dmg, pt, sec) => combatApi.damageDestructible(d, dmg, pt, sec || state.activeSector),
    electrifyPuddle: (pd, src, sec) => combatApi.electrifyPuddle(pd, src, sec || state.activeSector),
    triggerExplosion: (c, r, d, el, sec) => combatApi.triggerExplosion(c, r, d, el, sec || state.activeSector),
    triggerEmpPulse: (c, r, d, sec) => combatApi.triggerEmpPulse(c, r, d, sec || state.activeSector),
  };
  combatApi.updateHud = wrappedCombatApi.updateHud;

  function syncSeedUi(seedVal) {
    const inp = document.getElementById('seed-input');
    if (inp) inp.value = String(seedVal);
    const badge = document.getElementById('seed-badge');
    if (badge) badge.textContent = `SEED: ${seedVal}`;
    const pBadge = document.getElementById('pause-seed');
    if (pBadge) pBadge.textContent = String(seedVal);
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('seed', String(seedVal));
      window.history.replaceState(null, '', u.toString());
    } catch {}
  }

  function enterSector(targetNumOrId, relocateEnemies = true) {
    const nextSec = typeof targetNumOrId === 'number'
      ? worldArena.getSectorByNumber(targetNumOrId)
      : worldArena.getSectorById(targetNumOrId);
    if (!nextSec) return;

    // Clean up transient projectiles, tracers, particles, decals, and Holo-Barrier from previous sector
    for (const pr of state.projectiles) {
      pr.life = 0;
      if (pr.isBoltInst) continue;
      if (pr.poolSlot) { pr.poolSlot.inUse = false; pr.mesh.visible = false; }
      else dynamicGroup.remove(pr.mesh);
    }
    state.projectiles.length = 0;
    for (const tr of state.tracers) {
      tr.life = 0;
      if (tr.isInst) continue;
      if (tr.poolSlot) { tr.poolSlot.inUse = false; tr.mesh.visible = false; }
      else dynamicGroup.remove(tr.mesh);
    }
    state.tracers.length = 0;
    for (const pt of state.particles) {
      pt.life = 0;
      if (pt.isSparkInst || pt.isCubeInst) continue;
      if (pt.poolSlot) { pt.poolSlot.inUse = false; pt.mesh.visible = false; }
      else dynamicGroup.remove(pt.mesh);
    }
    state.particles.length = 0;
    combatApi.clearTransientVfx();
    state.blastFlashTimer = 0;
    renderPipeline.updateDynamicLights(10);

    state.activeSector = worldArena.activateSectorVisibility(nextSec.def.id);
    state.sectorNum = state.activeSector.sectorNum;
    state.hitablesDirty = true;
    const arch = state.activeSector.def.biome_archetype;
    if (arch && !state.sectorsVisited.includes(arch)) state.sectorsVisited.push(arch);
    state.pushTrajEvent?.('sector_change', { sector: state.sectorNum, biome: arch });
    sfx.setTension(0.45, arch, false);
    const p = state.player;
    p.pos.set(...state.activeSector.player_spawn);
    p.vel.set(0, 0, 0);
    p.grounded = true;
    p.grappling = false;
    p.sliding = false;
    p.dashing = false;
    p.parrying = false;
    p.parryTimer = 0;
    p.holoBarrierTimer = 0;
    pools.holoBarrierMesh.visible = false;
    pools.grappleCableMesh.visible = false;
    if (p.pos.y > p.maxElevationReached) p.maxElevationReached = p.pos.y;
    if (relocateEnemies) aiSys.relocateEnemiesToSector(state.enemies, state.activeSector);
    combatApi.pushKillFeed(`进入 ${state.activeSector.def.name}`, 'emp');
    combatApi.drawCompass(state.activeSector);
    combatApi.drawMinimap(state.activeSector);
    wrappedCombatApi.updateHud();
  }

  state.onPerkPicked = () => {
    weaponSys.resetWeaponViewmodelPoses();
    document.getElementById('perk-modal').classList.remove('active');
    state.phase = 'playing';
    const nextWave = state.wave + 1;
    const waveDef = biome.waves[Math.min(nextWave - 1, biome.waves.length - 1)];
    if (waveDef?.sector_id && waveDef.sector_id !== state.activeSector.def.id) {
      enterSector(waveDef.sector_id, false);
    }
    aiSys.spawnWave(nextWave, state.activeSector, state.enemies, wrappedCombatApi.updateHud, combatApi.pushKillFeed);
    if (!state.aiDemo) { try { Promise.resolve(canvas.requestPointerLock?.()).catch(() => {}); } catch {} }
    wrappedCombatApi.updateHud();
  };

  function openPauseModal() {
    if (state.phase !== 'playing') return;
    codex.flush?.();
    mouseLeftDown = false; dragLooking = false;
    state.phase = 'paused'; state.pauseStartedMs = state.simTimeMs; state.player.ads = false;
    document.getElementById('hud').classList.remove('sniper-ads');
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}
    document.getElementById('pause-title').textContent = '战术暂停';
    const secDestroyed = state.activeSector.relays.filter((r) => r.destroyed).length;
    document.getElementById('summary-stats').innerHTML =
      `当前区域：<strong>${state.activeSector.def.name}</strong> · 种子：<strong>${state.seed}</strong><br/>` +
      `当前波次：<strong>第 ${state.wave} 波</strong> · 击杀：<strong>${state.kills}</strong> · 摧毁中继塔：<strong>${secDestroyed}/${state.activeSector.relays.length}</strong> · 积分：<strong>${state.score}</strong>`;
    document.getElementById('btn-resume').style.display = 'inline-block';
    document.getElementById('pause-modal').classList.add('active');
    sfx.setTension(0.2, state.activeSector.def.biome_archetype, true);
  }

  function resumeFromPause() {
    if (state.phase !== 'paused') return;
    state.phase = 'playing';
    document.getElementById('pause-modal').classList.remove('active');
    document.getElementById('armory-modal')?.classList.remove('active');
    sfx.setTension(0.45, state.activeSector.def.biome_archetype, false);
    try { Promise.resolve(canvas.requestPointerLock?.()).catch(() => {}); } catch {}
  }

  function openArmoryModal(defaultTab = 'mods', returnPhase = null) {
    if (state.phase !== 'playing' && state.phase !== 'paused' && state.phase !== 'title') return;
    codex.flush?.();
    state.codexReturnPhase = returnPhase || (state.phase === 'title' ? 'title' : state.phase === 'paused' ? 'paused' : 'playing');
    mouseLeftDown = false; dragLooking = false;
    state.player.ads = false;
    document.getElementById('hud')?.classList.remove('sniper-ads');
    document.getElementById('title-modal')?.classList.remove('active');
    document.getElementById('pause-modal')?.classList.remove('active');
    state.phase = 'armory';
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}
    combatApi.renderArmoryList(defaultTab || 'mods');
    document.getElementById('armory-modal')?.classList.add('active');
    sfx.setTension(0.15, state.activeSector.def.biome_archetype, true);
  }

  function closeArmoryModal() {
    if (state.phase !== 'armory') return;
    document.getElementById('armory-modal')?.classList.remove('active');
    const ret = state.codexReturnPhase || 'playing';
    if (ret === 'title') {
      state.phase = 'title';
      document.getElementById('title-modal')?.classList.add('active');
    } else if (ret === 'paused') {
      state.phase = 'paused';
      document.getElementById('pause-modal')?.classList.add('active');
    } else {
      state.phase = 'playing';
      sfx.setTension(0.45, state.activeSector.def.biome_archetype, false);
      try { Promise.resolve(canvas.requestPointerLock?.()).catch(() => {}); } catch {}
    }
  }
  state.onSelectCodexSeed = (sv) => {
    const norm = normalizeSeed(sv, state.seed);
    state.seed = norm;
    syncSeedUi(norm);
    closeArmoryModal();
  };

  function openSummaryModal(victory) {
    mouseLeftDown = false; dragLooking = false;
    state.phase = victory ? 'victory' : 'gameover'; state.player.ads = false;
    codex.recordRunEnd({ victory, score: state.score, wave: state.wave, seed: state.seed, elapsedSec: state.playElapsedSec });
    document.getElementById('hud').classList.remove('sniper-ads');
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch {}
    document.getElementById('pause-title').textContent = victory ? '全域突围胜利!' : '行动失败 · 阵亡';
    document.getElementById('summary-stats').innerHTML =
      `到达波次：<strong>第 ${state.wave}/${biome.waves.length} 波</strong> · 种子：<strong>${state.seed}</strong><br/>` +
      `总击杀：<strong>${state.kills}</strong>（爆头 ${state.headshots}）· 最高海拔：<strong>${state.player.maxElevationReached.toFixed(1)}m</strong><br/>` +
      `最终积分：<strong>${state.score}</strong> · 肉鸽强化：<strong>${state.player.activePerks.length}</strong> 项`;
    document.getElementById('btn-resume').style.display = 'none';
    document.getElementById('pause-modal').classList.add('active');
    sfx.setTension(0.1, state.activeSector.def.biome_archetype, true);
  }
  state.onOpenSummary = openSummaryModal;

  function resetGame(startPhase = 'playing', enableDemo = false, overrideSeed = null) {
    mouseLeftDown = false; dragLooking = false;
    accum = 0; manualClock = false;
    state.seed = streams.resetCombatStreams(overrideSeed ?? state.seed);
    syncSeedUi(state.seed);
    trajectory.reset();

    combatApi.resetCombatUi(dynamicGroup);
    worldArena.resetAllSectors();
    state.activeSector = worldArena.activateSectorVisibility(biome.sectors[0].id);
    state.sectorNum = state.activeSector.sectorNum;

    state.simTick = 0;
    state.simTimeMs = 0;
    state.phase = startPhase;
    state.aiDemo = enableDemo;
    state.aiDemoPerkTimer = 0;
    state.playElapsedSec = 0;
    state.wave = 1;
    state.wantedStars = 1;
    state.score = 0;
    state.kills = 0;
    state.headshots = 0;
    state.combo = 0;
    state.comboTimer = 0;
    state.perkChoices = [];
    state.enemyIdSeq = 1;
    state.relaysDestroyed = 0;
    state.destructiblesBroken = 0;
    state.puddlesElectrified = 0;
    state.shockDamageDealt = 0;
    state.sectorsVisited = [state.activeSector.def.biome_archetype];
    state.codexReturnPhase = 'playing';
    state.navStuckCount = 0;
    state.activeMods = [];
    state.hitablesDirty = true;
    state.pendingTrajEvents.length = 0;
    state.lastTrajScore = 0;
    state.elementalReactions = { shatter: 0, chainShock: 0, thermalShock: 0, empStrip: 0 };
    state.enemies.length = 0;
    state.projectiles.length = 0;
    state.tracers.length = 0;
    state.particles.length = 0;
    state.shake = 0; state.shakeOffX = 0; state.shakeOffY = 0;
    state.recoilKick = 0; state.pumpAnim = 0; state.equipAnim = 0; state.scopeLerp = 0;
    state.muzzleTimer = 0; state.hitmarkerTimer = 0; state.dmgVignette = 0; state.shieldVignette = 0;
    state.chromaSpike = 0; state.blastFlashTimer = 0; state.hudCache = {};
    state.perkInputLockTimer = 0;

    renderPipeline.updateDynamicLights(10);
    visorPass.uniforms.uScopeActive.value = 0;
    visorPass.uniforms.uDmgVig.value = 0;
    visorPass.uniforms.uShieldVig.value = 0;
    document.getElementById('hitmarker').classList.remove('show', 'kill');
    const bt = document.getElementById('boss-title'); if (bt) bt.textContent = '女武神武装直升机';
    document.getElementById('boss-bar-wrap').classList.remove('active', 'phase2');

    state.player.stats = createFreshStats();
    playerCtrl.initPlayerState(state.player, state.activeSector);

    state.weapons = biome.weapons.map((w) => ({
      slot: w.slot, id: w.id, name: w.name, mode: w.fire_mode,
      damage: w.damage, hsMult: w.headshot_mult, rpm: w.rpm,
      mag: w.mag_size, magSize: w.mag_size, ammo: w.mag_size,
      reserve: w.reserve_max, reloadSec: w.reload_sec,
      pellets: w.pellets, spread: w.spread_deg, kick: w.recoil_kick,
      adsFov: w.ads_fov, pipFov: w.pip_fov || 13, type: w.projectile_type, splash: w.splash_radius || 0,
      elementDefault: w.element_default || 'kinetic',
      color: Number(w.color || '0xffc857'), muzzlePos: w.muzzle_pos,
      cooldownUntilMs: 0, reloading: false, reloadStartMs: 0, reloadEndMs: 0,
    }));

    weaponSys.clearAllWeaponMods();
    weaponSys.setPipScopeMode(false, 'standard');
    weaponSys.resetWeaponViewmodelPoses();
    weaponSys.weaponRig.position.set(0, 0, 0);
    weaponSys.weaponRig.rotation.set(0, 0, 0);
    weaponSys.selectWeapon(1, wrappedCombatApi.updateHud);
    state.equipAnim = 0;
    weaponSys.weaponRig.visible = (startPhase === 'playing');

    aiSys.spawnWave(1, state.activeSector, state.enemies, wrappedCombatApi.updateHud, combatApi.pushKillFeed);
    renderPipeline.scheduleShadowUpdate(true, true);

    document.getElementById('title-modal').classList.toggle('active', startPhase === 'title');
    document.getElementById('perk-modal').classList.remove('active');
    document.getElementById('pause-modal').classList.remove('active');
    document.getElementById('armory-modal')?.classList.remove('active');
    document.getElementById('hud').classList.toggle('active', startPhase === 'playing');
    document.getElementById('hud').classList.remove('sniper-ads', 'boss-active');
    document.getElementById('demo-badge').classList.toggle('on', enableDemo);
    document.getElementById('controls-hint').classList.remove('faded');
    combatApi.drawCompass(state.activeSector);
    combatApi.drawMinimap(state.activeSector);
    wrappedCombatApi.updateHud();
    syncCameraToPlayer();
    weaponSys.warmRaycaster(state.activeSector, state.enemies);
    sfx.setTension(0.18, state.activeSector.def.biome_archetype, startPhase !== 'playing');
  }

  // Input listeners
  const readUiSeed = () => {
    const raw = document.getElementById('seed-input')?.value;
    return normalizeSeed(raw, state.seed);
  };
  document.getElementById('btn-seed-random')?.addEventListener('click', () => {
    const nextS = ((state.seed * 1664525 + 1013904223) >>> 0) || 1337;
    state.seed = nextS;
    syncSeedUi(nextS);
  });
  document.getElementById('btn-play').addEventListener('click', () => {
    sfx.unlock(); resetGame('playing', false, readUiSeed());
    prevTime = performance.now(); accum = 0;
    try { Promise.resolve(canvas.requestPointerLock?.()).catch(() => {}); } catch {}
  });
  document.getElementById('btn-demo').addEventListener('click', () => {
    sfx.unlock(); resetGame('playing', true, readUiSeed());
    prevTime = performance.now(); accum = 0;
  });
  document.getElementById('btn-resume').addEventListener('click', resumeFromPause);
  document.getElementById('btn-armory')?.addEventListener('click', () => openArmoryModal('mods', 'paused'));
  document.getElementById('btn-codex-title')?.addEventListener('click', () => openArmoryModal('reactions', 'title'));
  document.getElementById('btn-codex-pause')?.addEventListener('click', () => openArmoryModal('bestiary', 'paused'));
  document.getElementById('btn-export-rl')?.addEventListener('click', () => state.onExportRlTrajectory?.());
  document.getElementById('btn-armory-close')?.addEventListener('click', closeArmoryModal);
  document.querySelectorAll('.armory-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      combatApi.renderArmoryList(btn.dataset.armoryTab || 'mods');
    });
  });
  document.getElementById('optic-mode-pill')?.addEventListener('click', () => {
    if (state.phase === 'playing' && state.player.activeSlot === 3 && state.player.ads) weaponSys.cyclePipScopeMode();
  });
  document.getElementById('btn-restart').addEventListener('click', () => {
    sfx.unlock(); resetGame('playing', false, state.seed);
    prevTime = performance.now(); accum = 0;
    try { Promise.resolve(canvas.requestPointerLock?.()).catch(() => {}); } catch {}
  });
  document.querySelectorAll('.sector-pill').forEach((el) => {
    el.addEventListener('click', () => {
      if (state.phase === 'playing') enterSector(Number(el.dataset.sector), true);
    });
  });

  window.addEventListener('keydown', (e) => {
    keys[e.code] = true;
    if (e.code === 'F1' || e.code === 'F2' || e.code === 'F3') {
      e.preventDefault();
      const targetNum = Number(e.code.slice(1));
      if (state.phase === 'playing' && targetNum <= biome.sectors.length) enterSector(targetNum, true);
      return;
    }
    if (state.aiDemo && ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
      state.aiDemo = false; document.getElementById('demo-badge').classList.remove('on');
    }
    if (e.code === 'Escape') {
      if (state.phase === 'armory') closeArmoryModal();
      else if (state.phase === 'playing') openPauseModal();
      else if (state.phase === 'paused') resumeFromPause();
      return;
    }
    if (e.code === 'KeyB') {
      if (state.phase === 'playing') openArmoryModal();
      else if (state.phase === 'armory') closeArmoryModal();
      return;
    }
    if (state.phase === 'perk') {
      if (state.perkInputLockTimer <= 0) {
        if (e.code === 'Digit1') combatApi.pickPerk(0);
        if (e.code === 'Digit2') combatApi.pickPerk(1);
        if (e.code === 'Digit3') combatApi.pickPerk(2);
      }
      return;
    }
    if (state.phase !== 'playing') return;
    if (e.code === 'Digit1') weaponSys.selectWeapon(1, wrappedCombatApi.updateHud);
    if (e.code === 'Digit2') weaponSys.selectWeapon(2, wrappedCombatApi.updateHud);
    if (e.code === 'Digit3') weaponSys.selectWeapon(3, wrappedCombatApi.updateHud);
    if (e.code === 'Digit4') weaponSys.selectWeapon(4, wrappedCombatApi.updateHud);
    if (e.code === 'KeyR') weaponSys.startReload(wrappedCombatApi.updateHud);
    if ((e.code === 'KeyT' || e.code === 'KeyN') && state.player.activeSlot === 3 && state.player.ads) {
      weaponSys.cyclePipScopeMode();
    }
    if (e.code === 'Space') { e.preventDefault(); playerCtrl.tryJump(state.player); }
    if (e.code === 'KeyC' || e.code === 'ControlLeft') playerCtrl.tryStartSlide(state.player, keys);
    if (e.code === 'KeyQ') playerCtrl.tryStartDash(state.player, keys, state);
    if (e.code === 'KeyE') playerCtrl.tryStartGrapple(state.player, state.activeSector);
    if (e.code === 'KeyF') playerCtrl.tryTriggerTactical(state.player, state.activeSector, wrappedCombatApi);
    if (e.code === 'KeyV') playerCtrl.tryParryMelee(state.player, state.enemies, state.projectiles, dynamicGroup, wrappedCombatApi, state);
    if (e.code === 'KeyG' && state.activeSector.extractionGate?.targetSectorId) {
      const eg = state.activeSector.extractionGate;
      if (Math.hypot(state.player.pos.x - eg.x, state.player.pos.z - eg.z) <= eg.radius + 3.5) {
        enterSector(eg.targetSectorId, true);
      }
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });

  window.addEventListener('wheel', (e) => {
    if (state.phase !== 'playing') return;
    weaponSys.selectWeapon(((state.player.activeSlot - 1 + (e.deltaY > 0 ? 1 : -1) + 4) % 4) + 1, wrappedCombatApi.updateHud);
  }, { passive: true });
  window.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('mousedown', (e) => {
    if (state.phase !== 'playing') return;
    if (!sfx.ctx || sfx.ctx.state !== 'running') sfx.unlock();
    if (e.button === 0) {
      mouseLeftDown = true;
      weaponSys.fireActiveWeapon(state.activeSector, state.enemies, wrappedCombatApi);
    } else if (e.button === 2) {
      state.player.ads = true;
      const w = weaponSys.getActiveWeapon();
      state.player.fov = state.player.fov + (w.adsFov - state.player.fov) * 0.72;
      camera.fov = state.player.fov; camera.updateProjectionMatrix();
      if (w.slot === 3) {
        state.scopeLerp = Math.max(state.scopeLerp, 0.85);
      }
    } else if (e.button === 1) {
      dragLooking = true; lastDragX = e.clientX; lastDragY = e.clientY;
    }
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouseLeftDown = false;
    if (e.button === 2) {
      state.player.ads = false;
      state.player.fov = state.player.fov + (74 - state.player.fov) * 0.72;
      camera.fov = state.player.fov; camera.updateProjectionMatrix();
    }
    if (e.button === 1) dragLooking = false;
  });

  document.addEventListener('mousemove', (e) => {
    if (state.phase !== 'playing') return;
    const baseSens = biome.player.mouse_sens || 0.0022;
    const sens = baseSens * (state.player.ads ? 0.45 : 1.0);
    let lookChanged = false;
    if (document.pointerLockElement === canvas) {
      state.player.yaw -= e.movementX * sens;
      state.player.pitch = Math.max(-biome.player.max_pitch_rad, Math.min(biome.player.max_pitch_rad, state.player.pitch - e.movementY * sens));
      lookChanged = true;
    } else if (dragLooking) {
      const dx = e.clientX - lastDragX, dy = e.clientY - lastDragY;
      lastDragX = e.clientX; lastDragY = e.clientY;
      state.player.yaw -= dx * baseSens;
      state.player.pitch = Math.max(-biome.player.max_pitch_rad, Math.min(biome.player.max_pitch_rad, state.player.pitch - dy * baseSens));
      lookChanged = true;
    }
    if (lookChanged) syncCameraToPlayer();
  });

  window.addEventListener('resize', renderPipeline.handleResize);

  // Main Fixed-Timestep Simulation Loop
  let prevTime = performance.now();
  let titleOrbit = 0.58;

  function updateAIAutoDemo(dt, simNow) {
    if (!state.aiDemo) return;
    if (state.phase === 'perk') { state.aiDemoPerkTimer -= dt; if (state.aiDemoPerkTimer <= 0) combatApi.pickPerk(0); return; }
    if (state.phase !== 'playing') return;
    let t = null, bestD = 1e9;
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      if (!e.alive) continue;
      const d = Math.hypot(e.x - state.player.pos.x, e.z - state.player.pos.z);
      if (d < bestD) { bestD = d; t = e; }
    }
    if (!t) return;
    const p = state.player;
    const eyeY = p.pos.y + p.eyeHeight, headY = t.y + (t.mesh.userData.headOffset ?? 1.4);
    const dx = t.x - p.pos.x, dz = t.z - p.pos.z;
    let dYaw = Math.atan2(-dx, -dz) - p.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2; while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    p.yaw += dYaw * Math.min(1, dt * 8.5);
    p.pitch += (Math.atan2(headY - eyeY, Math.hypot(dx, dz) || 1) - p.pitch) * Math.min(1, dt * 8.5);
    const strafe = Math.sin(simNow * 0.0014);
    p.pos.x += Math.cos(p.yaw) * strafe * 4.5 * dt;
    p.pos.z += -Math.sin(p.yaw) * strafe * 4.5 * dt;
    if (Math.abs(dYaw) < 0.14) weaponSys.fireActiveWeapon(state.activeSector, state.enemies, wrappedCombatApi);
  }

  function syncShaderUniforms(tSec, dt) {
    skyMat.uniforms.uTime.value = tSec;
    const lightningOn = Boolean(biome.aesthetic.weather?.lightning_enabled) && state.activeSector?.def?.biome_archetype === 'rooftop_uplinks';
    skyMat.uniforms.uLightning.value = lightningOn && Math.sin(tSec * 1.7) > 0.985 ? 0.65 : 0.0;
    wetUniforms.uWetTime.value = tSec;
    weaponSys.parallaxHoloMat.uniforms.uTime.value = tSec;
    renderPipeline.enemyShieldMat.uniforms.uTime.value = tSec;
    visorPass.uniforms.uTime.value = tSec;
    visorPass.uniforms.uScopeActive.value = 0.0;
    visorPass.uniforms.uDmgVig.value = state.dmgVignette || 0;
    visorPass.uniforms.uShieldVig.value = state.shieldVignette || 0;
    if (dt > 0) {
      state.chromaSpike = Math.max(0, state.chromaSpike - dt * 2.8);
      renderPipeline.updateDynamicLights(dt);
    }
    visorPass.uniforms.uChroma.value = 0.0008 + state.chromaSpike * 0.0030;
  }

  function renderFrame(tSec) {
    renderPipeline.updatePostFxFrame(tSec, state.activeSector);
    pools.syncInstancedPools(state.tracers, state.particles, state.projectiles);
    camera.updateMatrixWorld(false);
    worldArena.worldRoot.updateMatrixWorld(false);
    dynamicGroup.updateMatrixWorld(false);
    renderPipeline.pools.tracerInst.parent?.updateMatrixWorld(false);
    if (blastBounceLight.intensity > 0.05) blastBounceLight.updateMatrixWorld(false);
    renderPipeline.getPipScopeRenderer()?.(false);
    composer.render();
  }

  function syncCameraToPlayer() {
    const p = state.player;
    camera.position.set(
      p.pos.x + state.shakeOffX,
      p.pos.y + p.eyeHeight + state.shakeOffY,
      p.pos.z
    );
    camera.rotation.set(p.pitch, p.yaw, p.camRoll, 'YXZ');
    camera.updateMatrixWorld(false);
  }

  function stepSim(dt) {
    if (state.phase !== 'playing') return;
    state.simTick++;
    state.simTimeMs = state.simTick * (1000 / 60);
    const simNow = state.simTimeMs;
    const tSec = simNow * 0.001;

    syncShaderUniforms(tSec, dt);
    worldArena.updateWorldAnimations(tSec, dt, state.activeSector);

    const p = state.player;
    state.playElapsedSec += dt;
    if (state.playElapsedSec > 3.5 && !state.hudCache.hintFaded) {
      state.hudCache.hintFaded = true;
      elControlsHint?.classList.add('faded');
    }
    updateAIAutoDemo(dt, simNow);

    if (state.waveGraceTimer > 0) state.waveGraceTimer = Math.max(0, state.waveGraceTimer - dt);
    if (state.comboTimer > 0) {
      state.comboTimer = Math.max(0, state.comboTimer - dt);
      if (state.comboTimer === 0 && state.combo > 0) { state.combo = 0; wrappedCombatApi.updateHud(); }
    }
    p.timeSinceHit += dt;
    if (p.timeSinceHit >= biome.player.shield_regen_delay && p.shield < p.maxShield) {
      p.shield = Math.min(p.maxShield, p.shield + biome.player.shield_regen_rate * dt);
    }
    if (p.adrenalineTimer > 0) p.adrenalineTimer = Math.max(0, p.adrenalineTimer - dt);

    const { moving, sprinting } = playerCtrl.updatePlayerMovement(dt, dt, p, keys, state.activeSector, wrappedCombatApi, state);

    // Extraction gate walk-in check
    const eg = state.activeSector.extractionGate;
    if (eg && eg.targetSectorId && Math.hypot(p.pos.x - eg.x, p.pos.z - eg.z) <= eg.radius && Math.abs(p.pos.y - eg.y) <= 2.2) {
      enterSector(eg.targetSectorId, true);
    }

    state.shake = Math.max(0, state.shake - dt * 1.45);
    state.shakeOffX = (streams.vfxPrng.next() - 0.5) * state.shake * 0.35;
    state.shakeOffY = (streams.vfxPrng.next() - 0.5) * state.shake * 0.35;
    syncCameraToPlayer();

    const w = weaponSys.getActiveWeapon();
    if (w && !w.reloading && mouseLeftDown && w.mode === 'auto') {
      weaponSys.fireActiveWeapon(state.activeSector, state.enemies, wrappedCombatApi);
    }
    const { reloadJustFinished } = weaponSys.updateWeaponRigAndOptics(dt, dt, moving, sprinting, state.activeSector, state.enemies);
    if (reloadJustFinished) wrappedCombatApi.updateHud();
    weaponSys.weaponRig.updateMatrixWorld(false);

    const gap = Math.round(6 + (moving ? 5 : 0) + state.recoilKick * 90 + (w?.slot === 2 ? 7 : 0));
    if (state.hudCache.gap !== gap) {
      state.hudCache.gap = gap;
      const d = gap - 6;
      if (elChT) elChT.style.transform = `translate3d(0,${-d}px,0)`;
      if (elChB) elChB.style.transform = `translate3d(0,${d}px,0)`;
      if (elChL) elChL.style.transform = `translate3d(${-d}px,0,0)`;
      if (elChR) elChR.style.transform = `translate3d(${d}px,0,0)`;
    }

    if (state.hitmarkerTimer > 0) {
      state.hitmarkerTimer -= dt;
      if (state.hitmarkerTimer <= 0) elHitmarker?.classList.remove('show', 'kill');
    }
    if (state.dmgVignette > 0) state.dmgVignette = Math.max(0, state.dmgVignette - dt * 1.8);
    if (state.shieldVignette > 0) state.shieldVignette = Math.max(0, state.shieldVignette - dt * 2.1);

    for (let i = 0; i < state.activeSector.pickups.length; i++) {
      const pk = state.activeSector.pickups[i];
      if (!pk.active) { pk.timer -= dt; if (pk.timer <= 0) { pk.active = true; pk.mesh.visible = true; } continue; }
      pk.mesh.rotation.y += dt * 1.8;
      if (Math.hypot(p.pos.x - pk.x, p.pos.z - pk.z) < 1.65 && Math.abs(p.pos.y - pk.y) < 2.0) {
        if (pk.kind === 'medkit' && (p.hp < p.maxHp || p.shield < p.maxShield)) {
          p.hp = Math.min(p.maxHp, p.hp + pk.amount); p.shield = Math.min(p.maxShield, p.shield + 30);
          pk.active = false; pk.timer = pk.respawnSec; pk.mesh.visible = false;
          combatApi.pushKillFeed(`医疗箱补给 +${pk.amount} 生命`); wrappedCombatApi.updateHud();
        } else if (pk.kind === 'ammo') {
          for (let wi = 0; wi < state.weapons.length; wi++) {
            const wp = state.weapons[wi];
            wp.reserve = Math.min(wp.reserve + wp.magSize * 2, wp.magSize * 7);
          }
          pk.active = false; pk.timer = pk.respawnSec; pk.mesh.visible = false;
          combatApi.pushKillFeed('弹药箱已补给'); wrappedCombatApi.updateHud();
        }
      }
    }

    aiSys.updateEnemiesAndProjectiles(dt, simNow, tSec, state.activeSector, state.enemies, wrappedCombatApi, camera);
    combatApi.updatePuddlesAndParticles(dt, state.activeSector);

    if (manualClock) {
      renderPipeline.tickShadowCadence(
        dt,
        !state.activeSector.def.atmosphere_override?.indoor_enclosed &&
        state.muzzleTimer <= 0 &&
        !mouseLeftDown &&
        state.enemies.some((e) => e.alive) &&
        !(state.player.activeSlot === 3 && (state.player.ads || state.scopeLerp > 0.03))
      );
      const mod10 = state.simTick % 10;
      if (mod10 === 2) combatApi.drawCompass(state.activeSector);
      else if (mod10 === 7) combatApi.drawMinimap(state.activeSector);
    }

    const mod3 = state.simTick % 3;
    if (mod3 === 0) {
      const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
      const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
      const wNow = weaponSys.getActiveWeapon();
      let aliveCnt = 0;
      for (let i = 0; i < state.enemies.length; i++) if (state.enemies[i].alive) aliveCnt++;
      const events = state.pendingTrajEvents.splice(0);
      const rewardDelta = state.score - (state.lastTrajScore || 0);
      state.lastTrajScore = state.score;
      trajectory.recordFrame({
        tick: state.simTick,
        t_ms: Math.round(state.simTimeMs),
        dt: Math.round(dt * 1e6) / 1e6,
        sector: state.sectorNum,
        biome: state.activeSector.def.biome_archetype,
        obs: [
          r2(p.pos.x),
          r2(p.pos.y),
          r2(p.pos.z),
          r3(p.yaw),
          r3(p.pitch),
          Math.round(p.hp),
          Math.round(p.shield),
          r2(p.vel.x),
          r2(p.vel.y),
          r2(p.vel.z),
          p.activeSlot || 1,
          wNow ? wNow.ammo : 0,
          aliveCnt,
          p.grounded ? 1 : 0,
        ],
        action: {
          w: Boolean(keys.KeyW),
          a: Boolean(keys.KeyA),
          s: Boolean(keys.KeyS),
          d: Boolean(keys.KeyD),
          sprint: Boolean(keys.ShiftLeft || keys.ShiftRight),
          jump: Boolean(keys.Space),
          slide: Boolean(p.sliding),
          dash: Boolean(p.dashing),
          grapple: Boolean(p.grappling),
          parry: Boolean(p.parrying),
          tactical: Boolean(keys.KeyF),
          fire: Boolean(mouseLeftDown),
          ads: Boolean(p.ads),
          reload: Boolean(wNow?.reloading),
          slot: p.activeSlot || 1,
        },
        reward: rewardDelta,
        cumulative_score: state.score,
        events,
      });
    } else if (manualClock && mod3 === 2) {
      wrappedCombatApi.updateHud();
    }
  }

  function step(now) {
    requestAnimationFrame(step);
    const realDt = Math.max(0.001, Math.min(0.25, (now - prevTime) / 1000));
    const dt = Math.min(0.05, realDt);
    prevTime = now;

    if (state.phase === 'title') {
      const tSec = now * 0.001;
      syncShaderUniforms(tSec, dt);
      worldArena.updateWorldAnimations(tSec, dt, state.activeSector);
      renderPipeline.updateRainSystem(tSec, state.player.vel, state.activeSector);
      weaponSys.weaponRig.visible = false;
      visorPass.uniforms.uScopeActive.value = 0;
      titleOrbit += dt * 0.16;
      const b = state.activeSector.bounds;
      const cx = (b.min_x + b.max_x) * 0.5;
      const cz = (b.min_z + b.max_z) * 0.5;
      const fy = b.floor_y || 0;
      const isIndoor = Boolean(state.activeSector.def.atmosphere_override?.indoor_enclosed);
      if (isIndoor) {
        const ceilY = b.ceiling_y ?? (fy + 22);
        const rx = Math.min(25, (b.max_x - b.min_x) * 0.32);
        const rz = Math.min(25, (b.max_z - b.min_z) * 0.32);
        const camY = Math.min(ceilY - 2.5, fy + 8.5);
        camera.position.set(cx + Math.sin(titleOrbit) * rx, camY, cz + Math.cos(titleOrbit) * rz);
        camera.lookAt(cx, fy + 3.2, cz);
      } else if (state.activeSector.def.biome_archetype === 'coastal_airbase' && Math.abs(cx) < 1 && Math.abs(cz) < 1 && fy === 0) {
        camera.position.set(Math.sin(titleOrbit) * 41, 18.2, Math.cos(titleOrbit) * 39 + 4);
        camera.lookAt(-6, 3.6, -11);
      } else {
        camera.position.set(cx + Math.sin(titleOrbit) * 34, fy + 15.0, cz + Math.cos(titleOrbit) * 34);
        camera.lookAt(cx, fy + 3.4, cz);
      }
      if (Math.abs(camera.fov - 60) > 1e-4) { camera.fov = 60; camera.updateProjectionMatrix(); }
      combatApi.drawWorldUiOverlay(dt, false, state.activeSector);
      renderFrame(tSec);
      return;
    }

    if (state.phase === 'perk' || state.phase === 'armory') {
      const tSec = state.simTimeMs * 0.001;
      syncShaderUniforms(tSec, dt);
      worldArena.updateWorldAnimations(tSec, dt, state.activeSector);
      renderPipeline.updateRainSystem(tSec, state.player.vel, state.activeSector);
      visorPass.uniforms.uScopeActive.value = 0;
      if (state.phase === 'perk') {
        if (state.perkInputLockTimer > 0) state.perkInputLockTimer = Math.max(0, state.perkInputLockTimer - dt);
        updateAIAutoDemo(dt, state.simTimeMs);
      }
      renderFrame(tSec);
      return;
    }

    if (state.phase === 'playing') {
      if (!manualClock) {
        accum += Math.min(0.05, realDt);
        let subCount = 0;
        const maxSub = 3;
        while (accum >= FIXED_DT && subCount < maxSub) {
          stepSim(FIXED_DT);
          accum -= FIXED_DT;
          subCount++;
        }
        if (subCount >= maxSub && accum > FIXED_DT) accum = Math.min(accum, FIXED_DT);
        if (subCount > 0) {
          renderPipeline.tickShadowCadence(
            subCount * FIXED_DT,
            !state.activeSector.def.atmosphere_override?.indoor_enclosed &&
            state.muzzleTimer <= 0 &&
            !mouseLeftDown &&
            state.enemies.some((e) => e.alive) &&
            !(state.player.activeSlot === 3 && (state.player.ads || state.scopeLerp > 0.03))
          );
          state.uiFrame = ((state.uiFrame || 0) + 1) | 0;
          const rMod = state.uiFrame % 8;
          if (rMod === 2) combatApi.drawCompass(state.activeSector);
          else if (rMod === 6) combatApi.drawMinimap(state.activeSector);
          else if ((state.uiFrame & 1) === 1) wrappedCombatApi.updateHud();
          if ((state.uiFrame % 10) === 0) {
            let aliveN = 0, bossActive = false;
            for (let i = 0; i < state.enemies.length; i++) {
              if (state.enemies[i].alive) { aliveN++; if (state.enemies[i].isBoss) bossActive = true; }
            }
            const hpFrac = state.player.maxHp > 0 ? state.player.hp / state.player.maxHp : 1;
            const tension = Math.min(1, aliveN * 0.1 + (bossActive ? 0.35 : 0) + (1 - hpFrac) * 0.35);
            sfx.setTension(tension, state.activeSector.def.biome_archetype, false);
          }
        }
      }
      const tSec = state.simTimeMs * 0.001;
      renderPipeline.updateRainSystem(tSec, state.player.vel, state.activeSector);
      syncCameraToPlayer();
      const showScope = Boolean(state.player.ads && state.player.activeSlot === 3);
      combatApi.drawWorldUiOverlay(realDt, showScope, state.activeSector);
      renderFrame(tSec);
      return;
    }

    renderFrame(state.simTimeMs * 0.001);
  }

  function applyReplayInputSpec(inputSpec) {
    if (!inputSpec) return;
    if (inputSpec.replaceKeys) {
      for (const k of Object.keys(keys)) keys[k] = false;
    }
    if (inputSpec.keys) {
      for (const [k, v] of Object.entries(inputSpec.keys)) keys[k] = Boolean(v);
    }
    if (typeof inputSpec.yaw === 'number') state.player.yaw = inputSpec.yaw;
    if (typeof inputSpec.pitch === 'number') state.player.pitch = Math.max(-biome.player.max_pitch_rad, Math.min(biome.player.max_pitch_rad, inputSpec.pitch));
    if (typeof inputSpec.yawDelta === 'number') state.player.yaw += inputSpec.yawDelta;
    if (typeof inputSpec.pitchDelta === 'number') state.player.pitch = Math.max(-biome.player.max_pitch_rad, Math.min(biome.player.max_pitch_rad, state.player.pitch + inputSpec.pitchDelta));
    if (typeof inputSpec.slot === 'number') weaponSys.selectWeapon(inputSpec.slot, wrappedCombatApi.updateHud);
    if (typeof inputSpec.ads === 'boolean') {
      state.player.ads = inputSpec.ads;
      const w = weaponSys.getActiveWeapon();
      const tf = inputSpec.ads ? w.adsFov : 74;
      state.player.fov = state.player.fov + (tf - state.player.fov) * 0.72;
      camera.fov = state.player.fov; camera.updateProjectionMatrix();
    }
    if (typeof inputSpec.sector === 'number' || typeof inputSpec.sector === 'string') {
      enterSector(inputSpec.sector, true);
    }
    syncCameraToPlayer();
    if (Array.isArray(inputSpec.actions)) {
      for (const act of inputSpec.actions) {
        if (act === 'jump') playerCtrl.tryJump(state.player);
        else if (act === 'slide') playerCtrl.tryStartSlide(state.player, keys);
        else if (act === 'dash') playerCtrl.tryStartDash(state.player, keys, state);
        else if (act === 'grapple') playerCtrl.tryStartGrapple(state.player, state.activeSector);
        else if (act === 'tactical') playerCtrl.tryTriggerTactical(state.player, state.activeSector, wrappedCombatApi);
        else if (act === 'parry') playerCtrl.tryParryMelee(state.player, state.enemies, state.projectiles, dynamicGroup, wrappedCombatApi, state);
        else if (act === 'reload') weaponSys.startReload(wrappedCombatApi.updateHud);
        else if (act === 'fire') weaponSys.fireActiveWeapon(state.activeSector, state.enemies, wrappedCombatApi);
      }
    }
    if (typeof inputSpec.mouseLeft === 'boolean') {
      const wasDown = mouseLeftDown;
      mouseLeftDown = inputSpec.mouseLeft;
      if (mouseLeftDown && !wasDown && state.phase === 'playing') {
        weaponSys.fireActiveWeapon(state.activeSector, state.enemies, wrappedCombatApi);
      }
    }
  }

  // Read-only Telemetry Hook (R1 + R2 full contract)
  window.__FPS_STATE__ = () => {
    const p = state.player;
    const sec = state.activeSector;
    const boss = state.enemies.find((e) => e.alive && e.isBoss);
    const activeVm = weaponSys.weaponModels[p.activeSlot]?.userData;
    const showScopeNow = Boolean(p.ads && p.activeSlot === 3);
    const hudAdsActive = Boolean(document.getElementById('hud')?.classList.contains('sniper-ads'));
    const hudBleedFree = showScopeNow ? hudAdsActive : true;
    const rigVis = Boolean(weaponSys.weaponRig.visible);
    return {
      phase: state.phase,
      wave: state.wave,
      wantedStars: state.wantedStars,
      score: state.score,
      kills: state.kills,
      projectilesCount: state.projectiles.length,
      activeWeaponSlot: p.activeSlot,
      relaysRemaining: sec.relays.filter((r) => !r.destroyed).length,
      relaysDestroyed: state.relaysDestroyed,
      arena: {
        minX: sec.bounds.min_x, maxX: sec.bounds.max_x,
        minZ: sec.bounds.min_z, maxZ: sec.bounds.max_z,
        minY: sec.bounds.floor_y, maxY: sec.bounds.ceiling_y ?? 48,
      },
      obstacles: sec.obstacles
        .filter((b) => b.active)
        .map((b) => ({
          id: b.id, minX: b.minX, maxX: b.maxX, minY: b.minY, maxY: b.maxY, minZ: b.minZ, maxZ: b.maxZ,
        })),
      ramps: sec.ramps.map((r) => ({
        id: r.id, minX: r.minX, maxX: r.maxX, minZ: r.minZ, maxZ: r.maxZ, y0: r.y0, y1: r.y1,
      })),
      platforms: sec.platforms.map((pl) => ({
        id: pl.id, kind: pl.kind, minX: pl.minX, maxX: pl.maxX, minY: pl.minY, maxY: pl.maxY, minZ: pl.minZ, maxZ: pl.maxZ, walkable: true,
      })),
      grappleAnchors: sec.grappleAnchors.map((ga) => ({
        id: ga.id, x: ga.x, y: ga.y, z: ga.z, label: ga.label, rangeMax: ga.rangeMax,
      })),
      destructibleCover: sec.destructibles
        .filter((d) => d.kind === 'concrete_barrier' || d.kind === 'hangar_glass')
        .map((d) => ({
          id: d.id, kind: d.kind, x: d.x, y: d.y, z: d.z,
          hp: d.hp, maxHp: d.maxHp, destroyed: Boolean(d.broken), obstacleId: d.id,
        })),
      player: {
        x: p.pos.x, y: p.pos.y, z: p.pos.z, elevationY: p.pos.y, eyeY: p.pos.y + p.eyeHeight,
        yaw: p.yaw, pitch: p.pitch, radius: biome.player.radius, height: p.height,
        mouseSensitivity: biome.player.mouse_sens || 0.0022,
        hp: p.hp, maxHp: p.maxHp, shield: p.shield, maxShield: p.maxShield,
        fov: p.fov, grounded: p.grounded,
        dashCount: p.dashCount || 0,
        slideCount: p.slideCount || 0,
        grappleCount: p.grappleCount || 0,
        parryCount: p.parryCount || 0,
        parriedCount: p.parriedCount || 0,
        parryActive: Boolean(p.parrying),
        movementState: p.parrying ? 'parry' : (p.grappling ? 'grapple' : (p.dashing ? 'dash' : (p.sliding ? 'slide' : (p.grounded ? 'ground' : 'air')))),
        activePerks: p.activePerks.map((x) => x.id),
        stats: { ...p.stats },
      },
      weapons: state.weapons.map((w) => {
        const vm = weaponSys.weaponModels[w.slot]?.userData;
        const lVis = Boolean(rigVis && vm?.leftArm?.visible);
        const rVis = Boolean(rigVis && vm?.rightArm?.visible);
        return {
          slot: w.slot, id: w.id, name: w.name, ammo: w.ammo, magSize: w.magSize,
          reserve: w.reserve, reloading: w.reloading, reloadSec: w.reloadSec,
          elementDefault: w.elementDefault || 'kinetic',
          leftArmVisible: lVis,
          rightArmVisible: rVis,
          dualArmsVisible: lVis && rVis,
          attachedMods: [...(vm?.attachedModIds || [])],
        };
      }),
      barrels: sec.barrels.map((b) => ({ id: b.id, x: b.x, y: b.y, z: b.z, hp: b.hp, exploded: b.exploded, element: b.element })),
      relays: sec.relays.map((r) => ({ id: r.id, name: r.name, x: r.x, y: r.y, z: r.z, hp: r.hp, maxHp: r.maxHp, destroyed: r.destroyed })),
      enemies: state.enemies.map((e) => ({
        id: e.id, type: e.type, isBoss: e.isBoss, role: e.role, aiState: e.aiState || null,
        x: e.x, y: e.y, z: e.z,
        headY: e.y + (e.mesh?.userData?.headOffset ?? 1.4), hp: e.hp, maxHp: e.maxHp, shield: e.shield, alive: e.alive,
        riotShieldHp: e.riotShieldHp || 0, riotShieldMaxHp: e.riotShieldMaxHp || 0, riotShieldBroken: Boolean(e.riotShieldBroken),
        salvoPattern: e.isBoss ? e.salvoPattern : undefined,
        salvoCount: e.isBoss ? e.salvoCount : undefined,
        salvoRate: e.isBoss ? e.salvoRate : undefined,
        salvoType: e.isBoss ? e.salvoType : undefined,
      })),
      perkChoices: state.perkChoices.map((pk) => ({ id: pk.id, name: pk.name, rarity: pk.rarity, modId: pk.modUnlock || null })),
      // R2 Telemetry Extensions
      controls: {
        dashKey: 'KeyQ',
        slideKey: 'KeyC',
        grappleKey: 'KeyE',
        tacticalKey: 'KeyF',
        parryKey: 'KeyV',
        scopeModeKey: 'KeyT',
      },
      postfx: {
        ssao: Boolean(renderPipeline.postfxState.ssao),
        ssr: Boolean(renderPipeline.postfxState.ssr),
        godrays: Boolean(renderPipeline.postfxState.godrays),
        bloom: Boolean(renderPipeline.bloomPass?.enabled && (renderPipeline.bloomPass?.strength ?? 0) > 0.001),
        pooledLightsActive: renderPipeline.getPooledLightsActive(),
      },
      sector: state.sectorNum,
      biome: sec.def.biome_archetype,
      sectorsVisited: [...state.sectorsVisited],
      elevationY: p.pos.y,
      maxElevationReached: p.maxElevationReached,
      mobility: {
        sliding: p.sliding,
        dashing: p.dashing,
        grappling: p.grappling,
        tacticalCooldown: Number(p.tacticalCooldown.toFixed(2)),
        parrying: p.parrying,
      },
      destructiblesBroken: state.destructiblesBroken,
      puddlesElectrified: state.puddlesElectrified,
      shockDamageDealt: state.shockDamageDealt,
      puddles: sec.puddles.map((pd) => ({
        id: pd.id, x: pd.x, y: pd.y ?? sec.bounds.floor_y, z: pd.z, rx: pd.rx, rz: pd.rz, radius: pd.radius,
        electrified: pd.electrifiedTimer > 0, timer: Number(pd.electrifiedTimer.toFixed(2)),
      })),
      pipScope: {
        active: Boolean(state.pipScope.active),
        mode: state.pipScope.mode,
        weaponRigVisible: rigVis,
        hudBleedFree,
        renderTargetActive: Boolean(state.pipScope.renderTargetActive),
      },
      optic: {
        pipActive: Boolean(state.pipScope.active),
        renderTargetActive: Boolean(state.pipScope.renderTargetActive),
        weaponRigVisible: rigVis,
        mode: state.pipScope.mode,
        visionMode: state.pipScope.mode,
        hudBleedFree,
      },
      viewmodel: {
        activeSlot: p.activeSlot,
        weaponRigVisible: rigVis,
        leftArmVisible: Boolean(rigVis && activeVm?.leftArm?.visible),
        rightArmVisible: Boolean(rigVis && activeVm?.rightArm?.visible),
        dualArmsVisible: Boolean(rigVis && activeVm?.leftArm?.visible && activeVm?.rightArm?.visible),
      },
      activeMods: state.activeMods.map((m) => ({ ...m })),
      navStuckCount: state.navStuckCount,
      bossWeakpoints: boss ? boss.weakpoints.map((wp) => ({
        id: wp.id, name: wp.name, hp: wp.hp, maxHp: wp.maxHp, destroyed: wp.destroyed,
        disablesAttack: wp.disablesAttack, x: wp.x, y: wp.y, z: wp.z,
      })) : [],
      bossPhase: boss ? boss.bossPhase : 0,
      bossSalvoPattern: boss ? boss.salvoPattern : null,
      bossSalvoCount: boss ? boss.salvoCount : null,
      bossSalvoRate: boss ? boss.salvoRate : null,
      bossSalvoType: boss ? boss.salvoType : null,
      elementalReactions: { ...state.elementalReactions },
      codex: codex.getSnapshot(),
      seed: state.seed,
      stateHash: computeStateHash(state, streams.simPrng, state.enemies, sec.barrels, sec.relays, sec.destructibles),
      trajectoryFrames: trajectory.getCount(),
    };
  };
  window.__EXPORT_RL_TRAJECTORY__ = () => trajectory.exportJsonl();
  window.__EXPORT_FPS_TRAJECTORY__ = window.__EXPORT_RL_TRAJECTORY__;
  window.__FPS_EXPORT_TRAJECTORY__ = window.__EXPORT_RL_TRAJECTORY__;
  window.__FPS_REPLAY__ = {
    FIXED_DT,
    getSimTick: () => state.simTick,
    getSimTimeMs: () => state.simTimeMs,
    getSeed: () => state.seed,
    getStateHash: () => computeStateHash(
      state, streams.simPrng, state.enemies,
      state.activeSector.barrels, state.activeSector.relays, state.activeSector.destructibles
    ),
    setAutoStep: (enabled) => { manualClock = !enabled; },
    reset: (seed, startPhase = 'playing') => {
      for (const k of Object.keys(keys)) keys[k] = false;
      resetGame(startPhase, false, seed ?? state.seed);
      manualClock = true;
      syncCameraToPlayer();
      renderFrame(state.simTimeMs * 0.001);
      return window.__FPS_STATE__();
    },
    stepTicks: (n = 1, inputSpec = null) => {
      manualClock = true;
      if (inputSpec) applyReplayInputSpec(inputSpec);
      const count = Math.max(0, Math.floor(Number(n) || 0));
      for (let i = 0; i < count; i++) stepSim(FIXED_DT);
      const tSec = state.simTimeMs * 0.001;
      renderPipeline.updateRainSystem(tSec, state.player.vel, state.activeSector);
      syncCameraToPlayer();
      const showScope = Boolean(state.player.ads && state.player.activeSlot === 3);
      combatApi.drawWorldUiOverlay(FIXED_DT, showScope, state.activeSector);
      renderFrame(tSec);
      return window.__FPS_STATE__();
    },
    playTickLog: (seed, tickActions = [], totalTicks = 60) => {
      for (const k of Object.keys(keys)) keys[k] = false;
      resetGame('playing', false, seed ?? state.seed);
      manualClock = true;
      const byTick = new Map();
      for (const entry of tickActions || []) {
        const tk = Math.max(0, Math.floor(Number(entry.tick) || 0));
        if (!byTick.has(tk)) byTick.set(tk, []);
        byTick.get(tk).push(entry);
      }
      const total = Math.max(0, Math.floor(Number(totalTicks) || 0));
      for (let t = 0; t < total; t++) {
        const list = byTick.get(t);
        if (list) {
          for (const spec of list) applyReplayInputSpec(spec);
        }
        stepSim(FIXED_DT);
      }
      const tSec = state.simTimeMs * 0.001;
      renderPipeline.updateRainSystem(tSec, state.player.vel, state.activeSector);
      syncCameraToPlayer();
      const showScope = Boolean(state.player.ads && state.player.activeSlot === 3);
      combatApi.drawWorldUiOverlay(FIXED_DT, showScope, state.activeSector);
      renderFrame(tSec);
      return window.__FPS_STATE__();
    },
  };

  resetGame('title', false, initialSeed);

  // Boot Shader Pre-Warming across ALL 3 Sectors + PostFX + 3D PiP Scope for sub-18ms SwiftShader p99
  {
    const warmList = [
      ...pools.fireballPool.map((p) => p.mesh),
      ...pools.shockPool.map((p) => p.mesh),
      ...pools.empSpherePool.map((p) => p.mesh),
      ...pools.decalPool.map((p) => p.mesh),
      ...pools.shellPool.map((p) => p.mesh),
      ...pools.grenadePool.map((p) => p.mesh),
      ...pools.telegraphBeamPool.map((p) => p.mesh),
      ...pools.leapArcPool.map((p) => p.line),
      ...pools.smokePool.map((p) => p.mesh),
      ...pools.droneTetherPool.map((p) => p.mesh),
      pools.grappleCableMesh,
      pools.holoBarrierMesh,
    ];
    const instWarmList = [pools.boltInst, pools.sparkInst, pools.cubeInst, pools.tracerInst];
    const prevCamPos = camera.position.clone();
    const prevCamRot = camera.rotation.clone();

    const sp0 = biome.sectors[0]?.player_spawn || [0, 0, 28];
    const warmPos = new THREE.Vector3(sp0[0], sp0[1] + 1.15, sp0[2] - 3.5);
    const warmMat = new THREE.Matrix4().compose(warmPos, new THREE.Quaternion(), new THREE.Vector3(0.01, 0.01, 0.01));
    const warmCol = new THREE.Color(0xffffff);
    for (const im of instWarmList) {
      im.setMatrixAt(0, warmMat);
      im.setColorAt(0, warmCol);
      im.count = 1;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    const prevStates = warmList.map((wm) => ({ wm, pos: wm.position.clone(), scale: wm.scale.clone(), vis: wm.visible }));
    for (const wm of warmList) { wm.position.copy(warmPos); wm.scale.setScalar(0.01); wm.visible = true; }
    for (const p of pools.fireballPool) p.mat.uniforms.uAge.value = 0.2;
    for (const p of pools.shockPool) p.mat.uniforms.uAge.value = 0.2;
    for (const p of pools.empSpherePool) p.mat.uniforms.uAge.value = 0.2;

    const wShield = new THREE.Mesh(renderPipeline.SHIELD_SPHERE_GEO, renderPipeline.enemyShieldMat);
    wShield.position.copy(warmPos); wShield.scale.setScalar(0.001); wShield.frustumCulled = false; scene.add(wShield);
    const extraWarmMeshes = [];
    const addWarmMatMesh = (geo, mat) => {
      if (!geo || !mat) return;
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(warmPos); m.scale.setScalar(0.001); m.frustumCulled = false;
      scene.add(m); extraWarmMeshes.push(m);
    };
    addWarmMatMesh(renderPipeline.poolGeo.CUBE_PART_GEO || renderPipeline.SHIELD_SPHERE_GEO, worldArena.concreteDamagedMat);
    addWarmMatMesh(renderPipeline.poolGeo.UNIT_CYL_GEO, renderPipeline.enemyLaserMat);
    addWarmMatMesh(renderPipeline.poolGeo.UNIT_CYL_GEO, renderPipeline.bossSearchConeMat);
    addWarmMatMesh(renderPipeline.poolGeo.UNIT_CYL_GEO, renderPipeline.empSpireConeMat);
    const dummyEnemies = ['trooper', 'hound', 'drone', 'juggernaut', 'valkyrie_boss'].map((tid) => {
      const dm = aiSys.buildEnemyMesh(aiSys.ENEMY_TYPES[tid], { shield: 1 });
      dm.position.copy(warmPos); dm.scale.setScalar(0.001); scene.add(dm);
      return dm;
    });

    const prevRigVis = weaponSys.weaponRig.visible;
    const prevMuzzleVis = weaponSys.muzzleFlashGroup.visible;
    const prevWepVis = [1, 2, 3, 4].map((s) => weaponSys.weaponModels[s].visible);
    const prevModVis = [];
    weaponSys.weaponRig.visible = true;
    weaponSys.muzzleFlashGroup.visible = true;
    for (let s = 1; s <= 4; s++) {
      weaponSys.weaponModels[s].visible = true;
      const mg = weaponSys.weaponModels[s].userData?.modGroups;
      if (mg) {
        for (const grp of Object.values(mg)) {
          prevModVis.push({ grp, vis: grp.visible });
          grp.visible = true;
        }
      }
    }

    const prevPipActive = weaponSys.pipScopeMat.uniforms.uActive.value;
    const prevPipMode = weaponSys.pipScopeMat.uniforms.uMode.value;
    const prevFlashInt = wetUniforms.uFlashInt.value;
    const prevDmgVig = visorPass.uniforms.uDmgVig.value;
    const prevShieldVig = visorPass.uniforms.uShieldVig.value;
    weaponSys.pipScopeMat.uniforms.uActive.value = 1.0;
    wetUniforms.uFlashInt.value = 1.0;
    visorPass.uniforms.uDmgVig.value = 0.5;
    visorPass.uniforms.uShieldVig.value = 0.5;

    // Make ALL sectors + exterior + sky visible so every sector material & shader compiles at boot
    for (const sState of worldArena.sectorStates.values()) sState.group.visible = true;
    worldArena.exteriorGroup.visible = worldArena.exteriorGroup.children.length > 0;
    renderPipeline.skyMesh.visible = true;

    const warmViews = [];
    for (let i = 0; i < Math.max(3, biome.sectors.length); i++) {
      const secDef = biome.sectors[i % biome.sectors.length];
      const b = secDef.bounds;
      const cx = (b.min_x + b.max_x) * 0.5;
      const cz = (b.min_z + b.max_z) * 0.5;
      const fy = b.floor_y || 0;
      const sp = secDef.player_spawn;
      warmViews.push({
        secNum: secDef.sector_num,
        pos: [sp[0], sp[1] + 1.62, sp[2]],
        look: [cx, fy + 1.6, cz],
        mode: i % 3,
      });
    }
    for (const wv of warmViews) {
      const ws = worldArena.getSectorByNumber(wv.secNum);
      if (ws) {
        renderPipeline.applySectorAtmosphere(ws.def);
        worldArena.syncPuddleUniforms(ws);
      }
      camera.position.set(...wv.pos);
      camera.lookAt(...wv.look);
      camera.updateMatrixWorld(true);
      weaponSys.pipScopeMat.uniforms.uMode.value = wv.mode;
      renderPipeline.scheduleShadowUpdate(true, true);
      renderer.compile(scene, camera);
      renderPipeline.updatePostFxFrame(0, ws || state.activeSector, true);
      renderPipeline.getPipScopeRenderer()?.(true);
      composer.render();
    }

    weaponSys.pipScopeMat.uniforms.uActive.value = prevPipActive;
    weaponSys.pipScopeMat.uniforms.uMode.value = prevPipMode;
    wetUniforms.uFlashInt.value = prevFlashInt;
    visorPass.uniforms.uDmgVig.value = prevDmgVig;
    visorPass.uniforms.uShieldVig.value = prevShieldVig;
    weaponSys.weaponRig.visible = prevRigVis;
    weaponSys.muzzleFlashGroup.visible = prevMuzzleVis;
    for (let s = 1; s <= 4; s++) weaponSys.weaponModels[s].visible = prevWepVis[s - 1];
    for (const pm of prevModVis) pm.grp.visible = pm.vis;
    for (const dm of dummyEnemies) scene.remove(dm);
    for (const em of extraWarmMeshes) scene.remove(em);
    scene.remove(wShield);
    for (const im of instWarmList) {
      im.count = 0;
      im.instanceMatrix.needsUpdate = true;
    }
    for (const st of prevStates) { st.wm.position.copy(st.pos); st.wm.scale.copy(st.scale); st.wm.visible = st.vis; }
    worldArena.activateSectorVisibility(state.activeSector.def.id);
    camera.position.copy(prevCamPos); camera.rotation.copy(prevCamRot); camera.updateMatrixWorld(true);
    scene.updateMatrixWorld(true);
    scene.matrixWorldAutoUpdate = false;
  }

  combatApi.warmHudSkia?.();
  step(performance.now());
}
