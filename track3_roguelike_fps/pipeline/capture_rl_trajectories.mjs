#!/usr/bin/env node
/**
 * Real Headless Chrome CDP RL Trajectory Capture & Tick-Exact Replay Verifier.
 * Captures genuine 20Hz `(tick, t_ms, dt, sector, biome, obs, action, reward, cumulative_score, events)`
 * trajectories across all 3 compiled biomes and multiple deterministic seeds via real CDP inputs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRACK_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(TRACK_DIR, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const KEY_MAP = {
  KeyW: { key: 'w', code: 'KeyW', keyCode: 87 },
  KeyA: { key: 'a', code: 'KeyA', keyCode: 65 },
  KeyS: { key: 's', code: 'KeyS', keyCode: 83 },
  KeyD: { key: 'd', code: 'KeyD', keyCode: 68 },
  KeyR: { key: 'r', code: 'KeyR', keyCode: 82 },
  KeyC: { key: 'c', code: 'KeyC', keyCode: 67 },
  KeyE: { key: 'e', code: 'KeyE', keyCode: 69 },
  KeyF: { key: 'f', code: 'KeyF', keyCode: 70 },
  KeyQ: { key: 'q', code: 'KeyQ', keyCode: 81 },
  KeyT: { key: 't', code: 'KeyT', keyCode: 84 },
  KeyV: { key: 'v', code: 'KeyV', keyCode: 86 },
  Space: { key: ' ', code: 'Space', keyCode: 32 },
  ShiftLeft: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
  Digit1: { key: '1', code: 'Digit1', keyCode: 49 },
  Digit2: { key: '2', code: 'Digit2', keyCode: 50 },
  Digit3: { key: '3', code: 'Digit3', keyCode: 51 },
  Digit4: { key: '4', code: 'Digit4', keyCode: 52 },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function startStaticServer(rootDir) {
  const server = http.createServer(async (req, res) => {
    try {
      const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
      if (cleanUrl === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      let fp = path.join(rootDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
      const st = await fs.stat(fp);
      if (st.isDirectory()) fp = path.join(fp, 'index.html');
      const data = await fs.readFile(fp);
      const ext = path.extname(fp).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function findBrowser() {
  const cands = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of cands) {
    try { await fs.access(p); return p; } catch {}
  }
  throw new Error('Chrome/Edge executable not found. Install Chrome/Edge or set CHROME_PATH.');
}

async function launchChrome(userDataDir) {
  const chromePath = await findBrowser();
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--enable-unsafe-swiftshader',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ];
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout:\n' + stderr)), 25000);
    proc.stderr.on('data', (buf) => {
      stderr += buf.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited (${code}):\n${stderr}`)); });
  });
  return { proc, port: Number(new URL(wsUrl).port) };
}

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(`Eval exception: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
  }
  return res.result?.value;
}

async function keyEvent(cdp, type, code) {
  const k = KEY_MAP[code] || { key: code, code, keyCode: 0 };
  await cdp.send('Input.dispatchKeyEvent', {
    type,
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.keyCode,
    nativeVirtualKeyCode: k.keyCode,
  });
}

async function tapKey(cdp, code, ms = 60) {
  await keyEvent(cdp, 'keyDown', code);
  await sleep(ms);
  await keyEvent(cdp, 'keyUp', code);
}

async function aimChunk(cdp, moveX, moveY) {
  const cx = 640, cy = 360;
  const maxStepX = 380, maxStepY = 220;
  const chunks = Math.max(1, Math.ceil(Math.max(Math.abs(moveX) / maxStepX, Math.abs(moveY) / maxStepY)));
  for (let c = 0; c < chunks; c++) {
    const segX = moveX / chunks;
    const segY = moveY / chunks;
    const steps = 3;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'middle', buttons: 4, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: cx + (segX * i) / steps,
        y: cy + (segY * i) / steps,
        buttons: 4,
      });
      await sleep(8);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + segX, y: cy + segY, button: 'middle', buttons: 0, clickCount: 1 });
    await sleep(10);
  }
}

async function aimAt(cdp, st, tx, ty, tz) {
  const computeDelta = (s) => {
    const p = s.player;
    const dx = tx - p.x;
    const dy = ty - p.eyeY;
    const dz = tz - p.z;
    const horiz = Math.hypot(dx, dz) || 0.001;
    const targetYaw = Math.atan2(-dx, -dz);
    const targetPitch = Math.max(-1.4, Math.min(1.4, Math.atan2(dy, horiz)));
    let dYaw = targetYaw - p.yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const dPitch = targetPitch - p.pitch;
    const sens = p.mouseSensitivity || 0.0022;
    return { dYaw, dPitch, moveX: -dYaw / sens, moveY: -dPitch / sens };
  };
  const d1 = computeDelta(st);
  await aimChunk(cdp, d1.moveX, d1.moveY);
  const st2 = await evalJs(cdp, `window.__FPS_STATE__()`);
  if (st2 && st2.player) {
    const d2 = computeDelta(st2);
    if (Math.abs(d2.dYaw) > 0.015 || Math.abs(d2.dPitch) > 0.015) {
      await aimChunk(cdp, d2.moveX, d2.moveY);
    }
  }
}

async function runEpisode(port, baseUrl, runName, seed) {
  const targetInfo = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const cdp = new CDPClient(targetInfo.webSocketDebuggerUrl);
  await cdp.connect();
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

    const url = `${baseUrl}/track3_roguelike_fps/runs/${runName}/index.html?seed=${seed}`;
    await cdp.send('Page.navigate', { url });
    await sleep(1100);

    // Verify tick-exact replay parity via window.__FPS_REPLAY__.playTickLog
    const replayCheck = await evalJs(cdp, `(() => {
      if (!window.__FPS_REPLAY__) return null;
      const log = [
        { tick: 0, keys: { KeyW: true, ShiftLeft: true }, actions: ['dash'] },
        { tick: 8, keys: { KeyW: true, KeyD: true }, yawDelta: -0.18, actions: ['slide', 'fire'] },
        { tick: 18, keys: { KeyW: true }, actions: ['jump', 'parry', 'fire'] },
        { tick: 32, keys: { KeyA: true }, slot: 2, actions: ['fire'] },
        { tick: 48, keys: {}, actions: ['reload'] },
      ];
      const s1 = window.__FPS_REPLAY__.playTickLog(${seed}, log, 75);
      const s2 = window.__FPS_REPLAY__.playTickLog(${seed}, log, 75);
      const s3 = window.__FPS_REPLAY__.playTickLog(${seed + 1}, log, 75);
      window.__FPS_REPLAY__.setAutoStep(true);
      return {
        hash1: s1.stateHash,
        hash2: s2.stateHash,
        hashDiff: s3.stateHash,
        parityOk: s1.stateHash === s2.stateHash && s1.stateHash !== s3.stateHash,
        simTick: window.__FPS_REPLAY__.getSimTick(),
      };
    })()`);

    // Reload clean tab URL for genuine real-time CDP gameplay capture
    await cdp.send('Page.navigate', { url });
    await sleep(1000);

    const playRect = await evalJs(cdp, `(() => {
      const el = document.querySelector('#btn-play');
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: playRect.x, y: playRect.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(40);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: playRect.x, y: playRect.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(450);

    // Exercise kinetic mobility + real combat across 7 seconds
    await keyEvent(cdp, 'keyDown', 'KeyW');
    await keyEvent(cdp, 'keyDown', 'ShiftLeft');
    await sleep(320);
    await tapKey(cdp, 'KeyQ', 50);
    await sleep(180);
    await tapKey(cdp, 'KeyC', 50);
    await sleep(220);
    await tapKey(cdp, 'Space', 60);
    await keyEvent(cdp, 'keyUp', 'ShiftLeft');
    await keyEvent(cdp, 'keyUp', 'KeyW');

    await tapKey(cdp, 'KeyF', 50);
    await sleep(150);
    await tapKey(cdp, 'KeyV', 50);
    await sleep(150);

    // Try grapple toward a favorable anchor and wait for grapple completion
    let st = await evalJs(cdp, `window.__FPS_STATE__()`);
    if (st.grappleAnchors && st.grappleAnchors.length > 0) {
      const sortedAnchors = [...st.grappleAnchors].sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
      const ga = sortedAnchors[0];
      await aimAt(cdp, st, ga.x, ga.y, ga.z);
      await tapKey(cdp, 'KeyE', 50);
      for (let g = 0; g < 16; g++) {
        await sleep(80);
        st = await evalJs(cdp, `window.__FPS_STATE__()`);
        if (st.player.movementState !== 'grapple') break;
      }
    }

    // Engage barrels, relays, and enemies via real mouse aim + fire
    for (let step = 0; step < 12; step++) {
      st = await evalJs(cdp, `window.__FPS_STATE__()`);
      if (st.phase === 'perk') {
        await tapKey(cdp, 'Digit1', 50);
        await sleep(320);
        continue;
      }
      if (st.phase !== 'playing') break;
      const alive = (st.enemies || []).filter((e) => e.alive);
      const barrel = (st.barrels || []).find((b) => !b.exploded && alive.some((e) => Math.hypot(e.x - b.x, e.z - b.z) <= 14.0));
      const relay = (st.relays || []).find((r) => !r.destroyed);

      let tx = null, ty = null, tz = null;
      if (step === 1 && barrel) {
        tx = barrel.x; ty = barrel.y + 0.55; tz = barrel.z;
      } else if (step === 2 && relay) {
        tx = relay.x; ty = relay.y + 1.6; tz = relay.z;
      } else if (alive.length > 0) {
        alive.sort((a, b) => Math.hypot(a.x - st.player.x, a.y - st.player.y, a.z - st.player.z) - Math.hypot(b.x - st.player.x, b.y - st.player.y, b.z - st.player.z));
        const t = alive[0];
        // If elevated on a tower ledge and target is steeply below, step toward arena center first
        const horizToT = Math.hypot(t.x - st.player.x, t.z - st.player.z) || 0.01;
        const pitchToT = Math.atan2(t.headY - st.player.eyeY, horizToT);
        if (st.player.elevationY > st.arena.minY + 3.0 && pitchToT < -0.45) {
          await aimAt(cdp, st, 0, st.arena.minY + 1.6, 0);
          await keyEvent(cdp, 'keyDown', 'KeyW');
          await sleep(420);
          await keyEvent(cdp, 'keyUp', 'KeyW');
          st = await evalJs(cdp, `window.__FPS_STATE__()`);
        }
        tx = t.x; ty = t.headY; tz = t.z;
      }

      if (tx !== null) {
        const tDist = Math.hypot(tx - st.player.x, ty - st.player.eyeY, tz - st.player.z);
        const wantSlot = tDist < 11.0 ? 2 : 1;
        if (st.activeWeaponSlot !== wantSlot) {
          await tapKey(cdp, wantSlot === 2 ? 'Digit2' : 'Digit1', 40);
          await sleep(80);
          st = await evalJs(cdp, `window.__FPS_STATE__()`);
        }
        const activeW = (st.weapons || []).find((w) => w.slot === st.activeWeaponSlot);
        if (activeW && activeW.ammo <= 4 && !activeW.reloading) {
          await tapKey(cdp, 'KeyR', 40);
          await sleep(1100);
          st = await evalJs(cdp, `window.__FPS_STATE__()`);
        } else if (activeW && activeW.reloading) {
          await sleep(600);
          st = await evalJs(cdp, `window.__FPS_STATE__()`);
        }
        await aimAt(cdp, st, tx, ty, tz);
      }

      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 360, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(320);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 640, y: 360, button: 'left', buttons: 0, clickCount: 1 });
      await keyEvent(cdp, 'keyDown', step % 2 === 0 ? 'KeyD' : 'KeyA');
      await sleep(140);
      await keyEvent(cdp, 'keyUp', step % 2 === 0 ? 'KeyD' : 'KeyA');
    }

    const finalState = await evalJs(cdp, `window.__FPS_STATE__()`);
    const jsonlRaw = await evalJs(cdp, `window.__EXPORT_RL_TRAJECTORY__()`);
    const lines = String(jsonlRaw || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    const frames = lines.map((l) => JSON.parse(l));

    // Validate monotonic t_ms, finite obs, finite reward, events array
    let prevT = -1;
    let valid = frames.length >= 30;
    const eventCounts = {};
    for (const fr of frames) {
      if (typeof fr.t_ms !== 'number' || !Number.isFinite(fr.t_ms) || fr.t_ms < prevT) valid = false;
      prevT = fr.t_ms;
      if (!Array.isArray(fr.obs) || fr.obs.length < 7 || !fr.obs.every((v) => typeof v === 'number' && Number.isFinite(v))) valid = false;
      if (typeof fr.reward !== 'number' || !Number.isFinite(fr.reward)) valid = false;
      if (!fr.action || typeof fr.action !== 'object') valid = false;
      if (!Array.isArray(fr.events)) valid = false;
      for (const ev of (fr.events || [])) {
        eventCounts[ev.type] = (eventCounts[ev.type] || 0) + 1;
      }
    }

    const outDir = path.join(TRACK_DIR, 'runs', runName, 'rl_trajectories');
    await fs.mkdir(outDir, { recursive: true });
    const outPath = path.join(outDir, `traj_seed_${seed}.jsonl`);
    await fs.writeFile(outPath, lines.join('\n') + '\n', 'utf8');

    return {
      runName,
      biome: finalState.biome,
      seed,
      frameCount: frames.length,
      durationMs: frames.length > 0 ? frames[frames.length - 1].t_ms : 0,
      valid,
      score: finalState.score,
      kills: finalState.kills,
      relaysDestroyed: finalState.relaysDestroyed,
      destructiblesBroken: finalState.destructiblesBroken,
      maxElevationReached: Number((finalState.maxElevationReached || 0).toFixed(2)),
      stateHashFinal: finalState.stateHash,
      eventCounts,
      replayCheck,
      outPath: path.relative(TRACK_DIR, outPath).replace(/\\/g, '/'),
    };
  } finally {
    cdp.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${targetInfo.id}`).catch(() => {});
  }
}

async function main() {
  const tmpDir = path.join(
    path.join(os.tmpdir(), 'rl_traj_tmp'),
    `rl_cap_${Date.now()}`
  );
  await fs.mkdir(tmpDir, { recursive: true });
  const { server, baseUrl } = await startStaticServer(REPO_ROOT);
  const { proc, port } = await launchChrome(tmpDir);
  try {
    const runs = ['v11_omni_breach', 'v11_biome_reactor', 'v11_biome_orbital'];
    const seeds = [1337, 2050];
    const results = [];
    for (const runName of runs) {
      for (const seed of seeds) {
        const res = await runEpisode(port, baseUrl, runName, seed);
        results.push(res);
      }
    }
    const summaryPath = path.join(TRACK_DIR, 'data', 'rl_trajectories_summary.json');
    await fs.mkdir(path.dirname(summaryPath), { recursive: true });
    await fs.writeFile(summaryPath, JSON.stringify({ captured: results }, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ ok: results.every((r) => r.valid && r.replayCheck?.parityOk), results }, null, 2));
  } finally {
    proc.kill();
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
