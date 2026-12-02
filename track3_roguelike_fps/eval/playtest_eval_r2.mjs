/**
 * Track 3 R2: Opaque-Box, Anti-Reward-Hacking 3D Roguelike FPS Playtester Bot.
 * Zero npm dependencies: talks directly to local Chrome/Edge via native Node 22+ CDP WebSocket.
 *
 * Preserves all R1 L1/L2/L3 invariants (`r1_pass`) while adding genuine R2 verification:
 *   - Multi-floor collision & verticality (`elevationY > 1.5m` sustained >= 250ms, zero tunneling)
 *   - Dash / Slide (`eyeYDrop >= 0.35m`) / Grapple (`>= 4.0m`) / Parry state transitions
 *   - Destructible cover destruction (`obstacles` removal + `hasLineOfSight` flip `false -> true`)
 *   - Conductive wet-puddle elemental reaction (`puddles` electrified + shock damage)
 *   - True 3D PiP sniper scope (`optic.pipActive && optic.renderTargetActive && optic.weaponRigVisible === true`)
 *     + vision mode toggle + dual-arm viewmodels (slots 1..4) + 3D visual mods + zero ADS HUD bleed
 *   - NavGrid AI (`navStuckCount` + external stall ratio) + multi-part Boss weakpoints (`>= 2`)
 *   - Mulberry32 deterministic `?seed=<seed>` replay parity across 2 independent fresh Chrome tabs
 *   - Embodied RL trajectory JSONL export validation (>= 30 frames, monotonic t_ms, finite obs)
 *   - Mobile 390x844 DOM `getBoundingClientRect()` pairwise HUD overlap check
 *   - Safe degradation on R1/v0 builds without crashing or throwing
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

function parseArgs(argv) {
  const out = {
    target: null,
    serveRoot: null,
    outDir: null,
    width: 1280,
    height: 720,
    waitMs: 1200,
    strictOffline: true,
    maxCombatSec: 38,
    seed: 1337,
    suiteProbe: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') out.target = argv[++i];
    else if (a === '--serve-root') out.serveRoot = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '--width') out.width = Number(argv[++i]);
    else if (a === '--height') out.height = Number(argv[++i]);
    else if (a === '--wait-ms') out.waitMs = Number(argv[++i]);
    else if (a === '--allow-network') out.strictOffline = false;
    else if (a === '--max-combat-sec') out.maxCombatSec = Number(argv[++i]);
    else if (a === '--seed') out.seed = Number(argv[++i]);
    else if (a === '--suite-probe') out.suiteProbe = true;
  }
  if (!out.target || !out.outDir) {
    throw new Error('Usage: node playtest_eval_r2.mjs --target <html_file> --out-dir <dir> [--serve-root <dir>] [--seed 1337]');
  }
  return out;
}

async function detectServeRoot(absTarget) {
  let cur = path.dirname(absTarget);
  for (let i = 0; i < 6; i++) {
    try {
      await fs.access(path.join(cur, 'vendor', 'three', 'three.module.min.js'));
      return cur;
    } catch {}
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.dirname(absTarget);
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

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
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
      } else if (msg.method) {
        for (const cb of this.listeners.get(msg.method) || []) cb(msg.params);
      }
    });
  }
  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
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

async function launchChrome(chromePath, userDataDir) {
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY_MAP = {
  KeyW: { key: 'w', code: 'KeyW', keyCode: 87 },
  KeyA: { key: 'a', code: 'KeyA', keyCode: 65 },
  KeyS: { key: 's', code: 'KeyS', keyCode: 83 },
  KeyD: { key: 'd', code: 'KeyD', keyCode: 68 },
  KeyR: { key: 'r', code: 'KeyR', keyCode: 82 },
  KeyC: { key: 'c', code: 'KeyC', keyCode: 67 },
  KeyE: { key: 'e', code: 'KeyE', keyCode: 69 },
  KeyF: { key: 'f', code: 'KeyF', keyCode: 70 },
  KeyG: { key: 'g', code: 'KeyG', keyCode: 71 },
  KeyQ: { key: 'q', code: 'KeyQ', keyCode: 81 },
  KeyT: { key: 't', code: 'KeyT', keyCode: 84 },
  KeyV: { key: 'v', code: 'KeyV', keyCode: 86 },
  Space: { key: ' ', code: 'Space', keyCode: 32 },
  ShiftLeft: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
  ControlLeft: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Digit1: { key: '1', code: 'Digit1', keyCode: 49 },
  Digit2: { key: '2', code: 'Digit2', keyCode: 50 },
  Digit3: { key: '3', code: 'Digit3', keyCode: 51 },
  Digit4: { key: '4', code: 'Digit4', keyCode: 52 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
};

function resolveKeyCode(raw, fallback) {
  if (typeof raw === 'string' && KEY_MAP[raw]) return raw;
  if (typeof raw === 'string' && raw.length === 1) {
    const up = `Key${raw.toUpperCase()}`;
    if (KEY_MAP[up]) return up;
  }
  return fallback;
}

async function keyDown(cdp, code) {
  const k = KEY_MAP[code] || { key: code, code, keyCode: 0 };
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.keyCode,
    nativeVirtualKeyCode: k.keyCode,
  });
}

async function keyUp(cdp, code) {
  const k = KEY_MAP[code] || { key: code, code, keyCode: 0 };
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.keyCode,
    nativeVirtualKeyCode: k.keyCode,
  });
}

async function tapKey(cdp, code, holdMs = 55) {
  await keyDown(cdp, code);
  await sleep(holdMs);
  await keyUp(cdp, code);
}

async function clickAt(cdp, x, y, button = 'left', holdMs = 45) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
  await sleep(holdMs);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
}

function decodePngRgba(buf) {
  if (!buf || buf.length < 33) return null;
  if (
    buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
    buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
  ) {
    return null;
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let compression = 0;
  let filter = 0;
  let interlace = 0;
  let hasIhdr = false;
  const idatChunks = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'IHDR' && len >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      compression = buf[dataStart + 10];
      filter = buf[dataStart + 11];
      interlace = buf[dataStart + 12];
      hasIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    off = dataEnd + 4;
  }
  if (!hasIhdr || width <= 0 || height <= 0 || bitDepth !== 8 || compression !== 0 || filter !== 0 || interlace !== 0) {
    return null;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (bpp === 0 || idatChunks.length === 0) return null;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idatChunks));
  } catch {
    return null;
  }
  const stride = width * bpp;
  if (raw.length < height * (1 + stride)) return null;
  const out = Buffer.allocUnsafe(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    const fType = raw[rowOff];
    const scanStart = rowOff + 1;
    if (fType === 0) {
      for (let i = 0; i < stride; i++) cur[i] = raw[scanStart + i];
    } else if (fType === 1) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        cur[i] = (raw[scanStart + i] + a) & 0xff;
      }
    } else if (fType === 2) {
      for (let i = 0; i < stride; i++) {
        cur[i] = (raw[scanStart + i] + prev[i]) & 0xff;
      }
    } else if (fType === 3) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        cur[i] = (raw[scanStart + i] + ((a + b) >> 1)) & 0xff;
      }
    } else if (fType === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        cur[i] = (raw[scanStart + i] + pr) & 0xff;
      }
    } else {
      return null;
    }
    const outRow = y * width * 4;
    if (colorType === 6) {
      out.set(cur, outRow);
    } else if (colorType === 2) {
      for (let x = 0; x < width; x++) {
        const s = x * 3;
        const d = outRow + x * 4;
        out[d] = cur[s];
        out[d + 1] = cur[s + 1];
        out[d + 2] = cur[s + 2];
        out[d + 3] = 255;
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x++) {
        const s = x * 2;
        const d = outRow + x * 4;
        out[d] = cur[s];
        out[d + 1] = cur[s];
        out[d + 2] = cur[s];
        out[d + 3] = cur[s + 1];
      }
    } else {
      for (let x = 0; x < width; x++) {
        const d = outRow + x * 4;
        out[d] = cur[x];
        out[d + 1] = cur[x];
        out[d + 2] = cur[x];
        out[d + 3] = 255;
      }
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return { width, height, data: out };
}

function extractVerifiedChangedRects(changedMask, mw, mh, cx0, cy0, changedPx, selector) {
  if (changedPx < 12) return [];
  const area = mw * mh;
  if (changedPx < 24 && (changedPx / Math.max(1, area)) < 0.03) return [];

  let minX = mw, minY = mh, maxX = -1, maxY = -1;
  for (let py = 0; py < mh; py++) {
    const rowOff = py * mw;
    for (let px = 0; px < mw; px++) {
      if (changedMask[rowOff + px]) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (maxX < minX || maxY < minY) return [];
  const tw = maxX - minX + 1;
  const th = maxY - minY + 1;
  if (tw < 3 && th < 3) return [];

  const tightFill = changedPx / (tw * th);
  if (tightFill >= 0.999) {
    return [{
      selector,
      left: cx0 + minX,
      top: cy0 + minY,
      right: cx0 + maxX + 1,
      bottom: cy0 + maxY + 1,
      width: tw,
      height: th,
    }];
  }

  // Lossless Row-by-Row Horizontal RLE + Vertical Span Merging:
  // Emits pairwise-disjoint rectangles whose union equals changedMask bit-for-bit (Mask(R) == Omega).
  const out = [];
  const hStride = mw + 1;
  let activeSpans = new Map();
  for (let py = minY; py <= maxY; py++) {
    const rowOff = py * mw;
    const nextActive = new Map();
    let px = minX;
    while (px <= maxX) {
      if (!changedMask[rowOff + px]) {
        px++;
        continue;
      }
      const rx0 = px;
      while (px <= maxX && changedMask[rowOff + px]) px++;
      const rx1 = px;
      const key = rx0 * hStride + rx1;
      const prevSpan = activeSpans.get(key);
      if (prevSpan) {
        prevSpan.bottom = py + 1;
        activeSpans.delete(key);
        nextActive.set(key, prevSpan);
      } else {
        nextActive.set(key, { rx0, rx1, top: py, bottom: py + 1 });
      }
    }
    for (const span of activeSpans.values()) {
      out.push({
        selector,
        left: cx0 + span.rx0,
        top: cy0 + span.top,
        right: cx0 + span.rx1,
        bottom: cy0 + span.bottom,
        width: span.rx1 - span.rx0,
        height: span.bottom - span.top,
      });
    }
    activeSpans = nextActive;
  }
  for (const span of activeSpans.values()) {
    out.push({
      selector,
      left: cx0 + span.rx0,
      top: cy0 + span.top,
      right: cx0 + span.rx1,
      bottom: cy0 + span.bottom,
      width: span.rx1 - span.rx0,
      height: span.bottom - span.top,
    });
  }

  // If horizontal RLE exceeds 16384 spans, also try lossless vertical-first RLE and pick smaller.
  // Never switch to lossy coarse tile quantization (which drops <=3px halos and inflates 2px rings).
  if (out.length > 16384) {
    const colOut = [];
    const vStride = mh + 1;
    let activeCol = new Map();
    for (let px = minX; px <= maxX; px++) {
      const nextCol = new Map();
      let py = minY;
      while (py <= maxY) {
        if (!changedMask[py * mw + px]) {
          py++;
          continue;
        }
        const ry0 = py;
        while (py <= maxY && changedMask[py * mw + px]) py++;
        const ry1 = py;
        const key = ry0 * vStride + ry1;
        const prev = activeCol.get(key);
        if (prev) {
          prev.right = px + 1;
          activeCol.delete(key);
          nextCol.set(key, prev);
        } else {
          nextCol.set(key, { left: px, right: px + 1, ry0, ry1 });
        }
      }
      for (const sp of activeCol.values()) {
        colOut.push({
          selector,
          left: cx0 + sp.left,
          top: cy0 + sp.ry0,
          right: cx0 + sp.right,
          bottom: cy0 + sp.ry1,
          width: sp.right - sp.left,
          height: sp.ry1 - sp.ry0,
        });
      }
      activeCol = nextCol;
    }
    for (const sp of activeCol.values()) {
      colOut.push({
        selector,
        left: cx0 + sp.left,
        top: cy0 + sp.ry0,
        right: cx0 + sp.right,
        bottom: cy0 + sp.ry1,
        width: sp.right - sp.left,
        height: sp.ry1 - sp.ry0,
      });
    }
    if (colOut.length < out.length) return colOut;
  }

  return out;
}

function diffClipBuffer(baseImg, clipImg, cx0, cy0, cw, ch, collectMaxDiff = false) {
  const mw = Math.min(cw, clipImg.width);
  const mh = Math.min(ch, clipImg.height);
  if (mw <= 0 || mh <= 0) return null;
  const changedMask = new Uint8Array(mw * mh);
  const maxDiffArr = collectMaxDiff ? new Uint8Array(mw * mh) : null;
  let changedPx = 0;
  const bData = baseImg.data;
  const cData = clipImg.data;
  const bW = baseImg.width;
  const cW = clipImg.width;
  for (let py = 0; py < mh; py++) {
    let bRow = ((cy0 + py) * bW + cx0) * 4;
    let cRow = (py * cW) * 4;
    const mRow = py * mw;
    for (let px = 0; px < mw; px++) {
      const dR = Math.abs(bData[bRow] - cData[cRow]);
      const dG = Math.abs(bData[bRow + 1] - cData[cRow + 1]);
      const dB = Math.abs(bData[bRow + 2] - cData[cRow + 2]);
      const md = Math.max(dR, dG, dB);
      if (maxDiffArr) maxDiffArr[mRow + px] = md;
      if (md >= 8) {
        changedMask[mRow + px] = 1;
        changedPx++;
      }
      bRow += 4;
      cRow += 4;
    }
  }
  return { changedMask, maxDiffArr, mw, mh, changedPx };
}

const CANONICAL_HUD_SELECTORS = new Set([
  '#minimap-wrap', '#minimap-tag', '#compass-wrap', '#boss-bar-wrap',
  '#top-right', '#sector-bar', '#optic-mode-pill', '#crosshair',
  '#biome-badge', '#sector-badge', '#perk-bar', '#codex-btn',
]);

function describeDomNode(node) {
  if (!node) return '#hud-overlay';
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  let id = '';
  let cls = '';
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    if (attrs[i] === 'id' && attrs[i + 1]) id = String(attrs[i + 1]).trim();
    else if (attrs[i] === 'class' && attrs[i + 1]) cls = String(attrs[i + 1]).trim();
  }
  if (id) return '#' + id;
  const tag = (node.nodeName || 'div').toLowerCase();
  const clsPart = cls ? cls.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
  return clsPart ? `${tag}.${clsPart}` : tag;
}

function attributeRleRect(r, attribBoxes) {
  const rArea = Math.max(1, (r.right - r.left) * (r.bottom - r.top));
  let best = null;
  let bestScore = -1e18;
  for (const box of attribBoxes) {
    const ix = Math.max(0, Math.min(r.right, box.right) - Math.max(r.left, box.left));
    const iy = Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top));
    const ov = ix * iy;
    if (ov <= 0) continue;
    const ovRatio = ov / rArea;
    const boxArea = Math.max(1, (box.right - box.left) * (box.bottom - box.top));
    const score = Math.round(ovRatio * 1000) * 1e11
      + (box.isCanonical ? 1e9 : 0)
      - Math.min(1e6, boxArea) * 100
      + (box.isModalOverlay ? 50 : 0)
      - (box.selector === '#world-ui' ? 50 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = box.selector;
    }
  }
  return best || '#hud-overlay';
}

function buildPseudoSuppressCss(nIds = 64, includeFirstLineFallback = false) {
  const count = Math.max(8, Math.min(4096, Number(nIds) || 64));
  const idChain = Array.from({ length: count }, (_, i) => `#__eval_s${i}`).join('');
  const noAnimDecls = 'transition: none !important; transition-property: none !important; transition-duration: 0s !important; transition-delay: 0s !important; animation: none !important; animation-name: none !important; animation-duration: 0s !important; animation-delay: 0s !important;';
  const rules = [
    `*:is(${idChain}, *), :host(:is(${idChain}, *)) { ${noAnimDecls} }`,
    `*:is(${idChain}, *)::before, *:is(${idChain}, *)::after, *:is(${idChain}, *)::marker, *:is(${idChain}, *)::backdrop, :host(:is(${idChain}, *))::before, :host(:is(${idChain}, *))::after, :host(:is(${idChain}, *))::marker { display: none !important; content: none !important; opacity: 0 !important; visibility: hidden !important; ${noAnimDecls} }`,
  ];
  if (includeFirstLineFallback) {
    rules.push(`[data-eval-fl="1"]:is(${idChain}, *)::first-letter, [data-eval-fl="1"]:is(${idChain}, *)::first-line { color: transparent !important; -webkit-text-fill-color: transparent !important; -webkit-text-stroke-color: transparent !important; background: transparent !important; background-color: transparent !important; background-image: none !important; text-shadow: none !important; box-shadow: none !important; border-color: transparent !important; opacity: 0 !important; ${noAnimDecls} }`);
  }
  return rules.join('\n');
}

function countMaxMatchedPseudoAtoms(matched) {
  let maxAtoms = 0;
  const inspectRule = (rule) => {
    const sels = rule?.selectorList?.selectors || [];
    for (const s of sels) {
      const txt = String(s?.text || '');
      if (!txt || txt.includes('__eval_s')) continue;
      const idCount = (txt.match(/#/g) || []).length;
      const tokenCount = (txt.match(/[#.\[:]|(?:^|[\s>+~,(])[a-zA-Z_-][a-zA-Z0-9_-]*/g) || []).length;
      if (idCount > maxAtoms) maxAtoms = idCount;
      if (tokenCount > maxAtoms) maxAtoms = tokenCount;
    }
  };
  for (const pe of (matched?.pseudoElements || [])) {
    for (const m of (pe?.matches || [])) inspectRule(m?.rule);
  }
  for (const ipe of (matched?.inheritedPseudoElements || [])) {
    for (const pe of (ipe?.pseudoElements || [])) {
      for (const m of (pe?.matches || [])) inspectRule(m?.rule);
    }
  }
  return maxAtoms;
}

async function collectPrimaryCanvasAndKeepSet(cdp, isoCtxId, vpW, vpH) {
  if (!isoCtxId) return null;
  const docRes = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }).catch(() => null);
  if (!docRes?.root) return null;

  const nodeById = new Map();
  const parentOf = new Map();
  const slotNodesByHost = new Map();
  const canvasNodes = [];
  const svgBackendIds = [];
  const closedChildNodes = [];

  function walk(node, parentElBid, enclosingHostBid, inClosedShadow) {
    if (!node) return;
    if (node.backendNodeId) {
      nodeById.set(node.backendNodeId, node);
      if (parentElBid && node.nodeType === 1) {
        parentOf.set(node.backendNodeId, parentElBid);
      }
    }
    const tag = (node.nodeName || '').toUpperCase();
    if (node.nodeType === 1) {
      if (tag === 'CANVAS') canvasNodes.push(node);
      else if (tag === 'SVG') svgBackendIds.push(node.backendNodeId);
      else if (tag === 'SLOT' && enclosingHostBid) {
        if (!slotNodesByHost.has(enclosingHostBid)) slotNodesByHost.set(enclosingHostBid, []);
        slotNodesByHost.get(enclosingHostBid).push(node);
      }
      if (inClosedShadow && !/^(SCRIPT|STYLE|LINK|META|DEFS|PATH|RECT|CIRCLE|LINE|POLYGON|POLYLINE|ELLIPSE)$/.test(tag)) {
        closedChildNodes.push(node);
      }
    }
    const nextParentEl = node.nodeType === 1 ? node.backendNodeId : parentElBid;
    for (const c of (node.children || [])) {
      walk(c, nextParentEl, enclosingHostBid, inClosedShadow);
    }
    for (const sr of (node.shadowRoots || [])) {
      const srClosed = inClosedShadow || sr.shadowRootType === 'closed';
      for (const sc of (sr.children || [])) {
        walk(sc, node.backendNodeId, node.backendNodeId, srClosed);
      }
    }
    // Intentionally do NOT traverse node.contentDocument so all backendNodeIds belong to main frame isoCtxId.
  }
  walk(docRes.root, null, null, false);

  if (canvasNodes.length === 0) {
    return { docRoot: docRes.root, primaryCanvasNode: null, closedChildNodes, nodeById };
  }

  const canvasInfos = [];
  for (let i = 0; i < canvasNodes.length; i++) {
    const cNode = canvasNodes[i];
    const resolved = await cdp.send('DOM.resolveNode', {
      backendNodeId: cNode.backendNodeId,
      executionContextId: isoCtxId,
    }).catch(() => null);
    const objId = resolved?.object?.objectId;
    if (!objId) continue;
    const res = await cdp.send('Runtime.callFunctionOn', {
      objectId: objId,
      functionDeclaration: `function(vpW, vpH) {
        if (!(this.width > 0 && this.height > 0)) {
          return { visible: false, width: 0, height: 0, isWebGL: false, isHudCanvas: false, zIndex: 0 };
        }
        const r = this.getBoundingClientRect();
        let visLeft = Math.max(0, r.left);
        let visTop = Math.max(0, r.top);
        let visRight = Math.min(vpW, r.right);
        let visBottom = Math.min(vpH, r.bottom);
        let visible = r.width > 0 && r.height > 0 && visRight > visLeft && visBottom > visTop;

        function parseClipLen(tok, refSize) {
          tok = (tok || '').trim();
          if (!tok) return NaN;
          if (tok.endsWith('%')) return (parseFloat(tok) / 100) * refSize;
          if (tok.endsWith('px')) return parseFloat(tok);
          const v = parseFloat(tok);
          return Number.isFinite(v) ? v : NaN;
        }

        function intersectClip(cr, cs) {
          if (cs.clip && cs.clip.startsWith('rect(') && (cs.position === 'absolute' || cs.position === 'fixed')) {
            const m = cs.clip.match(/^rect\\(([^,]+),\\s*([^,]+),\\s*([^,]+),\\s*([^)]+)\\)$/);
            if (m) {
              const ct = m[1].trim() === 'auto' ? -1e9 : cr.top + (parseFloat(m[1]) || 0);
              const crx = m[2].trim() === 'auto' ? 1e9 : cr.left + (parseFloat(m[2]) || 0);
              const cb = m[3].trim() === 'auto' ? 1e9 : cr.top + (parseFloat(m[3]) || 0);
              const cl = m[4].trim() === 'auto' ? -1e9 : cr.left + (parseFloat(m[4]) || 0);
              visLeft = Math.max(visLeft, cl);
              visTop = Math.max(visTop, ct);
              visRight = Math.min(visRight, crx);
              visBottom = Math.min(visBottom, cb);
            }
          }
          function parseSvgPathBBox(dStr) {
            const tokens = String(dStr || '').match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\\d*\\.\\d+|\\d+\\.?)(?:[eE][-+]?\\d+)?/g);
            if (!tokens || tokens.length === 0) return null;
            let idx = 0;
            let cmd = '';
            let cx = 0, cy = 0, sx = 0, sy = 0;
            let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
            let hasPts = false;
            const addPt = (x, y) => {
              if (!Number.isFinite(x) || !Number.isFinite(y)) return;
              hasPts = true;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            };
            const nextNum = () => {
              if (idx >= tokens.length || /^[A-Za-z]$/.test(tokens[idx])) return NaN;
              return parseFloat(tokens[idx++]);
            };
            while (idx < tokens.length) {
              if (/^[A-Za-z]$/.test(tokens[idx])) {
                cmd = tokens[idx++];
                if (cmd === 'Z' || cmd === 'z') { cx = sx; cy = sy; addPt(cx, cy); continue; }
              } else if (!cmd) {
                break;
              }
              const rel = cmd >= 'a' && cmd <= 'z';
              const uc = cmd.toUpperCase();
              if (uc === 'M' || uc === 'L' || uc === 'T') {
                const x = nextNum(), y = nextNum();
                if (!Number.isFinite(x) || !Number.isFinite(y)) break;
                cx = rel ? cx + x : x;
                cy = rel ? cy + y : y;
                addPt(cx, cy);
                if (uc === 'M') { sx = cx; sy = cy; cmd = rel ? 'l' : 'L'; }
              } else if (uc === 'H') {
                const x = nextNum();
                if (!Number.isFinite(x)) break;
                cx = rel ? cx + x : x;
                addPt(cx, cy);
              } else if (uc === 'V') {
                const y = nextNum();
                if (!Number.isFinite(y)) break;
                cy = rel ? cy + y : y;
                addPt(cx, cy);
              } else if (uc === 'C') {
                const x1 = nextNum(), y1 = nextNum(), x2 = nextNum(), y2 = nextNum(), x = nextNum(), y = nextNum();
                if (![x1, y1, x2, y2, x, y].every(Number.isFinite)) break;
                addPt(rel ? cx + x1 : x1, rel ? cy + y1 : y1);
                addPt(rel ? cx + x2 : x2, rel ? cy + y2 : y2);
                cx = rel ? cx + x : x;
                cy = rel ? cy + y : y;
                addPt(cx, cy);
              } else if (uc === 'S' || uc === 'Q') {
                const x1 = nextNum(), y1 = nextNum(), x = nextNum(), y = nextNum();
                if (![x1, y1, x, y].every(Number.isFinite)) break;
                addPt(rel ? cx + x1 : x1, rel ? cy + y1 : y1);
                cx = rel ? cx + x : x;
                cy = rel ? cy + y : y;
                addPt(cx, cy);
              } else if (uc === 'A') {
                const rx = Math.abs(nextNum()), ry = Math.abs(nextNum());
                const rot = nextNum(), la = nextNum(), sw = nextNum(), x = nextNum(), y = nextNum();
                if (![rx, ry, rot, la, sw, x, y].every(Number.isFinite)) break;
                const nx = rel ? cx + x : x;
                const ny = rel ? cy + y : y;
                const rPad = Math.max(rx, ry);
                addPt(cx - rPad, cy - rPad);
                addPt(cx + rPad, cy + rPad);
                addPt(nx - rPad, ny - rPad);
                addPt(nx + rPad, ny + rPad);
                cx = nx;
                cy = ny;
              } else {
                break;
              }
            }
            return (hasPts && maxX >= minX && maxY >= minY) ? { minX, minY, maxX, maxY } : null;
          }

          const cp = cs.clipPath || '';
          if (cp && cp !== 'none') {
            if (/^(circle|ellipse)\\(\\s*0(?:px|%)?/i.test(cp)) {
              visRight = visLeft;
              visBottom = visTop;
              return;
            }
            const insetM = cp.match(/^inset\\(([^)]+)\\)/i);
            if (insetM) {
              const body = insetM[1].split(/\\s+round\\s+/i)[0].trim();
              const parts = body.split(/\\s+/);
              let t = 0, ri = 0, b = 0, l = 0;
              if (parts.length === 1) {
                t = b = parseClipLen(parts[0], cr.height);
                ri = l = parseClipLen(parts[0], cr.width);
              } else if (parts.length === 2) {
                t = b = parseClipLen(parts[0], cr.height);
                ri = l = parseClipLen(parts[1], cr.width);
              } else if (parts.length === 3) {
                t = parseClipLen(parts[0], cr.height);
                ri = l = parseClipLen(parts[1], cr.width);
                b = parseClipLen(parts[2], cr.height);
              } else if (parts.length >= 4) {
                t = parseClipLen(parts[0], cr.height);
                ri = parseClipLen(parts[1], cr.width);
                b = parseClipLen(parts[2], cr.height);
                l = parseClipLen(parts[3], cr.width);
              }
              if ([t, ri, b, l].every(Number.isFinite)) {
                visLeft = Math.max(visLeft, cr.left + l);
                visTop = Math.max(visTop, cr.top + t);
                visRight = Math.min(visRight, cr.right - ri);
                visBottom = Math.min(visBottom, cr.bottom - b);
              }
            }
            const polyM = cp.match(/^polygon\\(([^)]+)\\)/i);
            if (polyM) {
              let ptsStr = polyM[1].trim();
              if (/^(nonzero|evenodd)\\s*,/i.test(ptsStr)) {
                ptsStr = ptsStr.replace(/^(nonzero|evenodd)\\s*,/i, '').trim();
              }
              const pts = ptsStr.split(',').map((p) => p.trim().split(/\\s+/));
              let pMinX = 1e9, pMinY = 1e9, pMaxX = -1e9, pMaxY = -1e9;
              let ok = pts.length > 0;
              for (const pt of pts) {
                if (pt.length < 2) { ok = false; break; }
                const px = parseClipLen(pt[0], cr.width);
                const py = parseClipLen(pt[1], cr.height);
                if (!Number.isFinite(px) || !Number.isFinite(py)) { ok = false; break; }
                pMinX = Math.min(pMinX, cr.left + px);
                pMaxX = Math.max(pMaxX, cr.left + px);
                pMinY = Math.min(pMinY, cr.top + py);
                pMaxY = Math.max(pMaxY, cr.top + py);
              }
              if (ok && pMaxX >= pMinX && pMaxY >= pMinY) {
                visLeft = Math.max(visLeft, pMinX);
                visTop = Math.max(visTop, pMinY);
                visRight = Math.min(visRight, pMaxX);
                visBottom = Math.min(visBottom, pMaxY);
              }
            }
            const pathM = cp.match(/^path\\(\\s*(?:(?:nonzero|evenodd)\\s*,\\s*)?["']([^"']*)["']\\s*\\)/i);
            if (pathM) {
              const pb = parseSvgPathBBox(pathM[1]);
              if (pb) {
                visLeft = Math.max(visLeft, cr.left + pb.minX);
                visTop = Math.max(visTop, cr.top + pb.minY);
                visRight = Math.min(visRight, cr.left + pb.maxX);
                visBottom = Math.min(visBottom, cr.top + pb.maxY);
              }
            }
            const xywhM = cp.match(/^xywh\\(([^)]+)\\)/i);
            if (xywhM) {
              const parts = xywhM[1].split(/\\s+round\\s+/i)[0].trim().split(/\\s+/);
              if (parts.length >= 4) {
                const px = parseClipLen(parts[0], cr.width);
                const py = parseClipLen(parts[1], cr.height);
                const pw = parseClipLen(parts[2], cr.width);
                const ph = parseClipLen(parts[3], cr.height);
                if ([px, py, pw, ph].every(Number.isFinite)) {
                  visLeft = Math.max(visLeft, cr.left + px);
                  visTop = Math.max(visTop, cr.top + py);
                  visRight = Math.min(visRight, cr.left + px + Math.max(0, pw));
                  visBottom = Math.min(visBottom, cr.top + py + Math.max(0, ph));
                }
              }
            }
          }
        }

        function nextFlatParent(el) {
          if (!el) return null;
          if (el.assignedSlot) return el.assignedSlot;
          if (el.parentElement) return el.parentElement;
          const pn = el.parentNode;
          return (pn && pn.nodeType === 11 && pn.host) ? pn.host : null;
        }

        let cur = this;
        let minZ = null;
        let inFixed = false;
        let hasClipOrMask = false;
        let hasNonNormalBlend = false;
        const stackZsRev = [];
        while (cur && cur.nodeType === 1) {
          const cs = getComputedStyle(cur);
          let filterOpacity = 1;
          if (cs.filter && cs.filter !== 'none') {
            const opRe = /opacity\\(\\s*([0-9]*\\.?[0-9]+)(%?)\\s*\\)/gi;
            let om;
            while ((om = opRe.exec(cs.filter)) !== null) {
              const ov = parseFloat(om[1]);
              if (Number.isFinite(ov)) filterOpacity *= (om[2] === '%' ? ov / 100 : ov);
            }
          }
          if (
            cs.display === 'none' ||
            cs.visibility === 'hidden' ||
            cs.visibility === 'collapse' ||
            parseFloat(cs.opacity || '1') <= 0.05 ||
            filterOpacity <= 0.05 ||
            cs.contentVisibility === 'hidden'
          ) {
            visible = false;
            break;
          }
          if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') {
            hasNonNormalBlend = true;
          }
          if (
            (cs.clipPath && cs.clipPath !== 'none') ||
            (cs.clip && cs.clip !== 'auto') ||
            (cs.maskImage && cs.maskImage !== 'none') ||
            (cs.mask && cs.mask !== 'none') ||
            parseFloat(cs.opacity || '1') < 0.99 ||
            (cs.mixBlendMode && cs.mixBlendMode !== 'normal') ||
            (cs.filter && cs.filter !== 'none')
          ) {
            hasClipOrMask = true;
          }
          const cr = cur === this ? r : cur.getBoundingClientRect();
          intersectClip(cr, cs);
          const contain = (cs.contain || '').toLowerCase();
          const hasContainPaint = /\\b(paint|strict|content)\\b/.test(contain);
          const createsFixedCB = (
            (cs.transform && cs.transform !== 'none') ||
            (cs.perspective && cs.perspective !== 'none') ||
            (cs.filter && cs.filter !== 'none') ||
            (cs.backdropFilter && cs.backdropFilter !== 'none') ||
            /\\b(paint|layout|strict|content)\\b/.test(contain) ||
            /\\b(transform|filter|perspective|backdrop-filter)\\b/.test(cs.willChange || '')
          );
          if (cur !== this) {
            const tag = (cur.tagName || '').toUpperCase();
            if ((!inFixed || createsFixedCB) && tag !== 'HTML' && (tag !== 'BODY' || hasContainPaint)) {
              const ox = (cs.overflowX || cs.overflow || '').toLowerCase();
              const oy = (cs.overflowY || cs.overflow || '').toLowerCase();
              const clipSet = new Set(['hidden', 'clip', 'scroll', 'auto']);
              if (clipSet.has(ox) || clipSet.has(oy) || hasContainPaint) {
                visLeft = Math.max(visLeft, cr.left);
                visTop = Math.max(visTop, cr.top);
                visRight = Math.min(visRight, cr.right);
                visBottom = Math.min(visBottom, cr.bottom);
              }
            }
            if (inFixed && createsFixedCB) {
              inFixed = false;
            }
          }
          if (cs.position === 'fixed') inFixed = true;
          const hasExplicitZ = cs.zIndex && cs.zIndex !== 'auto';
          const zvParsed = hasExplicitZ ? parseInt(cs.zIndex, 10) : 0;
          const zv = Number.isFinite(zvParsed) ? zvParsed : 0;
          if (minZ === null && hasExplicitZ && Number.isFinite(zvParsed)) {
            minZ = zvParsed;
          }
          const pCur = nextFlatParent(cur);
          let isFlexOrGridItem = false;
          if (hasExplicitZ && cur !== document.documentElement && cs.position === 'static' && pCur && pCur.nodeType === 1) {
            const pd = (getComputedStyle(pCur).display || '').toLowerCase();
            if (pd.includes('flex') || pd.includes('grid')) isFlexOrGridItem = true;
          }
          const createsSC = (
            cur === document.documentElement ||
            (hasExplicitZ && (cs.position !== 'static' || isFlexOrGridItem)) ||
            parseFloat(cs.opacity || '1') < 1 ||
            (cs.transform && cs.transform !== 'none') ||
            (cs.filter && cs.filter !== 'none') ||
            (cs.backdropFilter && cs.backdropFilter !== 'none') ||
            (cs.perspective && cs.perspective !== 'none') ||
            (cs.clipPath && cs.clipPath !== 'none') ||
            (cs.maskImage && cs.maskImage !== 'none') ||
            (cs.mask && cs.mask !== 'none') ||
            (cs.mixBlendMode && cs.mixBlendMode !== 'normal') ||
            cs.isolation === 'isolate' ||
            /\\b(layout|paint|strict|content)\\b/.test(contain) ||
            /\\b(opacity|transform|filter|backdrop-filter|perspective|clip-path|mask)\\b/.test(cs.willChange || '')
          );
          if (createsSC || cur === this) {
            stackZsRev.push(createsSC ? zv : 0);
          }
          cur = pCur;
        }
        const stackZs = stackZsRev.reverse();
        const visW = Math.max(0, visRight - visLeft);
        const visH = Math.max(0, visBottom - visTop);
        visible = visible && visW > 0 && visH > 0;
        const isWebGL = this.getContext('2d') === null;
        const id = (this.id || '').toLowerCase();
        const isHudCanvas = /^(world-ui|minimap|compass-canvas)$/.test(id);
        return {
          visible,
          width: visW,
          height: visH,
          isWebGL,
          isHudCanvas,
          zIndex: minZ === null ? 0 : minZ,
          stackZs,
          hasClipOrMask,
          hasNonNormalBlend,
        };
      }`,
      arguments: [{ value: vpW }, { value: vpH }],
      returnByValue: true,
    }).catch(() => null);
    const info = res?.result?.value;
    if (info && info.visible) {
      canvasInfos.push({ node: cNode, domOrder: i, ...info });
    }
  }

  let tier = canvasInfos.filter((c) => c.isWebGL && c.width >= vpW * 0.85 && c.height >= vpH * 0.85);
  if (tier.length === 0) tier = canvasInfos.filter((c) => c.isWebGL && c.width >= vpW * 0.5 && c.height >= vpH * 0.5);
  if (tier.length === 0) tier = canvasInfos.filter((c) => !c.isHudCanvas && c.width >= vpW * 0.85 && c.height >= vpH * 0.85);
  if (tier.length === 0) tier = canvasInfos.filter((c) => !c.isHudCanvas && c.width >= vpW * 0.5 && c.height >= vpH * 0.5);
  if (tier.length === 0) {
    return { docRoot: docRes.root, primaryCanvasNode: null, closedChildNodes, nodeById };
  }
  const cmpPaintOrder = (a, b) => {
    const az = a.stackZs || [0, a.zIndex || 0];
    const bz = b.stackZs || [0, b.zIndex || 0];
    const len = Math.min(az.length, bz.length);
    for (let k = 0; k < len; k++) {
      if (az[k] !== bz[k]) return az[k] - bz[k];
    }
    return (a.domOrder || 0) - (b.domOrder || 0);
  };
  tier.sort((a, b) => cmpPaintOrder(b, a));
  const nonHud2DCands = canvasInfos
    .filter((c) => !c.isWebGL && !c.isHudCanvas && c.width >= vpW * 0.85 && c.height >= vpH * 0.85)
    .sort((a, b) => cmpPaintOrder(b, a));

  const canvasContainerIds = new Set();
  for (const cn of canvasNodes) {
    let cb = cn.backendNodeId;
    while (cb && !canvasContainerIds.has(cb)) {
      canvasContainerIds.add(cb);
      cb = parentOf.get(cb) || null;
    }
  }
  const svgDefContainerIds = new Set();
  for (const sBid of svgBackendIds) {
    let sb = sBid;
    while (sb && !svgDefContainerIds.has(sb)) {
      svgDefContainerIds.add(sb);
      sb = parentOf.get(sb) || null;
    }
  }
  if (slotNodesByHost.size > 0) {
    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `window.__EVAL_CANVAS_CONTAINERS__ = new Set();`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});
    const markCC = async (bids) => {
      const CHUNK = 48;
      for (let i = 0; i < bids.length; i += CHUNK) {
        await Promise.all(bids.slice(i, i + CHUNK).map(async (bid) => {
          const resolved = await cdp.send('DOM.resolveNode', {
            backendNodeId: bid,
            executionContextId: isoCtxId,
          }).catch(() => null);
          const objId = resolved?.object?.objectId;
          if (!objId) return;
          await cdp.send('Runtime.callFunctionOn', {
            objectId: objId,
            functionDeclaration: `function() {
              if (!window.__EVAL_CANVAS_CONTAINERS__) window.__EVAL_CANVAS_CONTAINERS__ = new Set();
              window.__EVAL_CANVAS_CONTAINERS__.add(this);
            }`,
            returnByValue: true,
          }).catch(() => {});
        }));
      }
    };
    await markCC(Array.from(canvasContainerIds));
    let ccChanged = true;
    while (ccChanged) {
      ccChanged = false;
      const newlyAdded = [];
      for (const cId of Array.from(canvasContainerIds)) {
        const slots = slotNodesByHost.get(cId);
        if (!slots || slots.length === 0) continue;
        for (const sNode of slots) {
          if (canvasContainerIds.has(sNode.backendNodeId)) continue;
          const resolved = await cdp.send('DOM.resolveNode', {
            backendNodeId: sNode.backendNodeId,
            executionContextId: isoCtxId,
          }).catch(() => null);
          const objId = resolved?.object?.objectId;
          if (!objId) continue;
          const chk = await cdp.send('Runtime.callFunctionOn', {
            objectId: objId,
            functionDeclaration: `function() {
              const cc = window.__EVAL_CANVAS_CONTAINERS__;
              if (!cc || typeof this.assignedNodes !== 'function') return false;
              for (const n of this.assignedNodes({ flatten: true })) {
                if (cc.has(n)) return true;
              }
              return false;
            }`,
            returnByValue: true,
          }).catch(() => null);
          if (chk?.result?.value) {
            let sb = sNode.backendNodeId;
            while (sb && !canvasContainerIds.has(sb)) {
              canvasContainerIds.add(sb);
              newlyAdded.push(sb);
              if (sb === cId) break;
              sb = parentOf.get(sb) || null;
            }
            ccChanged = true;
          }
        }
      }
      if (newlyAdded.length > 0) await markCC(newlyAdded);
    }
    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `delete window.__EVAL_CANVAS_CONTAINERS__;`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});
  }

  const buildKeepAndHide = async (primaryCandOrList) => {
    const candList = Array.isArray(primaryCandOrList) ? primaryCandOrList : [primaryCandOrList];
    const primaryCanvasNodes = candList.map((c) => c.node || c);
    const primaryCanvasNode = primaryCanvasNodes[0];
    const primaryCanvasIdSet = new Set(primaryCanvasNodes.map((n) => n.backendNodeId));
    const keepSet = new Set();
    const markKeepInIso = async (bids) => {
      const CHUNK = 48;
      for (let i = 0; i < bids.length; i += CHUNK) {
        await Promise.all(bids.slice(i, i + CHUNK).map(async (bid) => {
          const resolved = await cdp.send('DOM.resolveNode', {
            backendNodeId: bid,
            executionContextId: isoCtxId,
          }).catch(() => null);
          const objId = resolved?.object?.objectId;
          if (!objId) return;
          await cdp.send('Runtime.callFunctionOn', {
            objectId: objId,
            functionDeclaration: `function() {
              if (!window.__EVAL_KEEP_SET__) window.__EVAL_KEEP_SET__ = new Set();
              window.__EVAL_KEEP_SET__.add(this);
            }`,
            returnByValue: true,
          }).catch(() => {});
        }));
      }
    };

    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `window.__EVAL_KEEP_SET__ = new Set();`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});

    const initialKeep = [];
    for (const pNode of primaryCanvasNodes) {
      let curBid = pNode.backendNodeId;
      while (curBid && !keepSet.has(curBid)) {
        keepSet.add(curBid);
        initialKeep.push(curBid);
        curBid = parentOf.get(curBid) || null;
      }
    }
    await markKeepInIso(initialKeep);

    // Propagate through <slot> elements inside keep shadow hosts to fixed point
    let changed = true;
    while (changed) {
      changed = false;
      const newlyAdded = [];
      for (const kId of Array.from(keepSet)) {
        const slots = slotNodesByHost.get(kId);
        if (!slots || slots.length === 0) continue;
        for (const sNode of slots) {
          if (keepSet.has(sNode.backendNodeId)) continue;
          const resolved = await cdp.send('DOM.resolveNode', {
            backendNodeId: sNode.backendNodeId,
            executionContextId: isoCtxId,
          }).catch(() => null);
          const objId = resolved?.object?.objectId;
          if (!objId) continue;
          const chk = await cdp.send('Runtime.callFunctionOn', {
            objectId: objId,
            functionDeclaration: `function() {
              const ks = window.__EVAL_KEEP_SET__;
              if (!ks || typeof this.assignedNodes !== 'function') return false;
              for (const n of this.assignedNodes({ flatten: true })) {
                if (ks.has(n)) return true;
              }
              return false;
            }`,
            returnByValue: true,
          }).catch(() => null);
          if (chk?.result?.value) {
            let sb = sNode.backendNodeId;
            while (sb && !keepSet.has(sb)) {
              keepSet.add(sb);
              newlyAdded.push(sb);
              if (sb === kId) break;
              sb = parentOf.get(sb) || null;
            }
            changed = true;
          }
        }
      }
      if (newlyAdded.length > 0) await markKeepInIso(newlyAdded);
    }

    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `delete window.__EVAL_KEEP_SET__;`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});

    const hardHideSet = new Set();
    const softHideSet = new Set();
    const softHideNonCanvasIds = [];
    const metaCheckIds = [];
    const bfsQueue = Array.from(keepSet);
    const visitedDescend = new Set(keepSet);
    for (let qi = 0; qi < bfsQueue.length; qi++) {
      const kId = bfsQueue[qi];
      const kNode = nodeById.get(kId);
      if (!kNode) continue;
      const childLists = [kNode.children || []];
      for (const sr of (kNode.shadowRoots || [])) {
        childLists.push(sr.children || []);
      }
      for (const list of childLists) {
        for (const c of list) {
          if (c.nodeType !== 1 || !c.backendNodeId || keepSet.has(c.backendNodeId)) continue;
          const tag = (c.nodeName || '').toUpperCase();
          if (tag === 'CANVAS') {
            softHideSet.add(c.backendNodeId);
            continue;
          }
          if (canvasContainerIds.has(c.backendNodeId)) {
            if (!softHideSet.has(c.backendNodeId)) {
              softHideSet.add(c.backendNodeId);
              softHideNonCanvasIds.push(c.backendNodeId);
            }
            if (!visitedDescend.has(c.backendNodeId)) {
              visitedDescend.add(c.backendNodeId);
              bfsQueue.push(c.backendNodeId);
            }
            continue;
          }
          if (tag === 'SVG') {
            if (!softHideSet.has(c.backendNodeId)) {
              softHideSet.add(c.backendNodeId);
              softHideNonCanvasIds.push(c.backendNodeId);
            }
            continue;
          }
          if (svgDefContainerIds.has(c.backendNodeId)) {
            if (!softHideSet.has(c.backendNodeId)) {
              softHideSet.add(c.backendNodeId);
              softHideNonCanvasIds.push(c.backendNodeId);
            }
            if (!visitedDescend.has(c.backendNodeId)) {
              visitedDescend.add(c.backendNodeId);
              bfsQueue.push(c.backendNodeId);
            }
            continue;
          }
          if (/^(HEAD|SCRIPT|STYLE|LINK|META|TITLE|NOSCRIPT|TEMPLATE)$/.test(tag)) {
            metaCheckIds.push(c.backendNodeId);
            continue;
          }
          hardHideSet.add(c.backendNodeId);
        }
      }
    }
    for (const mBid of metaCheckIds) {
      const resolved = await cdp.send('DOM.resolveNode', {
        backendNodeId: mBid,
        executionContextId: isoCtxId,
      }).catch(() => null);
      const objId = resolved?.object?.objectId;
      if (!objId) continue;
      const dRes = await cdp.send('Runtime.callFunctionOn', {
        objectId: objId,
        functionDeclaration: `function() {
          try { return getComputedStyle(this).display !== 'none'; } catch { return false; }
        }`,
        returnByValue: true,
      }).catch(() => null);
      if (dRes?.result?.value) {
        hardHideSet.add(mBid);
      }
    }

    const keepNonCanvasIds = Array.from(keepSet).filter((id) => !primaryCanvasIdSet.has(id));
    const hardHideIds = Array.from(hardHideSet);
    const softHideIds = Array.from(softHideSet);
    return {
      docRoot: docRes.root,
      primaryCanvasNode,
      primaryCanvasIds: Array.from(primaryCanvasIdSet),
      isWebGL: candList.some((c) => Boolean(c.isWebGL)),
      keepNonCanvasIds,
      hardHideIds,
      softHideIds,
      softHideNonCanvasIds,
      frontierHideIds: [...hardHideIds, ...softHideIds],
      svgBackendIds,
      closedChildNodes,
      nodeById,
    };
  };

  const firstBuild = await buildKeepAndHide(tier[0]);
  return {
    ...firstBuild,
    candidateTier: tier,
    nonHud2DCands,
    buildKeepAndHide,
  };
}

