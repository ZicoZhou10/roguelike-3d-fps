// ============================================================================
// MODULE 1: DETERMINISTIC MULBERRY32 PRNG, STATE HASH & RL TRAJECTORY BUFFER
// ============================================================================

export function fnv1a32(input) {
  const s = String(input ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 1;
}

export function normalizeSeed(raw, fallback = 2050) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return (Number(fallback) >>> 0) || 2050;
  }
  const str = String(raw).trim();
  if (/^\d+$/.test(str)) {
    const n = Number(str) >>> 0;
    return n > 0 ? n : 1;
  }
  return fnv1a32(str);
}

export function createMulberry32(seed) {
  let a = (seed >>> 0) || 0x6d2b79f5;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (min, max) => min + next() * (max - min),
    int: (min, maxInclusive) => min + Math.floor(next() * (maxInclusive - min + 1)),
    signed: (mag = 1) => (next() * 2 - 1) * mag,
    pick: (arr) => (arr && arr.length ? arr[Math.floor(next() * arr.length)] : undefined),
    shuffle: (arr) => {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
    getState: () => a >>> 0,
    setState: (s) => { a = (s >>> 0) || 1; },
  };
}

export function parseSeedFromUrl(defaultSeed = 2050) {
  try {
    if (typeof window !== 'undefined' && window.location) {
      const sp = new URLSearchParams(window.location.search);
      const raw = sp.get('seed');
      if (raw !== null && raw.trim() !== '') {
        return normalizeSeed(raw, defaultSeed);
      }
    }
  } catch {}
  return normalizeSeed(defaultSeed, 2050);
}

export function createSeededStreams(initialSeed = 2050) {
  let activeSeed = normalizeSeed(initialSeed, 2050);
  const worldPrng = createMulberry32((activeSeed ^ 0x9e3779b9) >>> 0);
  const simPrng = createMulberry32((activeSeed ^ 0x85ebca6b) >>> 0);
  const vfxPrng = createMulberry32((activeSeed ^ 0xc2b2ae35) >>> 0);
  const audioPrng = createMulberry32(0x534f554e);

  const resetCombatStreams = (overrideSeed) => {
    if (overrideSeed !== undefined && overrideSeed !== null) {
      activeSeed = normalizeSeed(overrideSeed, activeSeed);
    }
    simPrng.setState((activeSeed ^ 0x85ebca6b) >>> 0);
    vfxPrng.setState((activeSeed ^ 0xc2b2ae35) >>> 0);
    return activeSeed;
  };

  return {
    getSeed: () => activeSeed,
    worldPrng,
    simPrng,
    vfxPrng,
    audioPrng,
    resetCombatStreams,
  };
}

export function computeStateHash(state, simPrng, enemies, barrels, relays, destructibles) {
  const p = state.player;
  const q = (v, mult = 100) => Math.round((Number(v) || 0) * mult);
  const parts = [
    state.seed >>> 0,
    (state.simTick || 0) >>> 0,
    simPrng.getState() >>> 0,
    state.phase,
    state.sectorNum,
    state.wave,
    state.score,
    state.kills,
    q(p.pos.x),
    q(p.pos.y),
    q(p.pos.z),
    q(p.yaw, 1000),
    q(p.pitch, 1000),
    q(p.hp, 10),
    q(p.shield, 10),
    p.activeSlot,
    p.activePerks.map((x) => x.id).join(','),
    state.weapons.map((w) => `${w.slot}:${w.ammo}/${w.reserve}`).join(';'),
    enemies.map((e) => `${e.id}:${e.alive ? 1 : 0}:${q(e.hp, 10)}:${q(e.x)}:${q(e.y)}:${q(e.z)}`).join(';'),
    barrels.map((b) => `${b.id}:${b.exploded ? 1 : 0}`).join(';'),
    relays.map((r) => `${r.id}:${r.destroyed ? 1 : 0}:${q(r.hp, 10)}`).join(';'),
    state.destructiblesBroken,
    state.puddlesElectrified,
    destructibles ? destructibles.length : 0,
  ];
  return fnv1a32(parts.join('|')).toString(16).padStart(8, '0');
}

export function createTrajectoryRecorder(maxFrames = 3600) {
  const frames = [];
  return {
    recordFrame(entry) {
      if (frames.length >= maxFrames) frames.shift();
      frames.push(entry);
    },
    reset() {
      frames.length = 0;
    },
    getCount() {
      return frames.length;
    },
    getFrames() {
      return frames;
    },
    exportJsonl() {
      return frames.map((f) => JSON.stringify(f)).join('\n');
    },
  };
}
