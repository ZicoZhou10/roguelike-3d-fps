// ============================================================================
// MODULE 4: KINETIC PLAYER MOBILITY (SPRINT, JUMP, SLIDE, DASH, GRAPPLE, TACTICAL, PARRY)
// ============================================================================
import * as THREE from 'three';
import { resolveEntityCollision3D, hasHeadroom, segmentBlockedByObstacles } from './world_arena.js';

export function createPlayerController({ biome, sfx, renderPipeline, camera }) {
  const pCfg = biome.player;
  const _fwd = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _move = new THREE.Vector3();
  const _tmpAnchor = new THREE.Vector3();
  const _tmpEye = new THREE.Vector3();
  const _tmpDir = new THREE.Vector3();
  const _tmpMid = new THREE.Vector3();
  const _upVec = new THREE.Vector3(0, 1, 0);

  function setLookForward(out, p) {
    const cp = Math.cos(p.pitch);
    return out.set(-Math.sin(p.yaw) * cp, Math.sin(p.pitch), -Math.cos(p.yaw) * cp).normalize();
  }

  function initPlayerState(p, sector) {
    p.pos.set(...sector.player_spawn);
    p.vel.set(0, 0, 0);
    p.yaw = 0;
    p.pitch = 0;
    p.maxHp = pCfg.max_hp;
    p.hp = pCfg.max_hp;
    p.maxShield = pCfg.max_shield;
    p.shield = pCfg.max_shield;
    p.timeSinceHit = 99;
    p.grounded = true;
    p.jumpsUsed = 0;
    p.fov = 74;
    p.ads = false;
    p.activeSlot = 1;
    p.adrenalineTimer = 0;
    p.activePerks = [];
    p.eyeHeight = pCfg.eye_height;
    p.height = pCfg.height;
    p.maxElevationReached = sector.player_spawn[1];

    // Kinetic mobility states
    p.coyoteTimer = 0;
    p.sliding = false;
    p.slideTimer = 0;
    p.slideCooldown = 0;
    p.slideDirX = 0;
    p.slideDirZ = -1;
    p.dashing = false;
    p.dashTimer = 0;
    p.dashCooldown = 0;
    p.dashDirX = 0;
    p.dashDirZ = -1;
    p.invulnTimer = 0;
    p.grappling = false;
    p.grappleTimer = 0;
    p.grappleCooldown = 0;
    p.grappleTarget = null;
    p.tacticalCooldown = 0;
    p.holoBarrierTimer = 0;
    p.holoBarrierPos = new THREE.Vector3();
    p.holoBarrierNormal = new THREE.Vector3(0, 0, 1);
    p.parrying = false;
    p.parryTimer = 0;
    p.parryCooldown = 0;
    p.camRoll = 0;
    p.dashCount = 0;
    p.slideCount = 0;
    p.grappleCount = 0;
    p.parryCount = 0;
    p.parriedCount = 0;
  }

  function tryJump(p) {
    const maxJumps = p.stats.doubleJump ? 3 : 2;
    if (p.grappling) {
      p.grappling = false;
      p.vel.y = Math.max(p.vel.y, pCfg.jump_velocity * 1.12);
      p.jumpsUsed = 1;
      sfx.playJump?.(true);
      return true;
    }
    if (p.grounded || p.coyoteTimer > 0 || p.jumpsUsed < maxJumps) {
      const wasGrounded = p.grounded || p.coyoteTimer > 0;
      p.vel.y = pCfg.jump_velocity;
      if (p.sliding) {
        // Slide-Hop momentum boost
        p.vel.x *= 1.18;
        p.vel.z *= 1.18;
        p.sliding = false;
        p.slideTimer = 0;
      }
      p.grounded = false;
      p.coyoteTimer = 0;
      p.jumpsUsed = wasGrounded ? 1 : p.jumpsUsed + 1;
      sfx.playJump?.(!wasGrounded);
      return true;
    }
    return false;
  }

  function tryStartSlide(p, keys) {
    if (p.sliding || p.slideCooldown > 0) return false;
    _fwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    _right.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    _move.set(0, 0, 0);
    if (keys.KeyW) _move.add(_fwd);
    if (keys.KeyS) _move.sub(_fwd);
    if (keys.KeyD) _move.add(_right);
    if (keys.KeyA) _move.sub(_right);
    if (_move.lengthSq() < 0.001) _move.copy(_fwd);
    else _move.normalize();

    p.sliding = true;
    p.slideTimer = pCfg.slide_duration;
    p.slideCooldown = 0.45;
    p.slideDirX = _move.x;
    p.slideDirZ = _move.z;
    p.slideCount++;
    sfx.playMobility?.('slide');
    return true;
  }

  function tryStartDash(p, keys, state) {
    if (p.dashing || p.dashCooldown > 0) return false;
    _fwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    _right.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    _move.set(0, 0, 0);
    if (keys.KeyW) _move.add(_fwd);
    if (keys.KeyS) _move.sub(_fwd);
    if (keys.KeyD) _move.add(_right);
    if (keys.KeyA) _move.sub(_right);
    if (_move.lengthSq() < 0.001) _move.copy(_fwd);
    else _move.normalize();

    p.dashing = true;
    p.dashTimer = pCfg.dash_duration;
    p.dashCooldown = pCfg.dash_cooldown;
    p.invulnTimer = Math.max(p.invulnTimer, 0.22);
    p.dashDirX = _move.x;
    p.dashDirZ = _move.z;
    p.vel.y = Math.max(p.vel.y, 0.8);
    p.dashCount++;
    state.chromaSpike = Math.min(1.0, state.chromaSpike + 0.55);
    sfx.playMobility?.('dash');
    return true;
  }

  function tryStartGrapple(p, activeSector) {
    if (p.grappling) {
      p.grappling = false;
      return false;
    }
    if (p.grappleCooldown > 0) return false;
    _tmpEye.set(p.pos.x, p.pos.y + Math.max(p.eyeHeight, pCfg.eye_height), p.pos.z);
    setLookForward(_fwd, p);

    let best = null;
    let bestScore = -1e9;
    const anchors = activeSector.grappleAnchors || [];
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      _tmpAnchor.set(a.x, a.y, a.z);
      const dist = _tmpEye.distanceTo(_tmpAnchor);
      if (dist < 2.4 || dist > (a.rangeMax || pCfg.grapple_range)) continue;
      _tmpDir.subVectors(_tmpAnchor, _tmpEye).normalize();
      const dot = _fwd.dot(_tmpDir);
      if (dot < 0.45) continue; // generous forward cone for responsive grapple feel
      if (segmentBlockedByObstacles(_tmpEye, _tmpAnchor, activeSector)) continue;
      const score = dot * 10 - dist * 0.08;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    if (!best) return false;
    p.sliding = false;
    p.slideTimer = 0;
    p.grappling = true;
    p.grappleTimer = 1.35;
    p.grappleCooldown = 3.2;
    p.grappleTarget = best;
    p.grounded = false;
    p.grappleCount++;
    sfx.playMobility?.('grapple');
    return true;
  }

  function tryTriggerTactical(p, activeSector, combatApi) {
    if (p.tacticalCooldown > 0) return false;
    p.tacticalCooldown = pCfg.tactical_cooldown;
    // Deploy Holo-Barrier 2.4m in front + release localized 12m EMP Pulse!
    _fwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw)).normalize();
    p.holoBarrierPos.set(p.pos.x + _fwd.x * 2.4, p.pos.y + 0.9, p.pos.z + _fwd.z * 2.4);
    p.holoBarrierNormal.copy(_fwd);
    p.holoBarrierTimer = 6.0;

    const hbMesh = renderPipeline.pools.holoBarrierMesh;
    hbMesh.position.copy(p.holoBarrierPos);
    hbMesh.rotation.set(0, p.yaw, 0);
    hbMesh.visible = true;

    combatApi.triggerEmpPulse(new THREE.Vector3(p.pos.x, p.pos.y + 1.0, p.pos.z), 12.0, 35, activeSector);
    combatApi.pushKillFeed?.('EMP脉冲 + 全息屏障展开!', 'emp');
    return true;
  }

  function tryParryMelee(p, enemies, projectiles, dynamicGroup, combatApi, state) {
    if (p.parrying || p.parryCooldown > 0) return false;
    p.parrying = true;
    p.parryTimer = pCfg.parry_window;
    p.parryCooldown = pCfg.parry_cooldown;
    p.parryCount++;
    sfx.playMobility?.('parry');

    _tmpEye.set(p.pos.x, p.pos.y + p.eyeHeight, p.pos.z);
    setLookForward(_fwd, p);
    renderPipeline.acquireDynamicLight?.({ pos: _tmpEye.clone().addScaledVector(_fwd, 1.4), color: 0x38bdf8, intensity: 48, distance: 14, duration: 0.16, priority: 1, flashBoost: 0.9 });

    // Melee strike on close enemies
    for (let i = 0; i < enemies.length; i++) {
      const en = enemies[i];
      if (!en.alive) continue;
      const dx = en.x - p.pos.x, dz = en.z - p.pos.z;
      const dist = Math.hypot(dx, en.y + 1.0 - p.pos.y, dz);
      if (dist <= 3.2) {
        _tmpDir.set(dx, 0, dz).normalize();
        if (_fwd.x * _tmpDir.x + _fwd.z * _tmpDir.z > 0.25) {
          en.staggerTimer = Math.max(en.staggerTimer, 1.0);
          combatApi.damageEnemy(en, 65 * p.stats.damageMult, false, new THREE.Vector3(en.x, en.y + 1.2, en.z), state.activeSector, { element: 'kinetic' });
        }
      }
    }

    // Deflect incoming enemy bolts!
    let deflected = 0;
    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      if (pr.fromPlayer) continue;
      const pPos = pr.isBoltInst ? pr.pos : pr.mesh.position;
      if (pPos.distanceTo(_tmpEye) <= 4.0) {
        pr.fromPlayer = true;
        pr.parried = true;
        pr.damage = Math.max(45, pr.damage * 3.0);
        pr.vel.copy(_fwd).multiplyScalar(32.0);
        pr.life = 2.5;
        if (pr.isBoltInst) {
          pr.color = 0x38bdf8;
          pr.quat.setFromUnitVectors(_upVec, _fwd);
          pr.visible = true;
        } else if (pr.poolSlot?.mat) {
          pr.poolSlot.mat.color.setHex(0x38bdf8);
        }
        deflected++;
      }
    }
    if (deflected > 0) {
      p.parriedCount += deflected;
      state.score += 100 * deflected;
      state.pushTrajEvent?.('parry_reflect', { count: deflected, scoreDelta: 100 * deflected });
      combatApi.spawnDamagePop(_tmpEye.clone().addScaledVector(_fwd, 2.0), 'PARRY!', 'emp');
      combatApi.pushKillFeed(`近战弹反 x${deflected}!`, 'emp');
    }
    return true;
  }

  function updatePlayerMovement(dt, realDt, p, keys, activeSector, combatApi, state) {
    if (p.slideCooldown > 0) p.slideCooldown = Math.max(0, p.slideCooldown - dt);
    if (p.dashCooldown > 0) p.dashCooldown = Math.max(0, p.dashCooldown - dt);
    if (p.grappleCooldown > 0) p.grappleCooldown = Math.max(0, p.grappleCooldown - dt);
    if (p.tacticalCooldown > 0) p.tacticalCooldown = Math.max(0, p.tacticalCooldown - dt);
    if (p.parryCooldown > 0) p.parryCooldown = Math.max(0, p.parryCooldown - dt);
    if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);

    if (p.parryTimer > 0) {
      p.parryTimer = Math.max(0, p.parryTimer - dt);
      if (p.parryTimer <= 0) p.parrying = false;
    }
    if (p.holoBarrierTimer > 0) {
      p.holoBarrierTimer = Math.max(0, p.holoBarrierTimer - dt);
      if (p.holoBarrierTimer <= 0) renderPipeline.pools.holoBarrierMesh.visible = false;
    }

    if (keys.ArrowLeft) p.yaw += 2.3 * dt;
    if (keys.ArrowRight) p.yaw -= 2.3 * dt;
    if (keys.ArrowUp) p.pitch = Math.min(pCfg.max_pitch_rad, p.pitch + 1.8 * dt);
    if (keys.ArrowDown) p.pitch = Math.max(-pCfg.max_pitch_rad, p.pitch - 1.8 * dt);

    _fwd.set(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    _right.set(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    _move.set(0, 0, 0);
    if (keys.KeyW) _move.add(_fwd);
    if (keys.KeyS) _move.sub(_fwd);
    if (keys.KeyD) _move.add(_right);
    if (keys.KeyA) _move.sub(_right);
    const moving = _move.lengthSq() > 0.001;
    if (moving) _move.normalize();

    const forcedCrouchPre = (p.height < pCfg.height - 0.01) && !hasHeadroom(p.pos.x, p.pos.y, p.pos.z, pCfg.radius, pCfg.height, activeSector);
    const crouchingNow = Boolean(keys.KeyC || keys.ControlLeft) || forcedCrouchPre;
    const sprinting = Boolean(keys.ShiftLeft || keys.ShiftRight) && moving && !p.ads && !p.sliding && !crouchingNow;
    const adrenSpeed = p.adrenalineTimer > 0 ? 1.25 : 1.0;

    // Velocity calculation across kinetic states
    if (p.grappling && p.grappleTarget) {
      p.grappleTimer -= dt;
      _tmpEye.set(p.pos.x, p.pos.y + p.eyeHeight, p.pos.z);
      _tmpAnchor.set(p.grappleTarget.x, p.grappleTarget.y, p.grappleTarget.z);
      const dist = _tmpEye.distanceTo(_tmpAnchor);
      if (dist < 2.4 || p.grappleTimer <= 0) {
        p.grappling = false;
        p.vel.y = Math.max(p.vel.y, 4.5);
        renderPipeline.pools.grappleCableMesh.visible = false;
      } else {
        _tmpDir.subVectors(_tmpAnchor, _tmpEye).normalize();
        const pullV = pCfg.grapple_speed;
        p.vel.x += (_tmpDir.x * pullV - p.vel.x) * (1 - Math.exp(-12 * dt));
        p.vel.y += (_tmpDir.y * pullV + 2.5 - p.vel.y) * (1 - Math.exp(-12 * dt));
        p.vel.z += (_tmpDir.z * pullV - p.vel.z) * (1 - Math.exp(-12 * dt));
      }
    } else if (p.dashing) {
      p.dashTimer -= dt;
      const dSpd = pCfg.dash_speed * p.stats.speedMult;
      p.vel.x = p.dashDirX * dSpd;
      p.vel.z = p.dashDirZ * dSpd;
      if (p.dashTimer <= 0) p.dashing = false;
    } else if (p.sliding) {
      p.slideTimer -= dt;
      const elapsed = pCfg.slide_duration - p.slideTimer;
      const sSpd = pCfg.slide_speed * p.stats.speedMult * Math.exp(-2.15 * elapsed);
      p.vel.x = p.slideDirX * sSpd;
      p.vel.z = p.slideDirZ * sSpd;
      if (p.slideTimer <= 0) {
        p.sliding = false;
      }
    } else {
      const baseSpeed = crouchingNow ? pCfg.walk_speed * 0.65 : (sprinting ? pCfg.sprint_speed : pCfg.walk_speed);
      const speed = baseSpeed * p.stats.speedMult * adrenSpeed;
      p.vel.x = _move.x * speed;
      p.vel.z = _move.z * speed;
    }

    // Crouch/Slide capsule height & eyeHeight interpolation
    const wantCrouch = p.sliding || Boolean(keys.KeyC || keys.ControlLeft);
    const forcedCrouch = !hasHeadroom(p.pos.x, p.pos.y, p.pos.z, pCfg.radius, pCfg.height, activeSector);
    const effectiveCrouch = wantCrouch || (p.height < pCfg.height - 0.01 && forcedCrouch);
    p.height = effectiveCrouch ? pCfg.crouch_height : pCfg.height;
    const targetEye = effectiveCrouch ? 0.88 : pCfg.eye_height;
    p.eyeHeight += (targetEye - p.eyeHeight) * (1 - Math.exp(-18 * dt));

    const shatterGlassOnMotion = () => {
      const horizSpd = Math.hypot(p.vel.x, p.vel.z);
      if (!(p.dashing || p.sliding || p.grappling || horizSpd > 14.0)) return;
      for (let i = 0; i < activeSector.destructibles.length; i++) {
        const d = activeSector.destructibles[i];
        if (d.broken || d.kind !== 'hangar_glass' || !d.aabb) continue;
        const b = d.aabb;
        if (
          p.pos.x >= b.minX - 0.85 && p.pos.x <= b.maxX + 0.85 &&
          p.pos.y + p.height >= b.minY - 0.3 && p.pos.y <= b.maxY + 0.3 &&
          p.pos.z >= b.minZ - 0.85 && p.pos.z <= b.maxZ + 0.85
        ) {
          combatApi.damageDestructible(d, 999, new THREE.Vector3(p.pos.x, d.y, p.pos.z), activeSector);
        }
      }
    };
    shatterGlassOnMotion();

    // Sub-stepped 3D integration (zero floor/platform tunneling)
    const disp = Math.hypot(p.vel.x * dt, p.vel.y * dt, p.vel.z * dt);
    const subSteps = Math.max(1, Math.min(6, Math.ceil(disp / 0.22)));
    const subDt = dt / subSteps;
    let grounded = false;
    for (let s = 0; s < subSteps; s++) {
      const stepPrevY = p.pos.y;
      p.pos.x += p.vel.x * subDt;
      p.pos.z += p.vel.z * subDt;
      if (!p.grappling) p.vel.y -= pCfg.gravity * subDt;
      p.pos.y += p.vel.y * subDt;
      if (resolveEntityCollision3D(p.pos, stepPrevY, p.vel, pCfg.radius, p.height, activeSector, { sliding: p.sliding || effectiveCrouch })) {
        grounded = true;
      }
      shatterGlassOnMotion();
    }
    p.grounded = grounded;
    if (p.grounded) {
      p.vel.y = 0;
      p.jumpsUsed = 0;
      p.coyoteTimer = 0.12;
    } else {
      p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);
    }

    if (p.pos.y > p.maxElevationReached) p.maxElevationReached = p.pos.y;

    // Jump Pads
    for (let i = 0; i < activeSector.jumpPads.length; i++) {
      const jp = activeSector.jumpPads[i];
      if (jp.cooldown > 0) { jp.cooldown = Math.max(0, jp.cooldown - dt); continue; }
      if (Math.hypot(p.pos.x - jp.x, p.pos.z - jp.z) <= jp.radius && Math.abs(p.pos.y - jp.y) <= 1.2) {
        p.vel.y = jp.boostVy;
        if (jp.boostForward > 0) {
          p.vel.x += -Math.sin(p.yaw) * jp.boostForward;
          p.vel.z += -Math.cos(p.yaw) * jp.boostForward;
        }
        p.grounded = false;
        jp.cooldown = 0.6;
        sfx.playJump?.(true);
      }
    }

    // High-speed Dash / Slide / Grapple breaks shatterable glass panes!
    shatterGlassOnMotion();

    // Laser Trip-Grid hazards (can be slid under when eyeHeight < 1.05!)
    for (let i = 0; i < activeSector.hazards.length; i++) {
      const hz = activeSector.hazards[i];
      if (!hz.active || hz.kind !== 'laser_tripgrid') continue;
      if (p.pos.y + p.height < hz.p0.y - 0.08) continue; // Slid cleanly underneath!
      if (p.pos.y > hz.p0.y + 0.25) continue;
      const minX = Math.min(hz.p0.x, hz.p1.x) - 0.4, maxX = Math.max(hz.p0.x, hz.p1.x) + 0.4;
      const minZ = Math.min(hz.p0.z, hz.p1.z) - 0.5, maxZ = Math.max(hz.p0.z, hz.p1.z) + 0.5;
      if (p.pos.x >= minX && p.pos.x <= maxX && p.pos.z >= minZ && p.pos.z <= maxZ && p.invulnTimer <= 0) {
        combatApi.applyDamageToPlayer(hz.damagePerSec * dt, hz.p0);
      }
    }

    // Update 3D Grapple Cable Visual
    const cable = renderPipeline.pools.grappleCableMesh;
    if (p.grappling && p.grappleTarget) {
      _tmpEye.set(p.pos.x, p.pos.y + p.eyeHeight - 0.12, p.pos.z);
      _tmpAnchor.set(p.grappleTarget.x, p.grappleTarget.y, p.grappleTarget.z);
      _tmpDir.subVectors(_tmpAnchor, _tmpEye);
      const len = Math.max(0.2, _tmpDir.length());
      _tmpMid.addVectors(_tmpEye, _tmpAnchor).multiplyScalar(0.5);
      cable.position.copy(_tmpMid);
      cable.scale.set(0.032, len, 0.032);
      cable.quaternion.setFromUnitVectors(_upVec, _tmpDir.normalize());
      cable.visible = true;
    } else {
      cable.visible = false;
    }

    // Camera Roll during Slide/Dash
    const targetRoll = p.sliding ? 0.048 : (p.dashing ? -0.04 : 0);
    p.camRoll += (targetRoll - p.camRoll) * (1 - Math.exp(-16 * dt));

    return { moving, sprinting };
  }

  return {
    initPlayerState,
    tryJump,
    tryStartSlide,
    tryStartDash,
    tryStartGrapple,
    tryTriggerTactical,
    tryParryMelee,
    updatePlayerMovement,
  };
}