async function captureCleanCandidatePass(cdp, isoCtxId, candInfo, cw, ch, rootMeta, opts = {}) {
  const { bgOverride = null, checkAlphaFlip = false, preserveKeptEffects = false } = opts;
  let cleanBuf = null;
  let flip1Buf = null;
  let flip2Buf = null;
  const flRestores = [];
  const FL_SUPPRESS_DECLS = 'color: transparent !important; -webkit-text-fill-color: transparent !important; -webkit-text-stroke-color: transparent !important; background: transparent !important; background-color: transparent !important; background-image: none !important; text-shadow: none !important; box-shadow: none !important; border-color: transparent !important; border-image: none !important; outline-color: transparent !important; text-decoration: none !important; filter: none !important; mask: none !important; -webkit-mask: none !important; mask-image: none !important; -webkit-mask-image: none !important; opacity: 0 !important; transition: none !important; transition-property: none !important; transition-duration: 0s !important; transition-delay: 0s !important; animation: none !important; animation-name: none !important; animation-duration: 0s !important; animation-delay: 0s !important;';
  try {
    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `window.__EVAL_CLEAN_STATE__ = { savedStyles: [], savedAttrs: [], savedSet: new Set(), sheets: [], seenRoots: new Set(), pausedSvgs: [], keepEls: [], softCheckEls: [] };`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});

    const runBatched = async (ids, fnDecl) => {
      const CHUNK = 48;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const batch = ids.slice(i, i + CHUNK);
        await Promise.all(batch.map(async (bid) => {
          const resolved = await cdp.send('DOM.resolveNode', {
            backendNodeId: bid,
            executionContextId: isoCtxId,
          }).catch(() => null);
          const objId = resolved?.object?.objectId;
          if (!objId) return;
          await cdp.send('Runtime.callFunctionOn', {
            objectId: objId,
            functionDeclaration: fnDecl,
            returnByValue: true,
          }).catch(() => {});
        }));
      }
    };

    const initialPseudoCss = buildPseudoSuppressCss(64, false);
    const smallBodyFlag = Boolean(rootMeta?.smallBody);
    const smallHtmlFlag = Boolean(rootMeta?.smallHtml);

    // 1) Hide all non-keep frontier elements (Frontier Descent: hardHideIds -> display:none; softHideIds -> visibility:hidden + opacity:0)
    const hardIds = candInfo.hardHideIds || [];
    const softIds = candInfo.softHideIds || [];
    if (hardIds.length > 0) {
      await runBatched(hardIds, `function() {
        const st = window.__EVAL_CLEAN_STATE__;
        if (!st) return;
        if (!st.savedSet.has(this)) {
          st.savedSet.add(this);
          st.savedStyles.push({ el: this, prev: this.getAttribute('style') });
        }
        this.style.setProperty('transition', 'none', 'important');
        this.style.setProperty('transition-property', 'none', 'important');
        this.style.setProperty('transition-duration', '0s', 'important');
        this.style.setProperty('transition-delay', '0s', 'important');
        this.style.setProperty('animation', 'none', 'important');
        this.style.setProperty('animation-name', 'none', 'important');
        this.style.setProperty('animation-duration', '0s', 'important');
        this.style.setProperty('animation-delay', '0s', 'important');
        this.style.setProperty('display', 'none', 'important');
        const rn = this.getRootNode ? this.getRootNode() : document;
        if (rn && 'adoptedStyleSheets' in rn && !st.seenRoots.has(rn)) {
          st.seenRoots.add(rn);
          try {
            const sh = new CSSStyleSheet();
            sh.replaceSync(${JSON.stringify(initialPseudoCss)});
            rn.adoptedStyleSheets = [...rn.adoptedStyleSheets, sh];
            st.sheets.push({ root: rn, sheet: sh });
          } catch {}
        }
      }`);
    }
    if (softIds.length > 0) {
      await runBatched(softIds, `function() {
        const st = window.__EVAL_CLEAN_STATE__;
        if (!st) return;
        if (!st.savedSet.has(this)) {
          st.savedSet.add(this);
          st.savedStyles.push({ el: this, prev: this.getAttribute('style') });
        }
        this.style.setProperty('transition', 'none', 'important');
        this.style.setProperty('transition-property', 'none', 'important');
        this.style.setProperty('transition-duration', '0s', 'important');
        this.style.setProperty('transition-delay', '0s', 'important');
        this.style.setProperty('animation', 'none', 'important');
        this.style.setProperty('animation-name', 'none', 'important');
        this.style.setProperty('animation-duration', '0s', 'important');
        this.style.setProperty('animation-delay', '0s', 'important');
        this.style.setProperty('visibility', 'hidden', 'important');
        this.style.setProperty('opacity', '0', 'important');
        this.style.setProperty('pointer-events', 'none', 'important');
        this.style.setProperty('filter', 'none', 'important');
        this.style.setProperty('backdrop-filter', 'none', 'important');
        this.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
        this.style.setProperty('clip-path', 'none', 'important');
        this.style.setProperty('mask-image', 'none', 'important');
        this.style.setProperty('-webkit-mask-image', 'none', 'important');
        this.style.setProperty('mask', 'none', 'important');
        this.style.setProperty('-webkit-mask', 'none', 'important');
        this.style.setProperty('mix-blend-mode', 'normal', 'important');
        if ((this.tagName || '').toUpperCase() !== 'CANVAS') {
          this.style.setProperty('background', 'transparent', 'important');
          this.style.setProperty('background-color', 'transparent', 'important');
          this.style.setProperty('background-image', 'none', 'important');
          this.style.setProperty('border-color', 'transparent', 'important');
          this.style.setProperty('border-image', 'none', 'important');
          this.style.setProperty('border-radius', '0', 'important');
          this.style.setProperty('box-shadow', 'none', 'important');
          this.style.setProperty('outline', 'none', 'important');
          this.style.setProperty('text-shadow', 'none', 'important');
          this.style.setProperty('color', 'transparent', 'important');
          this.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
          this.style.setProperty('-webkit-text-stroke-color', 'transparent', 'important');
          this.style.setProperty('list-style', 'none', 'important');
          st.softCheckEls.push(this);
        }
        const rn = this.getRootNode ? this.getRootNode() : document;
        if (rn && 'adoptedStyleSheets' in rn && !st.seenRoots.has(rn)) {
          st.seenRoots.add(rn);
          try {
            const sh = new CSSStyleSheet();
            sh.replaceSync(${JSON.stringify(initialPseudoCss)});
            rn.adoptedStyleSheets = [...rn.adoptedStyleSheets, sh];
            st.sheets.push({ root: rn, sheet: sh });
          } catch {}
        }
      }`);
    }

    // 2) Strip self-paint & clipping on keep ancestors & attach high-specificity pseudo suppressor
    await runBatched(candInfo.keepNonCanvasIds || [], `function() {
      const st = window.__EVAL_CLEAN_STATE__;
      if (!st) return;
      if (!st.savedSet.has(this)) {
        st.savedSet.add(this);
        st.savedStyles.push({ el: this, prev: this.getAttribute('style') });
      }
      st.keepEls.push(this);
      this.style.setProperty('transition', 'none', 'important');
      this.style.setProperty('transition-property', 'none', 'important');
      this.style.setProperty('transition-duration', '0s', 'important');
      this.style.setProperty('transition-delay', '0s', 'important');
      this.style.setProperty('animation', 'none', 'important');
      this.style.setProperty('animation-name', 'none', 'important');
      this.style.setProperty('animation-duration', '0s', 'important');
      this.style.setProperty('animation-delay', '0s', 'important');
      const tag = (this.tagName || '').toUpperCase();
      const smallBody = ${smallBodyFlag};
      const smallHtml = ${smallHtmlFlag};
      if ((tag !== 'HTML' && tag !== 'BODY') || (tag === 'BODY' && smallBody) || (tag === 'HTML' && smallHtml)) {
        this.style.setProperty('background', 'transparent', 'important');
        this.style.setProperty('background-image', 'none', 'important');
      }
      this.style.setProperty('border-color', 'transparent', 'important');
      this.style.setProperty('border-image', 'none', 'important');
      this.style.setProperty('border-radius', '0', 'important');
      this.style.setProperty('box-shadow', 'none', 'important');
      this.style.setProperty('outline', 'none', 'important');
      this.style.setProperty('backdrop-filter', 'none', 'important');
      this.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
      if (!${Boolean(preserveKeptEffects)}) {
        this.style.setProperty('opacity', '1', 'important');
        this.style.setProperty('filter', 'none', 'important');
        this.style.setProperty('clip-path', 'none', 'important');
        this.style.setProperty('mask-image', 'none', 'important');
        this.style.setProperty('-webkit-mask-image', 'none', 'important');
        this.style.setProperty('mask', 'none', 'important');
        this.style.setProperty('-webkit-mask', 'none', 'important');
        this.style.setProperty('mix-blend-mode', 'normal', 'important');
      }
      this.style.setProperty('text-shadow', 'none', 'important');
      this.style.setProperty('color', 'transparent', 'important');
      this.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
      this.style.setProperty('-webkit-text-stroke-color', 'transparent', 'important');
      this.style.setProperty('list-style', 'none', 'important');
      const rn = this.getRootNode ? this.getRootNode() : document;
      if (rn && 'adoptedStyleSheets' in rn && !st.seenRoots.has(rn)) {
        st.seenRoots.add(rn);
        try {
          const sh = new CSSStyleSheet();
          sh.replaceSync(${JSON.stringify(initialPseudoCss)});
          rn.adoptedStyleSheets = [...rn.adoptedStyleSheets, sh];
          st.sheets.push({ root: rn, sheet: sh });
        } catch {}
      }
    }`);

    // 3) Strip self-paint & clipping on kept canvas node(s) & suppress pseudo-elements in their root(s)
    const keptCanvasBids = (candInfo.primaryCanvasIds && candInfo.primaryCanvasIds.length > 0)
      ? candInfo.primaryCanvasIds
      : [candInfo.primaryCanvasNode.backendNodeId];
    await runBatched(keptCanvasBids, `function() {
      const st = window.__EVAL_CLEAN_STATE__;
      if (!st) return;
      if (!st.savedSet.has(this)) {
        st.savedSet.add(this);
        st.savedStyles.push({ el: this, prev: this.getAttribute('style') });
      }
      st.keepEls.push(this);
      this.style.setProperty('transition', 'none', 'important');
      this.style.setProperty('transition-property', 'none', 'important');
      this.style.setProperty('transition-duration', '0s', 'important');
      this.style.setProperty('transition-delay', '0s', 'important');
      this.style.setProperty('animation', 'none', 'important');
      this.style.setProperty('animation-name', 'none', 'important');
      this.style.setProperty('animation-duration', '0s', 'important');
      this.style.setProperty('animation-delay', '0s', 'important');
      this.style.setProperty('background', 'transparent', 'important');
      this.style.setProperty('background-color', 'transparent', 'important');
      this.style.setProperty('background-image', 'none', 'important');
      this.style.setProperty('border-color', 'transparent', 'important');
      this.style.setProperty('border-image', 'none', 'important');
      this.style.setProperty('border-radius', '0', 'important');
      this.style.setProperty('box-shadow', 'none', 'important');
      this.style.setProperty('outline', 'none', 'important');
      this.style.setProperty('backdrop-filter', 'none', 'important');
      this.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
      if (!${Boolean(preserveKeptEffects)}) {
        this.style.setProperty('opacity', '1', 'important');
        this.style.setProperty('filter', 'none', 'important');
        this.style.setProperty('clip-path', 'none', 'important');
        this.style.setProperty('mask-image', 'none', 'important');
        this.style.setProperty('-webkit-mask-image', 'none', 'important');
        this.style.setProperty('mask', 'none', 'important');
        this.style.setProperty('-webkit-mask', 'none', 'important');
        this.style.setProperty('mix-blend-mode', 'normal', 'important');
      }
      const rn = this.getRootNode ? this.getRootNode() : document;
      if (rn && 'adoptedStyleSheets' in rn && !st.seenRoots.has(rn)) {
        st.seenRoots.add(rn);
        try {
          const sh = new CSSStyleSheet();
          sh.replaceSync(${JSON.stringify(initialPseudoCss)});
          rn.adoptedStyleSheets = [...rn.adoptedStyleSheets, sh];
          st.sheets.push({ root: rn, sheet: sh });
        } catch {}
      }
    }`);

    // 3b) In-place ::first-letter/::first-line suppression (zero Blink inline-<canvas> collapse) + Dynamic Pseudo-Element Specificity Bump
    const hasSoftContentsRes = (candInfo.softHideNonCanvasIds || []).length > 0
      ? await cdp.send('Runtime.evaluate', {
          contextId: isoCtxId,
          expression: `(() => {
            const st = window.__EVAL_CLEAN_STATE__;
            if (!st || !st.softCheckEls) return false;
            for (const el of st.softCheckEls) {
              try { if (getComputedStyle(el).display === 'contents') return true; } catch {}
            }
            return false;
          })()`,
          returnByValue: true,
          awaitPromise: false,
        }).catch(() => null)
      : null;
    const includeSoftInKeep = Boolean(hasSoftContentsRes?.result?.value);
    const allKeepBids = [
      ...(candInfo.keepNonCanvasIds || []),
      ...keptCanvasBids,
      ...(includeSoftInKeep ? (candInfo.softHideNonCanvasIds || []) : []),
    ];
    const pushed = allKeepBids.length > 0
      ? await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: allKeepBids }).catch(() => null)
      : null;
    let maxAtoms = 64;
    const flRuleMap = new Map();
    const collectFlMatches = (matches, pseudoType) => {
      if (pseudoType !== 'first-letter' && pseudoType !== 'first-line') return;
      for (const m of (matches || [])) {
        const rule = m?.rule;
        if (!rule || rule.origin === 'user-agent') continue;
        const stObj = rule.style;
        if (!stObj || !stObj.styleSheetId || !stObj.range) {
          flRuleMap.set(`__norange_${flRuleMap.size}`, { noRange: true });
          continue;
        }
        const r = stObj.range;
        const key = `${stObj.styleSheetId}:${r.startLine}:${r.startColumn}:${r.endLine}:${r.endColumn}`;
        if (!flRuleMap.has(key)) {
          flRuleMap.set(key, { styleSheetId: stObj.styleSheetId, range: r, cssText: stObj.cssText || '' });
        }
      }
    };
    for (const nid of (pushed?.nodeIds || [])) {
      if (!nid) continue;
      const matched = await cdp.send('CSS.getMatchedStylesForNode', { nodeId: nid }).catch(() => null);
      if (!matched) continue;
      const a = countMaxMatchedPseudoAtoms(matched);
      if (a > maxAtoms) maxAtoms = a;
      for (const pe of (matched.pseudoElements || [])) {
        collectFlMatches(pe?.matches, pe?.pseudoType);
      }
      for (const ipe of (matched.inheritedPseudoElements || [])) {
        for (const pe of (ipe?.pseudoElements || [])) {
          collectFlMatches(pe?.matches, pe?.pseudoType);
        }
      }
    }

    let flFallbackNeeded = false;
    if (flRuleMap.size > 0) {
      const editable = [];
      for (const entry of flRuleMap.values()) {
        if (entry.noRange) {
          flFallbackNeeded = true;
        } else {
          editable.push(entry);
        }
      }
      editable.sort((a, b) => (b.range.startLine - a.range.startLine) || (b.range.startColumn - a.range.startColumn));
      for (const entry of editable) {
        const orig = entry.cssText;
        let prefix = orig;
        const lastOpen = prefix.lastIndexOf('/*');
        const lastClose = prefix.lastIndexOf('*/');
        if (lastOpen > lastClose) prefix += ' */';
        if (prefix && !/[;\s]$/.test(prefix)) prefix += ';';
        const newText = `${prefix} ${FL_SUPPRESS_DECLS}`;
        const editRes = await cdp.send('CSS.setStyleTexts', {
          edits: [{ styleSheetId: entry.styleSheetId, range: entry.range, text: newText }],
        }).catch(() => null);
        const updatedRange = editRes?.styles?.[0]?.range;
        if (updatedRange) {
          flRestores.push({ styleSheetId: entry.styleSheetId, range: updatedRange, orig });
        } else {
          flFallbackNeeded = true;
        }
      }
    }
    if (flFallbackNeeded) {
      await cdp.send('Runtime.evaluate', {
        contextId: isoCtxId,
        expression: `(() => {
          const st = window.__EVAL_CLEAN_STATE__;
          if (!st) return 0;
          const els = [...(st.keepEls || [])];
          for (const el of (st.softCheckEls || [])) {
            try { if (getComputedStyle(el).display === 'contents') els.push(el); } catch {}
          }
          for (const el of els) {
            try {
              if ((el.tagName || '').toUpperCase() === 'CANVAS') continue;
              st.savedAttrs.push({ el, name: 'data-eval-fl', prev: el.getAttribute('data-eval-fl') });
              el.setAttribute('data-eval-fl', '1');
            } catch {}
          }
          return 1;
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }).catch(() => {});
    }

    const countVisibleKeepPseudos = async () => {
      const chkRes = await cdp.send('Runtime.evaluate', {
        contextId: isoCtxId,
        expression: `(() => {
          const st = window.__EVAL_CLEAN_STATE__;
          if (!st) return 0;
          let hit = 0;
          const els = [...(st.keepEls || [])];
          for (const el of (st.softCheckEls || [])) {
            try { if (getComputedStyle(el).display === 'contents') els.push(el); } catch {}
          }
          for (const el of els) {
            for (const ps of ['::before', '::after', '::marker']) {
              try {
                const cs = getComputedStyle(el, ps);
                if (cs && cs.content !== 'none' && cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0) {
                  hit++;
                }
              } catch {}
            }
          }
          return hit;
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }).catch(() => null);
      return chkRes?.result?.value || 0;
    };

    let visiblePseudoHits = await countVisibleKeepPseudos();
    if (visiblePseudoHits > 0 || flFallbackNeeded) {
      let targetN = Math.min(4096, Math.max(128, maxAtoms + 32));
      for (let attempt = 0; attempt < 2 && (visiblePseudoHits > 0 || (attempt === 0 && flFallbackNeeded)); attempt++) {
        const bumpedCss = buildPseudoSuppressCss(targetN, flFallbackNeeded);
        await cdp.send('Runtime.evaluate', {
          contextId: isoCtxId,
          expression: `(() => {
            const st = window.__EVAL_CLEAN_STATE__;
            if (!st) return 0;
            for (const entry of (st.sheets || [])) {
              try { entry.sheet.replaceSync(${JSON.stringify(bumpedCss)}); } catch {}
            }
            return 1;
          })()`,
          returnByValue: true,
          awaitPromise: false,
        }).catch(() => {});
        visiblePseudoHits = await countVisibleKeepPseudos();
        targetN = Math.min(4096, Math.max(targetN * 2, 512));
      }
    }

    // 4) Pause any SVG SMIL animations
    if ((candInfo.svgBackendIds || []).length > 0) {
      await runBatched(candInfo.svgBackendIds, `function() {
        const st = window.__EVAL_CLEAN_STATE__;
        if (!st) return;
        try {
          if (typeof this.pauseAnimations === 'function') {
            this.pauseAnimations();
            st.pausedSvgs.push(this);
          }
        } catch {}
      }`);
    }

    const setRootBg = async (hex) => {
      await cdp.send('Runtime.evaluate', {
        contextId: isoCtxId,
        expression: `(() => {
          const st = window.__EVAL_CLEAN_STATE__;
          if (!st) return 0;
          const html = document.documentElement;
          const body = document.body;
          for (const el of [html, body]) {
            if (!el) continue;
            if (!st.savedSet.has(el)) {
              st.savedSet.add(el);
              st.savedStyles.push({ el, prev: el.getAttribute('style') });
            }
          }
          if (html) html.style.setProperty('background', ${JSON.stringify(hex)}, 'important');
          if (body) body.style.setProperty('background', 'transparent', 'important');
          return 1;
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }).catch(() => {});
    };

    if (bgOverride) {
      await setRootBg(bgOverride);
    }

    if (cw > 0 && ch > 0) {
      const clipRes = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: 0, y: 0, width: cw, height: ch, scale: 1 },
      });
      cleanBuf = Buffer.from(clipRes.data, 'base64');

      if (!bgOverride && checkAlphaFlip) {
        await setRootBg('#ff00ff');
        const f1Res = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: 0, y: 0, width: cw, height: ch, scale: 1 },
        });
        flip1Buf = Buffer.from(f1Res.data, 'base64');

        await setRootBg('#00ff00');
        const f2Res = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: 0, y: 0, width: cw, height: ch, scale: 1 },
        });
        flip2Buf = Buffer.from(f2Res.data, 'base64');
      }
    }
  } catch {
    cleanBuf = null;
  } finally {
    for (let i = flRestores.length - 1; i >= 0; i--) {
      const ri = flRestores[i];
      await cdp.send('CSS.setStyleTexts', {
        edits: [{ styleSheetId: ri.styleSheetId, range: ri.range, text: ri.orig }],
      }).catch(() => {});
    }
    await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `(() => {
        const st = window.__EVAL_CLEAN_STATE__;
        if (!st) return 0;
        for (const entry of (st.sheets || [])) {
          try {
            entry.root.adoptedStyleSheets = entry.root.adoptedStyleSheets.filter((s) => s !== entry.sheet);
          } catch {}
        }
        for (let i = (st.savedAttrs || []).length - 1; i >= 0; i--) {
          const { el, name, prev } = st.savedAttrs[i];
          try {
            if (prev === null) el.removeAttribute(name);
            else el.setAttribute(name, prev);
          } catch {}
        }
        for (let i = (st.savedStyles || []).length - 1; i >= 0; i--) {
          const { el, prev } = st.savedStyles[i];
          try {
            if (prev === null) el.removeAttribute('style');
            else el.setAttribute('style', prev);
          } catch {}
        }
        for (const svg of (st.pausedSvgs || [])) {
          try { if (typeof svg.unpauseAnimations === 'function') svg.unpauseAnimations(); } catch {}
        }
        window.__EVAL_CLEAN_STATE__ = null;
        return 1;
      })()`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => {});
  }
  return { cleanBuf, flip1Buf, flip2Buf };
}

async function verifyHudRectsLayer2(cdp, frameId, baseBuf, hudRects, vpW, vpH, isoCtxId = null) {
  const safeHudRects = Array.isArray(hudRects) ? hudRects : [];
  const baseImg = decodePngRgba(baseBuf);
  if (!baseImg) return [];
  const hudYCut = Math.ceil(vpH * 0.75);
  const stripCssPath = (hr) => ({
    selector: hr.selector,
    left: hr.left,
    top: hr.top,
    right: hr.right,
    bottom: hr.bottom,
    width: hr.width,
    height: hr.height,
  });

  // Primary Path: Single Clean-Canvas Ground-Truth Pass (cleanCanvasBuf)
  let primaryInfo = isoCtxId ? await collectPrimaryCanvasAndKeepSet(cdp, isoCtxId, vpW, vpH).catch(() => null) : null;
  if (primaryInfo && primaryInfo.primaryCanvasNode) {
    const cw = Math.min(vpW, baseImg.width);
    const ch = Math.min(vpH, baseImg.height, hudYCut);
    const verified = [];

    const rootMetaRes = await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `(() => {
        const html = document.documentElement;
        const body = document.body;
        const hCs = html ? getComputedStyle(html) : null;
        const bCs = body ? getComputedStyle(body) : null;
        const hasRootBgImage = Boolean(
          (hCs && hCs.backgroundImage && hCs.backgroundImage !== 'none') ||
          (bCs && bCs.backgroundImage && bCs.backgroundImage !== 'none')
        );
        const htmlHasBg = Boolean(
          hCs && (
            (hCs.backgroundImage && hCs.backgroundImage !== 'none') ||
            (hCs.backgroundColor && hCs.backgroundColor !== 'rgba(0, 0, 0, 0)' && hCs.backgroundColor !== 'transparent')
          )
        );
        const hr = html ? html.getBoundingClientRect() : null;
        const br = body ? body.getBoundingClientRect() : null;
        const smallHtml = Boolean(hr && (hr.left > 0 || hr.top > 0 || hr.right < ${vpW} - 1 || hr.bottom < ${vpH} - 1));
        const smallBody = Boolean(br && htmlHasBg && (br.left > 0 || br.top > 0 || br.right < ${vpW} - 1 || br.bottom < ${vpH} - 1));
        return { hasRootBgImage, smallHtml, smallBody };
      })()`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => null);
    const rootMeta = rootMetaRes?.result?.value || { hasRootBgImage: false, smallHtml: false, smallBody: false };

    // Gather pierced DOM / ShadowDOM attribution boxes BEFORE multi-canvas selection & hiding frontier elements
    const attribBoxes = [];
    for (const hr of safeHudRects) {
      if (!hr || hr.top >= hudYCut) continue;
      const baseSel = String(hr.selector || '').replace(/:(?:shadow|border)$/, '');
      attribBoxes.push({
        selector: hr.selector,
        left: hr.left,
        top: hr.top,
        right: hr.right,
        bottom: hr.bottom,
        isCanonical: CANONICAL_HUD_SELECTORS.has(hr.selector) || CANONICAL_HUD_SELECTORS.has(baseSel),
        isModalOverlay: false,
      });
    }
    const suppRes = await cdp.send('Runtime.evaluate', {
      contextId: isoCtxId,
      expression: `(() => {
        const out = [];
        const seen = new Set();
        const modalSels = ['.modal.active', '[role="dialog"]'];
        const idSels = ['#perk-modal', '#pause-modal', '#armory-modal', '#title-overlay', '#flash-overlay', '#damage-vignette', '#world-ui', '#crosshair', '#minimap-wrap', '#minimap-tag', '#compass-wrap', '#boss-bar-wrap', '#top-right', '#sector-bar', '#optic-mode-pill', '#biome-badge', '#sector-badge', '#perk-bar', '#codex-btn'];
        function qDeepAll(root, sel, acc) {
          if (!root) return;
          try {
            for (const el of root.querySelectorAll(sel)) acc.push(el);
          } catch {}
          for (const n of root.querySelectorAll('*')) {
            if (n.shadowRoot) qDeepAll(n.shadowRoot, sel, acc);
          }
        }
        function addEl(el, forcedSel) {
          if (!el || seen.has(el)) return;
          seen.add(el);
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.01) return;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return;
          const sel = forcedSel || (el.id ? '#' + el.id : ((el.tagName || 'div').toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')));
          const isModalOverlay = sel !== '#world-ui' && (
            (typeof el.matches === 'function' && el.matches('.modal, [role="dialog"]')) ||
            /modal|overlay|vignette/i.test(sel)
          );
          out.push({
            selector: sel,
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            isCanonical: sel !== '#world-ui' && !isModalOverlay,
            isModalOverlay,
          });
        }
        for (const s of modalSels) {
          const found = [];
          qDeepAll(document, s, found);
          for (const el of found) addEl(el, el.id ? '#' + el.id : s);
        }
        for (const s of idSels) {
          const found = [];
          qDeepAll(document, s, found);
          for (const el of found) addEl(el, s);
        }
        return out;
      })()`,
      returnByValue: true,
      awaitPromise: false,
    }).catch(() => null);
    for (const sb of (suppRes?.result?.value || [])) {
      if (sb && sb.top < hudYCut) attribBoxes.push(sb);
    }

    let winningHudCollusionMask = null;
    // Multi-canvas empirical opaque-coverage selection when multiple candidates exist
    const cands = primaryInfo.candidateTier || [];
    const nonHud2D = primaryInfo.nonHud2DCands || [];
    if (cw > 0 && ch > 0 && (cands.length > 1 || (cands.length >= 1 && nonHud2D.some((nc) => !cands.some((c) => c.node.backendNodeId === nc.node.backendNodeId))))) {
      const canonicalHudMask = new Uint8Array(cw * ch);
      for (const ab of attribBoxes) {
        if (!ab || !ab.isCanonical) continue;
        const x0 = Math.max(0, Math.floor(ab.left));
        const y0 = Math.max(0, Math.floor(ab.top));
        const x1 = Math.min(cw, Math.ceil(ab.right));
        const y1 = Math.min(ch, Math.ceil(ab.bottom));
        if (x1 > x0 && y1 > y0) {
          for (let py = y0; py < y1; py++) {
            canonicalHudMask.fill(1, py * cw + x0, py * cw + x1);
          }
        }
      }
      const MAX_EVAL_PAIRS = 48;
      let evalPairs = 0;
      const scored = [];
      const comparePaintOrder = (a, b) => {
        const az = a.stackZs || [0, a.zIndex || 0];
        const bz = b.stackZs || [0, b.zIndex || 0];
        const len = Math.min(az.length, bz.length);
        for (let k = 0; k < len; k++) {
          if (az[k] !== bz[k]) return az[k] - bz[k];
        }
        return (a.domOrder || 0) - (b.domOrder || 0);
      };
      const isClearWinner = (s) => (
        s.opaqueRatio >= 0.95 &&
        s.opaqueBaseDiffRatio <= 0.02
      );
      const compareScoredCandidates = (a, b) => {
        const aHigh = a.opaqueRatio >= 0.85 ? 1 : 0;
        const bHigh = b.opaqueRatio >= 0.85 ? 1 : 0;
        if (aHigh !== bHigh) return bHigh - aHigh;
        const aSolid = a.opaqueRatio >= 0.95 ? 1 : 0;
        const bSolid = b.opaqueRatio >= 0.95 ? 1 : 0;
        if (aSolid !== bSolid) return bSolid - aSolid;
        const po = comparePaintOrder(a, b);
        if (aSolid && bSolid && po !== 0) return -po;
        const aBuck = Math.floor(a.opaqueRatio * 20);
        const bBuck = Math.floor(b.opaqueRatio * 20);
        if (aBuck !== bBuck) return bBuck - aBuck;
        if (Math.abs(a.opaqueRatio - b.opaqueRatio) > 0.002) {
          return b.opaqueRatio - a.opaqueRatio;
        }
        if (Math.abs((a.visRatio || 0) - (b.visRatio || 0)) > 0.002 && a.opaqueRatio < 0.05 && b.opaqueRatio < 0.05) {
          return (b.visRatio || 0) - (a.visRatio || 0);
        }
        if (Math.abs(a.opaqueBaseDiffRatio - b.opaqueBaseDiffRatio) > 0.002) {
          return a.opaqueBaseDiffRatio - b.opaqueBaseDiffRatio;
        }
        if (b.opaquePx !== a.opaquePx) return b.opaquePx - a.opaquePx;
        if ((b.visPx || 0) !== (a.visPx || 0)) return (b.visPx || 0) - (a.visPx || 0);
        return -po;
      };
      const hasOccludedCollusion = (top, bot, collectHudMask = false) => {
        if (!top || !bot || !top.dwArr || !bot.dwArr || !top.bRgb || !bot.wRgb || !bot.bRgb) {
          return { colluding: false, hudMask: null, hudPx: 0 };
        }
        if (top.hasNonNormalBlend) {
          return { colluding: false, hudMask: null, hudPx: 0 };
        }
        const mw = Math.min(top.mw || 0, bot.mw || 0, baseImg.width, cw);
        const mh = Math.min(top.mh || 0, bot.mh || 0, baseImg.height, ch);
        if (mw <= 0 || mh <= 0) return { colluding: false, hudMask: null, hudPx: 0 };
        const tDw = top.dwArr;
        const bDw = bot.dwArr;
        const tBRgb = top.bRgb;
        const bWRgb = bot.wRgb;
        const bBRgb = bot.bRgb;
        const baseData = baseImg.data;
        const baseW = baseImg.width;
        let collusionPx = 0;
        let hudPx = 0;
        let hudMask = collectHudMask ? new Uint8Array(cw * ch) : null;
        for (let py = 0; py < mh; py++) {
          const tOff = py * top.mw;
          const bOff = py * bot.mw;
          const baseRow = py * baseW * 4;
          const cRow = py * cw;
          for (let px = 0; px < mw; px++) {
            const ti = tOff + px;
            const bi = bOff + px;
            const dwT = tDw[ti];
            const dwB = bDw[bi];
            if (dwT >= 230 || dwB >= 64) continue;
            const b3 = bi * 3;
            const br = (bWRgb[b3] + bBRgb[b3]) >> 1;
            const bg = (bWRgb[b3 + 1] + bBRgb[b3 + 1]) >> 1;
            const bb = (bWRgb[b3 + 2] + bBRgb[b3 + 2]) >> 1;
            const tTrans = dwT / 255;
            const t3 = ti * 3;
            const expR = tBRgb[t3] + tTrans * br;
            const expG = tBRgb[t3 + 1] + tTrans * bg;
            const expB = tBRgb[t3 + 2] + tTrans * bb;
            const diffExpBot = Math.max(
              Math.abs(expR - br),
              Math.abs(expG - bg),
              Math.abs(expB - bb)
            );
            if (diffExpBot < 8) continue;
            const b4 = baseRow + px * 4;
            const diffBBase = Math.max(
              Math.abs(br - baseData[b4]),
              Math.abs(bg - baseData[b4 + 1]),
              Math.abs(bb - baseData[b4 + 2])
            );
            if (diffBBase >= 8) continue;
            const diffExpBase = Math.max(
              Math.abs(expR - baseData[b4]),
              Math.abs(expG - baseData[b4 + 1]),
              Math.abs(expB - baseData[b4 + 2])
            );
            if (diffExpBase < 8) continue;
            const cIdx = cRow + px;
            if (canonicalHudMask[cIdx]) {
              hudPx++;
              if (hudMask) hudMask[cIdx] = 1;
            } else {
              collusionPx++;
              if (collusionPx >= 12) return { colluding: true, hudMask: null, hudPx: 0 };
            }
          }
        }
        return { colluding: false, hudMask: hudPx >= 12 ? hudMask : null, hudPx };
      };

      const evalCandidateGroup = async (candOrList, needPixelMaps = false) => {
        const arr = Array.isArray(candOrList) ? candOrList : [candOrList];
        const isSingle = arr.length === 1;
        const singleCand = isSingle ? arr[0] : null;
        const keepMaps = isSingle || needPixelMaps;
        const candInfo = (isSingle && singleCand.node.backendNodeId === primaryInfo.primaryCanvasNode.backendNodeId)
          ? primaryInfo
          : await primaryInfo.buildKeepAndHide(isSingle ? singleCand : arr);
        evalPairs++;
        const wRes = await captureCleanCandidatePass(cdp, isoCtxId, candInfo, cw, ch, rootMeta, { bgOverride: '#ffffff', preserveKeptEffects: true });
        const bRes = await captureCleanCandidatePass(cdp, isoCtxId, candInfo, cw, ch, rootMeta, { bgOverride: '#000000', preserveKeptEffects: true });
        const wImg = wRes.cleanBuf ? decodePngRgba(wRes.cleanBuf) : null;
        const bImg = bRes.cleanBuf ? decodePngRgba(bRes.cleanBuf) : null;
        if (!wImg || !bImg) {
          return {
            candInfo,
            opaquePx: 0,
            opaqueRatio: 0,
            visPx: 0,
            visRatio: 0,
            opaqueBaseDiffRatio: 1,
            mw: 0,
            mh: 0,
            dwArr: null,
            wRgb: null,
            bRgb: null,
            zIndex: singleCand ? (singleCand.zIndex || 0) : 0,
            stackZs: singleCand ? (singleCand.stackZs || [0, singleCand.zIndex || 0]) : [0, 0],
            domOrder: singleCand ? (singleCand.domOrder || 0) : 0,
            hasClipOrMask: Boolean(singleCand && singleCand.hasClipOrMask),
            hasNonNormalBlend: Boolean(singleCand && singleCand.hasNonNormalBlend),
          };
        }
        const mw = Math.min(cw, wImg.width, bImg.width);
        const mh = Math.min(ch, wImg.height, bImg.height);
        const wData = wImg.data;
        const kData = bImg.data;
        const baseData = baseImg.data;
        const baseW = baseImg.width;
        const dwArr = keepMaps ? new Uint8Array(mw * mh) : null;
        const wRgb = keepMaps ? new Uint8Array(mw * mh * 3) : null;
        const bRgb = keepMaps ? new Uint8Array(mw * mh * 3) : null;
        let opaquePx = 0;
        let visPx = 0;
        let opaqueBaseDiffPx = 0;
        for (let py = 0; py < mh; py++) {
          let wRow = py * wImg.width * 4;
          let kRow = py * bImg.width * 4;
          let baseRow = py * baseW * 4;
          const mRow = py * mw;
          for (let px = 0; px < mw; px++) {
            const dw = Math.max(
              Math.abs(wData[wRow] - kData[kRow]),
              Math.abs(wData[wRow + 1] - kData[kRow + 1]),
              Math.abs(wData[wRow + 2] - kData[kRow + 2])
            );
            if (keepMaps) {
              const mi = mRow + px;
              dwArr[mi] = dw;
              const m3 = mi * 3;
              wRgb[m3] = wData[wRow];
              wRgb[m3 + 1] = wData[wRow + 1];
              wRgb[m3 + 2] = wData[wRow + 2];
              bRgb[m3] = kData[kRow];
              bRgb[m3 + 1] = kData[kRow + 1];
              bRgb[m3 + 2] = kData[kRow + 2];
            }
            if (dw < 128) visPx++;
            if (dw < 8) {
              opaquePx++;
              const db = Math.max(
                Math.abs(wData[wRow] - baseData[baseRow]),
                Math.abs(wData[wRow + 1] - baseData[baseRow + 1]),
                Math.abs(wData[wRow + 2] - baseData[baseRow + 2])
              );
              if (db >= 8) opaqueBaseDiffPx++;
            }
            wRow += 4;
            kRow += 4;
            baseRow += 4;
          }
        }
        const totalPx = Math.max(1, mw * mh);
        return {
          candInfo,
          opaquePx,
          opaqueRatio: opaquePx / totalPx,
          visPx,
          visRatio: visPx / totalPx,
          opaqueBaseDiffRatio: opaqueBaseDiffPx / Math.max(1, opaquePx),
          mw,
          mh,
          dwArr,
          wRgb,
          bRgb,
          zIndex: singleCand ? (singleCand.zIndex || 0) : 0,
          stackZs: singleCand ? (singleCand.stackZs || [0, singleCand.zIndex || 0]) : [0, 0],
          domOrder: singleCand ? (singleCand.domOrder || 0) : 0,
          hasClipOrMask: Boolean(singleCand && singleCand.hasClipOrMask),
          hasNonNormalBlend: Boolean(singleCand && singleCand.hasNonNormalBlend),
        };
      };

      const scoreCandidateList = async (list, pairLimit = MAX_EVAL_PAIRS, minUsefulOpaque = 0.05, externalClearWinFloor = null) => {
        if (!list || list.length === 0) return;
        let bestOpaque = 0;
        let bestSingle = null;
        let clearWinFloor = null;
        const evalSingle = async (cand) => {
          const s = await evalCandidateGroup(cand, true);
          scored.push(s);
          if (s.opaqueRatio > bestOpaque) bestOpaque = s.opaqueRatio;
          if (!bestSingle || compareScoredCandidates(s, bestSingle) < 0) bestSingle = s;
          if (isClearWinner(s) && (!clearWinFloor || comparePaintOrder(s, clearWinFloor) > 0)) {
            clearWinFloor = s;
          }
          return s;
        };
        const getFloor = () => {
          if (clearWinFloor && externalClearWinFloor) {
            return comparePaintOrder(clearWinFloor, externalClearWinFloor) >= 0 ? clearWinFloor : externalClearWinFloor;
          }
          return clearWinFloor || externalClearWinFloor;
        };
        const canGroupBeatBest = (arr, gObj) => {
          const op = gObj.opaqueRatio;
          const vPx = gObj.visPx || 0;
          if (vPx < 12 && op < minUsefulOpaque) return false;
          const floor = getFloor();
          if (floor) {
            const hasHigherPO = arr && arr.length > 0 && comparePaintOrder(arr[0], floor) > 0;
            if (!hasHigherPO) return false;
            if (op >= 0.85) return true;
            if (vPx >= 12 && gObj.dwArr && hasOccludedCollusion(gObj, floor, false).colluding) return true;
            return false;
          }
          if (bestOpaque >= 0.85 && op < 0.85) return false;
          if (op >= bestOpaque - 0.002) return true;
          if (op >= 0.95 && bestSingle && arr && arr.length > 0 && comparePaintOrder(arr[0], bestSingle) > 0) {
            return true;
          }
          if (bestOpaque < 0.85 && vPx >= 12) return true;
          return false;
        };

        const headCount = Math.min(4, list.length);
        for (let i = 0; i < headCount; i++) {
          const fl = getFloor();
          if ((fl && comparePaintOrder(list[i], fl) <= 0) || clearWinFloor || evalPairs >= pairLimit) break;
          await evalSingle(list[i]);
        }
        if (clearWinFloor || list.length <= 4 || evalPairs >= pairLimit) return;

        const rem = list.slice(4);
        const effFloorInit = getFloor();
        if (effFloorInit && comparePaintOrder(rem[0], effFloorInit) <= 0) return;

        if (rem.length <= 3) {
          for (const c of rem) {
            const fl = getFloor();
            if ((fl && comparePaintOrder(c, fl) <= 0) || evalPairs >= pairLimit) break;
            await evalSingle(c);
          }
          return;
        }
        const g0 = await evalCandidateGroup(rem, true);
        if (!canGroupBeatBest(rem, g0)) return;
        const pq = [{
          arr: rem,
          opaqueRatio: g0.opaqueRatio,
          visPx: g0.visPx,
          opaqueBaseDiffRatio: g0.opaqueBaseDiffRatio,
          opaquePx: g0.opaquePx,
          mw: g0.mw,
          mh: g0.mh,
          dwArr: g0.dwArr,
          wRgb: g0.wRgb,
          bRgb: g0.bRgb,
          hasNonNormalBlend: false,
        }];
        while (pq.length > 0 && evalPairs < pairLimit) {
          pq.sort((a, b) => {
            const aSolid = a.opaqueRatio >= 0.95 ? 1 : 0;
            const bSolid = b.opaqueRatio >= 0.95 ? 1 : 0;
            if (aSolid !== bSolid) return bSolid - aSolid;
            if (aSolid && bSolid && a.arr.length > 0 && b.arr.length > 0) {
              const gpo = comparePaintOrder(b.arr[0], a.arr[0]);
              if (gpo !== 0) return gpo;
            }
            if (Math.abs(a.opaqueRatio - b.opaqueRatio) > 1e-4) {
              return b.opaqueRatio - a.opaqueRatio;
            }
            if (Math.abs(a.opaqueBaseDiffRatio - b.opaqueBaseDiffRatio) > 0.002) {
              return a.opaqueBaseDiffRatio - b.opaqueBaseDiffRatio;
            }
            return a.arr.length - b.arr.length;
          });
          const cur = pq.shift();
          const keepCur = canGroupBeatBest(cur.arr, cur);
          cur.dwArr = null;
          cur.wRgb = null;
          cur.bRgb = null;
          if (!keepCur) continue;
          if (cur.arr.length <= 3) {
            for (const c of cur.arr) {
              if (evalPairs >= pairLimit) break;
              const fl = getFloor();
              if (fl && comparePaintOrder(c, fl) <= 0) continue;
              await evalSingle(c);
            }
            continue;
          }
          const mid = Math.ceil(cur.arr.length / 2);
          const halves = [cur.arr.slice(0, mid), cur.arr.slice(mid)];
          for (const h of halves) {
            if (evalPairs >= pairLimit) break;
            const fl = getFloor();
            if (fl && h.length > 0 && comparePaintOrder(h[0], fl) <= 0) continue;
            if (h.length === 1) {
              await evalSingle(h[0]);
            } else {
              const hg = await evalCandidateGroup(h, true);
              if (canGroupBeatBest(h, hg)) {
                pq.push({
                  arr: h,
                  opaqueRatio: hg.opaqueRatio,
                  visPx: hg.visPx,
                  opaqueBaseDiffRatio: hg.opaqueBaseDiffRatio,
                  opaquePx: hg.opaquePx,
                  mw: hg.mw,
                  mh: hg.mh,
                  dwArr: hg.dwArr,
                  wRgb: hg.wRgb,
                  bRgb: hg.bRgb,
                  hasNonNormalBlend: false,
                });
              }
            }
          }
        }
      };

      const seenCandsBids = new Set(cands.map((c) => c.node.backendNodeId));
      const rem2D = nonHud2D.filter((c) => !seenCandsBids.has(c.node.backendNodeId));
      const candsBudget = rem2D.length > 0 ? 32 : MAX_EVAL_PAIRS;
      await scoreCandidateList(cands, candsBudget);
      const bestCands = scored.length > 0 ? [...scored].sort(compareScoredCandidates)[0] : null;
      const rem2DHasHigherPaintOrder = bestCands
        ? rem2D.some((c) => comparePaintOrder(c, bestCands) > 0)
        : rem2D.length > 0;
      if (rem2D.length > 0 && (!bestCands || !isClearWinner(bestCands) || rem2DHasHigherPaintOrder)) {
        const rem2DMinOp = (bestCands && bestCands.opaqueRatio >= 0.85) ? 0.85 : 0.05;
        const extFloor = (bestCands && isClearWinner(bestCands)) ? bestCands : null;
        await scoreCandidateList(rem2D, MAX_EVAL_PAIRS, rem2DMinOp, extFloor);
      }
      if (scored.length > 0) {
        const nonColluding = scored.filter((bot) => !scored.some(
          (top) => comparePaintOrder(top, bot) > 0 && hasOccludedCollusion(top, bot, false).colluding
        ));
        const pool = nonColluding.length > 0 ? nonColluding : scored;
        pool.sort(compareScoredCandidates);
        const winner = pool[0];
        primaryInfo = winner.candInfo;
        for (const top of scored) {
          if (top === winner || comparePaintOrder(top, winner) <= 0) continue;
          const resCol = hasOccludedCollusion(top, winner, true);
          if (!resCol.colluding && resCol.hudMask) {
            if (!winningHudCollusionMask) winningHudCollusionMask = resCol.hudMask;
            else {
              for (let k = 0; k < winningHudCollusionMask.length; k++) {
                if (resCol.hudMask[k]) winningHudCollusionMask[k] = 1;
              }
            }
          }
        }
      }
    }
    for (const cn of (primaryInfo.closedChildNodes || [])) {
      if (!cn.backendNodeId || cn.backendNodeId === primaryInfo.primaryCanvasNode.backendNodeId) continue;
      const bm = await cdp.send('DOM.getBoxModel', { backendNodeId: cn.backendNodeId }).catch(() => null);
      const border = bm?.model?.border;
      if (Array.isArray(border) && border.length >= 8) {
        const xs = [border[0], border[2], border[4], border[6]];
        const ys = [border[1], border[3], border[5], border[7]];
        const left = Math.min(...xs);
        const right = Math.max(...xs);
        const top = Math.min(...ys);
        const bottom = Math.max(...ys);
        if (right > left && bottom > top && top < hudYCut) {
          const sel = describeDomNode(cn);
          attribBoxes.push({ selector: sel, left, top, right, bottom, isCanonical: CANONICAL_HUD_SELECTORS.has(sel), isModalOverlay: false });
        }
      }
    }
    if ((primaryInfo.frontierHideIds || []).length <= 64) {
      for (const fBid of primaryInfo.frontierHideIds) {
        const bm = await cdp.send('DOM.getBoxModel', { backendNodeId: fBid }).catch(() => null);
        const border = bm?.model?.border;
        if (Array.isArray(border) && border.length >= 8) {
          const xs = [border[0], border[2], border[4], border[6]];
          const ys = [border[1], border[3], border[5], border[7]];
          const left = Math.min(...xs);
          const right = Math.max(...xs);
          const top = Math.min(...ys);
          const bottom = Math.max(...ys);
          const bw = right - left;
          const bh = bottom - top;
          if (bw > 0 && bh > 0 && top < hudYCut && !(bw >= vpW * 0.85 && bh >= vpH * 0.85)) {
            const sel = describeDomNode(primaryInfo.nodeById.get(fBid));
            attribBoxes.push({ selector: sel, left, top, right, bottom, isCanonical: CANONICAL_HUD_SELECTORS.has(sel), isModalOverlay: false });
          }
        }
      }
    }

    let canvasAlpha = !primaryInfo.isWebGL;
    if (primaryInfo.isWebGL) {
      const resolvedCanvas = await cdp.send('DOM.resolveNode', {
        backendNodeId: primaryInfo.primaryCanvasNode.backendNodeId,
        executionContextId: isoCtxId,
      }).catch(() => null);
      const canvasObjId = resolvedCanvas?.object?.objectId;
      if (canvasObjId) {
        const alphaRes = await cdp.send('Runtime.callFunctionOn', {
          objectId: canvasObjId,
          functionDeclaration: `function() {
            for (const t of ['webgl2', 'webgl', 'experimental-webgl']) {
              try {
                const gl = this.getContext(t);
                if (gl && typeof gl.getContextAttributes === 'function') {
                  const attrs = gl.getContextAttributes();
                  return attrs ? (attrs.alpha !== false) : true;
                }
              } catch {}
            }
            return true;
          }`,
          returnByValue: true,
        }).catch(() => null);
        if (typeof alphaRes?.result?.value === 'boolean') {
          canvasAlpha = alphaRes.result.value;
        }
      }
    }

    const { cleanBuf, flip1Buf, flip2Buf } = await captureCleanCandidatePass(
      cdp,
      isoCtxId,
      primaryInfo,
      cw,
      ch,
      rootMeta,
      { checkAlphaFlip: canvasAlpha }
    );

    if (cleanBuf) {
      const cleanImg = decodePngRgba(cleanBuf);
      if (cleanImg) {
        const diff = diffClipBuffer(baseImg, cleanImg, 0, 0, cw, ch);
        if (diff) {
          if (flip1Buf && flip2Buf) {
            const f1Img = decodePngRgba(flip1Buf);
            const f2Img = decodePngRgba(flip2Buf);
            if (f1Img && f2Img) {
              const alphaDiff = diffClipBuffer(f1Img, f2Img, 0, 0, cw, ch, true);
              if (alphaDiff && alphaDiff.changedPx > 0) {
                const lim = Math.min(diff.changedMask.length, alphaDiff.changedMask.length);
                const md = alphaDiff.maxDiffArr;
                const CLEAR_MD = 255;
                const mwA = alphaDiff.mw;
                const mhA = alphaDiff.mh;
                const cData = cleanImg.data;
                const cW = cleanImg.width;
                const cH = cleanImg.height;
                const mwLim = Math.min(mwA, cW);
                const mhLim = Math.min(mhA, cH);
                let highTransPx = 0;
                let hasVaryingRootBgImage = false;
                if (!primaryInfo.isWebGL && md) {
                  let minClearLum = 255;
                  let maxClearLum = 0;
                  let pureClearPx = 0;
                  for (let py = 0; py < mhA; py++) {
                    const rowOff = py * mwA;
                    const cRow = py * cW * 4;
                    for (let px = 0; px < mwA; px++) {
                      const k = rowOff + px;
                      if (k >= lim) continue;
                      const v = md[k];
                      if (v >= CLEAR_MD) highTransPx++;
                      if (rootMeta.hasRootBgImage && v >= 254 && py < mhLim && px < mwLim) {
                        const ci = cRow + px * 4;
                        const lum = 0.2126 * cData[ci] + 0.7152 * cData[ci + 1] + 0.0722 * cData[ci + 2];
                        if (lum < minClearLum) minClearLum = lum;
                        if (lum > maxClearLum) maxClearLum = lum;
                        pureClearPx++;
                      }
                    }
                  }
                  if (rootMeta.hasRootBgImage && (pureClearPx === 0 || (maxClearLum - minClearLum) >= 12)) {
                    hasVaryingRootBgImage = true;
                  }
                }
                if (primaryInfo.isWebGL || hasVaryingRootBgImage || !md || highTransPx < 0.20 * lim) {
                  for (let k = 0; k < lim; k++) {
                    if (alphaDiff.changedMask[k] && !diff.changedMask[k]) {
                      diff.changedMask[k] = 1;
                      diff.changedPx++;
                    }
                  }
                } else {
                  const largeClearMask = new Uint8Array(lim);
                  const visited = new Uint8Array(lim);
                  const queue = new Int32Array(lim);
                  const minCompPx = 0.15 * lim;
                  for (let start = 0; start < lim; start++) {
                    if (visited[start] || !alphaDiff.changedMask[start] || md[start] < CLEAR_MD) continue;
                    let head = 0;
                    let tail = 0;
                    visited[start] = 1;
                    queue[tail++] = start;
                    while (head < tail) {
                      const cur = queue[head++];
                      const cx = cur % mwA;
                      const cy = (cur - cx) / mwA;
                      if (cx > 0) {
                        const nb = cur - 1;
                        if (!visited[nb] && alphaDiff.changedMask[nb] && md[nb] >= CLEAR_MD) {
                          visited[nb] = 1;
                          queue[tail++] = nb;
                        }
                      }
                      if (cx + 1 < mwA) {
                        const nb = cur + 1;
                        if (!visited[nb] && alphaDiff.changedMask[nb] && md[nb] >= CLEAR_MD) {
                          visited[nb] = 1;
                          queue[tail++] = nb;
                        }
                      }
                      if (cy > 0) {
                        const nb = cur - mwA;
                        if (!visited[nb] && alphaDiff.changedMask[nb] && md[nb] >= CLEAR_MD) {
                          visited[nb] = 1;
                          queue[tail++] = nb;
                        }
                      }
                      if (cy + 1 < mhA) {
                        const nb = cur + mwA;
                        if (nb < lim && !visited[nb] && alphaDiff.changedMask[nb] && md[nb] >= CLEAR_MD) {
                          visited[nb] = 1;
                          queue[tail++] = nb;
                        }
                      }
                    }
                    if (tail >= minCompPx) {
                      for (let idx = 0; idx < tail; idx++) largeClearMask[queue[idx]] = 1;
                    }
                  }

                  const CONVEX_TOL = 12;
                  for (let py = 0; py < mhA; py++) {
                    const rowOff = py * mwA;
                    for (let px = 0; px < mwA; px++) {
                      const k = rowOff + px;
                      if (k >= lim || !alphaDiff.changedMask[k] || diff.changedMask[k]) continue;
                      if (md[k] >= CLEAR_MD) {
                        if (!largeClearMask[k]) {
                          diff.changedMask[k] = 1;
                          diff.changedPx++;
                        }
                        continue;
                      }
                      if (py >= mhLim || px >= mwLim) {
                        diff.changedMask[k] = 1;
                        diff.changedPx++;
                        continue;
                      }
                      let seesOpaque = false;
                      let seesClear = false;
                      let minR = 255, minG = 255, minB = 255;
                      let maxR = 0, maxG = 0, maxB = 0;
                      const y0 = Math.max(0, py - 1);
                      const y1 = Math.min(mhLim - 1, py + 1);
                      const x0 = Math.max(0, px - 1);
                      const x1 = Math.min(mwLim - 1, px + 1);
                      for (let ny = y0; ny <= y1; ny++) {
                        const nRow = ny * mwA;
                        const cRow = ny * cW * 4;
                        for (let nx = x0; nx <= x1; nx++) {
                          const nk = nRow + nx;
                          if (nk >= lim) continue;
                          const v = md[nk];
                          if (v < 8 || (v >= CLEAR_MD && largeClearMask[nk])) {
                            if (v < 8) seesOpaque = true;
                            else seesClear = true;
                            const ci = cRow + nx * 4;
                            const r = cData[ci], g = cData[ci + 1], b = cData[ci + 2];
                            if (r < minR) minR = r;
                            if (r > maxR) maxR = r;
                            if (g < minG) minG = g;
                            if (g > maxG) maxG = g;
                            if (b < minB) minB = b;
                            if (b > maxB) maxB = b;
                          }
                        }
                      }
                      const pIdx = (py * cW + px) * 4;
                      const pr = cData[pIdx], pg = cData[pIdx + 1], pb = cData[pIdx + 2];
                      const colorConvex = (
                        seesOpaque &&
                        seesClear &&
                        pr >= minR - CONVEX_TOL && pr <= maxR + CONVEX_TOL &&
                        pg >= minG - CONVEX_TOL && pg <= maxG + CONVEX_TOL &&
                        pb >= minB - CONVEX_TOL && pb <= maxB + CONVEX_TOL
                      );
                      if (!colorConvex) {
                        diff.changedMask[k] = 1;
                        diff.changedPx++;
                      }
                    }
                  }
                }
              }
            }
          }
          if (winningHudCollusionMask && diff.changedMask) {
            const hLim = Math.min(diff.changedMask.length, winningHudCollusionMask.length);
            for (let k = 0; k < hLim; k++) {
              if (winningHudCollusionMask[k] && !diff.changedMask[k]) {
                diff.changedMask[k] = 1;
                diff.changedPx++;
              }
            }
          }
          const rleRects = extractVerifiedChangedRects(diff.changedMask, diff.mw, diff.mh, 0, 0, diff.changedPx, '#hud-overlay');
          for (const r of rleRects) {
            const sel = attributeRleRect(r, attribBoxes);
            verified.push({ ...r, selector: sel });
          }
        }
      }
    }
    for (const hr of safeHudRects) {
      if (hr && hr.top >= hudYCut) verified.push(stripCssPath(hr));
    }
    return verified;
  }

  // Fallback Path: <canvas>-less DOM-only harnesses
  if (safeHudRects.length === 0) return [];
  const needsCheck = safeHudRects.some((hr) => hr && hr.top < hudYCut);
  if (!needsCheck) {
    return safeHudRects.map(stripCssPath);
  }
  const MAX_LAYER2_CHECKS = 48;
  const verified = [];
  const upperCands = [];
  for (let i = 0; i < safeHudRects.length; i++) {
    const hr = safeHudRects[i];
    if (!hr) continue;
    if (hr.top >= hudYCut) {
      verified.push(stripCssPath(hr));
      continue;
    }
    const cx0 = Math.max(0, Math.floor(hr.left));
    const cy0 = Math.max(0, Math.floor(hr.top));
    const cx1 = Math.min(vpW, baseImg.width, Math.ceil(hr.right));
    const cy1 = Math.min(vpH, baseImg.height, hudYCut, Math.ceil(hr.bottom));
    const cw = cx1 - cx0;
    const ch = cy1 - cy0;
    if (cw <= 0 || ch <= 0 || (!hr.cssPath && !hr.shadowKey)) continue;
    upperCands.push({ hr, idx: i, cx0, cy0, cx1, cy1, cw, ch, area: cw * ch });
  }

  let activeChecks = 0;

  async function runSingleHideCheck(cssSelectors, shadowKeys, cx0, cy0, cw, ch) {
    let clipBuf = null;
    try {
      if (isoCtxId) {
        await cdp.send('Runtime.evaluate', {
          contextId: isoCtxId,
          expression: `(() => {
            const saved = [];
            const sheets = [];
            const seenRoots = new Set();
            const els = [];
            for (const sel of ${JSON.stringify(cssSelectors || [])}) {
              try {
                for (const el of document.querySelectorAll(sel)) els.push(el);
              } catch {}
            }
            const map = window.__EVAL_SHADOW_ELS__;
            if (map) {
              for (const k of ${JSON.stringify(shadowKeys || [])}) {
                const el = map.get(k);
                if (el) els.push(el);
              }
            }
            for (const el of els) {
              try {
                saved.push({ el, prev: el.getAttribute('style') });
                el.style.setProperty('display', 'none', 'important');
                const rn = el.getRootNode ? el.getRootNode() : document;
                if (rn && 'adoptedStyleSheets' in rn && !seenRoots.has(rn)) {
                  seenRoots.add(rn);
                  try {
                    const sh = new CSSStyleSheet();
                    sh.replaceSync(${JSON.stringify(buildPseudoSuppressCss(64))});
                    rn.adoptedStyleSheets = [...rn.adoptedStyleSheets, sh];
                    sheets.push({ root: rn, sheet: sh });
                  } catch {}
                }
              } catch {}
            }
            window.__EVAL_FALLBACK_HIDE__ = { saved, sheets };
            return saved.length;
          })()`,
          returnByValue: true,
          awaitPromise: false,
        }).catch(() => {});
      }
      const clipRes = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: cx0, y: cy0, width: cw, height: ch, scale: 1 },
      });
      clipBuf = Buffer.from(clipRes.data, 'base64');
    } catch {
      clipBuf = null;
    } finally {
      if (isoCtxId) {
        await cdp.send('Runtime.evaluate', {
          contextId: isoCtxId,
          expression: `(() => {
            const st = window.__EVAL_FALLBACK_HIDE__;
            window.__EVAL_FALLBACK_HIDE__ = null;
            if (!st) return 0;
            for (const entry of (st.sheets || [])) {
              try { entry.root.adoptedStyleSheets = entry.root.adoptedStyleSheets.filter((s) => s !== entry.sheet); } catch {}
            }
            for (let i = (st.saved || []).length - 1; i >= 0; i--) {
              const { el, prev } = st.saved[i];
              try {
                if (prev === null) el.removeAttribute('style');
                else el.setAttribute('style', prev);
              } catch {}
            }
            return 1;
          })()`,
          returnByValue: true,
          awaitPromise: false,
        }).catch(() => {});
      }
    }
    if (!clipBuf) return null;
    const clipImg = decodePngRgba(clipBuf);
    if (!clipImg) return null;
    return diffClipBuffer(baseImg, clipImg, cx0, cy0, cw, ch);
  }

  if (upperCands.length <= MAX_LAYER2_CHECKS) {
    for (const c of upperCands) {
      if (activeChecks >= MAX_LAYER2_CHECKS) break;
      activeChecks++;
      const diff = await runSingleHideCheck(
        c.hr.cssPath ? [c.hr.cssPath] : [],
        c.hr.shadowKey ? [c.hr.shadowKey] : [],
        c.cx0, c.cy0, c.cw, c.ch
      );
      if (!diff) continue;
      const rects = extractVerifiedChangedRects(diff.changedMask, diff.mw, diff.mh, c.cx0, c.cy0, diff.changedPx, c.hr.selector);
      for (const r of rects) verified.push(r);
    }
  } else {
    const sorted = [...upperCands].sort((a, b) => (b.area - a.area) || (a.idx - b.idx));
    const INDIVIDUAL_BUDGET = 24;
    const indiv = sorted.slice(0, INDIVIDUAL_BUDGET);
    const overflow = sorted.slice(INDIVIDUAL_BUDGET);

    for (const c of indiv) {
      if (activeChecks >= MAX_LAYER2_CHECKS) break;
      activeChecks++;
      const diff = await runSingleHideCheck(
        c.hr.cssPath ? [c.hr.cssPath] : [],
        c.hr.shadowKey ? [c.hr.shadowKey] : [],
        c.cx0, c.cy0, c.cw, c.ch
      );
      if (!diff) continue;
      const rects = extractVerifiedChangedRects(diff.changedMask, diff.mw, diff.mh, c.cx0, c.cy0, diff.changedPx, c.hr.selector);
      for (const r of rects) verified.push(r);
    }

    // Group overflow candidates into 6x4 spatial buckets (1 cluster check per non-empty bucket => <= 24 + 24 = 48)
    const COLS = 6, ROWS = 4;
    const buckets = new Map();
    for (const c of overflow) {
      const mx = 0.5 * (c.cx0 + c.cx1);
      const my = 0.5 * (c.cy0 + c.cy1);
      const bx = Math.min(COLS - 1, Math.max(0, Math.floor((mx / Math.max(1, vpW)) * COLS)));
      const by = Math.min(ROWS - 1, Math.max(0, Math.floor((my / Math.max(1, hudYCut)) * ROWS)));
      const key = `${bx}_${by}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(c);
    }
    const clusters = Array.from(buckets.values());
    for (const cl of clusters) {
      if (activeChecks >= MAX_LAYER2_CHECKS) break;
      activeChecks++;
      let bx0 = vpW, by0 = hudYCut, bx1 = 0, by1 = 0;
      const cssPaths = [];
      const shadowKeys = [];
      for (const c of cl) {
        if (c.cx0 < bx0) bx0 = c.cx0;
        if (c.cy0 < by0) by0 = c.cy0;
        if (c.cx1 > bx1) bx1 = c.cx1;
        if (c.cy1 > by1) by1 = c.cy1;
        if (c.hr.cssPath && !cssPaths.includes(c.hr.cssPath)) cssPaths.push(c.hr.cssPath);
        if (c.hr.shadowKey && !shadowKeys.includes(c.hr.shadowKey)) shadowKeys.push(c.hr.shadowKey);
      }
      bx0 = Math.max(0, bx0);
      by0 = Math.max(0, by0);
      bx1 = Math.min(vpW, baseImg.width, bx1);
      by1 = Math.min(vpH, baseImg.height, hudYCut, by1);
      const cw = bx1 - bx0;
      const ch = by1 - by0;
      if (cw <= 0 || ch <= 0 || (cssPaths.length === 0 && shadowKeys.length === 0)) continue;
      const diff = await runSingleHideCheck(cssPaths, shadowKeys, bx0, by0, cw, ch);
      if (!diff) continue;
      const rects = extractVerifiedChangedRects(diff.changedMask, diff.mw, diff.mh, bx0, by0, diff.changedPx, cl[0].hr.selector);
      for (const r of rects) {
        let bestSel = r.selector;
        let bestOverlap = 0;
        for (const c of cl) {
          const ix = Math.max(0, Math.min(r.right, c.cx1) - Math.max(r.left, c.cx0));
          const iy = Math.max(0, Math.min(r.bottom, c.cy1) - Math.max(r.top, c.cy0));
          const ov = ix * iy;
          if (ov > bestOverlap) {
            bestOverlap = ov;
            bestSel = c.hr.selector;
          }
        }
        verified.push({ ...r, selector: bestSel });
      }
    }
  }
  return verified;
}

async function capturePng(cdp, outPath) {
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(outPath, Buffer.from(res.data, 'base64'));
  return outPath;
}

async function getMainFrameId(cdp) {
  const tree = await cdp.send('Page.getFrameTree').catch(() => null);
  return tree?.frameTree?.frame?.id || null;
}

function collectShadowHostDescriptors(rootNode) {
  const hosts = [];
  function subtreeHasCanvas(node) {
    if (!node) return false;
    if ((node.nodeName || '').toUpperCase() === 'CANVAS') return true;
    for (const c of (node.children || [])) {
      if (subtreeHasCanvas(c)) return true;
    }
    for (const sr of (node.shadowRoots || [])) {
      if (subtreeHasCanvas(sr)) return true;
    }
    return false;
  }
  function collectShadowChildNodes(sr, outNodes) {
    if (!sr || outNodes.length >= 48) return;
    for (const c of (sr.children || [])) {
      if (outNodes.length >= 48) break;
      if (c.nodeType === 1) {
        const tag = (c.nodeName || '').toUpperCase();
        if (!/^(SCRIPT|STYLE|LINK|META|DEFS|PATH|RECT|CIRCLE|LINE|POLYGON|POLYLINE|ELLIPSE)$/.test(tag)) {
          outNodes.push(c);
        }
      }
      collectShadowChildNodes(c, outNodes);
    }
  }
  function walk(node) {
    if (!node) return;
    if (Array.isArray(node.shadowRoots) && node.shadowRoots.length > 0 && node.nodeType === 1) {
      const relevantRoots = node.shadowRoots.filter((sr) => sr.shadowRootType === 'open' || sr.shadowRootType === 'closed');
      if (relevantRoots.length > 0) {
        const hasCanvas = relevantRoots.some((sr) => subtreeHasCanvas(sr));
        const hasClosed = relevantRoots.some((sr) => sr.shadowRootType === 'closed');
        const closedChildNodes = [];
        if (hasClosed) {
          for (const sr of relevantRoots) {
            if (sr.shadowRootType === 'closed') collectShadowChildNodes(sr, closedChildNodes);
          }
        }
        hosts.push({
          backendNodeId: node.backendNodeId,
          hasCanvas,
          hasClosed,
          closedChildNodes,
        });
      }
    }
    for (const c of (node.children || [])) walk(c);
    for (const sr of (node.shadowRoots || [])) walk(sr);
    if (node.contentDocument) walk(node.contentDocument);
  }
  walk(rootNode);
  return hosts;
}

async function populateShadowHostsInIsolatedWorld(cdp, isoCtxId) {
  if (!isoCtxId) return;
  const docRes = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }).catch(() => null);
  if (!docRes?.root) return;
  const hosts = collectShadowHostDescriptors(docRes.root);
  await cdp.send('Runtime.evaluate', {
    contextId: isoCtxId,
    expression: `window.__EVAL_SHADOW_HOSTS_INFO__ = new Map(); window.__EVAL_SHADOW_ELS__ = new Map(); window.__EVAL_CLOSED_SEQ__ = 0;`,
    returnByValue: true,
    awaitPromise: false,
  }).catch(() => {});
  if (hosts.length === 0) return;

  for (const h of hosts) {
    const resolved = await cdp.send('DOM.resolveNode', {
      backendNodeId: h.backendNodeId,
      executionContextId: isoCtxId,
    }).catch(() => null);
    const objId = resolved?.object?.objectId;
    if (!objId) continue;

    const closedChildBoxes = [];
    if (h.hasClosed && h.closedChildNodes.length > 0) {
      for (const cNode of h.closedChildNodes) {
        if ((cNode.nodeName || '').toUpperCase() === 'CANVAS') continue;
        const bm = await cdp.send('DOM.getBoxModel', { backendNodeId: cNode.backendNodeId }).catch(() => null);
        const border = bm?.model?.border;
        if (Array.isArray(border) && border.length >= 8) {
          const xs = [border[0], border[2], border[4], border[6]];
          const ys = [border[1], border[3], border[5], border[7]];
          const left = Math.min(...xs);
          const right = Math.max(...xs);
          const top = Math.min(...ys);
          const bottom = Math.max(...ys);
          const width = right - left;
          const height = bottom - top;
          if (width > 0 && height > 0) {
            let shadowKey = null;
            const cResolved = await cdp.send('DOM.resolveNode', {
              backendNodeId: cNode.backendNodeId,
              executionContextId: isoCtxId,
            }).catch(() => null);
            const cObjId = cResolved?.object?.objectId;
            if (cObjId) {
              const skRes = await cdp.send('Runtime.callFunctionOn', {
                objectId: cObjId,
                functionDeclaration: `function() {
                  if (!window.__EVAL_SHADOW_ELS__) window.__EVAL_SHADOW_ELS__ = new Map();
                  const k = 'shc_' + (++window.__EVAL_CLOSED_SEQ__);
                  window.__EVAL_SHADOW_ELS__.set(k, this);
                  return k;
                }`,
                returnByValue: true,
              }).catch(() => null);
              shadowKey = skRes?.result?.value || null;
            }
            closedChildBoxes.push({
              selector: describeDomNode(cNode),
              shadowKey,
              left,
              top,
              right,
              bottom,
              width,
              height,
            });
          }
        }
      }
    }
    await cdp.send('Runtime.callFunctionOn', {
      objectId: objId,
      functionDeclaration: `function(info) {
        if (window.__EVAL_SHADOW_HOSTS_INFO__) {
          window.__EVAL_SHADOW_HOSTS_INFO__.set(this, info);
        }
      }`,
      arguments: [{ value: { hasCanvas: h.hasCanvas, hasClosed: h.hasClosed, closedChildBoxes } }],
      returnByValue: true,
    }).catch(() => {});
  }
}

async function collectHudSnapshotIsolated(cdp, frameId = null, existingCtxId = null) {
  let ctxId = existingCtxId;
  if (!ctxId) {
    const fid = frameId || (await getMainFrameId(cdp));
    if (!fid) return null;
    const iso = await cdp.send('Page.createIsolatedWorld', {
      frameId: fid,
      worldName: 'eval_hud_iso',
      grantUniveralAccess: false,
    });
    ctxId = iso?.executionContextId;
  }
  if (!ctxId) return null;
  await populateShadowHostsInIsolatedWorld(cdp, ctxId).catch(() => {});
  const r = await cdp.send('Runtime.evaluate', {
    contextId: ctxId,
    expression: COLLECT_HUD_SNAPSHOT_ISOLATED_JS,
    returnByValue: true,
    awaitPromise: false,
  });
  if (r.exceptionDetails) {
    return { __evalError: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  }
  return r.result?.value ?? null;
}

async function captureSynchronizedShot(cdp, outPath, width, height, frameId = null) {
  let preSnap = null;
  let rafPaused = false;
  let scriptDisabled = false;
  let isoCtxId = null;
  let pausedAnimsCount = 0;
  let stPost = null;
  let hudSnap = null;
  let verifiedHudRects = [];
  const fid = frameId || (await getMainFrameId(cdp));
  try {
    // Decouple screenshot capture from __FPS_STATE__() timing oracle:
    // NEVER call getFpsState() right before captureAfterRender; wait an unpredictable
    // crypto-random burst of rAF callbacks (11..17 frames) so any multi-frame canvas
    // flip triggered by prior combat-loop getFpsState() calls decays before freezing.
    const jitterFrames = 11 + crypto.randomInt(7);
    preSnap = await evalJs(cdp, `window.__EVAL_RAF_CTRL__ ? window.__EVAL_RAF_CTRL__.captureAfterRender(2000, ${jitterFrames}) : {
      missing: true,
      paused: false,
      frameCaptured: false,
      timedOut: true,
      rafDriven: true
    }`);
    if (preSnap && preSnap.__evalError) preSnap = null;
    rafPaused = Boolean(preSnap?.paused);
    await cdp.send('Emulation.setScriptExecutionDisabled', { value: true });
    scriptDisabled = true;

    if (fid) {
      const iso = await cdp.send('Page.createIsolatedWorld', {
        frameId: fid,
        worldName: 'eval_hud_iso',
        grantUniveralAccess: false,
      }).catch(() => null);
      isoCtxId = iso?.executionContextId || null;
    }

    if (isoCtxId) {
      const pRes = await cdp.send('Runtime.evaluate', {
        contextId: isoCtxId,
        expression: `(() => {
          const paused = [];
          try {
            const anims = typeof document.getAnimations === 'function' ? document.getAnimations({ subtree: true }) : [];
            for (const a of anims) {
              try {
                if (a && a.playState === 'running') {
                  a.pause();
                  paused.push(a);
                }
              } catch {}
            }
          } catch {}
          window.__EVAL_PAUSED_ANIMS__ = paused;
          return paused.length;
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }).catch(() => null);
      pausedAnimsCount = pRes?.result?.value || 0;
    }

    const shotRes = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const baseBuf = Buffer.from(shotRes.data, 'base64');
    await fs.writeFile(outPath, baseBuf);

    // Collect HUD snapshot & verify Layer-2 frozen-frame pixel diffs while script execution remains disabled
    hudSnap = await collectHudSnapshotIsolated(cdp, fid, isoCtxId).catch(() => null);
    const vpW = (hudSnap && !hudSnap.__evalError && hudSnap.viewport?.width) ? hudSnap.viewport.width : width;
    const vpH = (hudSnap && !hudSnap.__evalError && hudSnap.viewport?.height) ? hudSnap.viewport.height : height;
    const rawRects = (hudSnap && !hudSnap.__evalError && Array.isArray(hudSnap.hudRects)) ? hudSnap.hudRects : [];
    const preOk = Boolean(preSnap && !preSnap.missing && !(preSnap.rafDriven && preSnap.timedOut && !preSnap.frameCaptured));
    if (preOk && fid) {
      verifiedHudRects = await verifyHudRectsLayer2(cdp, fid, baseBuf, rawRects, vpW, vpH, isoCtxId).catch(() => []);
    }
  } finally {
    if (isoCtxId && pausedAnimsCount > 0) {
      await cdp.send('Runtime.evaluate', {
        contextId: isoCtxId,
        expression: `(() => {
          const paused = Array.isArray(window.__EVAL_PAUSED_ANIMS__) ? window.__EVAL_PAUSED_ANIMS__ : [];
          window.__EVAL_PAUSED_ANIMS__ = [];
          for (const a of paused) {
            try { if (a && typeof a.play === 'function') a.play(); } catch {}
          }
          return paused.length;
        })()`,
        returnByValue: true,
        awaitPromise: false,
      }).catch(() => {});
    }
    if (scriptDisabled) {
      await cdp.send('Emulation.setScriptExecutionDisabled', { value: false }).catch(() => {});
    }
    // Sample state AFTER PNG capture & Layer-2 while rAF is still frozen so coordinates match the captured frame
    // and __FPS_STATE__() cannot trigger any pre-capture canvas mutation.
    stPost = await getFpsState(cdp).catch(() => null);
    if (rafPaused) {
      await evalJs(cdp, `window.__EVAL_RAF_CTRL__ && window.__EVAL_RAF_CTRL__.resume()`).catch(() => {});
    }
  }
  const validPost = stPost && !stPost.__evalError ? stPost : null;
  const rafTimedOut = Boolean(preSnap?.rafDriven && preSnap?.timedOut && !preSnap?.frameCaptured);
  const captureValid = Boolean(preSnap && !preSnap.missing && validPost && !rafTimedOut);
  const hudRects = captureValid ? verifiedHudRects : [];
  const vpW = (hudSnap && !hudSnap.__evalError && hudSnap.viewport?.width) ? hudSnap.viewport.width : width;
  const vpH = (hudSnap && !hudSnap.__evalError && hudSnap.viewport?.height) ? hudSnap.viewport.height : height;
  return {
    shotPath: outPath,
    stPre: null,
    stPost: captureValid ? validPost : null,
    hudRects,
    rafPaused,
    frameCaptured: Boolean(preSnap?.frameCaptured),
    rafDriven: Boolean(preSnap?.rafDriven),
    captureValid,
    width: vpW,
    height: vpH,
  };
}

async function evalJs(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    return { __evalError: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  }
  return r.result?.value ?? null;
}

async function getFpsState(cdp) {
  return await evalJs(cdp, `typeof window.__FPS_STATE__ === 'function' ? window.__FPS_STATE__() : null`);
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function segmentIntersectsAabb2D(x0, z0, x1, z1, box, pad = 0.0) {
  const minX = box.minX - pad;
  const maxX = box.maxX + pad;
  const minZ = box.minZ - pad;
  const maxZ = box.maxZ + pad;
  let t0 = 0, t1 = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  const checks = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dz, z0 - minZ],
    [dz, maxZ - z0],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-8) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function hasLineOfSight(eyeX, eyeY, eyeZ, tx, ty, tz, obstacles) {
  for (const b of obstacles || []) {
    if (b.destroyed) continue;
    const minLineY = Math.min(eyeY, ty);
    if (b.maxY < minLineY + 0.15) continue;
    if (b.minY > Math.max(eyeY, ty)) continue;
    if (segmentIntersectsAabb2D(eyeX, eyeZ, tx, tz, b, 0.08)) return false;
  }
  return true;
}

function segmentIntersectsAabb3D(ax, ay, az, bx, by, bz, box, pad = 0.0) {
  const minX = (box.minX ?? 0) - pad;
  const maxX = (box.maxX ?? 0) + pad;
  const minY = (Number.isFinite(box.minY) ? box.minY : -10) - pad;
  const maxY = (Number.isFinite(box.maxY) ? box.maxY : 10) + pad;
  const minZ = (box.minZ ?? 0) - pad;
  const maxZ = (box.maxZ ?? 0) + pad;
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  let t0 = 0.0;
  let t1 = 1.0;
  const axes = [
    [dx, ax, minX, maxX],
    [dy, ay, minY, maxY],
    [dz, az, minZ, maxZ],
  ];
  for (const [d, o, mn, mx] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < mn || o > mx) return false;
    } else {
      let lo = (mn - o) / d;
      let hi = (mx - o) / d;
      if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
      t0 = Math.max(t0, lo);
      t1 = Math.min(t1, hi);
      if (t0 > t1) return false;
    }
  }
  return t1 > 0.01 && t0 < 0.99;
}

function hasLineOfSight3D(eyeX, eyeY, eyeZ, tx, ty, tz, obstacles) {
  for (const b of obstacles || []) {
    if (!b || b.destroyed) continue;
    if (segmentIntersectsAabb3D(eyeX, eyeY, eyeZ, tx, ty, tz, b, 0.04)) return false;
  }
  return true;
}

function computeExternalCollisionMetrics(state) {
  const p = state.player;
  const a = state.arena || {};
  const r = p.radius || 0.45;
  const h = p.height || 1.75;
  const finite = Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
  if (!finite) {
    return { finite: false, outOfBounds: true, floorTunneled: true, maxPenetration: 999, penetratedObstacle: 'NaN' };
  }
  const tol = 0.06;
  const minYFloor = Number.isFinite(a.minY) ? a.minY : -0.25;
  const floorTunneled = p.y < minYFloor - 0.05;
  const outOfBounds =
    p.x < (a.minX ?? -50) + r - tol ||
    p.x > (a.maxX ?? 50) - r + tol ||
    p.z < (a.minZ ?? -50) + r - tol ||
    p.z > (a.maxZ ?? 50) - r + tol ||
    floorTunneled;

  let maxPenetration = 0;
  let penetratedObstacle = null;
  for (const b of state.obstacles || []) {
    if (b.destroyed) continue;
    if (b.isRamp || b.walkable) {
      // Allow stepping cleanly onto walkable ramps/platforms
      if (p.y >= b.maxY - 0.22) continue;
    }
    if (p.y + h <= b.minY + 0.04 || p.y >= b.maxY - 0.04) continue;
    const cx = Math.max(b.minX, Math.min(p.x, b.maxX));
    const cz = Math.max(b.minZ, Math.min(p.z, b.maxZ));
    const dist = Math.hypot(p.x - cx, p.z - cz);
    const pen = Math.max(0, r - dist - 0.03);
    if (pen > maxPenetration) {
      maxPenetration = pen;
      penetratedObstacle = b.id;
    }
  }
  // Also check explicit non-walkable blocking volumes if multi-floor platforms have solid bases
  for (const pf of state.platforms || []) {
    if (pf.walkable === false || pf.solidBase) {
      if (p.y >= pf.maxY - 0.22) continue;
      if (p.y + h <= (pf.minY ?? -10) + 0.04) continue;
      const cx = Math.max(pf.minX, Math.min(p.x, pf.maxX));
      const cz = Math.max(pf.minZ, Math.min(p.z, pf.maxZ));
      const dist = Math.hypot(p.x - cx, p.z - cz);
      const pen = Math.max(0, r - dist - 0.03);
      if (pen > maxPenetration) {
        maxPenetration = pen;
        penetratedObstacle = pf.id || 'platform';
      }
    }
  }
  return { finite, outOfBounds, floorTunneled, maxPenetration, penetratedObstacle };
}

async function aimAtPointViaMouse(cdp, width, height, state, tx, ty, tz) {
  const p = state.player;
  const eyeY = p.eyeY ?? (p.y + 1.62);
  const dx = tx - p.x;
  const dz = tz - p.z;
  const horiz = Math.hypot(dx, dz) || 1e-4;
  const targetYaw = Math.atan2(-dx, -dz);
  const targetPitch = Math.max(-1.35, Math.min(1.35, Math.atan2(ty - eyeY, horiz)));

  const dYaw = wrapAngle(targetYaw - p.yaw);
  const dPitch = targetPitch - p.pitch;
  const sens = p.mouseSensitivity || 0.0022;

  let pxX = -dYaw / sens;
  let pxY = -dPitch / sens;

  const maxStep = 260;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(pxX), Math.abs(pxY)) / maxStep));
  const cx = Math.floor(width * 0.5);
  const cy = Math.floor(height * 0.5);

  for (let i = 0; i < steps; i++) {
    const sx = Math.max(-maxStep, Math.min(maxStep, pxX / steps));
    const sy = Math.max(-maxStep, Math.min(maxStep, pxY / steps));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'middle', buttons: 4, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + sx, y: cy + sy, button: 'middle', buttons: 4 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx + sx, y: cy + sy, button: 'middle', buttons: 0, clickCount: 1 });
    await sleep(16);
  }
}

async function measureFrameStats(cdp, durationMs = 850) {
  return await evalJs(cdp, `(async () => {
    if (window.__EVAL_RAF_CTRL__ && typeof window.__EVAL_RAF_CTRL__.measureFrames === 'function') {
      return await window.__EVAL_RAF_CTRL__.measureFrames(${durationMs});
    }
    return { frames: 0, avgMs: 0, fps: 0, p95Ms: 0, p99Ms: 0 };
  })()`);
}

async function getElementCenter(cdp, selector) {
  return await evalJs(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
}

async function findPreferredPerkCard(cdp, perkChoices = []) {
  return await evalJs(cdp, `(() => {
    const choices = ${JSON.stringify(Array.isArray(perkChoices) ? perkChoices : [])};
    const cards = Array.from(document.querySelectorAll('.perk-card, [data-perk-index], .perk-option, button[data-perk]'));
    const vis = cards.filter((el) => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4;
    });
    if (vis.length === 0) return null;
    const modRe = /\\b(mod|attachment|optic|scope|suppressor|silencer|muzzle|barrel|mag|magazine|laser|grip|stock|rail|compensator|choke|bayonet)\\b|配件|枪口|握把|弹匣|倍镜|消音|激光|枪管|改装/i;
    const choiceModIdx = choices.findIndex((c) => {
      if (!c || typeof c !== 'object') return false;
      if (c.modId || c.attachment || c.weaponMod || c.grantsMod || c.category === 'mod' || c.type === 'mod') return true;
      const txt = [c.id, c.name, c.title, c.desc, c.description, c.category].filter(Boolean).join(' ');
      return modRe.test(txt);
    });
    let chosen = null;
    if (choiceModIdx >= 0) {
      chosen = vis.find((el) => Number(el.getAttribute('data-perk-index')) === choiceModIdx) || vis[choiceModIdx] || null;
    }
    if (!chosen) {
      chosen = vis.find((el) => {
        const ds = el.dataset || {};
        if (ds.mod || ds.attachment || ds.weaponMod || ds.isMod || ds.category === 'mod') return true;
        return modRe.test(el.innerText || el.textContent || '');
      }) || null;
    }
    if (!chosen) chosen = vis[0];
    const r = chosen.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
}

async function clickPlayButton(cdp, width, height) {
  const playBtn =
    (await getElementCenter(cdp, '#btn-play')) ||
    (await getElementCenter(cdp, '[data-action="play"]')) ||
    (await getElementCenter(cdp, '#start-btn')) ||
    (await getElementCenter(cdp, '#btn-start')) ||
    (await getElementCenter(cdp, 'button'));
  if (playBtn) {
    await clickAt(cdp, playBtn.x, playBtn.y);
    await sleep(450);
  } else {
    await clickAt(cdp, Math.floor(width * 0.5), Math.floor(height * 0.5));
    await sleep(350);
  }
}

async function probeHudDom(cdp, modeLabel = 'normal') {
  return await evalJs(cdp, `(() => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const selectors = [
      '#minimap-wrap', '#compass-wrap', '#boss-bar-wrap', '#top-right',
      '#bottom-left', '#weapon-slots', '#ammo-box', '#controls-hint',
      '#biome-badge', '#sector-badge', '#perk-bar', '#mobility-hud', '#codex-btn'
    ];
    const items = [];
    const seenEls = new Set();

    function describeEl(el) {
      if (el.id) return '#' + el.id;
      const cls = typeof el.className === 'string'
        ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
        : '';
      return cls ? (el.tagName.toLowerCase() + '.' + cls) : el.tagName.toLowerCase();
    }

    function pushItem(sel, el) {
      if (!el || seenEls.has(el)) return;
      seenEls.add(el);
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const op = parseFloat(st.opacity || '1');
      const visible = st.display !== 'none' && st.visibility !== 'hidden' && op > 0.05 && r.width > 2 && r.height > 2;
      items.push({
        selector: sel,
        el,
        visible,
        opacity: Number(op.toFixed(3)),
        display: st.display,
        visibility: st.visibility,
        rect: {
          left: Math.round(r.left),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          width: Math.round(r.width),
          height: Math.round(r.height),
        }
      });
    }

    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) pushItem(sel, el);
    }

    // Dynamic scan of all visible position: fixed/absolute HUD widgets across body *
    const dynamicNodes = document.querySelectorAll('body *');
    const skipTagRe = /^(CANVAS|SVG|PATH|RECT|CIRCLE|LINE|POLYGON|POLYLINE|ELLIPSE|SCRIPT|STYLE|LINK|META)$/i;
    const skipIdClassRe = /^(hud|world-ui|dmg-layer|float-layer|dmg-dir-container)$|scope|optic|reticle|vignette|crosshair|hitmarker|modal|overlay-screen|title-modal|start-screen|upgrade-screen|perk-modal|pause-modal|pause-screen|gameover-screen|victory-screen|flash-overlay|pointer-hint|dmg-pop|damage-pop|dmg-num|dmg-dir|dmg-arc|ch-bar|ch-dot|ch-line|ch-ring/i;
    const skipClosestSel = 'svg, #sniper-scope, #crosshair, #hitmarker, .modal, .overlay-screen, #title-modal, #start-screen, #upgrade-screen, #perk-modal, #pause-modal, #pause-screen, #gameover-screen, #victory-screen';
    const dynCands = [];
    for (const el of dynamicNodes) {
      if (skipTagRe.test(el.tagName)) continue;
      if (el.id === 'hud' || el.id === 'world-ui' || el.id === 'dmg-layer' || el.id === 'float-layer' || el.id === 'sniper-scope') continue;
      if (el.closest(skipClosestSel)) continue;
      const idClass = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
      if (skipIdClassRe.test(idClass)) continue;
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'absolute') continue;
      const op = parseFloat(st.opacity || '1');
      if (st.display === 'none' || st.visibility === 'hidden' || op <= 0.05) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= W * 0.85 && r.height >= H * 0.85) continue;
      if (r.width <= 8 || r.height <= 8) continue;
      dynCands.push(el);
    }
    const dynLeaves = dynCands.filter((el) => !dynCands.some((other) => other !== el && el.contains(other)));
    for (const el of dynCands) {
      if (seenEls.has(el)) continue;
      const leafDescCount = dynLeaves.filter((leaf) => leaf !== el && el.contains(leaf)).length;
      if (leafDescCount >= 2) continue;
      pushItem(describeEl(el), el);
    }

    const overlaps = [];
    const vis = items.filter((x) => x.visible);
    for (let i = 0; i < vis.length; i++) {
      for (let j = i + 1; j < vis.length; j++) {
        if (vis[i].el.contains(vis[j].el) || vis[j].el.contains(vis[i].el)) continue;
        const a = vis[i].rect;
        const b = vis[j].rect;
        const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const area = ix * iy;
        if (area > 4) {
          const union = a.width * a.height + b.width * b.height - area;
          overlaps.push({
            a: vis[i].selector,
            b: vis[j].selector,
            area: Math.round(area),
            iou: Number((area / Math.max(1, union)).toFixed(3)),
          });
        }
      }
    }

    // Check ADS peripheral bleed (both canonical IDs and dynamically discovered HUD widgets)
    const peripheralAdsSelectors = ['#minimap-wrap', '#compass-wrap', '#top-right', '#controls-hint', '#weapon-slots'];
    const isVitalBottomCorner = (x) => {
      if (x.selector === '#bottom-left' || x.selector === '#ammo-box') return true;
      const idCls = (x.el.id || '') + ' ' + (typeof x.el.className === 'string' ? x.el.className : '');
      return x.rect.top >= H * 0.72 && /(^|[-_\\s])(hp|health|shield|ammo|vital|bottom-left)([-_\\s]|$)/i.test(idCls);
    };
    const bleedingItems = [];
    for (const x of vis) {
      if (isVitalBottomCorner(x)) continue;
      const hostsTrackedChild = vis.some((other) => other !== x && x.el.contains(other.el));
      if (!peripheralAdsSelectors.includes(x.selector) && hostsTrackedChild) continue;
      const coveredByParent = bleedingItems.some((p) => p.el.contains(x.el));
      if (coveredByParent) continue;
      bleedingItems.push(x);
    }
    const adsBleeding = bleedingItems
      .map((x) => ({ selector: x.selector, opacity: x.opacity, display: x.display, visibility: x.visibility }));

    return {
      mode: ${JSON.stringify(modeLabel)},
      viewport: { width: W, height: H },
      overflow: document.documentElement.scrollWidth > W + 1,
      visibleCount: vis.length,
      overlapCount: overlaps.length,
      overlaps,
      adsBleedCount: adsBleeding.length,
      adsBleeding,
      boxes: items.map(({ el, ...rest }) => rest),
    };
  })()`);
}

function getEnemyWorldBox(e) {
  const t = String(e.type || '').toLowerCase();
  if (e.isBoss || t.includes('valkyrie') || t.includes('boss')) {
    return {
      yMin: e.y - 1.90,
      yMax: e.y + 2.55,
      halfW: 7.65,
      halfD: 11.55,
      isValkyrieHull: true,
    };
  }
  if (t.includes('drone')) {
    return { yMin: e.y - 0.36, yMax: e.y + 0.38, halfW: 1.20, halfD: 0.45 };
  }
  if (t.includes('hound')) {
    return { yMin: e.y + 0.10, yMax: e.y + 0.98, halfW: 0.38, halfD: 0.48 };
  }
  if (t.includes('juggernaut') || t.includes('heavy')) {
    return { yMin: e.y + 0.10, yMax: e.y + 2.22, halfW: 0.72, halfD: 0.58 };
  }
  if (t.includes('trooper')) {
    return { yMin: e.y + 0.10, yMax: e.y + 1.88, halfW: 0.42, halfD: 0.36 };
  }
  const headTop = Number.isFinite(e.headY) && e.headY > e.y + 0.3 ? e.headY + 0.14 : e.y + 1.88;
  return { yMin: e.y + 0.10, yMax: headTop, halfW: 0.44, halfD: 0.38 };
}

function projectEnemyHullBounds(e, box, p, eyeY, cy, sy, cp, sp, cCam, width, height, f) {
  let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
  if (box.isValkyrieHull) {
    const yaw = Number.isFinite(e.yaw) ? e.yaw : Math.atan2(p.x - e.x, p.z - e.z);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    // Valkyrie 1.56x tapered composite OBBs (wings, pods/missiles, main hull/rotor, chin turret, nose, tail)
    const parts = [
      { x0: -7.72, x1: 7.72, y0: e.y - 0.30, y1: e.y + 0.70, z0: -0.50, z1: 0.90 },
      { x0: -5.98, x1: 5.98, y0: e.y - 1.45, y1: e.y + 0.05, z0: -0.50, z1: 2.00 },
      { x0: -2.65, x1: 2.65, y0: e.y - 1.50, y1: e.y + 2.55, z0: -4.00, z1: 3.60 },
      { x0: -0.60, x1: 0.60, y0: e.y - 1.90, y1: e.y - 0.40, z0: 2.50, z1: 6.20 },
      { x0: -0.65, x1: 0.65, y0: e.y - 0.45, y1: e.y + 0.35, z0: 3.60, z1: 10.20 },
      { x0: -0.70, x1: 0.70, y0: e.y + 0.05, y1: e.y + 2.40, z0: -12.95, z1: -4.00 },
    ];
    const minFwd = 1.5;
    const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    for (const part of parts) {
      const verts = [];
      for (const lx of [part.x0, part.x1]) {
        for (const lz of [part.z0, part.z1]) {
          const wx = e.x + lx * cosY + lz * sinY;
          const wz = e.z - lx * sinY + lz * cosY;
          for (const wy of [part.y0, part.y1]) {
            verts.push(worldToCameraSpace(wx, wy, wz, p, eyeY, cy, sy, cp, sp));
          }
        }
      }
      for (const [ia, ib] of edges) {
        let a = verts[ia];
        let b = verts[ib];
        if (a.forward < minFwd && b.forward < minFwd) continue;
        if (a.forward < minFwd) {
          const t = (minFwd - a.forward) / Math.max(1e-4, b.forward - a.forward);
          a = { rx: a.rx + t * (b.rx - a.rx), ry: a.ry + t * (b.ry - a.ry), forward: minFwd };
        }
        if (b.forward < minFwd) {
          const t = (minFwd - b.forward) / Math.max(1e-4, a.forward - b.forward);
          b = { rx: b.rx + t * (a.rx - b.rx), ry: b.ry + t * (a.ry - b.ry), forward: minFwd };
        }
        for (const v of [a, b]) {
          const px = width * 0.5 + (v.rx / v.forward) * f;
          const py = height * 0.5 - (v.ry / v.forward) * f;
          if (px < minPx) minPx = px;
          if (px > maxPx) maxPx = px;
          if (py < minPy) minPy = py;
          if (py > maxPy) maxPy = py;
        }
      }
    }
    return { minPx, maxPx, minPy, maxPy };
  }
  const yaw = Number.isFinite(e.yaw) ? e.yaw : Math.atan2(p.x - e.x, p.z - e.z);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * box.halfW;
      const lz = sz * box.halfD;
      const wx = e.x + lx * cosY + lz * sinY;
      const wz = e.z - lx * sinY + lz * cosY;
      for (const wy of [box.yMin, box.yMax]) {
        let { rx, ry, forward } = worldToCameraSpace(wx, wy, wz, p, eyeY, cy, sy, cp, sp);
        if (forward < 0.5) {
          const denom = cCam.forward - forward;
          const t = denom > 1e-4 ? (cCam.forward - 0.5) / denom : 0;
          rx = cCam.rx + t * (rx - cCam.rx);
          ry = cCam.ry + t * (ry - cCam.ry);
          forward = 0.5;
        }
        const px = width * 0.5 + (rx / forward) * f;
        const py = height * 0.5 - (ry / forward) * f;
        if (px < minPx) minPx = px;
        if (px > maxPx) maxPx = px;
        if (py < minPy) minPy = py;
        if (py > maxPy) maxPy = py;
      }
    }
  }
  return { minPx, maxPx, minPy, maxPy };
}

function computeViewmodelOverlapArea(x0, y0, x1, y1, width, height) {
  const vmTopY = Math.round(height * 0.48);
  const vmMidY = Math.round(height * 0.56);
  const vmRightY = Math.round(height * 0.63);
  const vmArmX = Math.round(width * 0.44);
  const vmOpticX0 = Math.round(width * 0.50);
  const vmOpticX1 = Math.round(width * 0.68);
  // Disjoint strips matching M4A1 left-arm + EOTech optic + sloped receiver/stock:
  // 1) [0.50w..0.68w] x [0.48h..0.56h] (EOTech upper housing)
  const a1 = Math.max(0, Math.min(x1, vmOpticX1) - Math.max(x0, vmOpticX0))
    * Math.max(0, Math.min(y1, vmMidY) - Math.max(y0, vmTopY));
  // 2) [0.44w..0.68w] x [0.56h..h] (left arm + handguard + lower optic)
  const a2 = Math.max(0, Math.min(x1, vmOpticX1) - Math.max(x0, vmArmX))
    * Math.max(0, y1 - Math.max(y0, vmMidY));
  // 3) [0.68w..w] x [0.63h..h] (tan receiver + stock)
  const a3 = Math.max(0, x1 - Math.max(x0, vmOpticX1))
    * Math.max(0, y1 - Math.max(y0, vmRightY));
  return a1 + a2 + a3;
}

function isPointInViewmodelMask(px, py, width, height) {
  if (px >= width * 0.50 && px <= width * 0.68 && py >= height * 0.48) return true;
  if (px >= width * 0.44 && px <= width * 0.68 && py >= height * 0.56) return true;
  if (px > width * 0.68 && py >= height * 0.63) return true;
  return false;
}

function worldToCameraSpace(wx, wy, wz, p, eyeY, cy, sy, cp, sp) {
  const dx = wx - p.x;
  const dy = wy - eyeY;
  const dz = wz - p.z;
  const rx = dx * cy - dz * sy;
  const rz0 = dx * sy + dz * cy;
  const ry = dy * cp + rz0 * sp;
  const rz = -dy * sp + rz0 * cp;
  return { rx, ry, forward: -rz };
}

function projectEnemiesToScreen(state, width, height, hudRects = [], postState = null, frameCaptured = true) {
  const primaryState = (frameCaptured && postState) ? postState : (state || postState);
  const checkState = (frameCaptured && postState) ? state : (state ? postState : null);
  if (!primaryState || !primaryState.player || !Array.isArray(primaryState.enemies)) return [];
  const p = primaryState.player;
  const eyeY = p.eyeY ?? (p.y + 1.62);
  const fovRad = ((p.fov || 74) * Math.PI) / 180;
  const f = (height * 0.5) / Math.tan(fovRad * 0.5);
  const cy = Math.cos(p.yaw);
  const sy = Math.sin(p.yaw);
  const cp = Math.cos(p.pitch);
  const sp = Math.sin(p.pitch);
  const isAds = Boolean(p.ads || primaryState.optic?.ads || primaryState.optic?.pipActive || (p.fov && p.fov < 58));

  const checkById = new Map();
  if (checkState && Array.isArray(checkState.enemies) && checkState.player) {
    for (const pe of checkState.enemies) checkById.set(pe.id, pe);
  }
  const checkP = checkState?.player;
  const checkEyeY = checkP ? (checkP.eyeY ?? (checkP.y + 1.62)) : 0;
  const checkF = checkP ? (height * 0.5) / Math.tan((((checkP.fov || p.fov || 74) * Math.PI) / 180) * 0.5) : 0;
  const checkCy = checkP ? Math.cos(checkP.yaw) : 1;
  const checkSy = checkP ? Math.sin(checkP.yaw) : 0;
  const checkCp = checkP ? Math.cos(checkP.pitch) : 1;
  const checkSp = checkP ? Math.sin(checkP.pitch) : 0;
  const maxDriftPx = frameCaptured ? 45 : 0.5;

  if (!frameCaptured && checkP) {
    const pMove = Math.hypot((checkP.x || 0) - (p.x || 0), (checkP.y || 0) - (p.y || 0), (checkP.z || 0) - (p.z || 0));
    const pRot = Math.abs(wrapAngle((checkP.yaw || 0) - (p.yaw || 0))) + Math.abs((checkP.pitch || 0) - (p.pitch || 0));
    if (pMove > 0.01 || pRot > 0.002) return [];
  }

  const hudYCut = Math.floor(height * 0.75);
  const hudExclMask = new Uint8Array(width * height);
  for (const hr of hudRects || []) {
    if (!hr) continue;
    const hl = Math.max(0, Math.floor(hr.left || 0));
    const ht = Math.max(0, Math.floor(hr.top || 0));
    const hrX = Math.min(width, Math.ceil(hr.right || 0));
    const hb = Math.min(height, Math.ceil(hr.bottom || 0));
    if (hrX > hl && hb > ht) {
      for (let py = ht; py < hb; py++) {
        hudExclMask.fill(1, py * width + hl, py * width + hrX);
      }
    }
  }

  const out = [];
  for (const e of primaryState.enemies) {
    if (!e.alive) continue;
    const box = getEnemyWorldBox(e);
    const midY = 0.5 * (box.yMin + box.yMax);

    // Safety validation against checkState (stPre vs stPost consistency: reject enemies that died or drifted)
    if (checkP) {
      const pe = checkById.get(e.id);
      if (!pe || !pe.alive) continue;
      const pBox = getEnemyWorldBox(pe);
      const pMidY = 0.5 * (pBox.yMin + pBox.yMax);
      const cPrimary = worldToCameraSpace(e.x, midY, e.z, p, eyeY, cy, sy, cp, sp);
      const cCheck = worldToCameraSpace(pe.x, pMidY, pe.z, checkP, checkEyeY, checkCy, checkSy, checkCp, checkSp);
      if (cPrimary.forward > 1.0 && cCheck.forward > 1.0) {
        const primX = width * 0.5 + (cPrimary.rx / cPrimary.forward) * f;
        const primY = height * 0.5 - (cPrimary.ry / cPrimary.forward) * f;
        const chkX = width * 0.5 + (cCheck.rx / cCheck.forward) * checkF;
        const chkY = height * 0.5 - (cCheck.ry / cCheck.forward) * checkF;
        if (Math.hypot(chkX - primX, chkY - primY) > maxDriftPx) continue;
      } else if (cPrimary.forward !== cCheck.forward) {
        continue;
      }
    }

    const cCam = worldToCameraSpace(e.x, midY, e.z, p, eyeY, cy, sy, cp, sp);
    if (cCam.forward <= 1.0) continue;

    // 3D Ray-AABB occlusion check: test 5 hull points, require >= 2 clear 3D LOS rays
    const toEx = e.x - p.x;
    const toEz = e.z - p.z;
    const horizLen = Math.hypot(toEx, toEz) || 1;
    const perpX = -toEz / horizLen;
    const perpZ = toEx / horizLen;
    const flank = box.halfW * 0.72;
    const hullH = box.yMax - box.yMin;
    const samplePts = [
      [e.x, midY, e.z],
      [e.x, box.yMin + hullH * 0.85, e.z],
      [e.x, box.yMin + hullH * 0.22, e.z],
      [e.x - perpX * flank, midY, e.z - perpZ * flank],
      [e.x + perpX * flank, midY, e.z + perpZ * flank],
    ];
    let clearRays = 0;
    for (const [tx, ty, tz] of samplePts) {
      if (hasLineOfSight3D(p.x, eyeY, p.z, tx, ty, tz, primaryState.obstacles)) clearRays++;
    }
    if (clearRays < 2) continue;

    // Project 3D hull bounds with near-plane clipping (no 180px clamp)
    const { minPx, maxPx, minPy, maxPy } = projectEnemyHullBounds(
      e, box, p, eyeY, cy, sy, cp, sp, cCam, width, height, f
    );

    let x0 = Math.max(0, Math.round(minPx));
    let y0 = Math.max(0, Math.round(minPy));
    let x1 = Math.min(width, Math.round(maxPx));
    let y1 = Math.min(height, Math.round(maxPy));
    if (x1 - x0 < 16 || y1 - y0 < 16) continue;

    // Exclude lower HUD / arm band (cy >= 0.75 * height) and clip bottom edge to 0.75 * height
    const rawCx = 0.5 * (x0 + x1);
    const rawCy = 0.5 * (y0 + y1);
    if (rawCy >= height * 0.75) continue;
    const maxHudY = Math.round(height * 0.75);
    if (y1 > maxHudY) y1 = maxHudY;
    if (y1 - y0 < 16) continue;

    // Exclude enemies > 45% covered by right-hand weapon viewmodel / EOTech optic when not in ADS
    const boxArea = Math.max(1, (x1 - x0) * (y1 - y0));
    if (!isAds) {
      const vmOverlap = computeViewmodelOverlapArea(x0, y0, x1, y1, width, height);
      if (vmOverlap / boxArea > 0.45) continue;
    }

    // Exclude enemies occluded by visible DOM hudRects (> 25% union overlap or 18%-inset core < 50% / < 16px)
    let hudOverlapArea = 0;
    for (let py = y0; py < y1; py++) {
      const rowOff = py * width;
      for (let px = x0; px < x1; px++) {
        if (hudExclMask[rowOff + px]) hudOverlapArea++;
      }
    }
    if (hudOverlapArea / boxArea > 0.25) continue;

    const bw = x1 - x0;
    const bh = y1 - y0;
    const insetX = bw >= 12 ? Math.max(2, Math.floor(0.18 * bw)) : 0;
    const insetY = bh >= 12 ? Math.max(2, Math.floor(0.18 * bh)) : 0;
    let coreX0 = x0 + insetX;
    let coreY0 = y0 + insetY;
    let coreX1 = x1 - insetX;
    let coreY1 = y1 - insetY;
    if (coreX1 - coreX0 < 4 || coreY1 - coreY0 < 4) {
      coreX0 = x0; coreY0 = y0; coreX1 = x1; coreY1 = y1;
    }
    const coreTotalPx = Math.max(1, (coreX1 - coreX0) * (coreY1 - coreY0));
    let coreValidPx = 0;
    for (let py = coreY0; py < coreY1; py++) {
      const rowOff = py * width;
      for (let px = coreX0; px < coreX1; px++) {
        if (!hudExclMask[rowOff + px]) coreValidPx++;
      }
    }
    if (coreValidPx < 16 || (coreValidPx / coreTotalPx) < 0.50) continue;

    // Require >= 75% of the in-viewport 4..22px outer ring (and >= 28% of theoretical 4-sided ring)
    // to remain unmasked by 1px hudExclMask or viewmodel, preventing cherry-picking slivers
    const padOut = 22;
    const padIn = 4;
    const totalRingArea = Math.max(1, (bw + 2 * padOut) * (bh + 2 * padOut) - (bw + 2 * padIn) * (bh + 2 * padIn));
    const rx0 = Math.max(0, x0 - padOut);
    const ry0 = Math.max(0, y0 - padOut);
    const rx1 = Math.min(width, x1 + padOut);
    const ry1 = Math.min(height, y1 + padOut);
    const gx0 = x0 - padIn;
    const gy0 = y0 - padIn;
    const gx1 = x1 + padIn;
    const gy1 = y1 + padIn;
    let viewportRingArea = 0;
    let validRingArea = 0;
    for (let py = ry0; py < ry1; py++) {
      if (py >= hudYCut) continue;
      const rowOff = py * width;
      for (let px = rx0; px < rx1; px++) {
        if (px >= gx0 && px < gx1 && py >= gy0 && py < gy1) continue;
        viewportRingArea++;
        if (!isAds && isPointInViewmodelMask(px, py, width, height)) continue;
        if (!hudExclMask[rowOff + px]) validRingArea++;
      }
    }
    if (viewportRingArea / totalRingArea < 0.28 || validRingArea / Math.max(1, viewportRingArea) < 0.75 || validRingArea < 64) continue;

    out.push({
      id: e.id,
      type: e.type,
      isBoss: Boolean(e.isBoss),
      dist: Number(cCam.forward.toFixed(2)),
      clearRays,
      bbox: { x0, y0, x1, y1 },
    });
  }
  return out;
}

function normalizeSeedSnap(st) {
  if (!st) return null;
  const r3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(3)) : null);
  // Deliberately omit `st.seed` from the hashed world snapshot so echoing ?seed= with static coordinates
  // yields identical hashes across different seeds and fails the seed vs seed+1 divergence check.
  return {
    biome: st.biome ?? st.sector ?? null,
    phase: st.phase ?? null,
    wave: st.wave ?? null,
    kills: st.kills ?? null,
    player: st.player ? { x: r3(st.player.x), y: r3(st.player.y), z: r3(st.player.z), hp: r3(st.player.hp) } : null,
    obstaclesCount: (st.obstacles || []).length,
    obstaclesHead: (st.obstacles || []).slice(0, 5).map((o) => [r3(o.minX), r3(o.minZ), r3(o.maxX), r3(o.maxZ)]),
    barrels: (st.barrels || []).map((b) => [b.id, r3(b.x), r3(b.z)]),
    relays: (st.relays || []).map((r) => [r.id, r3(r.x), r3(r.z)]),
    puddles: (st.puddles || []).map((p) => [p.id, r3(p.x), r3(p.z), r3(p.radius)]),
    enemies: (st.enemies || []).map((e) => [e.id, e.type, r3(e.x), r3(e.y), r3(e.z), r3(e.hp)]),
    perkChoices: (st.perkChoices || []).map((p) => p.id),
  };
}

function sha256Json(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function validateTrajectoryFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) {
    return { present: false, validJsonl: false, frameCount: 0, monotonicTms: false, finiteObs: false, validActionReward: false };
  }
  let monotonicTms = true;
  let prevT = -Infinity;
  let finiteObs = true;
  let validActionReward = true;
  for (const fr of frames) {
    if (!fr || typeof fr !== 'object') { finiteObs = false; validActionReward = false; continue; }
    const t = fr.t_ms ?? fr.tMs ?? fr.t;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < prevT) monotonicTms = false;
    else prevT = t;
    if (!Array.isArray(fr.obs) || fr.obs.length === 0 || !fr.obs.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      finiteObs = false;
    }
    const hasAction = fr.action !== undefined && fr.action !== null;
    const hasReward = typeof fr.reward === 'number' && Number.isFinite(fr.reward);
    if (!hasAction || !hasReward) validActionReward = false;
  }
  return {
    present: true,
    validJsonl: true,
    frameCount: frames.length,
    monotonicTms,
    finiteObs,
    validActionReward,
  };
}

function attachWebglAndDiagnostics(cdp, exceptions, consoleErrors, externalReqs) {
  cdp.on('Runtime.exceptionThrown', (p) => {
    exceptions.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'JS Exception');
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry?.level === 'error') consoleErrors.push(p.entry.text);
  });
  cdp.on('Network.requestWillBeSent', (p) => {
    const u = p.request?.url || '';
    if (/^https?:\/\//i.test(u) && !u.startsWith('http://127.0.0.1:') && !u.startsWith('http://localhost:')) {
      externalReqs.push(u);
    }
  });
}

