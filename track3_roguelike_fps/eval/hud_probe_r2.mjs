// Track 3 R2 In-Page HUD Legibility, Crowding & Sniper ADS Bleed Probe
// Invoked by visual-qa-harness web_visual_qa.mjs via --eval-script

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isVisibleBtn(el) {
  if (!el) return false;
  const st = getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.05) return false;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4;
}

function measureHudSnapshot(label) {
  const W = window.innerWidth || 1280;
  const H = window.innerHeight || 720;
  const selectors = [
    '#minimap-wrap',
    '#compass-wrap',
    '#boss-bar-wrap',
    '#top-right',
    '#bottom-left',
    '#weapon-slots',
    '#ammo-box',
    '#controls-hint',
    '#biome-badge',
    '#sector-badge',
    '#perk-bar',
    '#mobility-hud',
    '#codex-btn',
  ];

  const items = [];
  const seenEls = new Set();

  function describeEl(el) {
    if (el.id) return `#${el.id}`;
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
      : '';
    return cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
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
      },
    });
  }

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) pushItem(sel, el);
  }

  // Dynamic scan of all visible position: fixed/absolute HUD widgets across body *
  const dynamicNodes = document.querySelectorAll('body *');
  const skipTagRe = /^(CANVAS|SVG|PATH|SCRIPT|STYLE|LINK|META)$/;
  const skipIdClassRe = /^(hud|world-ui|dmg-layer|float-layer|dmg-dir-container)$|scope|optic|reticle|vignette|crosshair|hitmarker|modal|overlay-screen|title-modal|start-screen|upgrade-screen|perk-modal|pause-modal|pause-screen|gameover-screen|victory-screen|flash-overlay|pointer-hint|dmg-pop|damage-pop|dmg-num|dmg-dir|dmg-arc|ch-bar|ch-dot|ch-line|ch-ring/i;
  const skipClosestSel = 'svg, #sniper-scope, #crosshair, #hitmarker, .modal, .overlay-screen, #title-modal, #start-screen, #upgrade-screen, #perk-modal, #pause-modal, #pause-screen, #gameover-screen, #victory-screen';
  const dynCands = [];
  for (const el of dynamicNodes) {
    if (skipTagRe.test(el.tagName)) continue;
    if (el.id === 'hud' || el.id === 'world-ui' || el.id === 'dmg-layer' || el.id === 'float-layer' || el.id === 'sniper-scope') continue;
    if (el.closest(skipClosestSel)) continue;
    const idClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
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

  const vis = items.filter((x) => x.visible);
  const overlaps = [];
  let maxIou = 0;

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
        const iou = Number((area / Math.max(1, union)).toFixed(3));
        if (iou > maxIou) maxIou = iou;
        overlaps.push({ a: vis[i].selector, b: vis[j].selector, area: Math.round(area), iou });
      }
    }
  }

  // Upper band coverage (y < 0.22 * H), sampled at 4px grid for exact union area
  const bandH = Math.max(1, Math.round(H * 0.22));
  const upperBoxes = [];
  for (const item of vis) {
    const r = item.rect;
    const x0 = Math.max(0, r.left);
    const x1 = Math.min(W, r.right);
    const y0 = Math.max(0, r.top);
    const y1 = Math.min(bandH, r.bottom);
    if (x1 > x0 && y1 > y0) {
      upperBoxes.push({ selector: item.selector, x0, y0, x1, y1 });
    }
  }
  const step = 4;
  let coveredSamples = 0;
  let totalSamples = 0;
  for (let y = 0; y < bandH; y += step) {
    for (let x = 0; x < W; x += step) {
      totalSamples++;
      for (const b of upperBoxes) {
        if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) {
          coveredSamples++;
          break;
        }
      }
    }
  }
  const upperCoverage = Number((coveredSamples / Math.max(1, totalSamples)).toFixed(4));

  const peripheralAds = ['#minimap-wrap', '#compass-wrap', '#top-right', '#controls-hint', '#weapon-slots'];
  const isVitalBottomCorner = (x) => {
    if (x.selector === '#bottom-left' || x.selector === '#ammo-box') return true;
    const idCls = `${x.el.id || ''} ${typeof x.el.className === 'string' ? x.el.className : ''}`;
    return x.rect.top >= H * 0.72 && /(^|[-_\s])(hp|health|shield|ammo|vital|bottom-left)([-_\s]|$)/i.test(idCls);
  };
  const bleedingItems = [];
  for (const x of vis) {
    if (isVitalBottomCorner(x)) continue;
    // Skip container wrappers (e.g., #bottom-right) that host already-tracked HUD child widgets
    const hostsTrackedChild = vis.some((other) => other !== x && x.el.contains(other.el));
    if (!peripheralAds.includes(x.selector) && hostsTrackedChild) continue;
    // Avoid double-counting a child element whose parent HUD widget is already flagged
    const coveredByParent = bleedingItems.some((p) => p.el.contains(x.el));
    if (coveredByParent) continue;
    bleedingItems.push(x);
  }
  const adsBleeding = bleedingItems
    .map((x) => ({ selector: x.selector, opacity: x.opacity, display: x.display, visibility: x.visibility }));

  return {
    state: label,
    viewport: { width: W, height: H },
    visibleCount: vis.length,
    hud_overlap_count: overlaps.length,
    hud_max_iou: maxIou,
    overlaps,
    upper_band_coverage_ratio: upperCoverage,
    active_widget_count_upper: upperBoxes.length,
    hud_ads_bleed_count: adsBleeding.length,
    ads_bleeding: adsBleeding,
    widgets: items.map(({ el, ...rest }) => rest),
  };
}

let playClicked = false;
const playSelectors = ['#btn-play', '[data-action="play"]', '#start-btn', '#btn-start', 'button'];
for (const sel of playSelectors) {
  const btn = document.querySelector(sel);
  if (isVisibleBtn(btn)) {
    try {
      btn.click();
      playClicked = true;
    } catch {}
    break;
  }
}

await sleep(450);
const combatHud = measureHudSnapshot('combat');

// Switch to Sniper (Slot 3) and hold RMB for ADS check
let opticState = null;
try {
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', key: '3', keyCode: 51, bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', key: '3', keyCode: 51, bubbles: true }));
  await sleep(60);
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit3', key: '3', keyCode: 51, bubbles: true }));
  await sleep(160);

  const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas') || document.body;
  const cx = Math.floor((window.innerWidth || 1280) * 0.5);
  const cy = Math.floor((window.innerHeight || 720) * 0.5);
  canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 2, buttons: 2, bubbles: true }));
  window.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 2, buttons: 2, bubbles: true }));
  await sleep(340);
} catch {}

const adsHud = measureHudSnapshot('sniper_ads');
if (typeof window.__FPS_STATE__ === 'function') {
  try {
    const st = window.__FPS_STATE__();
    opticState = st?.optic ?? null;
  } catch {}
}

try {
  const canvas = document.querySelector('#game-canvas') || document.querySelector('canvas') || document.body;
  const cx = Math.floor((window.innerWidth || 1280) * 0.5);
  const cy = Math.floor((window.innerHeight || 720) * 0.5);
  canvas.dispatchEvent(new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 2, buttons: 0, bubbles: true }));
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 2, buttons: 0, bubbles: true }));
} catch {}

return {
  ok: true,
  playClicked,
  hasTelemetry: typeof window.__FPS_STATE__ === 'function',
  combatHud,
  adsHud,
  opticState,
};