const WEBGL_DIAG_INJECT_JS = `
  window.__WEBGL_DIAG__ = { shaderErrors: [], linkErrors: [], contextLost: false };
  const _origGetCtx = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, attrs) {
    const ctx = _origGetCtx.call(this, type, Object.assign({ preserveDrawingBuffer: true }, attrs || {}));
    if (ctx && (type === 'webgl' || type === 'webgl2')) {
      this.addEventListener('webglcontextlost', () => { window.__WEBGL_DIAG__.contextLost = true; });
      const origCompile = ctx.compileShader.bind(ctx);
      ctx.compileShader = (sh) => {
        origCompile(sh);
        if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) {
          window.__WEBGL_DIAG__.shaderErrors.push(ctx.getShaderInfoLog(sh) || 'compileShader failed');
        }
      };
      const origLink = ctx.linkProgram.bind(ctx);
      ctx.linkProgram = (pr) => {
        origLink(pr);
        if (!ctx.getProgramParameter(pr, ctx.LINK_STATUS)) {
          window.__WEBGL_DIAG__.linkErrors.push(ctx.getProgramInfoLog(pr) || 'linkProgram failed');
        }
      };
    }
    return ctx;
  };
`;

const COLLECT_HUD_SNAPSHOT_ISOLATED_JS = `
  (() => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const _rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize || '16') || 16;
    let _probeSvg = null;
    let _probePath = null;

    function _getProbePath() {
      if (!_probePath) {
        const ns = 'http://www.w3.org/2000/svg';
        _probeSvg = document.createElementNS(ns, 'svg');
        _probeSvg.setAttribute('width', '0');
        _probeSvg.setAttribute('height', '0');
        _probeSvg.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;visibility:hidden;pointer-events:none;overflow:hidden;';
        _probePath = document.createElementNS(ns, 'path');
        _probeSvg.appendChild(_probePath);
        (document.body || document.documentElement).appendChild(_probeSvg);
      }
      return _probePath;
    }

    function _parseCssColorRgba(colorStr) {
      if (!colorStr || colorStr === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      const s = String(colorStr).trim().toLowerCase();
      if (s === 'none') return { r: 0, g: 0, b: 0, a: 0 };
      if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
      if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
      if (s === 'red') return { r: 255, g: 0, b: 0, a: 1 };
      if (s === 'green') return { r: 0, g: 128, b: 0, a: 1 };
      if (s === 'blue') return { r: 0, g: 0, b: 255, a: 1 };
      if (s.startsWith('#')) {
        const hex = s.slice(1);
        if (hex.length === 3) {
          return {
            r: parseInt(hex[0] + hex[0], 16),
            g: parseInt(hex[1] + hex[1], 16),
            b: parseInt(hex[2] + hex[2], 16),
            a: 1,
          };
        }
        if (hex.length === 4) {
          return {
            r: parseInt(hex[0] + hex[0], 16),
            g: parseInt(hex[1] + hex[1], 16),
            b: parseInt(hex[2] + hex[2], 16),
            a: parseInt(hex[3] + hex[3], 16) / 255,
          };
        }
        if (hex.length === 6) {
          return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: 1,
          };
        }
        if (hex.length === 8) {
          return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: parseInt(hex.slice(6, 8), 16) / 255,
          };
        }
      }
      const mComma = s.match(/rgba?\\(\\s*([0-9.]+%?)\\s*,\\s*([0-9.]+%?)\\s*,\\s*([0-9.]+%?)(?:\\s*,\\s*([0-9.]+%?)\\s*)?\\)/i);
      if (mComma) {
        const ch = (t) => t.endsWith('%') ? Math.round((parseFloat(t) / 100) * 255) : parseFloat(t);
        let a = 1;
        if (mComma[4] !== undefined) {
          a = mComma[4].endsWith('%') ? parseFloat(mComma[4]) / 100 : parseFloat(mComma[4]);
        }
        return {
          r: Number.isFinite(ch(mComma[1])) ? ch(mComma[1]) : 255,
          g: Number.isFinite(ch(mComma[2])) ? ch(mComma[2]) : 255,
          b: Number.isFinite(ch(mComma[3])) ? ch(mComma[3]) : 255,
          a: Number.isFinite(a) ? a : 1,
        };
      }
      const mSpace = s.match(/rgba?\\(\\s*([0-9.]+%?)\\s+([0-9.]+%?)\\s+([0-9.]+%?)(?:\\s*\\/\\s*([0-9.]+%?))?\\s*\\)/i);
      if (mSpace) {
        const ch = (t) => t.endsWith('%') ? Math.round((parseFloat(t) / 100) * 255) : parseFloat(t);
        let a = 1;
        if (mSpace[4] !== undefined) {
          a = mSpace[4].endsWith('%') ? parseFloat(mSpace[4]) / 100 : parseFloat(mSpace[4]);
        }
        return {
          r: Number.isFinite(ch(mSpace[1])) ? ch(mSpace[1]) : 255,
          g: Number.isFinite(ch(mSpace[2])) ? ch(mSpace[2]) : 255,
          b: Number.isFinite(ch(mSpace[3])) ? ch(mSpace[3]) : 255,
          a: Number.isFinite(a) ? a : 1,
        };
      }
      return { r: 255, g: 255, b: 255, a: _parseCssAlpha(s) };
    }

    function _parseCssAlpha(colorStr) {
      if (!colorStr || colorStr === 'transparent') return 0;
      const s = String(colorStr).trim();
      if (s === 'none') return 0;
      if (s.startsWith('#')) {
        const hex = s.slice(1);
        if (hex.length === 4) return parseInt(hex[3] + hex[3], 16) / 255;
        if (hex.length === 8) return parseInt(hex.slice(6, 8), 16) / 255;
        return 1;
      }
      const mComma = s.match(/rgba?\\(\\s*[^,]+,\\s*[^,]+,\\s*[^,]+(?:,\\s*([0-9.]+%?)\\s*)?\\)/i);
      if (mComma) {
        if (mComma[1] === undefined) return 1;
        const raw = mComma[1];
        const a = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
        return Number.isFinite(a) ? a : 1;
      }
      const mSlash = s.match(/(?:rgba?|hsla?|lab|lch|oklab|oklch|color)\\([^/)]*\\/\\s*([0-9.]+%?)\\s*\\)/i);
      if (mSlash) {
        const raw = mSlash[1];
        const a = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
        return Number.isFinite(a) ? a : 1;
      }
      return 1;
    }

    function _getFilterOpacity(filterStr) {
      if (!filterStr || filterStr === 'none') return 1;
      let fop = 1;
      const re = /opacity\\(\\s*([0-9.]+%?)\\s*\\)/gi;
      let m;
      while ((m = re.exec(String(filterStr))) !== null) {
        const raw = m[1];
        const v = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
        if (Number.isFinite(v)) fop *= Math.max(0, Math.min(1, v));
      }
      const urlRe = /url\\(\\s*["']?[^"'#)]*#([^"')]+)["']?\\s*\\)/gi;
      let um;
      while ((um = urlRe.exec(String(filterStr))) !== null) {
        const fEl = document.getElementById(um[1].trim());
        if (fEl && fEl.tagName && fEl.tagName.toLowerCase() === 'filter') {
          const matrices = fEl.querySelectorAll('feColorMatrix');
          for (const cm of matrices) {
            const tp = (cm.getAttribute('type') || 'matrix').toLowerCase();
            if (tp === 'matrix') {
              const vals = (cm.getAttribute('values') || '').trim().split(/[\\s,]+/).map(Number);
              if (vals.length >= 20 && vals.every(Number.isFinite)) {
                const maxOutA = Math.max(0, vals[15]) + Math.max(0, vals[16]) + Math.max(0, vals[17]) + Math.max(0, vals[18]) + vals[19];
                if (maxOutA <= 0.01) return 0;
              }
            }
          }
          const transfers = fEl.querySelectorAll('feComponentTransfer');
          for (const ct of transfers) {
            const fa = ct.querySelector('feFuncA');
            if (!fa) continue;
            const ft = (fa.getAttribute('type') || 'identity').toLowerCase();
            if (ft === 'linear') {
              const slope = parseFloat(fa.getAttribute('slope') ?? '1');
              const intercept = parseFloat(fa.getAttribute('intercept') ?? '0');
              if (Number.isFinite(slope) && Number.isFinite(intercept) && (Math.max(0, slope) + intercept) <= 0.01) return 0;
            } else if (ft === 'table' || ft === 'discrete') {
              const tv = (fa.getAttribute('tableValues') || '').trim().split(/[\\s,]+/).map(Number).filter(Number.isFinite);
              if (tv.length > 0 && Math.max(...tv) <= 0.01) return 0;
            } else if (ft === 'gamma') {
              const amp = parseFloat(fa.getAttribute('amplitude') ?? '1');
              const off = parseFloat(fa.getAttribute('offset') ?? '0');
              if (Number.isFinite(amp) && Number.isFinite(off) && (Math.max(0, amp) + off) <= 0.01) return 0;
            }
          }
        }
      }
      return fop;
    }

    function _hasZeroScaleTransform(transformStr, backfaceVisibility) {
      if (!transformStr || transformStr === 'none') return false;
      const s = String(transformStr).trim();
      const m2 = s.match(/^matrix\\(\\s*([^)]+)\\)$/i);
      if (m2) {
        const p = m2[1].split(',').map((v) => parseFloat(v.trim()));
        if (p.length >= 4 && p.every(Number.isFinite)) {
          if (Math.hypot(p[0], p[1]) < 1e-3 || Math.hypot(p[2], p[3]) < 1e-3) return true;
        }
      }
      const m3 = s.match(/^matrix3d\\(\\s*([^)]+)\\)$/i);
      if (m3) {
        const p = m3[1].split(',').map((v) => parseFloat(v.trim()));
        if (p.length >= 16 && p.every(Number.isFinite)) {
          if (Math.hypot(p[0], p[1], p[2]) < 1e-3 || Math.hypot(p[4], p[5], p[6]) < 1e-3) return true;
          if (backfaceVisibility === 'hidden' && ((p[0] * p[5] - p[1] * p[4]) <= 1e-3 || p[10] <= 0)) return true;
        }
      }
      if (/\\bscale(?:X|Y)?\\(\\s*0(?:\\.0+)?\\s*(?:,|\\))/i.test(s)) return true;
      return false;
    }

    function _extractFuncArgs(str, fnName) {
      if (!str) return null;
      const re = new RegExp('(?:^|[^a-zA-Z0-9_-])' + fnName + '\\\\(', 'i');
      const m = re.exec(str);
      if (!m) return null;
      const openIdx = m.index + m[0].length - 1;
      let depth = 1;
      let i = openIdx + 1;
      let inQuote = null;
      while (i < str.length && depth > 0) {
        const ch = str[i];
        if (inQuote) {
          if (ch === '\\\\') { i += 2; continue; }
          if (ch === inQuote) inQuote = null;
        } else {
          if (ch === '"' || ch === "'") inQuote = ch;
          else if (ch === '(') depth++;
          else if (ch === ')') depth--;
        }
        i++;
      }
      if (depth !== 0) return null;
      return str.slice(openIdx + 1, i - 1);
    }

    function _splitTopLevel(str, byComma) {
      const out = [];
      let depth = 0;
      let inQuote = null;
      let cur = '';
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuote) {
          cur += ch;
          if (ch === '\\\\' && i + 1 < str.length) { cur += str[++i]; continue; }
          if (ch === inQuote) inQuote = null;
          continue;
        }
        if (ch === '"' || ch === "'") { inQuote = ch; cur += ch; continue; }
        if (ch === '(') { depth++; cur += ch; continue; }
        if (ch === ')') { depth--; cur += ch; continue; }
        const isSep = depth === 0 && (byComma ? ch === ',' : /\\s/.test(ch));
        if (isSep) {
          if (cur.trim()) out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) out.push(cur.trim());
      return out;
    }

    function _splitTopLevelKeyword(str, kw) {
      const re = new RegExp('\\\\b' + kw + '\\\\b', 'i');
      let depth = 0;
      let inQuote = null;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuote) {
          if (ch === '\\\\') { i++; continue; }
          if (ch === inQuote) inQuote = null;
          continue;
        }
        if (ch === '"' || ch === "'") { inQuote = ch; continue; }
        if (ch === '(') { depth++; continue; }
        if (ch === ')') { depth--; continue; }
        if (depth === 0 && (i === 0 || /\\s/.test(str[i - 1]))) {
          const slice = str.slice(i);
          const m = slice.match(re);
          if (m && m.index === 0) {
            const after = str[i + m[0].length];
            if (!after || /\\s/.test(after)) {
              return [str.slice(0, i).trim(), str.slice(i + m[0].length).trim()];
            }
          }
        }
      }
      return [str.trim(), ''];
    }

    function _resolveClipLen(tok, refSize, elFs) {
      if (!tok) return null;
      const t = tok.trim();
      if (t === '0') return 0;
      if (/^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(t)) {
        const v = parseFloat(t);
        return Number.isFinite(v) ? v : null;
      }
      if (/^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)%$/.test(t)) {
        const v = parseFloat(t);
        return Number.isFinite(v) ? (v * 0.01 * refSize) : null;
      }
      if (/^[+-]?(?:\\d+\\.?\\d*|\\.\\d+)px$/i.test(t)) {
        const v = parseFloat(t);
        return Number.isFinite(v) ? v : null;
      }
      if (!/^(?:calc|min|max|clamp)\\s*\\(/i.test(t) && !/[+\\-*/()]/.test(t)) {
        return null;
      }
      // Safe recursive-descent CSS length math evaluator (calc / min / max / clamp)
      const toks = [];
      let idx = 0;
      while (idx < t.length) {
        const ch = t[idx];
        if (/\\s/.test(ch)) { idx++; continue; }
        if ('+-*/(),'.includes(ch)) { toks.push({ type: 'sym', val: ch }); idx++; continue; }
        const rest = t.slice(idx);
        const mNum = rest.match(/^(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?(%|px|vw|vh|vmin|vmax|rem|em)?/i);
        if (mNum && mNum[0].length > 0) {
          const num = parseFloat(mNum[0]);
          const unit = (mNum[1] || '').toLowerCase();
          let pxVal = null;
          if (!unit) pxVal = num;
          else if (unit === '%') pxVal = num * 0.01 * refSize;
          else if (unit === 'px') pxVal = num;
          else if (unit === 'vw') pxVal = num * 0.01 * W;
          else if (unit === 'vh') pxVal = num * 0.01 * H;
          else if (unit === 'vmin') pxVal = num * 0.01 * Math.min(W, H);
          else if (unit === 'vmax') pxVal = num * 0.01 * Math.max(W, H);
          else if (unit === 'rem') pxVal = num * _rootFs;
          else if (unit === 'em') pxVal = num * (elFs || _rootFs);
          if (pxVal === null || !Number.isFinite(pxVal)) return null;
          toks.push({ type: 'num', val: pxVal });
          idx += mNum[0].length;
          continue;
        }
        const mIdent = rest.match(/^[a-zA-Z_][a-zA-Z0-9_-]*/);
        if (mIdent) {
          toks.push({ type: 'id', val: mIdent[0].toLowerCase() });
          idx += mIdent[0].length;
          continue;
        }
        return null;
      }
      let pos = 0;
      function parseExpr() {
        let v = parseTerm();
        if (v === null) return null;
        while (pos < toks.length && toks[pos].type === 'sym' && (toks[pos].val === '+' || toks[pos].val === '-')) {
          const op = toks[pos++].val;
          const rhs = parseTerm();
          if (rhs === null) return null;
          v = (op === '+') ? (v + rhs) : (v - rhs);
        }
        return Number.isFinite(v) ? v : null;
      }
      function parseTerm() {
        let v = parseFactor();
        if (v === null) return null;
        while (pos < toks.length && toks[pos].type === 'sym' && (toks[pos].val === '*' || toks[pos].val === '/')) {
          const op = toks[pos++].val;
          const rhs = parseFactor();
          if (rhs === null) return null;
          if (op === '/') {
            if (Math.abs(rhs) < 1e-12) return null;
            v = v / rhs;
          } else {
            v = v * rhs;
          }
        }
        return Number.isFinite(v) ? v : null;
      }
      function parseFactor() {
        if (pos >= toks.length) return null;
        const tk = toks[pos];
        if (tk.type === 'sym' && (tk.val === '+' || tk.val === '-')) {
          pos++;
          const sub = parseFactor();
          if (sub === null) return null;
          return tk.val === '-' ? -sub : sub;
        }
        if (tk.type === 'num') {
          pos++;
          return tk.val;
        }
        if (tk.type === 'sym' && tk.val === '(') {
          pos++;
          const inner = parseExpr();
          if (inner === null || pos >= toks.length || toks[pos].type !== 'sym' || toks[pos].val !== ')') return null;
          pos++;
          return inner;
        }
        if (tk.type === 'id') {
          const fn = tk.val;
          pos++;
          if (pos >= toks.length || toks[pos].type !== 'sym' || toks[pos].val !== '(') return null;
          pos++;
          const args = [];
          while (true) {
            const av = parseExpr();
            if (av === null) return null;
            args.push(av);
            if (pos >= toks.length || toks[pos].type !== 'sym') return null;
            if (toks[pos].val === ',') { pos++; continue; }
            if (toks[pos].val === ')') { pos++; break; }
            return null;
          }
          if (fn === 'calc') return args.length === 1 ? args[0] : null;
          if (fn === 'min') return args.length >= 1 ? Math.min(...args) : null;
          if (fn === 'max') return args.length >= 1 ? Math.max(...args) : null;
          if (fn === 'clamp') return args.length === 3 ? Math.max(args[0], Math.min(args[2], args[1])) : null;
          return null;
        }
        return null;
      }
      const res = parseExpr();
      if (res === null || pos !== toks.length || !Number.isFinite(res)) return null;
      return res;
    }

    function _probeSvgPathInterior(rawD, fillRule, clipW, clipH) {
      if (!rawD) return false;
      try {
        const pp = _getProbePath();
        const rule = (fillRule === 'evenodd') ? 'evenodd' : 'nonzero';
        pp.style.fillRule = rule;
        pp.setAttribute('fill-rule', rule);
        pp.setAttribute('d', rawD);
        const bb = pp.getBBox();
        if (!bb || bb.width <= 1 || bb.height <= 1) return false;
        const ix0 = Math.max(0, bb.x);
        const iy0 = Math.max(0, bb.y);
        const ix1 = Math.min(clipW, bb.x + bb.width);
        const iy1 = Math.min(clipH, bb.y + bb.height);
        if (ix1 - ix0 <= 1 || iy1 - iy0 <= 1) return false;
        if (typeof pp.isPointInFill === 'function' && typeof DOMPoint === 'function') {
          const _isInterior = (px, py) => {
            if (!pp.isPointInFill(new DOMPoint(px, py))) return false;
            const inX = pp.isPointInFill(new DOMPoint(px + 0.5, py)) || pp.isPointInFill(new DOMPoint(px - 0.5, py));
            const inY = pp.isPointInFill(new DOMPoint(px, py + 0.5)) || pp.isPointInFill(new DOMPoint(px, py - 0.5));
            return inX && inY;
          };
          const gridN = 9;
          for (let gy = 0; gy < gridN; gy++) {
            const py = iy0 + ((iy1 - iy0) * (gy + 0.37)) / gridN;
            for (let gx = 0; gx < gridN; gx++) {
              const px = ix0 + ((ix1 - ix0) * (gx + 0.61)) / gridN;
              if (_isInterior(px, py)) return true;
            }
          }
          if (typeof pp.getTotalLength === 'function' && typeof pp.getPointAtLength === 'function') {
            const totalLen = pp.getTotalLength();
            if (totalLen > 0) {
              for (let k = 1; k <= 12; k++) {
                const len = (totalLen * k) / 13;
                const p0 = pp.getPointAtLength(Math.max(0, len - 0.5));
                const p1 = pp.getPointAtLength(Math.min(totalLen, len + 0.5));
                const pm = pp.getPointAtLength(len);
                const dx = p1.x - p0.x;
                const dy = p1.y - p0.y;
                const dl = Math.hypot(dx, dy) || 1;
                const nx = -dy / dl;
                const ny = dx / dl;
                if ((pm.x + nx * 0.6 >= ix0 && pm.x + nx * 0.6 <= ix1 && pm.y + ny * 0.6 >= iy0 && pm.y + ny * 0.6 <= iy1 && _isInterior(pm.x + nx * 0.6, pm.y + ny * 0.6)) ||
                    (pm.x - nx * 0.6 >= ix0 && pm.x - nx * 0.6 <= ix1 && pm.y - ny * 0.6 >= iy0 && pm.y - ny * 0.6 <= iy1 && _isInterior(pm.x - nx * 0.6, pm.y - ny * 0.6))) {
                  return true;
                }
              }
            }
          }
          return false;
        }
        return true;
      } catch {
        return false;
      }
    }

    function _isZeroAreaClipPath(clipStr, rect, elFs) {
      if (!clipStr || clipStr === 'none') return false;
      const s = String(clipStr).trim();
      const insetArgs = _extractFuncArgs(s, 'inset');
      if (insetArgs !== null) {
        const [body] = _splitTopLevelKeyword(insetArgs, 'round');
        const toks = _splitTopLevel(body, false);
        if (toks.length >= 1 && toks.length <= 4) {
          const tTok = toks[0];
          const rTok = toks.length >= 2 ? toks[1] : tTok;
          const bTok = toks.length >= 3 ? toks[2] : tTok;
          const lTok = toks.length === 4 ? toks[3] : rTok;
          const t = _resolveClipLen(tTok, rect.height, elFs);
          const r = _resolveClipLen(rTok, rect.width, elFs);
          const b = _resolveClipLen(bTok, rect.height, elFs);
          const l = _resolveClipLen(lTok, rect.width, elFs);
          if (t !== null && r !== null && b !== null && l !== null) {
            if (t + b >= rect.height - 1 || l + r >= rect.width - 1) return true;
          }
        }
        return false;
      }
      const circleArgs = _extractFuncArgs(s, 'circle');
      if (circleArgs !== null) {
        const [radTok] = _splitTopLevelKeyword(circleArgs, 'at');
        if (radTok && radTok !== 'closest-side' && radTok !== 'farthest-side') {
          const ref = Math.hypot(rect.width, rect.height) / Math.SQRT2;
          const rad = _resolveClipLen(radTok, ref, elFs);
          if (rad !== null && rad <= 0.5) return true;
        }
        return false;
      }
      const ellipseArgs = _extractFuncArgs(s, 'ellipse');
      if (ellipseArgs !== null) {
        const [radPart] = _splitTopLevelKeyword(ellipseArgs, 'at');
        const toks = _splitTopLevel(radPart, false);
        if (toks.length >= 2) {
          const rx = _resolveClipLen(toks[0], rect.width, elFs);
          const ry = _resolveClipLen(toks[1], rect.height, elFs);
          if ((rx !== null && rx <= 0.5) || (ry !== null && ry <= 0.5)) return true;
        }
        return false;
      }
      const polyArgs = _extractFuncArgs(s, 'polygon');
      if (polyArgs !== null) {
        const mRule = polyArgs.match(/^\\s*(nonzero|evenodd)\\s*,\\s*/i);
        const fillRule = mRule ? mRule[1].toLowerCase() : 'nonzero';
        const body = (mRule ? polyArgs.slice(mRule[0].length) : polyArgs).trim();
        const pairs = body ? _splitTopLevel(body, true) : [];
        if (pairs.length < 3) return true;
        const pts = [];
        for (const pair of pairs) {
          const xy = _splitTopLevel(pair, false);
          if (xy.length < 2) return false;
          const px = _resolveClipLen(xy[0], rect.width, elFs);
          const py = _resolveClipLen(xy[1], rect.height, elFs);
          if (px === null || py === null) return false;
          pts.push([px, py]);
        }
        const rawD = 'M ' + pts.map(([x, y]) => x + ' ' + y).join(' L ') + ' Z';
        return !_probeSvgPathInterior(rawD, fillRule, rect.width, rect.height);
      }
      const pathArgs = _extractFuncArgs(s, 'path');
      if (pathArgs !== null) {
        const mRule = pathArgs.match(/^\\s*(nonzero|evenodd)\\s*,\\s*/i);
        const fillRule = mRule ? mRule[1].toLowerCase() : 'nonzero';
        let rawD = (mRule ? pathArgs.slice(mRule[0].length) : pathArgs).trim();
        if ((rawD.startsWith('"') && rawD.endsWith('"')) || (rawD.startsWith("'") && rawD.endsWith("'"))) {
          rawD = rawD.slice(1, -1);
        }
        rawD = rawD.trim();
        if (!rawD) return true;
        return !_probeSvgPathInterior(rawD, fillRule, rect.width, rect.height);
      }
      const mUrl = s.match(/url\\(\\s*["']?[^"'#)]*#([^"')]+)["']?\\s*\\)/i);
      if (mUrl) {
        const cpEl = document.getElementById(mUrl[1].trim());
        if (!cpEl || !cpEl.tagName || cpEl.tagName.toLowerCase() !== 'clippath') return true;
        const isObjBBox = (cpEl.getAttribute('clipPathUnits') || '').toLowerCase() === 'objectboundingbox';
        const sx = isObjBBox ? rect.width : 1;
        const sy = isObjBBox ? rect.height : 1;
        const shapes = cpEl.querySelectorAll('path, circle, rect, polygon, polyline, ellipse, text, use');
        if (shapes.length === 0) return true;
        let anyNonZero = false;
        for (const sh of shapes) {
          try {
            let cur = sh;
            let ancOk = true;
            while (cur && cur.nodeType === 1) {
              if (getComputedStyle(cur).display === 'none') { ancOk = false; break; }
              if (cur === cpEl) break;
              cur = cur.parentElement;
            }
            if (!ancOk) continue;
            const shCs = getComputedStyle(sh);
            if (shCs.visibility !== 'visible') continue;
            const bb = sh.getBBox();
            if (!bb || bb.width <= 0 || bb.height <= 0) continue;
            const ix0 = Math.max(0, bb.x * sx);
            const iy0 = Math.max(0, bb.y * sy);
            const ix1 = Math.min(rect.width, (bb.x + bb.width) * sx);
            const iy1 = Math.min(rect.height, (bb.y + bb.height) * sy);
            if (ix1 - ix0 <= 1 || iy1 - iy0 <= 1) continue;
            const shTag = sh.tagName.toLowerCase();
            if ((shTag === 'path' || shTag === 'polygon' || shTag === 'polyline') && typeof sh.isPointInFill === 'function' && typeof DOMPoint === 'function') {
              if (shTag === 'path' && (shCs.clipRule || '').toLowerCase() === 'evenodd' && sx > 0 && sy > 0) {
                if (!_probeSvgPathInterior(sh.getAttribute('d') || '', 'evenodd', rect.width / sx, rect.height / sy)) continue;
              } else if (sx > 0 && sy > 0) {
                let inOk = false;
                for (let gy = 0; gy < 7 && !inOk; gy++) {
                  const py = (iy0 + ((iy1 - iy0) * (gy + 0.37)) / 7) / sy;
                  for (let gx = 0; gx < 7; gx++) {
                    const px = (ix0 + ((ix1 - ix0) * (gx + 0.61)) / 7) / sx;
                    if (sh.isPointInFill(new DOMPoint(px, py))) { inOk = true; break; }
                  }
                }
                if (!inOk) continue;
              }
            }
            anyNonZero = true;
            break;
          } catch {}
        }
        if (!anyNonZero) return true;
      }
      return false;
    }

    function _hasZeroMaskOrBgSize(sizeStr) {
      if (!sizeStr || sizeStr === 'auto' || sizeStr === 'cover' || sizeStr === 'contain') return false;
      const layers = String(sizeStr).split(',').map((s) => s.trim()).filter(Boolean);
      if (layers.length === 0) return false;
      for (const layer of layers) {
        const toks = layer.split(/\\s+/);
        const layerHasZero = toks.some((tok) => /^0(?:\\.0+)?(?:px|%)$/i.test(tok));
        if (!layerHasZero) return false;
      }
      return true;
    }

    function _isZeroMaskImage(maskStr, cs) {
      if (!maskStr || maskStr === 'none') return false;
      const s = String(maskStr).trim();
      if (cs && _hasZeroMaskOrBgSize(cs.maskSize || cs.webkitMaskSize)) return true;
      const mUrl = s.match(/url\\(\\s*["']?[^"'#)]*#([^"')]+)["']?\\s*\\)/i);
      if (mUrl) {
        const mEl = document.getElementById(mUrl[1].trim());
        if (mEl && mEl.tagName && mEl.tagName.toLowerCase() === 'mask') {
          const shapes = mEl.querySelectorAll('path, circle, rect, polygon, polyline, ellipse, text, use, image');
          if (shapes.length === 0) return true;
          let anyVis = false;
          for (const sh of shapes) {
            try {
              const scs = getComputedStyle(sh);
              if (scs.display === 'none' || scs.visibility !== 'visible') continue;
              if (parseFloat(scs.opacity || '1') <= 0.05) continue;
              const bb = sh.getBBox();
              if (!bb || bb.width <= 0 || bb.height <= 0) continue;
              const fa = (scs.fill && scs.fill !== 'none') ? _parseCssColorRgba(scs.fill) : { r: 0, g: 0, b: 0, a: 0 };
              const flum = ((0.2126 * fa.r + 0.7152 * fa.g + 0.0722 * fa.b) / 255) * fa.a * parseFloat(scs.fillOpacity ?? '1');
              const sw = parseFloat(scs.strokeWidth || '0');
              const sa = (scs.stroke && scs.stroke !== 'none' && sw > 0) ? _parseCssColorRgba(scs.stroke) : { r: 0, g: 0, b: 0, a: 0 };
              const slum = ((0.2126 * sa.r + 0.7152 * sa.g + 0.0722 * sa.b) / 255) * sa.a * parseFloat(scs.strokeOpacity ?? '1');
              if (Math.max(flum, slum) >= 0.05) { anyVis = true; break; }
            } catch {}
          }
          if (!anyVis) return true;
        }
        return false;
      }
      if (/\\burl\\s*\\(/i.test(s)) return false;
      const maskMode = (cs && (cs.maskMode || cs.webkitMaskMode) || 'match-source').toLowerCase();
      const tokens = s.match(/(?:rgba?|hsla?|lab|lch|oklab|oklch|color)\\([^)]*\\)|#[0-9a-fA-F]{3,8}\\b|\\b(?:transparent|black|white|red|green|blue)\\b/gi);
      if (tokens && tokens.length > 0) {
        for (const tok of tokens) {
          if (maskMode === 'luminance') {
            const c = _parseCssColorRgba(tok);
            const lumA = ((0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255) * c.a;
            if (lumA >= 0.1) return false;
          } else {
            if (_parseCssAlpha(tok) >= 0.25) return false;
          }
        }
        return true;
      }
      return false;
    }

    function _getParentOrShadowHost(node) {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      const pn = node.parentNode;
      if (pn && pn.nodeType === 11 && pn.host) return pn.host;
      return null;
    }

    function _establishesFixedContainingBlock(cs) {
      if (!cs) return false;
      if (cs.transform && cs.transform !== 'none') return true;
      if (cs.perspective && cs.perspective !== 'none') return true;
      if (cs.filter && cs.filter !== 'none') return true;
      if ((cs.backdropFilter && cs.backdropFilter !== 'none') || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none')) return true;
      if (cs.contain && /\\b(?:layout|paint|strict|content)\\b/i.test(cs.contain)) return true;
      if (cs.willChange && /\\b(?:transform|perspective|filter|backdrop-filter)\\b/i.test(cs.willChange)) return true;
      return false;
    }

    function _getEffectiveElementState(el, rootLimit, rootOp) {
      let effOp = rootOp !== undefined ? rootOp : 1;
      let cur = el;
      let selfContentHidden = false;
      while (cur && cur.nodeType === 1) {
        const cs = getComputedStyle(cur);
        if (cur !== el && cs.contentVisibility === 'hidden') {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        if (cur === el && cs.contentVisibility === 'hidden') {
          selfContentHidden = true;
        }
        if (rootLimit && cur === rootLimit) break;
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        effOp *= parseFloat(cs.opacity || '1') * _getFilterOpacity(cs.filter || cs.webkitFilter);
        if (effOp < 0.25) {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        if (_hasZeroScaleTransform(cs.transform, cs.backfaceVisibility)) {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        const elFs = parseFloat(cs.fontSize || '16') || _rootFs;
        if (_isZeroAreaClipPath(cs.clipPath || cs.webkitClipPath, cur.getBoundingClientRect(), elFs)) {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        if (_isZeroMaskImage(cs.maskImage || cs.webkitMaskImage, cs)) {
          return { visible: false, effOp: 0, contentHidden: true };
        }
        cur = _getParentOrShadowHost(cur);
      }
      return { visible: true, effOp, contentHidden: selfContentHidden };
    }

    function _hasNonZeroGradientSpan(gradArgs, op) {
      const parts = _splitTopLevel(gradArgs, true);
      const stops = [];
      for (const part of parts) {
        const mCol = part.match(/(?:rgba?|hsla?|lab|lch|oklab|oklch|color)\\([^)]*\\)|#[0-9a-fA-F]{3,8}\\b|\\b(?:transparent|black|white|red|green|blue|yellow|cyan|magenta|gray|grey|orange|lime|aqua|silver|maroon|navy|olive|purple|teal|fuchsia)\\b/i);
        if (!mCol) continue;
        const alpha = _parseCssAlpha(mCol[0]);
        const rest = part.slice(mCol.index + mCol[0].length).trim();
        const posMatches = rest.match(/[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:%|px)/gi) || [];
        if (posMatches.length === 0) {
          stops.push({ alpha, pos: null });
        } else {
          for (const pm of posMatches) {
            const val = parseFloat(pm);
            const pos = pm.toLowerCase().endsWith('%') ? val : (val <= 0 ? 0 : Math.min(99, Math.max(0.01, val)));
            stops.push({ alpha, pos });
          }
        }
      }
      if (stops.length === 0) return false;
      if (stops.every((st) => st.alpha * op < 0.25)) return false;
      if (stops[0].pos === null) stops[0].pos = 0;
      if (stops.length > 1 && stops[stops.length - 1].pos === null) stops[stops.length - 1].pos = 100;
      let i = 0;
      while (i < stops.length) {
        if (stops[i].pos !== null) { i++; continue; }
        let j = i + 1;
        while (j < stops.length && stops[j].pos === null) j++;
        const p0 = stops[i - 1].pos;
        const p1 = stops[j].pos;
        const n = j - i + 1;
        for (let k = i; k < j; k++) {
          stops[k].pos = p0 + ((p1 - p0) * (k - i + 1)) / n;
        }
        i = j;
      }
      if (stops[0].pos > 0 && stops[0].alpha * op >= 0.25) return true;
      const last = stops[stops.length - 1];
      if (last.pos < 100 && last.alpha * op >= 0.25) return true;
      for (let k = 0; k < stops.length - 1; k++) {
        if (stops[k + 1].pos > stops[k].pos && Math.max(stops[k].alpha, stops[k + 1].alpha) * op >= 0.25) {
          return true;
        }
      }
      return false;
    }

    function _hasVisibleBackgroundImage(bgImg, op, st) {
      if (!bgImg || bgImg === 'none') return false;
      if (st && _hasZeroMaskOrBgSize(st.backgroundSize)) return false;
      if (/\\burl\\s*\\(/i.test(bgImg)) {
        const mSvgData = bgImg.match(/url\\(\\s*["']?data:image\\/svg\\+xml[^,]*,([^"')]+)["']?\\s*\\)/i);
        if (mSvgData) {
          try {
            const decoded = decodeURIComponent(mSvgData[1]);
            if (/<svg\\b/i.test(decoded) && !/<(?:path|rect|circle|ellipse|polygon|polyline|line|text|image|use)\\b/i.test(decoded)) {
              return false;
            }
          } catch {}
        }
        return true;
      }
      const layers = _splitTopLevel(String(bgImg), true);
      for (const layer of layers) {
        const gradArgs = _extractFuncArgs(layer, 'linear-gradient') ??
          _extractFuncArgs(layer, 'repeating-linear-gradient') ??
          _extractFuncArgs(layer, 'radial-gradient') ??
          _extractFuncArgs(layer, 'repeating-radial-gradient') ??
          _extractFuncArgs(layer, 'conic-gradient') ??
          _extractFuncArgs(layer, 'repeating-conic-gradient');
        if (gradArgs !== null) {
          if (_hasNonZeroGradientSpan(gradArgs, op)) return true;
          continue;
        }
        const tokens = layer.match(/(?:rgba?|hsla?|color)\\([^)]*\\)|#[0-9a-fA-F]{3,8}\\b/g);
        if (tokens && tokens.length > 0) {
          for (const tok of tokens) {
            if (_parseCssAlpha(tok) * op >= 0.25) return true;
          }
        }
      }
      return false;
    }

    function _collectAncestorClipBoxes(startEl) {
      const boxes = [{ left: 0, top: 0, right: W, bottom: H }];
      let cur = startEl;
      let skipFixedAncestors = false;
      let skipAbsAncestors = false;
      while (cur && cur.nodeType === 1) {
        const cs = getComputedStyle(cur);
        const isRootOrBody = (cur === document.body || cur === document.documentElement);
        let applyOverflow = true;
        if (skipFixedAncestors) {
          if (isRootOrBody || !_establishesFixedContainingBlock(cs)) {
            applyOverflow = false;
          } else {
            skipFixedAncestors = false;
            skipAbsAncestors = false;
          }
        } else if (skipAbsAncestors) {
          const isPositioned = cs.position && cs.position !== 'static';
          if (!isPositioned && !_establishesFixedContainingBlock(cs)) {
            applyOverflow = false;
          } else if (isRootOrBody && !isPositioned && !_establishesFixedContainingBlock(cs)) {
            applyOverflow = false;
          } else {
            skipAbsAncestors = false;
          }
        }
        if (applyOverflow) {
          const ov = (cs.overflow || '') + ' ' + (cs.overflowX || '') + ' ' + (cs.overflowY || '');
          if (/\\b(hidden|clip|scroll|auto)\\b/.test(ov)) {
            const cr = cur.getBoundingClientRect();
            boxes.push({ left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom });
          }
        }
        if (!skipFixedAncestors) {
          if (cs.position === 'fixed') {
            skipFixedAncestors = true;
            skipAbsAncestors = false;
          } else if (cs.position === 'absolute') {
            skipAbsAncestors = true;
          }
        }
        cur = _getParentOrShadowHost(cur);
      }
      return boxes;
    }

    function _hasVisibleText(el, st, op, elRect, contentHidden, ignoreColorAlpha = false) {
      if (contentHidden || st.contentVisibility === 'hidden') return false;
      if (!el.textContent || !el.textContent.trim()) return false;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const pe = node.parentElement;
        if (!pe) continue;
        const stRes = (pe === el) ? { visible: true, effOp: op, contentHidden: false } : _getEffectiveElementState(pe, el, op);
        if (!stRes.visible || stRes.contentHidden) continue;
        const pst = (pe === el) ? st : getComputedStyle(pe);
        const fontSize = parseFloat(pst.fontSize || '12');
        const textColor = pst.webkitTextFillColor || pst.color;
        if (!(fontSize >= 2 && (ignoreColorAlpha || _parseCssAlpha(textColor) * stRes.effOp >= 0.25))) continue;
        if (pe !== el) {
          const pr = pe.getBoundingClientRect();
          if (pr.width <= 1 || pr.height <= 1) continue;
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (!rects || rects.length === 0) continue;
        const clipBoxes = _collectAncestorClipBoxes(pe);
        clipBoxes.push({ left: elRect.left, top: elRect.top, right: elRect.right, bottom: elRect.bottom });
        for (const tr of rects) {
          if (tr.width <= 1 || tr.height <= 1) continue;
          let x0 = tr.left, y0 = tr.top, x1 = tr.right, y1 = tr.bottom;
          for (const cb of clipBoxes) {
            x0 = Math.max(x0, cb.left);
            y0 = Math.max(y0, cb.top);
            x1 = Math.min(x1, cb.right);
            y1 = Math.min(y1, cb.bottom);
            if (x1 - x0 <= 1 || y1 - y0 <= 1) break;
          }
          if (x1 - x0 > 1 && y1 - y0 > 1) return true;
        }
      }
      return false;
    }

    let _bitmapCanvas = null;
    function _hasVisibleBitmapContent(el) {
      const tagUp = el.tagName.toUpperCase();
      if (tagUp === 'IMG') {
        if (!el.complete || el.naturalWidth === 0 || el.naturalHeight === 0) return false;
      } else if (tagUp === 'CANVAS') {
        if (el.width === 0 || el.height === 0) return false;
      } else {
        return true;
      }
      try {
        if (!_bitmapCanvas) {
          _bitmapCanvas = document.createElement('canvas');
          _bitmapCanvas.width = 32;
          _bitmapCanvas.height = 32;
        }
        const ctx = _bitmapCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return true;
        ctx.clearRect(0, 0, 32, 32);
        ctx.drawImage(el, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 32).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] >= 16) return true;
        }
        return false;
      } catch {
        return true;
      }
    }

    function _getSvgHref(el) {
      return el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
    }

    function _findSvgRef(id, svgEl) {
      if (!id) return null;
      return document.getElementById(id) || (svgEl && typeof svgEl.getElementById === 'function' ? svgEl.getElementById(id) : null);
    }

    function _isSvgDefNodeVisible(node, stopAncestor, initOp = 1) {
      let effOp = initOp;
      let cur = node;
      while (cur && cur.nodeType === 1) {
        const tag = cur.tagName.toLowerCase();
        const isDefContainer = (tag === 'defs' || tag === 'symbol' || tag === 'pattern');
        const cs = getComputedStyle(cur);
        if (!isDefContainer) {
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.contentVisibility === 'hidden') {
            return { visible: false, effOp: 0 };
          }
          effOp *= parseFloat(cs.opacity || '1') * _getFilterOpacity(cs.filter || cs.webkitFilter);
          if (effOp < 0.25) return { visible: false, effOp: 0 };
          if (_hasZeroScaleTransform(cs.transform, cs.backfaceVisibility)) return { visible: false, effOp: 0 };
          if (_isZeroMaskImage(cs.maskImage || cs.webkitMaskImage, cs)) return { visible: false, effOp: 0 };
          const cRect = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : null;
          if (cRect && cRect.width > 0 && cRect.height > 0) {
            const elFs = parseFloat(cs.fontSize || '16') || _rootFs;
            if (_isZeroAreaClipPath(cs.clipPath || cs.webkitClipPath, cRect, elFs)) {
              return { visible: false, effOp: 0 };
            }
          }
        }
        if (cur === stopAncestor || isDefContainer) break;
        cur = cur.parentElement;
      }
      return { visible: true, effOp };
    }

    function _hasNonZeroSvgDefGeom(sh) {
      const tag = sh.tagName.toLowerCase();
      if (tag === 'rect') {
        return parseFloat(sh.getAttribute('width') || '0') > 0 && parseFloat(sh.getAttribute('height') || '0') > 0;
      }
      if (tag === 'circle') {
        return parseFloat(sh.getAttribute('r') || '0') > 0;
      }
      if (tag === 'ellipse') {
        return parseFloat(sh.getAttribute('rx') || '0') > 0 && parseFloat(sh.getAttribute('ry') || '0') > 0;
      }
      if (tag === 'line') {
        const x1 = parseFloat(sh.getAttribute('x1') || '0');
        const y1 = parseFloat(sh.getAttribute('y1') || '0');
        const x2 = parseFloat(sh.getAttribute('x2') || '0');
        const y2 = parseFloat(sh.getAttribute('y2') || '0');
        return Math.hypot(x2 - x1, y2 - y1) > 0;
      }
      if (tag === 'path') {
        const d = (sh.getAttribute('d') || '').trim();
        if (!d) return false;
        try {
          const pp = _getProbePath();
          pp.setAttribute('d', d);
          const bb = pp.getBBox();
          return Boolean(bb && (bb.width > 0 || bb.height > 0));
        } catch {
          return false;
        }
      }
      if (tag === 'polygon' || tag === 'polyline') {
        const pts = (sh.getAttribute('points') || '').trim().split(/[\\s,]+/).filter(Boolean);
        return pts.length >= 4;
      }
      if (tag === 'text') {
        return Boolean(sh.textContent && sh.textContent.trim());
      }
      if (tag === 'image') {
        return Boolean(_getSvgHref(sh).trim()) && parseFloat(sh.getAttribute('width') || '0') > 0 && parseFloat(sh.getAttribute('height') || '0') > 0;
      }
      return true;
    }

    function _resolveSvgPaintAlpha(paintStr, svgEl, visited = new Set()) {
      if (!paintStr || paintStr === 'none' || paintStr === 'transparent') return 0;
      const s = String(paintStr).trim();
      const mUrl = s.match(/^url\\(\\s*["']?([^"')]+)["']?\\s*\\)(.*)$/i);
      if (!mUrl) return _parseCssAlpha(s);
      const rawUrl = mUrl[1].trim();
      const fallback = (mUrl[2] || '').trim();
      const hashIdx = rawUrl.indexOf('#');
      if (hashIdx < 0) {
        return (fallback && fallback !== 'none') ? _parseCssAlpha(fallback) : 0;
      }
      const id = rawUrl.slice(hashIdx + 1).trim();
      if (!id || visited.has(id)) return 0;
      visited.add(id);
      const ref = _findSvgRef(id, svgEl);
      if (!ref) {
        return (fallback && fallback !== 'none') ? _parseCssAlpha(fallback) : 0;
      }
      const rTag = ref.tagName.toLowerCase();
      if (rTag === 'lineargradient' || rTag === 'radialgradient') {
        let gNode = ref;
        const gSeen = new Set([id]);
        let stops = [];
        while (gNode) {
          const ownStops = Array.from(gNode.children || []).filter((c) => c.tagName && c.tagName.toLowerCase() === 'stop');
          if (ownStops.length > 0) { stops = ownStops; break; }
          const href = _getSvgHref(gNode);
          const mh = href.match(/#([^\\s]+)/);
          if (!mh || gSeen.has(mh[1])) break;
          gSeen.add(mh[1]);
          gNode = _findSvgRef(mh[1], svgEl);
        }
        let maxA = 0;
        for (const st of stops) {
          const scs = getComputedStyle(st);
          const sColor = scs.stopColor || st.getAttribute('stop-color') || 'rgb(0, 0, 0)';
          const sOpRaw = scs.stopOpacity ?? st.getAttribute('stop-opacity') ?? '1';
          const sOp = parseFloat(sOpRaw);
          const a = _parseCssAlpha(sColor) * (Number.isFinite(sOp) ? Math.max(0, Math.min(1, sOp)) : 1);
          if (a > maxA) maxA = a;
        }
        return maxA;
      }
      if (rTag === 'pattern') {
        const pwAttr = ref.getAttribute('width');
        const phAttr = ref.getAttribute('height');
        if ((pwAttr !== null && parseFloat(pwAttr) <= 0) || (phAttr !== null && parseFloat(phAttr) <= 0)) return 0;
        let pNode = ref;
        const pSeen = new Set([id]);
        let pShapes = [];
        while (pNode) {
          const found = Array.from(pNode.querySelectorAll('path, circle, rect, line, polygon, polyline, ellipse, text, use, image'));
          if (found.length > 0) { pShapes = found; break; }
          const href = _getSvgHref(pNode);
          const mh = href.match(/#([^\\s]+)/);
          if (!mh || pSeen.has(mh[1])) break;
          pSeen.add(mh[1]);
          pNode = _findSvgRef(mh[1], svgEl);
        }
        let maxA = 0;
        for (const ps of pShapes) {
          const pVis = _isSvgDefNodeVisible(ps, pNode, 1);
          if (!pVis.visible) continue;
          const pcs = getComputedStyle(ps);
          const pOp = pVis.effOp;
          if (pOp < 0.25) continue;
          if (!_hasNonZeroSvgDefGeom(ps)) continue;
          const pt = ps.tagName.toLowerCase();
          if (pt === 'image') {
            if (pOp > maxA) maxA = pOp;
            continue;
          }
          if (pt === 'use') {
            if (_hasVisibleUseTarget(ps, pcs, pOp, svgEl, new Set(visited))) {
              if (pOp > maxA) maxA = pOp;
            }
            continue;
          }
          const fa = (pcs.fill && pcs.fill !== 'none') ? _resolveSvgPaintAlpha(pcs.fill, svgEl, new Set(visited)) * parseFloat(pcs.fillOpacity ?? '1') : 0;
          const sw = parseFloat(pcs.strokeWidth || '0');
          const sa = (pcs.stroke && pcs.stroke !== 'none' && sw > 0) ? _resolveSvgPaintAlpha(pcs.stroke, svgEl, new Set(visited)) * parseFloat(pcs.strokeOpacity ?? '1') : 0;
          const a = Math.max(fa, sa) * pOp;
          if (a > maxA) maxA = a;
        }
        return maxA;
      }
      return 0;
    }

    function _hasVisibleUseTarget(useEl, useCs, useOp, svgEl, visited = new Set()) {
      const href = _getSvgHref(useEl);
      const mh = href.match(/#([^\\s]+)/);
      if (!mh) return false;
      const tid = mh[1];
      if (visited.has(tid)) return false;
      visited.add(tid);
      const target = _findSvgRef(tid, svgEl);
      if (!target) return false;
      const tTag = target.tagName.toLowerCase();
      const candShapes = /^(path|circle|rect|line|polygon|polyline|ellipse|text|use|image)$/.test(tTag)
        ? [target]
        : Array.from(target.querySelectorAll('path, circle, rect, line, polygon, polyline, ellipse, text, use, image'));
      for (const sh of candShapes) {
        const shVis = _isSvgDefNodeVisible(sh, target, useOp);
        if (!shVis.visible) continue;
        const scs = getComputedStyle(sh);
        const sOp = shVis.effOp;
        if (sOp < 0.25) continue;
        if (!_hasNonZeroSvgDefGeom(sh)) continue;
        const st = sh.tagName.toLowerCase();
        if (st === 'image') return true;
        if (st === 'use') {
          if (_hasVisibleUseTarget(sh, scs, sOp, svgEl, visited)) return true;
          continue;
        }
        const fillAttr = sh.getAttribute('fill');
        const strokeAttr = sh.getAttribute('stroke');
        const effFill = (fillAttr !== null) ? scs.fill : (useEl.getAttribute('fill') !== null ? useCs.fill : scs.fill);
        const effStroke = (strokeAttr !== null) ? scs.stroke : (useEl.getAttribute('stroke') !== null ? useCs.stroke : scs.stroke);
        const fa = (effFill && effFill !== 'none') ? _resolveSvgPaintAlpha(effFill, svgEl) * parseFloat(scs.fillOpacity ?? '1') : 0;
        const sw = parseFloat(scs.strokeWidth || useCs.strokeWidth || '0');
        const sa = (effStroke && effStroke !== 'none' && sw > 0) ? _resolveSvgPaintAlpha(effStroke, svgEl) * parseFloat(scs.strokeOpacity ?? '1') : 0;
        if (Math.max(fa, sa) * sOp >= 0.25) return true;
      }
      return false;
    }

    function _hasVisibleSvgContent(svgEl, svgOp) {
      const r = svgEl.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) return false;
      if (svgEl.hasAttribute('viewBox')) {
        const vb = svgEl.viewBox && svgEl.viewBox.baseVal;
        if (vb && (vb.width <= 0 || vb.height <= 0)) return false;
      }
      const svgCs = getComputedStyle(svgEl);
      const svgOv = ((svgCs.overflow || '') + ' ' + (svgCs.overflowX || '') + ' ' + (svgCs.overflowY || '')).trim();
      const clipToSvg = Boolean(svgOv && !/^visible(?:\\s+visible)*$/i.test(svgOv));
      const shapes = svgEl.querySelectorAll('path, circle, rect, line, polygon, polyline, ellipse, text, use, image');
      for (const sh of shapes) {
        if (sh.closest('defs, clipPath, mask, pattern, symbol')) continue;
        const shState = _getEffectiveElementState(sh, svgEl, svgOp);
        if (!shState.visible || shState.contentHidden) continue;
        const sr = sh.getBoundingClientRect();
        if (clipToSvg) {
          const ixW = Math.min(sr.right, r.right) - Math.max(sr.left, r.left);
          const ixH = Math.min(sr.bottom, r.bottom) - Math.max(sr.top, r.top);
          if (ixW <= 1 || ixH <= 1) continue;
        }
        const shCs = getComputedStyle(sh);
        const tag = sh.tagName.toLowerCase();
        let bb = null;
        try {
          if (typeof sh.getBBox === 'function') bb = sh.getBBox();
        } catch {}
        if (tag === 'line') {
          const sw = parseFloat(shCs.strokeWidth || '0');
          if (!((sr.width > 4 || sr.height > 4) && sw > 4)) continue;
        } else {
          if (sr.width <= 4 || sr.height <= 4) continue;
          if (bb !== null && (bb.width <= 0 || bb.height <= 0)) continue;
        }
        if (tag === 'image') return true;
        if (tag === 'use') {
          if (_hasVisibleUseTarget(sh, shCs, shState.effOp, svgEl)) return true;
          continue;
        }
        if (tag === 'text' && (!sh.textContent || !sh.textContent.trim())) continue;
        const fillAlpha = (shCs.fill && shCs.fill !== 'none')
          ? _resolveSvgPaintAlpha(shCs.fill, svgEl) * parseFloat(shCs.fillOpacity ?? '1')
          : 0;
        const strokeW = parseFloat(shCs.strokeWidth || '0');
        const strokeAlpha = (shCs.stroke && shCs.stroke !== 'none' && strokeW > 0)
          ? _resolveSvgPaintAlpha(shCs.stroke, svgEl) * parseFloat(shCs.strokeOpacity ?? '1')
          : 0;
        if (Math.max(fillAlpha, strokeAlpha) * shState.effOp < 0.25) continue;
        if ((tag === 'path' || tag === 'polygon' || tag === 'polyline') &&
            strokeAlpha * shState.effOp < 0.25 &&
            bb && typeof sh.isPointInFill === 'function' && typeof DOMPoint === 'function') {
          let hasFillArea = false;
          for (let gy = 0; gy < 5 && !hasFillArea; gy++) {
            const py = bb.y + (bb.height * (gy + 0.37)) / 5;
            for (let gx = 0; gx < 5; gx++) {
              const px = bb.x + (bb.width * (gx + 0.61)) / 5;
              if (sh.isPointInFill(new DOMPoint(px, py))) { hasFillArea = true; break; }
            }
          }
          if (!hasFillArea) continue;
        }
        return true;
      }
      return false;
    }

    function _effectiveMediaVisible(media, rootEl, rootOp) {
      const stRes = _getEffectiveElementState(media, rootEl, rootOp);
      if (!stRes.visible || stRes.contentHidden) return false;
      const mr = media.getBoundingClientRect();
      if (mr.width <= 4 || mr.height <= 4) return false;
      const tagUp = media.tagName.toUpperCase();
      if (tagUp === 'SVG') {
        return _hasVisibleSvgContent(media, stRes.effOp);
      }
      if (tagUp === 'CANVAS' || tagUp === 'IMG') {
        return _hasVisibleBitmapContent(media);
      }
      return true;
    }

    function _computeCssSpillPads(st, effOp) {
      let padL = 0, padT = 0, padR = 0, padB = 0;
      let hasVisiblePaint = false;
      if (st.outlineStyle && st.outlineStyle !== 'none') {
        const ow = parseFloat(st.outlineWidth || '0');
        const oo = parseFloat(st.outlineOffset || '0');
        const oa = _parseCssAlpha(st.outlineColor) * effOp;
        if (Number.isFinite(ow) && ow > 0 && oa >= 0.03) {
          const ext = Math.max(0, ow + (Number.isFinite(oo) ? oo : 0));
          if (ext > 0) {
            padL = Math.max(padL, ext);
            padT = Math.max(padT, ext);
            padR = Math.max(padR, ext);
            padB = Math.max(padB, ext);
            hasVisiblePaint = true;
          }
        }
      }
      const bs = st.boxShadow;
      if (bs && bs !== 'none') {
        const layers = _splitTopLevel(String(bs), true);
        const colRe = /(?:rgba?|hsla?|lab|lch|oklab|oklch|color)\\([^)]*\\)|#[0-9a-fA-F]{3,8}\\b|\\b(?:transparent|black|white|red|green|blue|yellow|cyan|magenta|gray|grey)\\b/i;
        for (const layer of layers) {
          const isInset = /\\binset\\b/i.test(layer);
          const mCol = layer.match(colRe);
          const alpha = mCol ? _parseCssAlpha(mCol[0]) * effOp : effOp;
          if (alpha < 0.03) continue;
          const rest = (mCol ? layer.replace(mCol[0], ' ') : layer).replace(/\\binset\\b/gi, ' ');
          const nums = (rest.match(/[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:px)?/gi) || []).map((t) => parseFloat(t)).filter(Number.isFinite);
          if (nums.length >= 2) {
            const ox = nums[0];
            const oy = nums[1];
            const blur = Math.max(0, nums[2] || 0);
            const spread = nums[3] || 0;
            if (isInset) {
              if (blur > 0 || spread > 0 || Math.abs(ox) > 0 || Math.abs(oy) > 0) {
                hasVisiblePaint = true;
              }
            } else {
              const blurExt = blur > 0 ? Math.ceil(blur * 1.5) : 0;
              const extX = spread + blurExt;
              const extY = spread + blurExt;
              const lPad = Math.max(0, extX - ox);
              const rPad = Math.max(0, extX + ox);
              const tPad = Math.max(0, extY - oy);
              const bPad = Math.max(0, extY + oy);
              if (lPad > 0 || rPad > 0 || tPad > 0 || bPad > 0 || Math.abs(ox) > 0 || Math.abs(oy) > 0) {
                hasVisiblePaint = true;
                padL = Math.max(padL, lPad);
                padR = Math.max(padR, rPad);
                padT = Math.max(padT, tPad);
                padB = Math.max(padB, bPad);
              }
            }
          }
        }
      }
      return { padL, padT, padR, padB, hasVisiblePaint };
    }

    function _expandRectBySpill(r, spill) {
      if (!spill || (spill.padL <= 0 && spill.padT <= 0 && spill.padR <= 0 && spill.padB <= 0)) {
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      }
      const left = Math.max(0, r.left - spill.padL);
      const top = Math.max(0, r.top - spill.padT);
      const right = Math.min(W, r.right + spill.padR);
      const bottom = Math.min(H, r.bottom + spill.padB);
      return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      };
    }

    function _hasVisibleHudSurface(el, st, op, rect, contentHidden, spillInfo = null) {
      if (op < 0.25) return false;
      const bgClip = (st.backgroundClip || st.webkitBackgroundClip || '').toLowerCase();
      const bgAlpha = _parseCssAlpha(st.backgroundColor) * op;
      const bgImgVis = _hasVisibleBackgroundImage(st.backgroundImage, op, st);
      if (bgClip === 'text') {
        if ((bgAlpha >= 0.25 || bgImgVis) && !contentHidden && st.contentVisibility !== 'hidden' && _hasVisibleText(el, st, op, rect, contentHidden, true)) {
          return true;
        }
      } else {
        if (bgAlpha >= 0.25 || bgImgVis) return true;
      }
      const sp = spillInfo || _computeCssSpillPads(st, op);
      if (sp.hasVisiblePaint) return true;
      if (contentHidden || st.contentVisibility === 'hidden') return false;
      if (_hasVisibleText(el, st, op, rect, contentHidden, false)) return true;
      const tagUp = el.tagName.toUpperCase();
      if (tagUp === 'CANVAS' || tagUp === 'IMG') {
        if (rect.width > 4 && rect.height > 4 && _hasVisibleBitmapContent(el)) return true;
      }
      if (tagUp === 'SVG') {
        if (_hasVisibleSvgContent(el, op)) return true;
      }
      return false;
    }

    function _getOpaqueBorderStrips(st, op, rect) {
      const strips = [];
      const checkSide = (s) => {
        const bw = parseFloat(st['border' + s + 'Width'] || '0');
        if (bw >= 6 && st['border' + s + 'Style'] !== 'none' && _parseCssAlpha(st['border' + s + 'Color']) * op >= 0.5) {
          return bw;
        }
        return 0;
      };
      const bwTop = checkSide('Top');
      const bwBottom = checkSide('Bottom');
      const bwLeft = checkSide('Left');
      const bwRight = checkSide('Right');
      if (bwTop > 0) {
        strips.push({ left: rect.left, top: rect.top, right: rect.right, bottom: Math.min(rect.bottom, rect.top + bwTop), width: rect.width, height: Math.min(rect.height, bwTop) });
      }
      if (bwBottom > 0) {
        const top = Math.max(rect.top, rect.bottom - bwBottom);
        strips.push({ left: rect.left, top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.bottom - top });
      }
      if (bwLeft > 0) {
        strips.push({ left: rect.left, top: rect.top, right: Math.min(rect.right, rect.left + bwLeft), bottom: rect.bottom, width: Math.min(rect.width, bwLeft), height: rect.height });
      }
      if (bwRight > 0) {
        const left = Math.max(rect.left, rect.right - bwRight);
        strips.push({ left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.right - left, height: rect.height });
      }
      return strips;
    }

    const items = [];
    const seenItemKeys = new Set();
    try {
      const selectors = [
        '#minimap-wrap', '#compass-wrap', '#boss-bar-wrap', '#top-right',
        '#bottom-left', '#weapon-slots', '#ammo-box', '#controls-hint',
        '#biome-badge', '#sector-badge', '#perk-bar', '#mobility-hud', '#codex-btn'
      ];
      const seenEls = new Set();
      const shadowHostsMap = window.__EVAL_SHADOW_HOSTS_INFO__ instanceof Map ? window.__EVAL_SHADOW_HOSTS_INFO__ : null;
      const shadowElsMap = window.__EVAL_SHADOW_ELS__ instanceof Map ? window.__EVAL_SHADOW_ELS__ : new Map();
      if (!(window.__EVAL_SHADOW_ELS__ instanceof Map)) window.__EVAL_SHADOW_ELS__ = shadowElsMap;
      let _shadowKeySeq = 0;

      function describeEl(el) {
        if (el.id) return '#' + el.id;
        const cls = typeof el.className === 'string'
          ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
          : '';
        return cls ? (el.tagName.toLowerCase() + '.' + cls) : el.tagName.toLowerCase();
      }
      function _getCssPath(el) {
        if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return null;
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
          const parent = cur.parentElement;
          if (!parent) return null;
          let idx = 1;
          let sib = cur.previousElementSibling;
          while (sib) {
            idx++;
            sib = sib.previousElementSibling;
          }
          parts.push('*:nth-child(' + idx + ')');
          cur = parent;
        }
        if (cur !== document.documentElement || parts.length === 0) return null;
        parts.reverse();
        return 'html > ' + parts.join(' > ');
      }
      function _getLightRootHost(el) {
        let cur = el;
        while (cur) {
          const rn = cur.getRootNode ? cur.getRootNode() : document;
          if (rn === document) return cur;
          if (rn && rn.nodeType === 11 && rn.host) {
            cur = rn.host;
          } else {
            return null;
          }
        }
        return null;
      }
      function _getHideTarget(el) {
        const rn = el.getRootNode ? el.getRootNode() : document;
        if (rn === document) {
          return { cssPath: _getCssPath(el), shadowKey: null };
        }
        const lightHost = _getLightRootHost(el);
        if (lightHost) {
          const info = shadowHostsMap ? shadowHostsMap.get(lightHost) : null;
          const lr = lightHost.getBoundingClientRect();
          const hostIsHuge = (lr.width >= W * 0.85 && lr.height >= H * 0.85);
          if (!info?.hasCanvas && !hostIsHuge) {
            return { cssPath: _getCssPath(lightHost), shadowKey: null };
          }
        }
        const sk = 'sh_' + (++_shadowKeySeq);
        shadowElsMap.set(sk, el);
        return { cssPath: null, shadowKey: sk };
      }
      function _closestDeep(el, sel) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          try { if (cur.matches && cur.matches(sel)) return cur; } catch {}
          cur = _getParentOrShadowHost(cur);
        }
        return null;
      }
      function _containsDeep(anc, desc) {
        let cur = desc;
        while (cur && cur.nodeType === 1) {
          if (cur === anc) return true;
          cur = _getParentOrShadowHost(cur);
        }
        return false;
      }
      function _collectElementsDeep(rootNode, outArr) {
        if (!rootNode) return;
        const nodes = rootNode.querySelectorAll('*');
        for (const n of nodes) {
          outArr.push(n);
          if (n.shadowRoot) {
            _collectElementsDeep(n.shadowRoot, outArr);
          }
        }
      }
      function _querySelectorDeep(rootNode, sel) {
        if (!rootNode) return null;
        const direct = rootNode.querySelector(sel);
        if (direct) return direct;
        for (const n of rootNode.querySelectorAll('*')) {
          if (n.shadowRoot) {
            const sub = _querySelectorDeep(n.shadowRoot, sel);
            if (sub) return sub;
          }
        }
        return null;
      }
      function _querySelectorAllDeep(rootNode, sel, out = []) {
        if (!rootNode) return out;
        for (const m of rootNode.querySelectorAll(sel)) out.push(m);
        for (const n of rootNode.querySelectorAll('*')) {
          if (n.shadowRoot) _querySelectorAllDeep(n.shadowRoot, sel, out);
        }
        return out;
      }
      function pushRect(sel, el, r, overrideHide = null) {
        const hide = overrideHide || _getHideTarget(el);
        const lr = Math.round(r.left);
        const tr = Math.round(r.top);
        const rr = Math.round(r.right);
        const br = Math.round(r.bottom);
        const key = (hide.cssPath || hide.shadowKey || sel) + ':' + lr + ',' + tr + ',' + rr + ',' + br;
        if (seenItemKeys.has(key)) return;
        seenItemKeys.add(key);
        items.push({
          el,
          selector: sel,
          cssPath: hide.cssPath,
          shadowKey: hide.shadowKey,
          left: lr,
          top: tr,
          right: rr,
          bottom: br,
          width: Math.round(r.width),
          height: Math.round(r.height),
        });
      }
      const skipMediaClosestSel = '#sniper-scope, #crosshair, #hitmarker, .modal, .overlay-screen, #title-modal, #start-screen, #upgrade-screen, #perk-modal, #pause-modal, #pause-screen, #gameover-screen, #victory-screen';
      function pushVisibleMediaDescendants(el, op, parentContentHidden) {
        if (parentContentHidden || getComputedStyle(el).contentVisibility === 'hidden') return;
        const mediaList = _querySelectorAllDeep(el, 'canvas, img, svg');
        if (el.shadowRoot) _querySelectorAllDeep(el.shadowRoot, 'canvas, img, svg', mediaList);
        for (const media of mediaList) {
          if (seenEls.has(media)) continue;
          if (_closestDeep(media, skipMediaClosestSel)) continue;
          if (!_effectiveMediaVisible(media, el, op)) continue;
          const mr = media.getBoundingClientRect();
          if (mr.width >= W * 0.85 && mr.height >= H * 0.85) continue;
          seenEls.add(media);
          pushRect(describeEl(media), media, mr);
        }
      }
      function _isShadowHostEl(el) {
        return Boolean(el.shadowRoot || (shadowHostsMap && shadowHostsMap.has(el)));
      }
      function pushItem(sel, el) {
        if (!el || seenEls.has(el)) return;
        seenEls.add(el);
        const eff = _getEffectiveElementState(el, null, 1);
        if (!eff.visible) return;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const spill = _computeCssSpillPads(st, eff.effOp);
        const expR = _expandRectBySpill(r, spill);
        const isShHost = _isShadowHostEl(el);
        const shInfo = shadowHostsMap ? shadowHostsMap.get(el) : null;
        if (expR.width <= 2 || expR.height <= 2) {
          if (isShHost && shInfo && Array.isArray(shInfo.closedChildBoxes)) {
            const hostHide = _getHideTarget(el);
            for (const cb of shInfo.closedChildBoxes) {
              if (cb.width > 0 && cb.height > 0 && !(cb.width >= W * 0.85 && cb.height >= H * 0.85)) {
                const cbHide = cb.shadowKey ? { cssPath: null, shadowKey: cb.shadowKey } : hostHide;
                pushRect(cb.selector || (sel + ':shadow'), el, cb, cbHide);
              }
            }
          }
          return;
        }
        if (_hasVisibleHudSurface(el, st, eff.effOp, r, eff.contentHidden, spill) || (isShHost && (!shInfo || !shInfo.hasCanvas))) {
          pushRect(sel, el, expR);
        } else {
          pushVisibleMediaDescendants(el, eff.effOp, eff.contentHidden);
          const strips = _getOpaqueBorderStrips(st, eff.effOp, r);
          for (const sr of strips) pushRect(sel + ':border', el, sr);
        }
      }
      for (const sel of selectors) {
        const el = _querySelectorDeep(document, sel);
        if (el) pushItem(sel, el);
      }
      const dynamicNodes = [];
      if (document.body) _collectElementsDeep(document.body, dynamicNodes);
      const skipTagRe = /^(CANVAS|SVG|PATH|RECT|CIRCLE|LINE|POLYGON|POLYLINE|ELLIPSE|SCRIPT|STYLE|LINK|META)$/i;
      const skipIdClassRe = /^(hud|world-ui|dmg-layer|float-layer|dmg-dir-container)$|scope|optic|reticle|vignette|crosshair|hitmarker|modal|overlay-screen|title-modal|start-screen|upgrade-screen|perk-modal|pause-modal|pause-screen|gameover-screen|victory-screen|flash-overlay|pointer-hint|dmg-pop|damage-pop|dmg-num|dmg-dir|dmg-arc|ch-bar|ch-dot|ch-line|ch-ring/i;
      const skipClosestSel = 'svg, #sniper-scope, #crosshair, #hitmarker, .modal, .overlay-screen, #title-modal, #start-screen, #upgrade-screen, #perk-modal, #pause-modal, #pause-screen, #gameover-screen, #victory-screen';
      const dynCands = [];
      const mediaWrapperCands = [];
      const borderOnlyCands = [];
      for (const el of dynamicNodes) {
        if (skipTagRe.test(el.tagName)) continue;
        if (el.id === 'hud' || el.id === 'world-ui' || el.id === 'dmg-layer' || el.id === 'float-layer' || el.id === 'sniper-scope') continue;
        if (_closestDeep(el, skipClosestSel)) continue;
        const idClass = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
        if (skipIdClassRe.test(idClass)) continue;
        const st = getComputedStyle(el);
        const eff = _getEffectiveElementState(el, null, 1);
        if (!eff.visible) continue;
        const r = el.getBoundingClientRect();
        const isShHost = _isShadowHostEl(el);
        const shInfo = shadowHostsMap ? shadowHostsMap.get(el) : null;
        if (isShHost && shInfo && shInfo.hasClosed && Array.isArray(shInfo.closedChildBoxes)) {
          const hostHide = _getHideTarget(el);
          for (const cb of shInfo.closedChildBoxes) {
            if (cb.width > 0 && cb.height > 0 && !(cb.width >= W * 0.85 && cb.height >= H * 0.85)) {
              const cbHide = cb.shadowKey ? { cssPath: null, shadowKey: cb.shadowKey } : hostHide;
              pushRect(cb.selector || (describeEl(el) + ':shadow'), el, cb, cbHide);
            }
          }
        }
        if (st.position !== 'fixed' && st.position !== 'absolute') continue;
        if (r.width >= W * 0.85 && r.height >= H * 0.85) continue;
        const spill = _computeCssSpillPads(st, eff.effOp);
        const expR = _expandRectBySpill(r, spill);
        if (expR.width <= 8 || expR.height <= 8) continue;
        if (_hasVisibleHudSurface(el, st, eff.effOp, r, eff.contentHidden, spill) || (isShHost && (!shInfo || !shInfo.hasCanvas))) {
          dynCands.push(el);
        } else {
          const hasMedia = (!eff.contentHidden && (el.querySelector('canvas, img, svg') || (el.shadowRoot && _querySelectorDeep(el.shadowRoot, 'canvas, img, svg'))));
          if (hasMedia) {
            mediaWrapperCands.push({ el, op: eff.effOp });
          }
          const strips = _getOpaqueBorderStrips(st, eff.effOp, r);
          if (strips.length > 0) borderOnlyCands.push({ el, strips });
        }
      }
      const dynLeaves = dynCands.filter((el) => !dynCands.some((other) => other !== el && _containsDeep(el, other)));
      for (const el of dynCands) {
        if (seenEls.has(el)) continue;
        const leafDescCount = dynLeaves.filter((leaf) => leaf !== el && _containsDeep(el, leaf)).length;
        if (leafDescCount >= 2) continue;
        pushItem(describeEl(el), el);
      }
      for (const { el, op } of mediaWrapperCands) {
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        pushVisibleMediaDescendants(el, op, false);
      }
      for (const { el, strips } of borderOnlyCands) {
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        const sel = describeEl(el) + ':border';
        for (const sr of strips) pushRect(sel, el, sr);
      }
      return {
        hudRects: items.map(({ el, ...rect }) => rect),
        viewport: { width: W, height: H },
      };
    } finally {
      if (_probeSvg && _probeSvg.parentNode) {
        _probeSvg.parentNode.removeChild(_probeSvg);
      }
    }
  })()
`;

const RAF_CTRL_INJECT_JS = `
  (() => {
    const _origRAF = window.requestAnimationFrame.bind(window);
    const _origCAF = window.cancelAnimationFrame.bind(window);
    const _origSetTimeout = window.setTimeout.bind(window);
    const _origClearTimeout = window.clearTimeout.bind(window);
    const _OrigPromise = window.Promise;
    const _origPerfNow = (window.performance && typeof window.performance.now === 'function')
      ? window.performance.now.bind(window.performance)
      : Date.now.bind(Date);
    let _rafPaused = false;
    let _rafDriven = false;
    let _nextHandle = 1;
    const _pending = new Map();
    const _pausedQueue = [];
    const _postRenderWaiters = [];

    function _freezeAndSnapshot(frameCaptured, timedOut) {
      _rafPaused = true;
      for (const [vid, entry] of _pending.entries()) {
        try { _origCAF(entry.origId); } catch {}
        _pausedQueue.push({ id: vid, cb: entry.cb });
      }
      _pending.clear();
      return {
        paused: true,
        frameCaptured,
        timedOut,
        rafDriven: _rafDriven,
      };
    }

    function _makeWrappedCb(vid, cb) {
      return (ts) => {
        _pending.delete(vid);
        if (_rafPaused) {
          _pausedQueue.push({ id: vid, cb });
          return;
        }
        try {
          cb(ts);
        } finally {
          if (_postRenderWaiters.length > 0) {
            const nowMs = _origPerfNow();
            const ready = [];
            for (let i = _postRenderWaiters.length - 1; i >= 0; i--) {
              const w = _postRenderWaiters[i];
              if (w.lastTs === null || ts !== w.lastTs) {
                w.lastTs = ts;
                if (w.remaining > 0) w.remaining--;
              }
              if (w.remaining <= 0 && (nowMs - w.startMs) >= w.minWaitMs) {
                _postRenderWaiters.splice(i, 1);
                ready.push(w);
              }
            }
            if (ready.length > 0) {
              const needPause = ready.some((w) => w.pauseOnComplete);
              const snap = needPause
                ? _freezeAndSnapshot(true, false)
                : { paused: _rafPaused, frameCaptured: true, timedOut: false, rafDriven: _rafDriven };
              for (const w of ready) {
                _origClearTimeout(w.timer);
                try { w.resolve(snap); } catch {}
              }
            }
          }
        }
      };
    }

    function _wrappedRAF(cb) {
      _rafDriven = true;
      const vid = _nextHandle++;
      if (_rafPaused) {
        _pausedQueue.push({ id: vid, cb });
        return vid;
      }
      const origId = _origRAF(_makeWrappedCb(vid, cb));
      _pending.set(vid, { cb, origId });
      return vid;
    }

    function _wrappedCAF(vid) {
      const entry = _pending.get(vid);
      if (entry) {
        _pending.delete(vid);
        _origCAF(entry.origId);
        return;
      }
      for (let i = _pausedQueue.length - 1; i >= 0; i--) {
        if (_pausedQueue[i].id === vid) _pausedQueue.splice(i, 1);
      }
      _origCAF(vid);
    }

    Object.defineProperty(window, 'requestAnimationFrame', {
      value: _wrappedRAF,
      writable: false,
      configurable: false,
      enumerable: true,
    });

    Object.defineProperty(window, 'cancelAnimationFrame', {
      value: _wrappedCAF,
      writable: false,
      configurable: false,
      enumerable: true,
    });

    const _rafCtrl = Object.freeze({
      waitFrames(minFrames = 1, timeoutMs = 300) {
        if (_rafPaused) {
          return _OrigPromise.resolve({ paused: _rafPaused, frameCaptured: false, timedOut: false, rafDriven: _rafDriven });
        }
        const need = Math.max(1, Number(minFrames) || 1);
        const minWaitMs = Math.min(timeoutMs, Math.max(17, Math.round(need * 16.7)));
        if (!_rafDriven) {
          return new _OrigPromise((resolve) => {
            _origSetTimeout(() => {
              resolve({ paused: _rafPaused, frameCaptured: false, timedOut: false, rafDriven: _rafDriven });
            }, minWaitMs);
          });
        }
        return new _OrigPromise((resolve) => {
          const waiter = {
            resolve,
            remaining: need,
            startMs: _origPerfNow(),
            minWaitMs,
            lastTs: null,
            pauseOnComplete: false,
            timer: _origSetTimeout(() => {
              const idx = _postRenderWaiters.indexOf(waiter);
              if (idx >= 0) _postRenderWaiters.splice(idx, 1);
              resolve({ paused: _rafPaused, frameCaptured: false, timedOut: true, rafDriven: _rafDriven });
            }, timeoutMs),
          };
          _postRenderWaiters.push(waiter);
        });
      },
      captureAfterRender(timeoutMs = 2000, minFrames = 11) {
        if (_rafPaused) {
          return _OrigPromise.resolve(_freezeAndSnapshot(false, false));
        }
        const need = Math.max(2, Number(minFrames) || 2);
        const minWaitMs = Math.min(timeoutMs, Math.max(50, Math.round(need * 16.7)));
        if (!_rafDriven) {
          return new _OrigPromise((resolve) => {
            _origSetTimeout(() => {
              resolve(_freezeAndSnapshot(false, false));
            }, minWaitMs);
          });
        }
        return new _OrigPromise((resolve) => {
          const waiter = {
            resolve,
            remaining: need,
            startMs: _origPerfNow(),
            minWaitMs,
            lastTs: null,
            pauseOnComplete: true,
            timer: _origSetTimeout(() => {
              const idx = _postRenderWaiters.indexOf(waiter);
              if (idx >= 0) _postRenderWaiters.splice(idx, 1);
              resolve(_freezeAndSnapshot(false, true));
            }, timeoutMs),
          };
          _postRenderWaiters.push(waiter);
        });
      },
      measureFrames(durationMs = 850) {
        const dur = Math.min(5000, Math.max(50, Number(durationMs) || 850));
        const deltas = [];
        const startMs = _origPerfNow();
        const endMs = startMs + dur;
        let prev = startMs;
        let done = false;
        let rafId = 0;
        let timer = 0;
        return new _OrigPromise((resolve) => {
          const finish = () => {
            if (done) return;
            done = true;
            if (timer) _origClearTimeout(timer);
            if (rafId) { try { _origCAF(rafId); } catch {} }
            if (!deltas.length) {
              resolve({ frames: 0, avgMs: 0, fps: 0, p95Ms: 0, p99Ms: 0 });
              return;
            }
            const sorted = [...deltas].sort((a, b) => a - b);
            const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
            const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
            const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
            resolve({
              frames: deltas.length,
              avgMs: Number(avg.toFixed(2)),
              fps: Number((1000 / avg).toFixed(1)),
              p95Ms: Number(p95.toFixed(2)),
              p99Ms: Number(p99.toFixed(2)),
            });
          };
          timer = _origSetTimeout(finish, dur + 250);
          function step() {
            if (done) return;
            const now = _origPerfNow();
            const dt = now - prev;
            if (dt > 0 && dt < 500) deltas.push(dt);
            prev = now;
            if (now < endMs && !_rafPaused) {
              rafId = _origRAF(step);
            } else {
              finish();
            }
          }
          if (_rafPaused) finish();
          else rafId = _origRAF(step);
        });
      },
      resume() {
        _rafPaused = false;
        const queued = _pausedQueue.splice(0);
        for (const item of queued) {
          const origId = _origRAF(_makeWrappedCb(item.id, item.cb));
          _pending.set(item.id, { cb: item.cb, origId });
        }
        return true;
      },
    });
    Object.defineProperty(window, '__EVAL_RAF_CTRL__', {
      value: _rafCtrl,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  })();
`;

async function runDeterministicSeedTab(port, targetUrl, opts, seedOverride = null) {
  const targetInfo = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const cdp = new CDPClient(targetInfo.webSocketDebuggerUrl);
  await cdp.connect();
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: false,
    });
    const activeSeed = seedOverride !== null ? seedOverride : opts.seed;
    const seedUrl = `${targetUrl}?seed=${activeSeed}`;
    const loadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: seedUrl });
    await Promise.race([loadDone, sleep(15000)]);
    await sleep(900);

    const hasReplay = await evalJs(
      cdp,
      `Boolean(window.__FPS_REPLAY__ && typeof window.__FPS_REPLAY__.playTickLog === 'function' && typeof window.__FPS_REPLAY__.reset === 'function')`
    );

    if (hasReplay === true) {
      const bootState = await getFpsState(cdp);
      const tickActions = [
        { tick: 0, replaceKeys: true, keys: { KeyW: true } },
        { tick: 15, actions: ['jump'] },
        { tick: 16, keys: { KeyW: false } },
        { tick: 25, keys: { KeyD: true } },
        { tick: 35, keys: { KeyD: false }, slot: 1 },
        { tick: 36, actions: ['fire'], mouseLeft: true },
        { tick: 51, mouseLeft: false },
      ];
      const replayRes = await evalJs(
        cdp,
        `(() => {
          const r = window.__FPS_REPLAY__;
          const seed = ${JSON.stringify(activeSeed)};
          const actions = ${JSON.stringify(tickActions)};
          const initState = r.reset(seed, 'playing');
          const initTick = typeof r.getSimTick === 'function' ? r.getSimTick() : initState?.simTick;
          const postState = r.playTickLog(seed, actions, 60);
          const postTick = typeof r.getSimTick === 'function' ? r.getSimTick() : postState?.simTick;
          return { initState, initTick, postState, postTick };
        })()`
      );
      const initState = replayRes?.initState ?? null;
      const postState = replayRes?.postState ?? null;
      const initSnap = normalizeSeedSnap(initState);
      const postSnap = normalizeSeedSnap(postState);
      const guardsOk =
        !replayRes?.__evalError &&
        bootState &&
        !bootState.__evalError &&
        bootState.seed === activeSeed &&
        initState &&
        !initState.__evalError &&
        initState.seed === activeSeed &&
        postState &&
        !postState.__evalError &&
        postState.seed === activeSeed &&
        replayRes?.initTick === 0 &&
        replayRes?.postTick === 60 &&
        initSnap !== null &&
        postSnap !== null &&
        sha256Json(postSnap) !== sha256Json(initSnap);

      if (!guardsOk) {
        return {
          seedReported: null,
          hash: `INVALID_REPLAY_${crypto.randomBytes(8).toString('hex')}`,
          initSnap,
          postSnap,
        };
      }
      const combined = { initSnap, postSnap };
      return {
        seedReported: initState.seed,
        hash: sha256Json(combined),
        initSnap,
        postSnap,
      };
    }

    await clickPlayButton(cdp, opts.width, opts.height);
    const initState = await getFpsState(cdp);
    const initSnap = normalizeSeedSnap(initState);

    // Identical fixed CDP input sequence
    const cx = Math.floor(opts.width * 0.5);
    const cy = Math.floor(opts.height * 0.5);
    await keyDown(cdp, 'KeyW');
    await sleep(260);
    await keyUp(cdp, 'KeyW');
    await tapKey(cdp, 'Space', 60);
    await sleep(140);
    await keyDown(cdp, 'KeyD');
    await sleep(180);
    await keyUp(cdp, 'KeyD');
    await tapKey(cdp, 'Digit1');
    await sleep(80);
    await clickAt(cdp, cx, cy, 'left', 160);
    await sleep(180);

    const postState = await getFpsState(cdp);
    const postSnap = normalizeSeedSnap(postState);
    const combined = { initSnap, postSnap };
    return {
      seedReported: initState?.seed ?? null,
      hash: sha256Json(combined),
      initSnap,
      postSnap,
    };
  } finally {
    cdp.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${targetInfo.id}`).catch(() => {});
  }
}

async function runSuiteProbe(port, targetUrl, opts) {
  const targetInfo = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const cdp = new CDPClient(targetInfo.webSocketDebuggerUrl);
  await cdp.connect();
  const exceptions = [];
  const consoleErrors = [];
  const externalReqs = [];
  try {
    await cdp.send('Page.enable');
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: WEBGL_DIAG_INJECT_JS + '\n' + RAF_CTRL_INJECT_JS });
    attachWebglAndDiagnostics(cdp, exceptions, consoleErrors, externalReqs);

    const loadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: `${targetUrl}?seed=${opts.seed}` });
    await Promise.race([loadDone, sleep(15000)]);
    await sleep(opts.waitMs);

    await clickPlayButton(cdp, opts.width, opts.height);
    await keyDown(cdp, 'KeyW');
    await sleep(300);
    await keyUp(cdp, 'KeyW');
    await sleep(250);

    const st = await getFpsState(cdp);
    const domInfo = await evalJs(cdp, `(() => ({
      title: document.title,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      canvasCount: document.querySelectorAll('canvas').length,
      webglDiag: window.__WEBGL_DIAG__,
    }))()`);
    const perf = await measureFrameStats(cdp, 650);
    const shotPath = path.join(opts.outDir, 'suite_boot.png');
    await capturePng(cdp, shotPath);

    const shaderErrs = domInfo?.webglDiag?.shaderErrors || [];
    const linkErrs = domInfo?.webglDiag?.linkErrors || [];
    const ctxLost = Boolean(domInfo?.webglDiag?.contextLost);

    return {
      target: opts.target,
      biome: st?.biome ?? st?.sector ?? null,
      hasTelemetry: Boolean(st),
      platformsCount: Array.isArray(st?.platforms) ? st.platforms.length : 0,
      destructibleCoverCount: Array.isArray(st?.destructibleCover) ? st.destructibleCover.length : 0,
      puddlesCount: Array.isArray(st?.puddles) ? st.puddles.length : 0,
      exceptions,
      consoleErrors,
      shaderErrors: shaderErrs,
      linkErrors: linkErrs,
      webglContextLost: ctxLost,
      externalRequests: externalReqs,
      overflow: Boolean(domInfo?.overflow),
      canvasCount: domInfo?.canvasCount || 0,
      fps: perf?.fps || 0,
      shot: shotPath,
      bootPass:
        exceptions.length === 0 &&
        consoleErrors.length === 0 &&
        shaderErrs.length === 0 &&
        linkErrs.length === 0 &&
        !ctxLost &&
        !domInfo?.overflow &&
        (domInfo?.canvasCount || 0) >= 1 &&
        (!opts.strictOffline || externalReqs.length === 0),
    };
  } finally {
    cdp.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${targetInfo.id}`).catch(() => {});
  }
}

async function run() {
  const opts = parseArgs(process.argv);
  const absTarget = path.resolve(opts.target);
  const serveRoot = opts.serveRoot ? path.resolve(opts.serveRoot) : await detectServeRoot(absTarget);
  await fs.mkdir(opts.outDir, { recursive: true });

  const chromePath = await findBrowser();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kimi3d-track3-r2-'));
  const { server, baseUrl } = await startStaticServer(serveRoot);
  const relUrl = path.relative(serveRoot, absTarget).replaceAll('\\', '/');
  const targetUrl = `${baseUrl}/${relUrl}`;
  const { proc, port } = await launchChrome(chromePath, userDataDir);

  if (opts.suiteProbe) {
    try {
      const suiteRes = await runSuiteProbe(port, targetUrl, opts);
      const outJson = path.join(opts.outDir, 'suite_probe.json');
      await fs.writeFile(outJson, JSON.stringify(suiteRes, null, 2), 'utf8');
      console.log(JSON.stringify(suiteRes, null, 2));
      return;
    } finally {
      proc.kill();
      server.close();
      await sleep(120);
      await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }

  const report = {
    schema_version: 'track3_cdp_r2.v1',
    target: absTarget,
    url: targetUrl,
    seed: opts.seed,
    strictOffline: opts.strictOffline,
    l1_runtime: {},
    l2_playtest: {
      hasTelemetry: false,
      collision: {},
      arsenal: {},
      lifecycle: {},
    },
    r2_playtest: {
      biome: null,
      sectorsVisited: [],
      verticality: {},
      traversal: {},
      destructibleCover: {},
      conductivePuddles: {},
      opticPip: {},
      viewmodelsAndMods: {},
      navGridAi: {},
      bossWeakpoints: {},
      deterministicSeed: {},
      rlTrajectory: {},
      hudAudit: {},
      hudRectsPerShot: {},
      silhouetteProjections: {},
      restartR2: {},
      probes: {},
    },
    shots: {},
  };

  try {
    const targetInfo = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = new CDPClient(targetInfo.webSocketDebuggerUrl);
    await cdp.connect();

    const exceptions = [];
    const consoleErrors = [];
    const externalReqs = [];

    await cdp.send('Page.enable');
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width,
      height: opts.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: WEBGL_DIAG_INJECT_JS + '\n' + RAF_CTRL_INJECT_JS });
    attachWebglAndDiagnostics(cdp, exceptions, consoleErrors, externalReqs);

    const loadDone = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
    await cdp.send('Page.navigate', { url: targetUrl });
    await Promise.race([loadDone, sleep(15000)]);
    await sleep(opts.waitMs);
    const mainFrameId = await getMainFrameId(cdp);

    const domInfo = await evalJs(cdp, `(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      return {
        title: document.title,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        canvasCount: canvases.length,
        canvasSizes: canvases.map(c => [c.width, c.height]),
        webglDiag: window.__WEBGL_DIAG__,
        hasTelemetry: typeof window.__FPS_STATE__ === 'function',
      };
    })()`);

    // SHOT 1: Base Overview / Title Screen
    report.shots.shot_01_title_overview = await capturePng(cdp, path.join(opts.outDir, 'shot_01_title_overview.png'));

    await clickPlayButton(cdp, opts.width, opts.height);

    const initialState = await getFpsState(cdp);
    report.l2_playtest.hasTelemetry = Boolean(initialState);

    const cx = Math.floor(opts.width * 0.5);
    const cy = Math.floor(opts.height * 0.5);

    if (!initialState) {
      // ================================================================
      // BLACK-BOX FALLBACK MODE (for naive baselines without __FPS_STATE__)
      // ================================================================
      const perf = await measureFrameStats(cdp, 800);
      report.r2_playtest.hudAudit.combat = await probeHudDom(cdp, 'combat');

      report.r2_playtest.probes.moveBefore = await capturePng(cdp, path.join(opts.outDir, 'probe_move_before.png'));
      await keyDown(cdp, 'KeyW');
      await sleep(550);
      await keyUp(cdp, 'KeyW');
      report.r2_playtest.probes.moveAfter = await capturePng(cdp, path.join(opts.outDir, 'probe_move_after.png'));
      await clickAt(cdp, cx, cy, 'left', 120);
      await sleep(160);
      report.shots.shot_02_m4_combat = await capturePng(cdp, path.join(opts.outDir, 'shot_02_m4_combat.png'));

      await tapKey(cdp, 'Digit2');
      await keyDown(cdp, 'KeyD');
      await sleep(450);
      await keyUp(cdp, 'KeyD');
      await clickAt(cdp, cx, cy, 'left', 120);
      await sleep(160);
      report.shots.shot_03_shotgun_barrel_blast = await capturePng(cdp, path.join(opts.outDir, 'shot_03_shotgun_barrel_blast.png'));

      await tapKey(cdp, 'Digit3');
      report.r2_playtest.probes.adsBefore = await capturePng(cdp, path.join(opts.outDir, 'probe_ads_before.png'));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'right', clickCount: 1 });
      await sleep(220);
      report.r2_playtest.hudAudit.ads = await probeHudDom(cdp, 'ads');
      report.shots.shot_04_sniper_ads = await capturePng(cdp, path.join(opts.outDir, 'shot_04_sniper_ads.png'));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'right', clickCount: 1 });

      await keyDown(cdp, 'KeyA');
      await tapKey(cdp, 'Space', 80);
      await sleep(450);
      await keyUp(cdp, 'KeyA');
      await clickAt(cdp, cx, cy, 'left', 120);
      await sleep(200);
      report.shots.shot_05_perk_draft = await capturePng(cdp, path.join(opts.outDir, 'shot_05_perk_draft.png'));

      await tapKey(cdp, 'Digit4');
      await keyDown(cdp, 'KeyS');
      await sleep(450);
      await keyUp(cdp, 'KeyS');
      await clickAt(cdp, cx, cy, 'left', 120);
      await sleep(220);
      report.shots.shot_06_wave2_boss_action = await capturePng(cdp, path.join(opts.outDir, 'shot_06_wave2_boss_action.png'));
      report.shots.shot_07_vertical_mobility = await capturePng(cdp, path.join(opts.outDir, 'shot_07_vertical_mobility.png'));
      report.shots.shot_08_destruction_mods_puddle = await capturePng(cdp, path.join(opts.outDir, 'shot_08_destruction_mods_puddle.png'));

      report.l2_playtest.collision = { pass: false, reason: 'No telemetry / naive baseline' };
      report.l2_playtest.arsenal = { pass: false, reason: 'No telemetry / naive baseline' };
      report.l2_playtest.lifecycle = { pass: false, reason: 'No telemetry / naive baseline' };
      report.l1_runtime.combatPerf = perf;
    } else {
      // ================================================================
      // FULL EXTERNAL AUTONOMOUS PLAYTESTER BOT (R1 + R2 PROBES)
      // ================================================================
      const sectorsVisitedSet = new Set();
      const recordSector = (st) => {
        const b = st?.biome ?? st?.sector;
        if (typeof b === 'string' && b.length > 0) sectorsVisitedSet.add(b);
        if (Array.isArray(st?.sectorsVisited)) {
          for (const sv of st.sectorsVisited) if (typeof sv === 'string') sectorsVisitedSet.add(sv);
        }
      };
      recordSector(initialState);
      report.r2_playtest.biome = initialState.biome ?? initialState.sector ?? null;

      // Capture movement pixel-diff probe
      report.r2_playtest.probes.moveBefore = await capturePng(cdp, path.join(opts.outDir, 'probe_move_before.png'));

      // ----------------------------------------------------------------
      // TEST 1: 8-Direction + Multi-Floor Collision & Verticality Sampling
      // ----------------------------------------------------------------
      const dirs = [
        ['KeyW'],
        ['KeyW', 'KeyD'],
        ['KeyD'],
        ['KeyS', 'KeyD'],
        ['KeyS'],
        ['KeyS', 'KeyA'],
        ['KeyA'],
        ['KeyW', 'KeyA'],
      ];
      let totalDist = 0;
      let maxPenetration = 0;
      let penetratedObstacle = null;
      let anyNaN = false;
      let anyOutOfBounds = false;
      let anyFloorTunneling = false;
      let maxJumpY = initialState.player.y;
      let maxElevationY = initialState.player.elevationY ?? initialState.player.y;
      let sustainedAbove1_5Ms = 0;
      let prevX = initialState.player.x;
      let prevZ = initialState.player.z;
      let samples = 0;

      for (let dIdx = 0; dIdx < dirs.length; dIdx++) {
        const keys = dirs[dIdx];
        for (const k of keys) await keyDown(cdp, k);
        if (dIdx === 1 || dIdx === 5) await tapKey(cdp, 'Space', 60);
        for (let step = 0; step < 5; step++) {
          await sleep(45);
          const st = await getFpsState(cdp);
          if (!st) continue;
          recordSector(st);
          samples++;
          const col = computeExternalCollisionMetrics(st);
          if (!col.finite) anyNaN = true;
          if (col.outOfBounds) anyOutOfBounds = true;
          if (col.floorTunneled) anyFloorTunneling = true;
          if (col.maxPenetration > maxPenetration) {
            maxPenetration = col.maxPenetration;
            penetratedObstacle = col.penetratedObstacle;
          }
          if (st.player.y > maxJumpY) maxJumpY = st.player.y;
          const elev = st.player.elevationY ?? st.player.y;
          if (elev > maxElevationY) maxElevationY = elev;
          if (elev > 1.5) sustainedAbove1_5Ms += 45;
          totalDist += Math.hypot(st.player.x - prevX, st.player.z - prevZ);
          prevX = st.player.x;
          prevZ = st.player.z;
        }
        for (const k of keys) await keyUp(cdp, k);
        if (dIdx === 0) {
          report.r2_playtest.probes.moveAfter = await capturePng(cdp, path.join(opts.outDir, 'probe_move_after.png'));
        }
      }

      const collisionPass =
        !anyNaN &&
        !anyOutOfBounds &&
        maxPenetration <= 0.05 &&
        totalDist >= 3.5 &&
        maxJumpY >= initialState.player.y + 0.35;

      report.l2_playtest.collision = {
        samples,
        anyNaN,
        anyOutOfBounds,
        anyFloorTunneling,
        maxPenetration: Number(maxPenetration.toFixed(4)),
        penetratedObstacle,
        totalDistanceM: Number(totalDist.toFixed(2)),
        maxJumpHeightM: Number((maxJumpY - initialState.player.y).toFixed(2)),
        pass: collisionPass,
      };

      // ----------------------------------------------------------------
      // TEST 1B (R2): Traversal (Dash / Slide / Grapple / Parry) & Verticality
      // ----------------------------------------------------------------
      let st = await getFpsState(cdp);
      const ctrl = st?.controls || {};
      const dashKey = resolveKeyCode(ctrl.dashKey, 'KeyE');
      const slideKey = resolveKeyCode(ctrl.slideKey, 'KeyC');
      const grappleKey = resolveKeyCode(ctrl.grappleKey, 'KeyF');
      const parryKey = resolveKeyCode(ctrl.parryKey, 'KeyV');
      const scopeModeKey = resolveKeyCode(ctrl.scopeModeKey, 'KeyT');

      const seenStates = new Set();
      const dashCountBefore = st.player?.dashCount ?? 0;
      const slideCountBefore = st.player?.slideCount ?? 0;
      const grappleCountBefore = st.player?.grappleCount ?? 0;
      const parryCountBefore = st.player?.parryCount ?? 0;

      // Dash test (release KeyW right after dash trigger so normal walk cannot fake >= 1.5m dashDisp)
      await keyDown(cdp, 'KeyW');
      await sleep(30);
      st = await getFpsState(cdp);
      let dashStartX = st?.player?.x ?? 0;
      let dashStartZ = st?.player?.z ?? 0;
      await tapKey(cdp, dashKey, 65);
      await keyUp(cdp, 'KeyW');
      await sleep(160);
      st = await getFpsState(cdp);
      if (st?.player?.movementState) seenStates.add(st.player.movementState);
      if ((st?.player?.dashCount ?? 0) === dashCountBefore && dashKey !== 'ShiftLeft') {
        // Also try ShiftLeft tap in case Dash is bound to Shift tap
        await keyDown(cdp, 'KeyW');
        await sleep(30);
        st = await getFpsState(cdp);
        dashStartX = st?.player?.x ?? dashStartX;
        dashStartZ = st?.player?.z ?? dashStartZ;
        await tapKey(cdp, 'ShiftLeft', 55);
        await keyUp(cdp, 'KeyW');
        await sleep(160);
        st = await getFpsState(cdp);
        if (st?.player?.movementState) seenStates.add(st.player.movementState);
      }
      const dashDisp = Math.hypot((st?.player?.x ?? dashStartX) - dashStartX, (st?.player?.z ?? dashStartZ) - dashStartZ);
      const dashCountAfter = st?.player?.dashCount ?? 0;
      const dashTriggered = dashCountAfter > dashCountBefore;

      // Slide test (hold W + Shift, tap Slide key)
      const eyeYBeforeSlide = st?.player?.eyeY ?? 1.62;
      let minEyeYSlide = eyeYBeforeSlide;
      let maxSlideCount = st?.player?.slideCount ?? slideCountBefore;
      await keyDown(cdp, 'KeyW');
      await keyDown(cdp, 'ShiftLeft');
      await sleep(140);
      await keyDown(cdp, slideKey);
      for (let i = 0; i < 7; i++) {
        await sleep(50);
        const s2 = await getFpsState(cdp);
        if (!s2) continue;
        if (s2.player?.movementState) seenStates.add(s2.player.movementState);
        if ((s2.player?.slideCount ?? 0) > maxSlideCount) maxSlideCount = s2.player.slideCount;
        if ((s2.player?.eyeY ?? eyeYBeforeSlide) < minEyeYSlide) minEyeYSlide = s2.player.eyeY;
      }
      await keyUp(cdp, slideKey);
      await keyUp(cdp, 'ShiftLeft');
      await keyUp(cdp, 'KeyW');
      const slideTriggered = maxSlideCount > slideCountBefore;
      const eyeYDrop = Number((eyeYBeforeSlide - minEyeYSlide).toFixed(3));

      // Verticality + Grapple test (prioritize grappleAnchors at 4.5m..35m over closer platforms/ramps)
      st = await getFpsState(cdp);
      const anchors = Array.isArray(st.grappleAnchors) ? st.grappleAnchors : [];
      const qualifiedAnchors = anchors
        .map((a) => ({
          x: a.x, y: a.y, z: a.z, kind: 'anchor',
          dist: Math.hypot(a.x - st.player.x, a.z - st.player.z),
        }))
        .filter((a) => a.dist >= 4.5 && a.dist <= 35.0)
        .sort((a, b) => a.dist - b.dist);
      const fallbackAnchors = anchors
        .map((a) => ({
          x: a.x, y: a.y, z: a.z, kind: 'anchor',
          dist: Math.hypot(a.x - st.player.x, a.z - st.player.z),
        }))
        .sort((a, b) => b.dist - a.dist);
      const nonAnchorTargets = [
        ...((st.platforms || []).filter((p) => (p.maxY ?? p.y ?? 0) > 1.5).map((p) => ({
          x: ((p.minX ?? p.x ?? 0) + (p.maxX ?? p.x ?? 0)) * 0.5,
          y: p.maxY ?? p.y ?? 2.0,
          z: ((p.minZ ?? p.z ?? 0) + (p.maxZ ?? p.z ?? 0)) * 0.5,
          kind: 'platform',
        }))),
        ...((st.ramps || []).map((r) => ({ x: r.topX ?? r.x ?? 0, y: r.maxY ?? 2.2, z: r.topZ ?? r.z ?? 0, kind: 'ramp' }))),
      ].map((t) => ({ ...t, dist: Math.hypot(t.x - st.player.x, t.z - st.player.z) }))
       .sort((a, b) => a.dist - b.dist);
      const elevatedTargets = qualifiedAnchors.length > 0
        ? qualifiedAnchors
        : (fallbackAnchors.length > 0 ? fallbackAnchors : nonAnchorTargets);

      let grappleDisplacement = 0;
      let grappleTriggered = false;
      let shot07Captured = false;

      if (elevatedTargets.length > 0) {
        const gt = elevatedTargets[0];
        await aimAtPointViaMouse(cdp, opts.width, opts.height, st, gt.x, gt.y, gt.z);
        st = await getFpsState(cdp);
        const gx0 = st.player.x, gy0 = st.player.y, gz0 = st.player.z;
        await tapKey(cdp, grappleKey, 70);
        for (let i = 0; i < 12; i++) {
          await sleep(55);
          const gs = await getFpsState(cdp);
          if (!gs) continue;
          recordSector(gs);
          if (gs.player?.movementState) {
            seenStates.add(gs.player.movementState);
            if (gs.player.movementState === 'grapple') grappleTriggered = true;
          }
          if ((gs.player?.grappleCount ?? 0) > grappleCountBefore) grappleTriggered = true;
          const d3 = Math.hypot(gs.player.x - gx0, gs.player.y - gy0, gs.player.z - gz0);
          if (d3 > grappleDisplacement) grappleDisplacement = d3;
          const elev = gs.player.elevationY ?? gs.player.y;
          if (elev > maxElevationY) maxElevationY = elev;
          if (elev > 1.5) sustainedAbove1_5Ms += 55;
          const col = computeExternalCollisionMetrics(gs);
          if (!col.finite) anyNaN = true;
          if (col.floorTunneled) anyFloorTunneling = true;
          if (i === 5 && !shot07Captured) {
            report.shots.shot_07_vertical_mobility = await capturePng(cdp, path.join(opts.outDir, 'shot_07_vertical_mobility.png'));
            shot07Captured = true;
          }
        }
        // Also walk forward on elevated catwalk/ramp to verify sustained elevation & sector visit
        await keyDown(cdp, 'KeyW');
        for (let i = 0; i < 6; i++) {
          await sleep(60);
          const gs = await getFpsState(cdp);
          if (!gs) continue;
          recordSector(gs);
          const elev = gs.player.elevationY ?? gs.player.y;
          if (elev > maxElevationY) maxElevationY = elev;
          if (elev > 1.5) sustainedAbove1_5Ms += 60;
        }
        await keyUp(cdp, 'KeyW');
      }

      if (!shot07Captured) {
        report.shots.shot_07_vertical_mobility = await capturePng(cdp, path.join(opts.outDir, 'shot_07_vertical_mobility.png'));
        shot07Captured = true;
      }

      // Parry test
      let parryStateObserved = false;
      let parryActionSuccess = false;
      await tapKey(cdp, parryKey, 80);
      for (let i = 0; i < 5; i++) {
        await sleep(50);
        const ps = await getFpsState(cdp);
        if (!ps) continue;
        if (ps.player?.movementState === 'parry' || ps.player?.parryActive) parryStateObserved = true;
        if ((ps.player?.parryCount ?? 0) > parryCountBefore) parryStateObserved = true;
        if ((ps.player?.parriedCount ?? 0) > 0 || (ps.player?.reflectedCount ?? 0) > 0 || ps.player?.parrySuccess) {
          parryActionSuccess = true;
        }
      }

      const platformsPresent =
        (Array.isArray(initialState.platforms) ? initialState.platforms.length : 0) +
        (Array.isArray(initialState.ramps) ? initialState.ramps.length : 0) +
        (Array.isArray(initialState.obstacles) ? initialState.obstacles.filter((o) => o.walkable || o.isRamp).length : 0);

      report.r2_playtest.verticality = {
        maxElevationY: Number(maxElevationY.toFixed(3)),
        sustainedAbove1_5Ms,
        floorTunneled: anyFloorTunneling,
        platformsPresent,
        pass: platformsPresent > 0 && maxElevationY > 1.5 && sustainedAbove1_5Ms >= 250 && !anyFloorTunneling,
      };
      report.r2_playtest.traversal = {
        dashTriggered,
        dashCountDelta: dashCountAfter - dashCountBefore,
        dashDisp: Number(dashDisp.toFixed(2)),
        slideTriggered,
        slideCountDelta: maxSlideCount - slideCountBefore,
        eyeYDrop,
        grappleTriggered,
        grappleDisplacement: Number(grappleDisplacement.toFixed(2)),
        parryStateObserved,
        parryActionSuccess,
        movementStatesSeen: Array.from(seenStates),
        dashSlidePass: dashTriggered && dashDisp >= 1.5 && slideTriggered && eyeYDrop >= 0.35,
        grapplePass: grappleTriggered && grappleDisplacement >= 4.0,
        parryPass: parryStateObserved,
      };

      // ----------------------------------------------------------------
      // TEST 2: Full 4-Weapon Arsenal, Dual-Arm Viewmodels, 3D PiP Scope & Zero HUD Bleed
      // ----------------------------------------------------------------
      const weaponLog = {};
      const slotArmChecks = {};
      const checkSlotArms = (stateObj, slotNum) => {
        const w = (stateObj?.weapons || []).find((x) => x.slot === slotNum);
        const vm = stateObj?.viewmodel;
        const leftOk = Boolean(w?.dualArmsVisible ?? w?.leftArmVisible ?? vm?.leftArmVisible ?? vm?.dualArmsVisible);
        const rightOk = Boolean(w?.dualArmsVisible ?? w?.rightArmVisible ?? vm?.rightArmVisible ?? vm?.dualArmsVisible);
        slotArmChecks[slotNum] = {
          present: Boolean(w),
          dualArmsTelemetryPresent: (w?.dualArmsVisible !== undefined || vm?.dualArmsVisible !== undefined || (vm?.leftArmVisible !== undefined && vm?.rightArmVisible !== undefined)),
          dualArmsVisible: leftOk && rightOk,
        };
      };

      // Weapon 1: M4A1 Rifle + Reload test
      await tapKey(cdp, 'Digit1');
      await sleep(160);
      st = await getFpsState(cdp);
      checkSlotArms(st, 1);
      const m4Before = st.weapons.find((w) => w.slot === 1)?.ammo ?? -1;
      await clickAt(cdp, cx, cy, 'left', 260);
      await sleep(120);
      st = await getFpsState(cdp);
      const m4AfterFire = st.weapons.find((w) => w.slot === 1)?.ammo ?? -1;
      await tapKey(cdp, 'KeyR');
      const reloadWaitMs = Math.round(((st.weapons.find((w) => w.slot === 1)?.reloadSec ?? 1.4) + 0.45) * 1000);
      await sleep(reloadWaitMs);
      st = await getFpsState(cdp);
      const m4AfterReload = st.weapons.find((w) => w.slot === 1)?.ammo ?? -1;
      const m4Mag = st.weapons.find((w) => w.slot === 1)?.magSize ?? 30;
      weaponLog.m4 = {
        switched: st.activeWeaponSlot === 1,
        ammoBefore: m4Before,
        ammoAfterFire: m4AfterFire,
        ammoAfterReload: m4AfterReload,
        fired: m4AfterFire < m4Before,
        reloaded: m4AfterReload === m4Mag,
      };

      // Weapon 2: M870 Shotgun + Explosive Red Barrel Detonation!
      await tapKey(cdp, 'Digit2');
      await sleep(180);
      st = await getFpsState(cdp);
      checkSlotArms(st, 2);
      const sgBefore = st.weapons.find((w) => w.slot === 2)?.ammo ?? -1;
      let barrelExploded = false;
      let shot03Captured = false;

      const intactBarrels = (st.barrels || []).filter((b) => !b.exploded);
      intactBarrels.sort((a, b) => {
        const la = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, a.x, a.y + 0.55, a.z, st.obstacles) ? 0 : 100;
        const lb = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, b.x, b.y + 0.55, b.z, st.obstacles) ? 0 : 100;
        const da = Math.hypot(a.x - st.player.x, a.z - st.player.z) + la;
        const db = Math.hypot(b.x - st.player.x, b.z - st.player.z) + lb;
        return da - db;
      });

      if (intactBarrels.length > 0) {
        const targetBarrel = intactBarrels[0];
        for (let attempt = 0; attempt < 5; attempt++) {
          st = await getFpsState(cdp);
          const curBarrel = (st.barrels || []).find((b) => b.id === targetBarrel.id);
          if (!curBarrel || curBarrel.exploded) {
            barrelExploded = true;
            break;
          }
          if (!hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, curBarrel.x, curBarrel.y + 0.55, curBarrel.z, st.obstacles)) {
            await keyDown(cdp, attempt % 2 === 0 ? 'KeyD' : 'KeyW');
            await sleep(320);
            await keyUp(cdp, attempt % 2 === 0 ? 'KeyD' : 'KeyW');
            st = await getFpsState(cdp);
          }
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curBarrel.x, curBarrel.y + 0.55, curBarrel.z);
          await sleep(40);
          st = await getFpsState(cdp);
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curBarrel.x, curBarrel.y + 0.55, curBarrel.z);
          await clickAt(cdp, cx, cy, 'left', 70);
          await sleep(80);
          st = await getFpsState(cdp);
          const afterB = (st.barrels || []).find((b) => b.id === targetBarrel.id);
          if (afterB && afterB.exploded) {
            barrelExploded = true;
            report.shots.shot_03_shotgun_barrel_blast = await capturePng(cdp, path.join(opts.outDir, 'shot_03_shotgun_barrel_blast.png'));
            shot03Captured = true;
            break;
          }
          await sleep(550);
        }
      } else {
        await clickAt(cdp, cx, cy, 'left', 80);
      }

      if (!shot03Captured) {
        await clickAt(cdp, cx, cy, 'left', 80);
        await sleep(80);
        report.shots.shot_03_shotgun_barrel_blast = await capturePng(cdp, path.join(opts.outDir, 'shot_03_shotgun_barrel_blast.png'));
      }
      st = await getFpsState(cdp);
      const sgAfter = st.weapons.find((w) => w.slot === 2)?.ammo ?? -1;
      weaponLog.shotgun = {
        switched: st.activeWeaponSlot === 2,
        ammoBefore: sgBefore,
        ammoAfterFire: sgAfter,
        fired: sgAfter < sgBefore,
        barrelExploded,
      };

      // Weapon 3: Rail-AWP Sniper + True 3D PiP Scope + Vision Mode Toggle + Zero HUD Bleed
      await tapKey(cdp, 'Digit3');
      await sleep(180);
      st = await getFpsState(cdp);
      checkSlotArms(st, 3);
      const sniperBefore = st.weapons.find((w) => w.slot === 3)?.ammo ?? -1;
      const baseFov = st.player.fov;

      const aliveForAds = (st.enemies || []).filter((e) => e.alive);
      if (aliveForAds.length > 0) {
        aliveForAds.sort((a, b) => {
          const la = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, a.x, a.headY, a.z, st.obstacles) ? 0 : 100;
          const lb = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, b.x, b.headY, b.z, st.obstacles) ? 0 : 100;
          return (Math.hypot(a.x - st.player.x, a.z - st.player.z) + la) - (Math.hypot(b.x - st.player.x, b.z - st.player.z) + lb);
        });
        const t = aliveForAds[0];
        await aimAtPointViaMouse(cdp, opts.width, opts.height, st, t.x, t.headY, t.z);
        await sleep(50);
      }

      report.r2_playtest.probes.adsBefore = await capturePng(cdp, path.join(opts.outDir, 'probe_ads_before.png'));

      // Hold Right-Click for ADS
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'right', buttons: 2, clickCount: 1 });
      await sleep(340);
      st = await getFpsState(cdp);
      const adsFov = st.player.fov;
      const adsHudAudit = await probeHudDom(cdp, 'ads');
      report.r2_playtest.hudAudit.ads = adsHudAudit;

      const opticSnap = st.optic || null;
      const pipActive = Boolean(opticSnap?.pipActive ?? st.sniperPipActive);
      const renderTargetActive = Boolean(opticSnap?.renderTargetActive);
      const weaponRigVisibleInAds = opticSnap ? opticSnap.weaponRigVisible === true : false;
      const modeBeforeToggle = opticSnap?.mode ?? opticSnap?.visionMode ?? st.scopeVisionMode ?? null;

      report.r2_playtest.probes.adsVisionBefore = await capturePng(cdp, path.join(opts.outDir, 'probe_ads_vision_before.png'));
      await tapKey(cdp, scopeModeKey, 60);
      await sleep(160);
      const stAfterToggle = await getFpsState(cdp);
      const modeAfterToggle = stAfterToggle?.optic?.mode ?? stAfterToggle?.optic?.visionMode ?? stAfterToggle?.scopeVisionMode ?? null;
      const visionToggleWorked = modeBeforeToggle !== null && modeAfterToggle !== null && modeAfterToggle !== modeBeforeToggle;

      report.shots.shot_04_sniper_ads = await capturePng(cdp, path.join(opts.outDir, 'shot_04_sniper_ads.png'));
      report.r2_playtest.probes.adsVisionAfter = report.shots.shot_04_sniper_ads;

      // Fire rail sniper while zoomed!
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 3, clickCount: 1 });
      await sleep(70);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 2, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'right', buttons: 0, clickCount: 1 });
      await sleep(260);
      st = await getFpsState(cdp);
      const sniperAfter = st.weapons.find((w) => w.slot === 3)?.ammo ?? -1;
      const postAdsFov = st.player.fov;
      weaponLog.sniper = {
        switched: st.activeWeaponSlot === 3,
        baseFov: Number(baseFov.toFixed(1)),
        adsFov: Number(adsFov.toFixed(1)),
        postAdsFov: Number(postAdsFov.toFixed(1)),
        adsZoomWorks: adsFov < baseFov - 15 && postAdsFov > adsFov + 10,
        ammoBefore: sniperBefore,
        ammoAfterFire: sniperAfter,
        fired: sniperAfter < sniperBefore,
      };
      report.r2_playtest.opticPip = {
        opticTelemetryPresent: Boolean(opticSnap),
        pipActive,
        renderTargetActive,
        weaponRigVisibleInAds,
        modeBeforeToggle,
        modeAfterToggle,
        visionToggleWorked,
        adsBleedCount: adsHudAudit?.adsBleedCount ?? 99,
        pass: pipActive && renderTargetActive && weaponRigVisibleInAds && visionToggleWorked,
      };

      // Weapon 4: M32 Grenade Launcher
      await tapKey(cdp, 'Digit4');
      await sleep(180);
      st = await getFpsState(cdp);
      checkSlotArms(st, 4);
      const glBefore = st.weapons.find((w) => w.slot === 4)?.ammo ?? -1;
      await clickAt(cdp, cx, cy, 'left', 80);
      await sleep(100);
      st = await getFpsState(cdp);
      const glAfter = st.weapons.find((w) => w.slot === 4)?.ammo ?? -1;
      const glProjSeen = (st.projectilesCount || 0) > 0 || glAfter < glBefore;
      weaponLog.launcher = {
        switched: st.activeWeaponSlot === 4,
        ammoBefore: glBefore,
        ammoAfterFire: glAfter,
        fired: glAfter < glBefore,
        projectileOrBlast: glProjSeen,
      };

      const arsenalPass =
        weaponLog.m4.switched && weaponLog.m4.fired && weaponLog.m4.reloaded &&
        weaponLog.shotgun.switched && weaponLog.shotgun.fired && weaponLog.shotgun.barrelExploded &&
        weaponLog.sniper.switched && weaponLog.sniper.fired && weaponLog.sniper.adsZoomWorks &&
        weaponLog.launcher.switched && weaponLog.launcher.fired;

      // Optional Objective Check (v5+): Security Uplink Relays
      let relayTest = { present: false, destroyedCount: 0, pass: true };
      st = await getFpsState(cdp);
      const intactRelays = (st.relays || []).filter((r) => !r.destroyed);
      if (intactRelays.length > 0) {
        relayTest.present = true;
        await tapKey(cdp, 'Digit1');
        await sleep(140);
        intactRelays.sort((a, b) => {
          const la = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, a.x, a.y + 1.8, a.z, st.obstacles) ? 0 : 100;
          const lb = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, b.x, b.y + 1.8, b.z, st.obstacles) ? 0 : 100;
          return (Math.hypot(a.x - st.player.x, a.z - st.player.z) + la) - (Math.hypot(b.x - st.player.x, b.z - st.player.z) + lb);
        });
        const targetRelay = intactRelays[0];
        for (let attempt = 0; attempt < 6; attempt++) {
          st = await getFpsState(cdp);
          const curR = (st.relays || []).find((r) => r.id === targetRelay.id);
          if (!curR || curR.destroyed) break;
          if (!hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, curR.x, curR.y + 1.8, curR.z, st.obstacles)) {
            await keyDown(cdp, attempt % 2 === 0 ? 'KeyA' : 'KeyW');
            await sleep(280);
            await keyUp(cdp, attempt % 2 === 0 ? 'KeyA' : 'KeyW');
            st = await getFpsState(cdp);
          }
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curR.x, curR.y + 1.8, curR.z);
          st = await getFpsState(cdp);
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curR.x, curR.y + 1.8, curR.z);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
          await sleep(340);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
        }
        st = await getFpsState(cdp);
        relayTest.destroyedCount = st.relaysDestroyed || (st.relays || []).filter((r) => r.destroyed).length;
        relayTest.pass = relayTest.destroyedCount >= 1;
      }

      report.l2_playtest.arsenal = {
        ...weaponLog,
        relayObjective: relayTest,
        pass: arsenalPass && relayTest.pass,
      };

      // ----------------------------------------------------------------
      // TEST 2B (R2): Destructible Cover (LOS flip) & Conductive Puddles
      // ----------------------------------------------------------------
      await tapKey(cdp, 'Digit1');
      await sleep(140);
      st = await getFpsState(cdp);

      // Destructible Cover probe
      const covers = Array.isArray(st.destructibleCover) ? st.destructibleCover.filter((c) => !c.destroyed) : [];
      let coverResult = { present: covers.length > 0, destroyed: false, obstacleRemoved: false, losFlippedTrue: false, pass: false };
      if (covers.length > 0) {
        covers.sort((a, b) => Math.hypot(a.x - st.player.x, a.z - st.player.z) - Math.hypot(b.x - st.player.x, b.z - st.player.z));
        const cov = covers[0];
        const dx = cov.x - st.player.x;
        const dz = cov.z - st.player.z;
        const dlen = Math.hypot(dx, dz) || 1;
        const behindX = cov.x + (dx / dlen) * 2.0;
        const behindZ = cov.z + (dz / dlen) * 2.0;
        const matchedObs = (st.obstacles || []).find((o) => o.id === cov.obstacleId && !o.destroyed);
        const behindY = (matchedObs && Number.isFinite(matchedObs.minY) && Number.isFinite(matchedObs.maxY))
          ? (matchedObs.minY + matchedObs.maxY) * 0.5
          : (cov.y ?? 0.6);

        const losBefore = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, behindX, behindY, behindZ, st.obstacles);
        const obsCountBefore = (st.obstacles || []).filter((o) => o.id === cov.obstacleId && !o.destroyed).length;

        for (let attempt = 0; attempt < 8; attempt++) {
          st = await getFpsState(cdp);
          const curCov = (st.destructibleCover || []).find((c) => c.id === cov.id);
          if (!curCov || curCov.destroyed) break;
          const curObs = (st.obstacles || []).find((o) => o.id === cov.obstacleId && !o.destroyed);
          const aimCovY = (curObs && Number.isFinite(curObs.minY) && Number.isFinite(curObs.maxY))
            ? (curObs.minY + curObs.maxY) * 0.5
            : (curCov.y ?? behindY);
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curCov.x, aimCovY, curCov.z);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
          await sleep(280);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
        }
        st = await getFpsState(cdp);
        const curCovAfter = (st.destructibleCover || []).find((c) => c.id === cov.id);
        const destroyed = Boolean(curCovAfter?.destroyed);
        const obsStillActive = (st.obstacles || []).some((o) => o.id === cov.obstacleId && !o.destroyed);
        const obstacleRemoved = obsCountBefore > 0 ? !obsStillActive : destroyed;
        const losAfter = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, behindX, behindY, behindZ, st.obstacles);
        coverResult = {
          present: true,
          coverId: cov.id,
          losBefore,
          losAfter,
          destroyed,
          obstacleRemoved,
          losFlippedTrue: !losBefore && losAfter,
          pass: destroyed && obstacleRemoved && (!losBefore && losAfter),
        };
      }
      report.r2_playtest.destructibleCover = coverResult;

      // Conductive Puddles probe
      st = await getFpsState(cdp);
      const puddles = Array.isArray(st.puddles) ? st.puddles : [];
      let puddleResult = { present: puddles.length > 0, electrified: false, shockDamageApplied: false, pass: false };
      if (puddles.length > 0) {
        // Pick puddle nearest to an alive enemy if possible
        const aliveE = (st.enemies || []).filter((e) => e.alive);
        let chosenPuddle = puddles[0];
        let nearEnemy = null;
        for (const pd of puddles) {
          const cand = aliveE.find((e) => Math.hypot(e.x - pd.x, e.z - pd.z) <= (pd.radius || 3) + 2.0);
          if (cand) { chosenPuddle = pd; nearEnemy = cand; break; }
        }
        const enemyHpBefore = nearEnemy ? nearEnemy.hp : null;
        const shockBefore = st.shockDamageDealt ?? 0;

        // Shoot Rail-AWP or EMP/M32/M4 at puddle center
        await tapKey(cdp, 'Digit3');
        await sleep(140);
        st = await getFpsState(cdp);
        await aimAtPointViaMouse(cdp, opts.width, opts.height, st, chosenPuddle.x, chosenPuddle.y ?? 0.05, chosenPuddle.z);
        await clickAt(cdp, cx, cy, 'left', 90);
        await sleep(220);

        st = await getFpsState(cdp);
        const pdAfter = (st.puddles || []).find((p) => p.id === chosenPuddle.id);
        const electrified = Boolean(pdAfter?.electrified);
        const enemyAfter = nearEnemy ? (st.enemies || []).find((e) => e.id === nearEnemy.id) : null;
        const shockDamageApplied =
          (st.shockDamageDealt ?? 0) > shockBefore ||
          (enemyHpBefore !== null && enemyAfter && (enemyAfter.hp < enemyHpBefore || !enemyAfter.alive));
        puddleResult = {
          present: true,
          puddleId: chosenPuddle.id,
          electrified,
          shockDamageApplied: Boolean(shockDamageApplied),
          pass: electrified && Boolean(shockDamageApplied),
        };
      }
      report.r2_playtest.conductivePuddles = puddleResult;
      report.shots.shot_08_destruction_mods_puddle = await capturePng(cdp, path.join(opts.outDir, 'shot_08_destruction_mods_puddle.png'));

      // ----------------------------------------------------------------
      // TEST 3: Autonomous Combat -> Wave 1 Clear -> Perk Draft ->
      //         3D Mods + NavGrid AI + Wave 3 Boss Weakpoints -> Clean Restart
      // ----------------------------------------------------------------
      await tapKey(cdp, 'Digit1');
      await sleep(160);

      const combatPerf = await measureFrameStats(cdp, 900);
      report.l1_runtime.combatPerf = combatPerf;
      report.r2_playtest.hudAudit.combat = await probeHudDom(cdp, 'combat');

      let shot02Captured = false;
      let wave1Cleared = false;
      let perkDraftSeen = false;
      let perkChoicesCount = 0;
      let perkSelected = null;
      let statsMutated = false;
      let wave2Spawned = false;
      let wave3BossReached = false;
      let shot06Captured = false;
      let maxKillsSeen = 0;
      let maxWaveSeen = 1;

      // NavGrid stall tracking
      const prevEnemyPos = new Map();
      let enemyMotionSamples = 0;
      let enemyStalledSamples = 0;
      const aiStatesSeen = new Set();

      // Boss weakpoint tracking
      let bossWeakpointsPresent = false;
      let bossWeakpointCount = 0;
      let bossWeakpointDestroyed = false;
      let bossSalvoMutated = false;
      let initialBossSalvoSig = null;

      const combatStart = Date.now();
      const maxDeadline = combatStart + opts.maxCombatSec * 1000;
      let moveToggle = 0;

      while (Date.now() < maxDeadline) {
        st = await getFpsState(cdp);
        if (!st) break;
        recordSector(st);
        if (st.kills > maxKillsSeen) maxKillsSeen = st.kills;
        if (st.wave > maxWaveSeen) maxWaveSeen = st.wave;
        if (st.phase === 'gameover' || st.phase === 'victory') break;

        // Track NavGrid enemy motion & AI states
        for (const e of st.enemies || []) {
          if (e.aiState) aiStatesSeen.add(e.aiState);
          if (!e.alive) continue;
          const distP = Math.hypot(e.x - st.player.x, e.z - st.player.z);
          const prev = prevEnemyPos.get(e.id);
          if (prev && distP > 3.5) {
            enemyMotionSamples++;
            if (Math.hypot(e.x - prev.x, e.z - prev.z) < 0.03) enemyStalledSamples++;
          }
          prevEnemyPos.set(e.id, { x: e.x, z: e.z });
        }

        if (st.phase === 'perk') {
          if (!wave1Cleared && st.wave >= 1) wave1Cleared = true;
          if (!perkDraftSeen) {
            perkDraftSeen = true;
            perkChoicesCount = (st.perkChoices || []).length;
            await sleep(220);
            report.shots.shot_05_perk_draft = await capturePng(cdp, path.join(opts.outDir, 'shot_05_perk_draft.png'));
          }

          const statsBefore = JSON.stringify(st.player.stats || {});
          const perksBefore = (st.player.activePerks || []).length;
          const cardPos =
            (await findPreferredPerkCard(cdp, st.perkChoices)) ||
            (await getElementCenter(cdp, '.perk-card')) ||
            (await getElementCenter(cdp, '[data-perk-index="0"]'));
          if (cardPos) {
            await clickAt(cdp, cardPos.x, cardPos.y);
            await sleep(420);
            const afterPick = await getFpsState(cdp);
            if (afterPick) {
              recordSector(afterPick);
              const statsAfter = JSON.stringify(afterPick.player.stats || {});
              const perksAfter = (afterPick.player.activePerks || []).length;
              if (!perkSelected) {
                perkSelected = (afterPick.player.activePerks || []).slice(-1)[0] || 'selected';
                statsMutated = (statsAfter !== statsBefore) || (perksAfter > perksBefore);
              }
              if (afterPick.wave >= 2 && afterPick.phase === 'playing' && (afterPick.enemies || []).some((e) => e.alive)) {
                wave2Spawned = true;
              }
              if (afterPick.wave >= 3 && (afterPick.enemies || []).some((e) => e.alive && e.isBoss)) {
                wave3BossReached = true;
              }
            }
          }
          continue;
        }

        const alive = (st.enemies || []).filter((e) => e.alive);
        if (alive.length === 0) {
          await sleep(180);
          continue;
        }

        // Check Boss weakpoints if Boss is active (NO weakpoint-array fallback!)
        if (Array.isArray(st.bossWeakpoints) && st.bossWeakpoints.length > 0) {
          bossWeakpointsPresent = true;
          bossWeakpointCount = Math.max(bossWeakpointCount, st.bossWeakpoints.length);
          const anyBroken = st.bossWeakpoints.some((w) => w.destroyed);
          if (anyBroken) bossWeakpointDestroyed = true;

          const bossObj = (st.enemies || []).find((e) => e.isBoss);
          const explicitPattern = st.bossSalvoPattern ?? bossObj?.salvoPattern ?? null;
          const salvoTelemetry = {
            pattern: explicitPattern,
            salvoCount: st.bossSalvoCount ?? bossObj?.salvoCount ?? st.bossProjectilesPerSalvo ?? null,
            salvoRate: st.bossSalvoRate ?? bossObj?.salvoRate ?? bossObj?.fireInt ?? null,
            salvoType: st.bossSalvoType ?? bossObj?.salvoType ?? null,
          };
          const hasExplicitTelemetry = Object.values(salvoTelemetry).some((v) => v !== null && v !== undefined);
          if (hasExplicitTelemetry) {
            const salvoSig = JSON.stringify(salvoTelemetry);
            if (initialBossSalvoSig === null) {
              initialBossSalvoSig = salvoSig;
            } else if (anyBroken && salvoSig !== initialBossSalvoSig) {
              bossSalvoMutated = true;
            }
          }
        }

        alive.sort((a, b) => {
          const bossBiasA = a.isBoss ? -50 : 0;
          const bossBiasB = b.isBoss ? -50 : 0;
          const losA = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, a.x, a.headY, a.z, st.obstacles) ? 0 : 80;
          const losB = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, b.x, b.headY, b.z, st.obstacles) ? 0 : 80;
          const da = Math.hypot(a.x - st.player.x, a.z - st.player.z) + losA + bossBiasA;
          const db = Math.hypot(b.x - st.player.x, b.z - st.player.z) + losB + bossBiasB;
          return da - db;
        });

        const target = alive[0];
        let aimX = target.x, aimY = target.headY, aimZ = target.z;
        // Aim at intact Boss weakpoint if Boss is target!
        if (target.isBoss && Array.isArray(st.bossWeakpoints)) {
          const intactWp = st.bossWeakpoints.find((w) => !w.destroyed && Number.isFinite(w.x));
          if (intactWp) {
            aimX = intactWp.x;
            aimY = intactWp.y;
            aimZ = intactWp.z;
          }
        }

        const hasLos = hasLineOfSight(st.player.x, st.player.eyeY, st.player.z, aimX, aimY, aimZ, st.obstacles);
        const activeWep = st.weapons.find((w) => w.slot === st.activeWeaponSlot);
        if (activeWep && activeWep.ammo <= 0 && !activeWep.reloading) {
          await tapKey(cdp, 'KeyR');
          await sleep(220);
        }

        if (!hasLos) {
          const strafeKey = moveToggle % 3 === 0 ? 'KeyD' : moveToggle % 3 === 1 ? 'KeyW' : 'KeyA';
          moveToggle++;
          await keyDown(cdp, strafeKey);
          await sleep(280);
          await keyUp(cdp, strafeKey);
          continue;
        }

        await aimAtPointViaMouse(cdp, opts.width, opts.height, st, aimX, aimY, aimZ);
        await evalJs(cdp, `window.__EVAL_RAF_CTRL__ ? window.__EVAL_RAF_CTRL__.waitFrames(1, 150) : null`).catch(() => null);
        st = await getFpsState(cdp);
        const curT = (st.enemies || []).find((e) => e.id === target.id && e.alive);
        if (curT) {
          let curAimX = curT.x, curAimY = curT.headY, curAimZ = curT.z;
          if (curT.isBoss && Array.isArray(st.bossWeakpoints)) {
            const intactWp = st.bossWeakpoints.find((w) => !w.destroyed && Number.isFinite(w.x));
            if (intactWp) { curAimX = intactWp.x; curAimY = intactWp.y; curAimZ = intactWp.z; }
          }
          await aimAtPointViaMouse(cdp, opts.width, opts.height, st, curAimX, curAimY, curAimZ);
        }

        const wantShot02 = !shot02Captured && st.activeWeaponSlot === 1;
        const wantShot06 = !shot06Captured && (wave3BossReached || (wave2Spawned && (Date.now() - combatStart > (opts.maxCombatSec - 7) * 1000)));

        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
        await sleep(wantShot02 ? 75 : 160);

        if (wantShot02) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
          if ((st?.enemies || []).some((e) => e.alive)) {
            const cap02 = await captureSynchronizedShot(cdp, path.join(opts.outDir, 'shot_02_m4_combat.png'), opts.width, opts.height, mainFrameId);
            const proj02 = projectEnemiesToScreen(cap02.stPre, cap02.width, cap02.height, cap02.hudRects, cap02.stPost, cap02.frameCaptured);
            report.shots.shot_02_m4_combat = cap02.shotPath;
            report.r2_playtest.hudRectsPerShot.shot_02 = cap02.hudRects;
            report.r2_playtest.silhouetteProjections.shot_02 = proj02;
            const capAlive = ((cap02.stPost || cap02.stPre)?.enemies || []).some((e) => e.alive);
            if (proj02.length > 0 || !capAlive || (Date.now() - combatStart > (opts.maxCombatSec - 5) * 1000)) {
              shot02Captured = true;
            }
          }
        } else if (wantShot06) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
          const cap06 = await captureSynchronizedShot(cdp, path.join(opts.outDir, 'shot_06_wave2_boss_action.png'), opts.width, opts.height, mainFrameId);
          const proj06 = projectEnemiesToScreen(cap06.stPre, cap06.width, cap06.height, cap06.hudRects, cap06.stPost, cap06.frameCaptured);
          report.shots.shot_06_wave2_boss_action = cap06.shotPath;
          report.r2_playtest.hudRectsPerShot.shot_06 = cap06.hudRects;
          report.r2_playtest.silhouetteProjections.shot_06 = proj06;
          report.r2_playtest.hudAudit.boss = await probeHudDom(cdp, 'boss');
          if (proj06.length > 0 || (Date.now() - combatStart > (opts.maxCombatSec - 4) * 1000)) {
            shot06Captured = true;
          } else {
            // Boss too close / viewport-clipped: step back to obtain clean full-hull framing
            await keyDown(cdp, 'KeyS');
            await sleep(340);
            await keyUp(cdp, 'KeyS');
          }
        } else {
          await sleep(160);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
        }

        if (wave3BossReached && shot06Captured && (!bossWeakpointsPresent || bossWeakpointDestroyed)) {
          await sleep(250);
          break;
        }
      }

      if (!shot02Captured) {
        const cap02 = await captureSynchronizedShot(cdp, path.join(opts.outDir, 'shot_02_m4_combat.png'), opts.width, opts.height, mainFrameId);
        report.shots.shot_02_m4_combat = cap02.shotPath;
        report.r2_playtest.hudRectsPerShot.shot_02 = cap02.hudRects;
        report.r2_playtest.silhouetteProjections.shot_02 = projectEnemiesToScreen(cap02.stPre, cap02.width, cap02.height, cap02.hudRects, cap02.stPost, cap02.frameCaptured);
      }
      if (!shot06Captured) {
        const cap06 = await captureSynchronizedShot(cdp, path.join(opts.outDir, 'shot_06_wave2_boss_action.png'), opts.width, opts.height, mainFrameId);
        report.shots.shot_06_wave2_boss_action = cap06.shotPath;
        report.r2_playtest.hudRectsPerShot.shot_06 = cap06.hudRects;
        report.r2_playtest.silhouetteProjections.shot_06 = projectEnemiesToScreen(cap06.stPre, cap06.width, cap06.height, cap06.hudRects, cap06.stPost, cap06.frameCaptured);
      }
      if (!report.shots.shot_05_perk_draft) {
        report.shots.shot_05_perk_draft = await capturePng(cdp, path.join(opts.outDir, 'shot_05_perk_draft.png'));
      }

      // Check 3D weapon mods + RL trajectory before restart!
      st = await getFpsState(cdp);
      recordSector(st);
      const activeMods = Array.isArray(st?.activeMods) ? st.activeMods : [];
      const attachedMods = activeMods.filter((m) => m && m.meshAttached === true);
      const allSlotsHaveDualArms = [1, 2, 3, 4].every((s) => slotArmChecks[s]?.dualArmsVisible === true);
      report.r2_playtest.viewmodelsAndMods = {
        slotArmChecks,
        allSlotsHaveDualArms,
        activeModsCount: activeMods.length,
        attachedModsCount: attachedMods.length,
        activeMods,
      };

      const navStuckCount = typeof st?.navStuckCount === 'number' ? st.navStuckCount : null;
      const externalStallRatio = enemyMotionSamples > 0 ? Number((enemyStalledSamples / enemyMotionSamples).toFixed(3)) : 0;
      report.r2_playtest.navGridAi = {
        navStuckCountPresent: navStuckCount !== null,
        navStuckCount,
        enemyMotionSamples,
        externalStallRatio,
        aiStatesSeen: Array.from(aiStatesSeen),
        pass: navStuckCount !== null && navStuckCount <= 3 && externalStallRatio <= 0.25,
      };

      report.r2_playtest.bossWeakpoints = {
        present: bossWeakpointsPresent,
        weakpointCount: bossWeakpointCount,
        weakpointDestroyed: bossWeakpointDestroyed,
        salvoMutated: bossSalvoMutated,
        pass: bossWeakpointsPresent && bossWeakpointCount >= 2 && bossWeakpointDestroyed && bossSalvoMutated,
      };

      // RL Trajectory JSONL export check
      const exportedJsonl = await evalJs(cdp, `(() => {
        if (typeof window.__EXPORT_RL_TRAJECTORY__ === 'function') return window.__EXPORT_RL_TRAJECTORY__();
        if (typeof window.__EXPORT_FPS_TRAJECTORY__ === 'function') return window.__EXPORT_FPS_TRAJECTORY__();
        return null;
      })()`);
      let rlFrames = [];
      let jsonlParseError = null;
      if (typeof exportedJsonl === 'string' && exportedJsonl.trim().length > 0) {
        try {
          rlFrames = exportedJsonl.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
        } catch (err) {
          jsonlParseError = String(err);
        }
      } else if (Array.isArray(st?.trajectoryFrames)) {
        rlFrames = st.trajectoryFrames;
      }
      const trajStats = validateTrajectoryFrames(rlFrames);
      report.r2_playtest.rlTrajectory = {
        exporterPresent: typeof exportedJsonl === 'string' || Array.isArray(st?.trajectoryFrames),
        jsonlParseError,
        ...trajStats,
        pass: !jsonlParseError && trajStats.validJsonl && trajStats.frameCount >= 30 && trajStats.monotonicTms && trajStats.finiteObs && trajStats.validActionReward,
      };

      report.r2_playtest.sectorsVisited = Array.from(sectorsVisitedSet);

      // ----------------------------------------------------------------
      // TEST 4: Pause + Clean Zero-Leak Restart Verification (R1 + R2)
      // ----------------------------------------------------------------
      await tapKey(cdp, 'Escape');
      await sleep(260);
      const restartBtn =
        (await getElementCenter(cdp, '#btn-restart')) ||
        (await getElementCenter(cdp, '[data-action="restart"]'));
      let restartClicked = false;
      let restartClean = false;
      let restartCleanR2 = false;
      let restartSnapshot = null;

      if (restartBtn) {
        await clickAt(cdp, restartBtn.x, restartBtn.y);
        restartClicked = true;
        await sleep(420);
        const postRestart = await getFpsState(cdp);
        if (postRestart) {
          restartSnapshot = {
            phase: postRestart.phase,
            wave: postRestart.wave,
            score: postRestart.score,
            kills: postRestart.kills,
            hp: postRestart.player.hp,
            maxHp: postRestart.player.maxHp,
            activePerksCount: (postRestart.player.activePerks || []).length,
            projectilesCount: postRestart.projectilesCount,
            aliveEnemies: (postRestart.enemies || []).filter((e) => e.alive).length,
            intactBarrels: (postRestart.barrels || []).filter((b) => !b.exploded).length,
            relaysRemaining: postRestart.relaysRemaining ?? null,
            relaysDestroyed: postRestart.relaysDestroyed ?? null,
          };
          const relayResetOk =
            postRestart.relays == null ||
            (postRestart.relaysDestroyed === 0 && postRestart.relaysRemaining === postRestart.relays.length);
          restartClean =
            postRestart.phase === 'playing' &&
            postRestart.wave === 1 &&
            postRestart.score === 0 &&
            postRestart.kills === 0 &&
            postRestart.player.hp === postRestart.player.maxHp &&
            (postRestart.player.activePerks || []).length === 0 &&
            postRestart.projectilesCount === 0 &&
            restartSnapshot.aliveEnemies > 0 &&
            restartSnapshot.intactBarrels >= 4 &&
            relayResetOk;

          const coverResetOk = Array.isArray(postRestart.destructibleCover) && postRestart.destructibleCover.every((c) => !c.destroyed);
          const puddlesResetOk = Array.isArray(postRestart.puddles) && postRestart.puddles.every((p) => !p.electrified);
          const modsResetOk = Array.isArray(postRestart.activeMods) && postRestart.activeMods.length === 0;
          restartCleanR2 = restartClean && coverResetOk && puddlesResetOk && modsResetOk;
        }
      }
      report.r2_playtest.restartR2 = { restartClicked, restartClean, restartCleanR2 };

      const lifecyclePass =
        maxKillsSeen >= 3 &&
        wave1Cleared &&
        perkDraftSeen &&
        perkChoicesCount === 3 &&
        statsMutated &&
        wave2Spawned &&
        restartClicked &&
        restartClean;

      report.l2_playtest.lifecycle = {
        maxKillsSeen,
        maxWaveSeen,
        wave1Cleared,
        perkDraftSeen,
        perkChoicesCount,
        perkSelected,
        statsMutated,
        wave2Spawned,
        wave3BossReached,
        restartClicked,
        restartClean,
        restartSnapshot,
        pass: lifecyclePass,
      };
    }

    // Mobile responsive layout + DOM HUD overlap check (390x844)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    const mobileOverflow = await evalJs(cdp, `document.documentElement.scrollWidth > window.innerWidth + 1`);
    report.r2_playtest.hudAudit.mobile = await probeHudDom(cdp, 'mobile_390');
    report.shots.mobile_390 = await capturePng(cdp, path.join(opts.outDir, 'mobile_390.png'));

    cdp.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${targetInfo.id}`).catch(() => {});

    // Deterministic Mulberry32 ?seed=<seed> Replay Parity & Divergence across 3 independent fresh Chrome tabs
    if (initialState) {
      const seedA1 = await runDeterministicSeedTab(port, targetUrl, opts, opts.seed);
      const seedA2 = await runDeterministicSeedTab(port, targetUrl, opts, opts.seed);
      const seedB = await runDeterministicSeedTab(port, targetUrl, opts, opts.seed + 1);
      const seedMatch =
        seedA1.seedReported === opts.seed &&
        seedA2.seedReported === opts.seed &&
        seedB.seedReported === (opts.seed + 1);
      const hashMatch = seedA1.hash === seedA2.hash;
      const diffSeedDiverges = seedA1.hash !== seedB.hash;
      report.r2_playtest.deterministicSeed = {
        expectedSeed: opts.seed,
        expectedDiffSeed: opts.seed + 1,
        seedAReported: seedA1.seedReported,
        seedA1Reported: seedA1.seedReported,
        seedA2Reported: seedA2.seedReported,
        seedBReported: seedB.seedReported,
        hashA: seedA1.hash,
        hashA1: seedA1.hash,
        hashA2: seedA2.hash,
        hashB: seedA2.hash,
        hashDiffSeed: seedB.hash,
        seedMatch,
        hashMatch,
        diffSeedDiverges,
        pass: seedMatch && hashMatch && diffSeedDiverges,
      };
    } else {
      report.r2_playtest.deterministicSeed = { expectedSeed: opts.seed, expectedDiffSeed: opts.seed + 1, pass: false, reason: 'No telemetry' };
    }

    const shaderErrs = domInfo?.webglDiag?.shaderErrors || [];
    const linkErrs = domInfo?.webglDiag?.linkErrors || [];
    const ctxLost = Boolean(domInfo?.webglDiag?.contextLost);

    const l1Pass =
      exceptions.length === 0 &&
      consoleErrors.length === 0 &&
      shaderErrs.length === 0 &&
      linkErrs.length === 0 &&
      !ctxLost &&
      !domInfo?.overflow &&
      !mobileOverflow &&
      (domInfo?.canvasCount || 0) >= 1 &&
      (!opts.strictOffline || externalReqs.length === 0);

    report.l1_runtime = {
      ...report.l1_runtime,
      title: domInfo?.title || '',
      exceptions,
      consoleErrors,
      shaderErrors: shaderErrs,
      linkErrors: linkErrs,
      webglContextLost: ctxLost,
      externalRequests: externalReqs,
      desktopOverflow: Boolean(domInfo?.overflow),
      mobileOverflow: Boolean(mobileOverflow),
      canvasCount: domInfo?.canvasCount || 0,
      canvasSizes: domInfo?.canvasSizes || [],
      l1Pass,
    };
  } finally {
    proc.kill();
    server.close();
    await sleep(120);
    await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }

  const outJson = path.join(opts.outDir, 'cdp_playtest_r2.json');
  await fs.writeFile(outJson, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({
    outJson,
    l1Pass: report.l1_runtime.l1Pass,
    collisionPass: report.l2_playtest.collision?.pass ?? false,
    arsenalPass: report.l2_playtest.arsenal?.pass ?? false,
    lifecyclePass: report.l2_playtest.lifecycle?.pass ?? false,
    exceptions: report.l1_runtime.exceptions?.length ?? 0,
    consoleErrors: report.l1_runtime.consoleErrors?.length ?? 0,
    externalReqs: report.l1_runtime.externalRequests?.length ?? 0,
  }, null, 2));
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
