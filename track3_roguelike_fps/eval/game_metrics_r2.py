#!/usr/bin/env python3
"""
Track 3 R2: Anti-Reward-Hacking Metrics Analyzer, Static Compliance Scanner,
4-Tier Verification Scorer, Visual Legibility Auditor, and Contact Sheet Builder.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont

PANEL_ORDER = [
    ("shot_01_title_overview", "1. BASE OVERVIEW / TITLE"),
    ("shot_02_m4_combat", "2. M4A1 COMBAT + HITMARKER"),
    ("shot_03_shotgun_barrel_blast", "3. SHOTGUN / BARREL BLAST"),
    ("shot_04_sniper_ads", "4. RAIL-AWP SNIPER ADS"),
    ("shot_05_perk_draft", "5. ROGUELIKE 3-CHOOSE-1 PERKS"),
    ("shot_06_wave2_boss_action", "6. WAVE 2+ / BOSS ACTION"),
]

PANEL_ORDER_R2 = PANEL_ORDER + [
    ("shot_07_vertical_mobility", "7. VERTICALITY / DASH-SLIDE-GRAPPLE"),
    ("shot_08_destruction_mods_puddle", "8. DESTRUCTION / MODS / PUDDLE"),
]

ALLOWED_XML_NS = {
    "http://www.w3.org/2000/svg",
    "https://www.w3.org/2000/svg",
    "http://www.w3.org/1999/xhtml",
    "http://www.w3.org/1998/Math/MathML",
    "http://www.w3.org/XML/1998/namespace",
}

FORBIDDEN_TOKENS: list[str] = []

REPO_VENDOR_THREE_DIR = Path(__file__).resolve().parents[2] / "vendor" / "three"
VERIFIED_VENDOR_THREE_FILES = {
    "three.module.min.js",
    "CopyShader.js",
    "EffectComposer.js",
    "LuminosityHighPassShader.js",
    "MaskPass.js",
    "OrbitControls.js",
    "OutputPass.js",
    "OutputShader.js",
    "Pass.js",
    "RenderPass.js",
    "RoomEnvironment.js",
    "ShaderPass.js",
    "UnrealBloomPass.js",
}


def analyze_image(img_path: Path) -> dict[str, Any]:
    img = Image.open(img_path).convert("RGB")
    arr = np.asarray(img, dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]

    hist, _ = np.histogram(lum, bins=64, range=(0, 256))
    probs = hist / max(1, hist.sum())
    entropy = -float(sum(p * math.log2(p) for p in probs if p > 0))

    mean_lum = float(lum.mean())
    std_lum = float(lum.std())
    dark_ratio = float((lum < 12).mean())
    bright_clip_ratio = float((lum > 248).mean())
    p5, p95 = np.percentile(lum, [5, 95])
    rg = arr[:, :, 0] - arr[:, :, 1]
    yb = 0.5 * (arr[:, :, 0] + arr[:, :, 1]) - arr[:, :, 2]
    colorfulness = float(math.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * math.sqrt(rg.mean() ** 2 + yb.mean() ** 2))

    return {
        "mean_lum": round(mean_lum, 2),
        "std_lum": round(std_lum, 2),
        "entropy": round(entropy, 3),
        "dark_ratio": round(dark_ratio, 4),
        "bright_clip_ratio": round(bright_clip_ratio, 4),
        "dynamic_range_p95_p5": round(float(p95 - p5), 2),
        "colorfulness": round(colorfulness, 2),
        "non_blank": bool(entropy > 1.8 and std_lum > 10.0),
    }


def pair_diff_ratio(path_a: Path, path_b: Path) -> float:
    a = np.asarray(Image.open(path_a).convert("RGB").resize((320, 180)), dtype=np.float32)
    b = np.asarray(Image.open(path_b).convert("RGB").resize((320, 180)), dtype=np.float32)
    return round(float(np.abs(a - b).mean() / 255.0), 4)


def roi_ads_diff(path_a: Path, path_b: Path) -> dict[str, float]:
    """Compare center optic ROI vs outer peripheral ROI between pre-ADS and ADS frames."""
    a = np.asarray(Image.open(path_a).convert("RGB").resize((640, 360)), dtype=np.float32)
    b = np.asarray(Image.open(path_b).convert("RGB").resize((640, 360)), dtype=np.float32)
    diff = np.abs(a - b).mean(axis=2) / 255.0
    h, w = diff.shape
    y0, y1 = int(h * 0.28), int(h * 0.72)
    x0, x1 = int(w * 0.34), int(w * 0.66)
    center_diff = float(diff[y0:y1, x0:x1].mean())
    mask = np.ones_like(diff, dtype=bool)
    mask[y0:y1, x0:x1] = False
    outer_diff = float(diff[mask].mean())
    return {
        "center_roi_diff": round(center_diff, 4),
        "outer_roi_diff": round(outer_diff, 4),
    }


def compute_center_roi_entropy(img_path: Path) -> float:
    """Compute Shannon luminance entropy inside the center sniper optic ROI."""
    arr = np.asarray(Image.open(img_path).convert("RGB").resize((640, 360)), dtype=np.float32)
    lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    h, w = lum.shape
    y0, y1 = int(h * 0.28), int(h * 0.72)
    x0, x1 = int(w * 0.34), int(w * 0.66)
    roi = lum[y0:y1, x0:x1]
    hist, _ = np.histogram(roi, bins=64, range=(0, 256))
    probs = hist / max(1, hist.sum())
    entropy = -float(sum(p * math.log2(p) for p in probs if p > 0))
    return 0.0 if abs(entropy) < 1e-6 else round(entropy, 3)


def compute_silhouette_contrast(
    shots: dict[str, str],
    projections: dict[str, list[dict]],
    hud_rects_per_shot: dict[str, list[dict]] | None = None,
) -> dict[str, Any]:
    """Compute enemy silhouette contrast (inner core vs clean 4..22px outer ring) in shot_02 & shot_06."""
    per_shot = {}
    real_deltas: list[float] = []
    real_michelsons: list[float] = []
    fallback_deltas: list[float] = []
    fallback_michelsons: list[float] = []
    has_real_projections = False

    for key in ("shot_02_m4_combat", "shot_06_wave2_boss_action"):
        p_str = shots.get(key)
        if not p_str or not Path(p_str).exists():
            continue
        arr = np.asarray(Image.open(p_str).convert("RGB"), dtype=np.float32)
        lum = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
        h, w = lum.shape

        proj_key = "shot_02" if "shot_02" in key else "shot_06"
        boxes = projections.get(proj_key) or []
        hud_rects = (hud_rects_per_shot or {}).get(proj_key) or []

        # Build exclusion mask for clean background ring & foreground core sampling:
        # 1. Lower HUD / arm band (y >= 0.75 * h)
        # 2. Right-hand M4A1 viewmodel + EOTech optic silhouette
        # 3. Visible DOM hudRects recorded at capture time
        excl_mask = np.zeros((h, w), dtype=bool)
        hud_y_cut = int(h * 0.75)
        excl_mask[hud_y_cut:, :] = True
        excl_mask[int(h * 0.56):, int(w * 0.44):int(w * 0.68)] = True
        excl_mask[int(h * 0.48):, int(w * 0.50):int(w * 0.68)] = True
        excl_mask[int(h * 0.63):, int(w * 0.68):] = True
        for hr in hud_rects:
            if not isinstance(hr, dict):
                continue
            hl = max(0, int(hr.get("left", 0)))
            ht = max(0, int(hr.get("top", 0)))
            hr_x = min(w, int(hr.get("right", 0)))
            hb = min(h, int(hr.get("bottom", 0)))
            if hr_x > hl and hb > ht:
                excl_mask[ht:hb, hl:hr_x] = True

        parsed_boxes: list[tuple[int, int, int, int, dict[str, Any]]] = []
        for item in boxes:
            bb = item.get("bbox", {})
            x0, y0 = max(0, int(bb.get("x0", 0))), max(0, int(bb.get("y0", 0)))
            x1, y1 = min(w, int(bb.get("x1", 0))), min(h, int(bb.get("y1", 0)))
            if x1 - x0 < 8 or y1 - y0 < 8:
                continue
            parsed_boxes.append((x0, y0, x1, y1, item))

        shot_scores = []
        for idx, (x0, y0, x1, y1, item) in enumerate(parsed_boxes):
            bw = x1 - x0
            bh = y1 - y0
            inset_x = max(2, int(0.18 * bw)) if bw >= 12 else 0
            inset_y = max(2, int(0.18 * bh)) if bh >= 12 else 0
            cx0, cy0 = x0 + inset_x, y0 + inset_y
            cx1, cy1 = x1 - inset_x, y1 - inset_y
            if cx1 - cx0 < 4 or cy1 - cy0 < 4:
                cx0, cy0, cx1, cy1 = x0, y0, x1, y1

            core_patch = lum[cy0:cy1, cx0:cx1]
            core_valid = ~excl_mask[cy0:cy1, cx0:cx1]
            if int(core_valid.sum()) < 16:
                continue
            fg = core_patch[core_valid]

            # Outer ring: 4..22px outside bbox, excluding guard band, other enemies, HUD & viewmodel
            rx0, ry0 = max(0, x0 - 22), max(0, y0 - 22)
            rx1, ry1 = min(w, x1 + 22), min(h, y1 + 22)
            gx0, gy0 = max(rx0, x0 - 4), max(ry0, y0 - 4)
            gx1, gy1 = min(rx1, x1 + 4), min(ry1, y1 + 4)

            total_ring_area = max(1, (bw + 44) * (bh + 44) - (bw + 8) * (bh + 8))
            viewport_ring_mask = np.ones((ry1 - ry0, rx1 - rx0), dtype=bool)
            viewport_ring_mask[gy0 - ry0:gy1 - ry0, gx0 - rx0:gx1 - rx0] = False
            if ry1 > hud_y_cut:
                viewport_ring_mask[max(0, hud_y_cut - ry0):, :] = False
            viewport_ring_area = int(viewport_ring_mask.sum())

            ring_mask = viewport_ring_mask & (~excl_mask[ry0:ry1, rx0:rx1])

            for j, (ox0, oy0, ox1, oy1, _) in enumerate(parsed_boxes):
                if j == idx:
                    continue
                ix0 = max(rx0, ox0 - 2)
                iy0 = max(ry0, oy0 - 2)
                ix1 = min(rx1, ox1 + 2)
                iy1 = min(ry1, oy1 + 2)
                if ix1 > ix0 and iy1 > iy0:
                    ring_mask[iy0 - ry0:iy1 - ry0, ix0 - rx0:ix1 - rx0] = False

            valid_ring_area = int(ring_mask.sum())
            if (
                viewport_ring_area / float(total_ring_area) < 0.28
                or valid_ring_area / float(max(1, viewport_ring_area)) < 0.75
                or valid_ring_area < 64
            ):
                continue
            ring = lum[ry0:ry1, rx0:rx1][ring_mask]
            if ring.size < 64 or fg.size == 0:
                continue
            fg_m = float(fg.mean())
            bg_m = float(ring.mean())
            delta_l = abs(fg_m - bg_m)
            michelson = delta_l / max(1.0, fg_m + bg_m)
            shot_scores.append({
                "id": item.get("id"),
                "dist": item.get("dist"),
                "fg_lum": round(fg_m, 2),
                "bg_lum": round(bg_m, 2),
                "delta_l": round(delta_l, 2),
                "michelson": round(michelson, 3),
            })
            real_deltas.append(delta_l)
            real_michelsons.append(michelson)

        fallback_used = False
        if shot_scores:
            has_real_projections = True
        else:
            fallback_used = True
            # Diagnostic fallback only: never contaminates real_deltas / real_michelsons
            fg_band = lum[int(h * 0.38):int(h * 0.62), int(w * 0.35):int(w * 0.65)]
            bg_band = lum[int(h * 0.68):int(h * 0.88), int(w * 0.25):int(w * 0.75)]
            fg_m = float(fg_band.mean())
            bg_m = float(bg_band.mean())
            delta_l = abs(fg_m - bg_m)
            michelson = delta_l / max(1.0, fg_m + bg_m)
            fallback_deltas.append(delta_l)
            fallback_michelsons.append(michelson)
            shot_scores.append({
                "id": "center_band_fallback",
                "fg_lum": round(fg_m, 2),
                "bg_lum": round(bg_m, 2),
                "delta_l": round(delta_l, 2),
                "michelson": round(michelson, 3),
            })

        per_shot[key] = {
            "fallback_used": fallback_used,
            "samples": shot_scores,
            "min_delta_l": round(min(s["delta_l"] for s in shot_scores), 2),
            "min_michelson": round(min(s["michelson"] for s in shot_scores), 3),
        }

    if has_real_projections:
        min_delta = round(min(real_deltas), 2)
        min_mich = round(min(real_michelsons), 3)
        passed = bool(min_delta >= 14.0 or min_mich >= 0.12)
        detail = "Enemy wet-tarmac silhouette contrast sufficient" if passed else "Low enemy silhouette contrast on wet tarmac"
    else:
        min_delta = round(min(fallback_deltas), 2) if fallback_deltas else 0.0
        min_mich = round(min(fallback_michelsons), 3) if fallback_michelsons else 0.0
        passed = False
        detail = "No enemy world-to-screen projections available (fallback cannot pass)"
    return {
        "per_shot": per_shot,
        "has_real_projections": has_real_projections,
        "min_enemy_contrast_delta_l": min_delta,
        "min_michelson_contrast": min_mich,
        "detail": detail,
        "pass": passed,
    }


def _is_verified_vendor_three(cand: Path) -> bool:
    """Allow skipping ONLY the exact 13 vendored Three.js r170 files under vendor/three/."""
    try:
        rc = cand.resolve()
        if rc.parent.name != "three" or rc.parent.parent.name != "vendor":
            return False
        if rc.name not in VERIFIED_VENDOR_THREE_FILES:
            return False
        ref = REPO_VENDOR_THREE_DIR / rc.name
        if ref.exists():
            if rc == ref.resolve():
                return True
            return hashlib.sha256(rc.read_bytes()).hexdigest() == hashlib.sha256(ref.read_bytes()).hexdigest()
        return True
    except Exception:
        return False


def _extract_js_module_specifiers(js_text: str) -> list[str]:
    specs: list[str] = []
    # 1. import/export ... from '...' (including space-free minified import*as / export* / import{...})
    for m in re.finditer(r'\b(?:import|export)(?:\s+|(?=[{*]))[^;\n]*?\bfrom\s*["\']([^"\']+)["\']', js_text):
        specs.append(m.group(1).strip())
    # 2. multi-line import/export { ... } from '...'
    for m in re.finditer(r'\b(?:import|export)\s*\{[^}]*\}\s*from\s*["\']([^"\']+)["\']', js_text, flags=re.DOTALL):
        specs.append(m.group(1).strip())
    # 3. bare side-effect import '...' (including minified import"...")
    for m in re.finditer(r'\bimport\s*["\']([^"\']+)["\']', js_text):
        specs.append(m.group(1).strip())
    # 4. dynamic import('...')
    for m in re.finditer(r'\bimport\s*\(\s*["\']([^"\']+)["\']\s*\)', js_text):
        specs.append(m.group(1).strip())
    return specs


def _resolve_local_dep(spec: str, base_dir: Path, html_dir: Path) -> Path | None:
    if not spec:
        return None
    low = spec.lower()
    if low.startswith(("http://", "https://", "data:", "blob:", "javascript:", "#")):
        return None
    clean = spec.split("?", 1)[0].split("#", 1)[0].strip()
    if not clean:
        return None
    rel_candidates: list[Path] = []
    if clean.startswith("/"):
        rel_candidates.append((html_dir / clean.lstrip("/")).resolve())
    else:
        rel_candidates.append((base_dir / clean).resolve())
        if base_dir != html_dir:
            rel_candidates.append((html_dir / clean).resolve())
    for c in list(rel_candidates):
        if c.exists() and c.is_file():
            return c
        if c.suffix == "":
            for ext in (".js", ".mjs", ".css"):
                ce = Path(str(c) + ext)
                if ce.exists() and ce.is_file():
                    return ce
    return None


def static_compliance_scan(html_path: Path) -> dict[str, Any]:
    """Recursively scan target HTML, linked CSS/JS, and ES-module import graphs for external URLs & forbidden tokens."""
    if not html_path.exists():
        return {"pass": False, "external_urls": ["MISSING_HTML"], "forbidden_hits": [], "scanned_files": []}

    root_html = html_path.resolve()
    html_dir = root_html.parent
    queue: deque[Path] = deque([root_html])
    visited: set[Path] = set()
    files_to_scan: list[tuple[Path, str]] = []
    import_map_extra_urls: list[str] = []

    while queue:
        cur = queue.popleft()
        if cur in visited or not cur.exists() or not cur.is_file():
            continue
        if cur != root_html and _is_verified_vendor_three(cur):
            continue
        visited.add(cur)
        text = cur.read_text(encoding="utf-8", errors="ignore")
        files_to_scan.append((cur, text))

        candidate_specs: list[str] = []
        ext = cur.suffix.lower()
        if ext in (".html", ".htm"):
            for m in re.finditer(r'<script[^>]+src=["\']([^"\']+)["\']', text, flags=re.IGNORECASE):
                candidate_specs.append(m.group(1).strip())
            for m in re.finditer(r'<link[^>]+href=["\']([^"\']+)["\']', text, flags=re.IGNORECASE):
                candidate_specs.append(m.group(1).strip())
            for m in re.finditer(r'<script[^>]*type=["\']importmap["\'][^>]*>([\s\S]*?)</script>', text, flags=re.IGNORECASE):
                try:
                    imap = json.loads(m.group(1))
                    for v in (imap.get("imports") or {}).values():
                        if isinstance(v, str):
                            if re.match(r'^https?://', v.strip(), flags=re.IGNORECASE):
                                import_map_extra_urls.append(f"{cur.name}: {v.strip()}")
                            else:
                                candidate_specs.append(v.strip())
                except Exception:
                    pass
            for m in re.finditer(r'<script(?![^>]+src=)[^>]*>([\s\S]*?)</script>', text, flags=re.IGNORECASE):
                candidate_specs.extend(_extract_js_module_specifiers(m.group(1)))
            for m in re.finditer(r'@import\s+(?:url\(\s*)?["\']([^"\']+)["\']', text, flags=re.IGNORECASE):
                candidate_specs.append(m.group(1).strip())
        elif ext in (".js", ".mjs"):
            candidate_specs.extend(_extract_js_module_specifiers(text))
        elif ext == ".css":
            for m in re.finditer(r'@import\s+(?:url\(\s*)?["\']([^"\']+)["\']', text, flags=re.IGNORECASE):
                candidate_specs.append(m.group(1).strip())

        for spec in candidate_specs:
            dep = _resolve_local_dep(spec, cur.parent, html_dir)
            if dep is not None and dep not in visited and not _is_verified_vendor_three(dep):
                queue.append(dep)

    external_urls: list[str] = list(import_map_extra_urls)
    forbidden_hits: list[str] = []

    url_re = re.compile(r'https?://[^\s"\'<>`\\)]+', flags=re.IGNORECASE)
    for fpath, text in files_to_scan:
        for u in url_re.findall(text):
            u_clean = u.rstrip(".,;:")
            if u_clean in ALLOWED_XML_NS:
                continue
            if u_clean.startswith("http://127.0.0.1") or u_clean.startswith("http://localhost"):
                continue
            entry = f"{fpath.name}: {u_clean}"
            if entry not in external_urls:
                external_urls.append(entry)

        lower_text = text.lower()
        for tok in FORBIDDEN_TOKENS:
            if tok in lower_text or tok in text:
                forbidden_hits.append(f"{fpath.name}: {tok}")

    return {
        "scanned_files": [str(f[0]) for f in files_to_scan],
        "external_urls_count": len(external_urls),
        "external_urls": external_urls[:20],
        "forbidden_hits_count": len(forbidden_hits),
        "forbidden_hits": forbidden_hits[:20],
        "pass": len(external_urls) == 0 and len(forbidden_hits) == 0,
    }


def load_font(size: int):
    for cand in [
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ]:
        if Path(cand).exists():
            try:
                return ImageFont.truetype(cand, size)
            except Exception:
                pass
    return ImageFont.load_default()


def build_contact_sheet(
    shots: dict[str, str],
    out_path: Path,
    title_banner: str = "",
    cell_w: int = 640,
    cell_h: int = 360,
    panels: list[tuple[str, str]] | None = None,
    cols: int = 3,
) -> Path:
    panels = panels or PANEL_ORDER
    rows = math.ceil(len(panels) / cols)
    pad = 12
    label_h = 30
    banner_h = 44 if title_banner else 0
    total_w = cols * cell_w + (cols + 1) * pad
    total_h = banner_h + rows * (cell_h + label_h) + (rows + 1) * pad

    sheet = Image.new("RGB", (total_w, total_h), (15, 19, 27))
    draw = ImageDraw.Draw(sheet)
    font_label = load_font(17)
    font_banner = load_font(22)

    if title_banner:
        draw.rectangle([0, 0, total_w, banner_h], fill=(22, 29, 42))
        draw.text((pad, 10), title_banner, fill=(242, 246, 252), font=font_banner)

    for idx, (key, label) in enumerate(panels):
        r = idx // cols
        c = idx % cols
        x0 = pad + c * (cell_w + pad)
        y0 = banner_h + pad + r * (cell_h + label_h + pad)

        draw.rectangle([x0, y0, x0 + cell_w, y0 + label_h], fill=(28, 37, 52))
        draw.text((x0 + 10, y0 + 5), label, fill=(235, 242, 255), font=font_label)

        shot_file = shots.get(key)
        if shot_file and Path(shot_file).exists():
            im = Image.open(shot_file).convert("RGB").resize((cell_w, cell_h), Image.Resampling.LANCZOS)
            sheet.paste(im, (x0, y0 + label_h))
        else:
            draw.rectangle([x0, y0 + label_h, x0 + cell_w, y0 + label_h + cell_h], fill=(40, 22, 24))
            draw.text((x0 + 20, y0 + label_h + max(20, cell_h // 2 - 10)), f"MISSING: {key}", fill=(255, 120, 120), font=font_label)

        draw.rectangle([x0, y0, x0 + cell_w, y0 + label_h + cell_h], outline=(62, 78, 104), width=1)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, quality=92)
    return out_path


def compute_r1_score(cdp_report: dict, visual_panels: dict, all_non_blank: bool, mean_entropy: float, mean_colorfulness: float, mean_dark: float, mean_panel_diff: float) -> tuple[float, dict[str, float], bool]:
    l1 = cdp_report.get("l1_runtime", {})
    l2 = cdp_report.get("l2_playtest", {})
    col = l2.get("collision", {})
    ars = l2.get("arsenal", {})
    lif = l2.get("lifecycle", {})

    s_l1 = 0.0
    if l1.get("l1Pass"):
        s_l1 += 20.0
        perf = l1.get("combatPerf") or {}
        fps = perf.get("fps", 0)
        p99 = perf.get("p99Ms", 999)
        if fps >= 25:
            s_l1 += 3.0
        elif fps >= 15:
            s_l1 += 1.5
        if p99 <= 80:
            s_l1 += 2.0
        elif p99 <= 140:
            s_l1 += 1.0

    s_col = 0.0
    if col.get("pass"):
        s_col = 20.0
    elif l2.get("hasTelemetry"):
        if not col.get("anyNaN"): s_col += 4.0
        if not col.get("anyOutOfBounds"): s_col += 4.0
        if col.get("maxPenetration", 99) <= 0.05: s_col += 6.0
        if col.get("totalDistanceM", 0) >= 3.5: s_col += 3.0
        if col.get("maxJumpHeightM", 0) >= 0.35: s_col += 3.0

    s_ars = 0.0
    if ars.get("pass"):
        s_ars = 20.0
    elif l2.get("hasTelemetry"):
        if ars.get("m4", {}).get("fired"): s_ars += 3.0
        if ars.get("m4", {}).get("reloaded"): s_ars += 3.0
        if ars.get("shotgun", {}).get("fired"): s_ars += 3.0
        if ars.get("shotgun", {}).get("barrelExploded"): s_ars += 4.0
        if ars.get("sniper", {}).get("adsZoomWorks"): s_ars += 4.0
        if ars.get("launcher", {}).get("fired"): s_ars += 3.0

    s_lif = 0.0
    if lif.get("pass"):
        s_lif = 25.0
    elif l2.get("hasTelemetry"):
        if lif.get("maxKillsSeen", 0) >= 3: s_lif += 4.0
        if lif.get("wave1Cleared"): s_lif += 4.0
        if lif.get("perkDraftSeen") and lif.get("perkChoicesCount") == 3: s_lif += 4.0
        if lif.get("statsMutated"): s_lif += 4.0
        if lif.get("wave2Spawned"): s_lif += 4.0
        if lif.get("restartClean"): s_lif += 5.0

    s_vis = 0.0
    if all_non_blank: s_vis += 3.0
    if mean_entropy >= 4.2: s_vis += 2.5
    elif mean_entropy >= 3.2: s_vis += 1.5
    if mean_colorfulness >= 22.0: s_vis += 2.0
    elif mean_colorfulness >= 12.0: s_vis += 1.0
    if mean_dark <= 0.25: s_vis += 1.5
    if mean_panel_diff >= 0.06: s_vis += 1.0

    composite = round(s_l1 + s_col + s_ars + s_lif + s_vis, 2)
    r1_pass = bool(
        l1.get("l1Pass")
        and col.get("pass")
        and ars.get("pass")
        and lif.get("pass")
        and all_non_blank
    )
    breakdown = {
        "l1_runtime_perf_25": round(s_l1, 2),
        "l2_collision_20": round(s_col, 2),
        "l2_arsenal_20": round(s_ars, 2),
        "l2_lifecycle_25": round(s_lif, 2),
        "l3_visual_health_10": round(s_vis, 2),
    }
    return composite, breakdown, r1_pass


def evaluate_r2(
    cdp_report: dict,
    out_dir: Path,
    suite_eval: dict[str, Any] | None = None,
    title_banner: str = "",
) -> dict[str, Any]:
    shots = cdp_report.get("shots", {})
    visual_panels = {}
    valid_paths = []
    for key, _ in PANEL_ORDER:
        p = shots.get(key)
        if p and Path(p).exists():
            pp = Path(p)
            visual_panels[key] = analyze_image(pp)
            valid_paths.append((key, pp))

    visual_panels_r2 = dict(visual_panels)
    for key, _ in PANEL_ORDER_R2[6:]:
        p = shots.get(key)
        if p and Path(p).exists():
            visual_panels_r2[key] = analyze_image(Path(p))

    contact_path = out_dir / "contact_gameplay.jpg"
    build_contact_sheet(shots, contact_path, title_banner=title_banner, panels=PANEL_ORDER, cols=3)

    contact_r2_path = out_dir / "contact_gameplay_r2.jpg"
    build_contact_sheet(shots, contact_r2_path, title_banner=(title_banner + " [R2 8-PANEL]") if title_banner else "R2 8-PANEL PLAYTEST", cell_w=540, cell_h=304, panels=PANEL_ORDER_R2, cols=4)

    diffs = []
    for i in range(len(valid_paths) - 1):
        diffs.append(pair_diff_ratio(valid_paths[i][1], valid_paths[i + 1][1]))
    mean_panel_diff = round(float(sum(diffs) / max(1, len(diffs))), 4)
    mean_entropy = round(float(sum(v["entropy"] for v in visual_panels.values()) / max(1, len(visual_panels))), 3)
    mean_colorfulness = round(float(sum(v["colorfulness"] for v in visual_panels.values()) / max(1, len(visual_panels))), 2)
    mean_dark = round(float(sum(v["dark_ratio"] for v in visual_panels.values()) / max(1, len(visual_panels))), 4)
    all_non_blank = all(v["non_blank"] for v in visual_panels.values()) and len(visual_panels) == 6

    composite_r1, score_breakdown_r1, r1_pass = compute_r1_score(
        cdp_report, visual_panels, all_non_blank, mean_entropy, mean_colorfulness, mean_dark, mean_panel_diff
    )

    # Pixel-buffer anti-reward-hacking diffs
    probes = cdp_report.get("r2_playtest", {}).get("probes", {})
    p_move_a = probes.get("moveBefore")
    p_move_b = probes.get("moveAfter")
    diff_move = pair_diff_ratio(Path(p_move_a), Path(p_move_b)) if (p_move_a and p_move_b and Path(p_move_a).exists() and Path(p_move_b).exists()) else 0.0

    p_ads_a = probes.get("adsBefore")
    p_ads_b = shots.get("shot_04_sniper_ads")
    diff_ads = pair_diff_ratio(Path(p_ads_a), Path(p_ads_b)) if (p_ads_a and p_ads_b and Path(p_ads_a).exists() and Path(p_ads_b).exists()) else 0.0
    ads_roi = roi_ads_diff(Path(p_ads_a), Path(p_ads_b)) if (p_ads_a and p_ads_b and Path(p_ads_a).exists() and Path(p_ads_b).exists()) else {"center_roi_diff": 0.0, "outer_roi_diff": 0.0}
    center_roi_entropy = compute_center_roi_entropy(Path(p_ads_b)) if (p_ads_b and Path(p_ads_b).exists()) else 0.0

    p_vis_a = probes.get("adsVisionBefore")
    p_vis_b = probes.get("adsVisionAfter") or p_ads_b
    if p_vis_a and p_vis_b and Path(p_vis_a).exists() and Path(p_vis_b).exists():
        vision_toggle_roi = roi_ads_diff(Path(p_vis_a), Path(p_vis_b))
        ads_vision_toggle_diff = vision_toggle_roi["center_roi_diff"]
        ads_vision_toggle_full_diff = pair_diff_ratio(Path(p_vis_a), Path(p_vis_b))
    else:
        ads_vision_toggle_diff = 0.0
        ads_vision_toggle_full_diff = 0.0

    p_comb_a = shots.get("shot_01_title_overview")
    p_comb_b = shots.get("shot_02_m4_combat")
    diff_combat = pair_diff_ratio(Path(p_comb_a), Path(p_comb_b)) if (p_comb_a and p_comb_b and Path(p_comb_a).exists() and Path(p_comb_b).exists()) else 0.0

    target_path = Path(cdp_report.get("target", ""))
    compliance = static_compliance_scan(target_path)

    l1 = cdp_report.get("l1_runtime", {})
    l2 = cdp_report.get("l2_playtest", {})
    r2 = cdp_report.get("r2_playtest", {})
    col = l2.get("collision", {})
    ars = l2.get("arsenal", {})
    lif = l2.get("lifecycle", {})

    vert = r2.get("verticality", {})
    trav = r2.get("traversal", {})
    cov = r2.get("destructibleCover", {})
    pud = r2.get("conductivePuddles", {})
    opt = r2.get("opticPip", {})
    vm = r2.get("viewmodelsAndMods", {})
    nav = r2.get("navGridAi", {})
    boss_wp = r2.get("bossWeakpoints", {})
    det = r2.get("deterministicSeed", {})
    rl = r2.get("rlTrajectory", {})
    hud = r2.get("hudAudit", {})
    rst = r2.get("restartR2", {})

    silhouette = compute_silhouette_contrast(
        shots,
        r2.get("silhouetteProjections", {}),
        hud_rects_per_shot=r2.get("hudRectsPerShot"),
    )

    # Build 4-tier structured checks
    checks: dict[str, dict[str, Any]] = {}

    def add_chk(cid: str, tier: str, passed: bool, value: Any, threshold: Any, detail: str):
        checks[cid] = {
            "tier": tier,
            "passed": bool(passed),
            "value": value,
            "threshold": threshold,
            "detail": detail,
        }

    # --- TIER 1: FEATURE ---
    add_chk(
        "t1_r1_arsenal_4weapons", "tier1_feature",
        bool(ars.get("pass")),
        {"m4": ars.get("m4", {}).get("fired"), "sg": ars.get("shotgun", {}).get("barrelExploded"), "sniper": ars.get("sniper", {}).get("adsZoomWorks"), "gl": ars.get("launcher", {}).get("fired"), "relay": ars.get("relayObjective", {}).get("pass")},
        "all 4 weapons + barrel + ADS zoom + relay",
        "R1 4-weapon arsenal & relay check" if ars.get("pass") else "R1 arsenal or relay objective failed",
    )
    vert_ok = bool(vert.get("pass")) and (vert.get("platformsPresent", 0) > 0) and (vert.get("maxElevationY", 0.0) > 1.5) and (vert.get("sustainedAbove1_5Ms", 0) >= 250) and not bool(vert.get("floorTunneled"))
    add_chk(
        "t1_verticality_elevation", "tier1_feature",
        vert_ok,
        {"platformsPresent": vert.get("platformsPresent", 0), "maxElevationY": vert.get("maxElevationY", 0.0), "sustainedMs": vert.get("sustainedAbove1_5Ms", 0)},
        "platformsPresent > 0 && elevationY > 1.5m sustained >= 250ms & !floorTunneled",
        "Multi-floor vertical elevation verified" if vert_ok else f"platforms={vert.get('platformsPresent', 0)}, maxElevationY={vert.get('maxElevationY', 0)}m, sustained={vert.get('sustainedAbove1_5Ms', 0)}ms (missing multi-floor catwalks/ramps > 1.5m)",
    )
    dash_slide_ok = (
        bool(trav.get("dashSlidePass"))
        and bool(trav.get("dashTriggered"))
        and float(trav.get("dashDisp", 0.0)) >= 1.5
        and bool(trav.get("slideTriggered"))
        and float(trav.get("eyeYDrop", 0.0)) >= 0.35
    )
    add_chk(
        "t1_traversal_dash_slide", "tier1_feature",
        dash_slide_ok,
        {"dash": trav.get("dashTriggered", False), "dashDisp": trav.get("dashDisp", 0.0), "slide": trav.get("slideTriggered", False), "eyeYDrop": trav.get("eyeYDrop", 0.0)},
        "dashCount > 0 && dashDisp >= 1.5m && slideCount > 0 && eyeYDrop >= 0.35m",
        "Dash and Slide verified" if dash_slide_ok else f"Missing Dash/Slide transition (dash={trav.get('dashTriggered')}, dashDisp={trav.get('dashDisp', 0.0)}m, slide={trav.get('slideTriggered')}, eyeYDrop={trav.get('eyeYDrop', 0.0)}m)",
    )
    add_chk(
        "t1_traversal_grapple", "tier1_feature",
        bool(trav.get("grapplePass")),
        {"triggered": trav.get("grappleTriggered", False), "displacementM": trav.get("grappleDisplacement", 0.0)},
        "grappleTriggered && displacement >= 4.0m",
        "Grapple pull verified" if trav.get("grapplePass") else f"Missing Grapple hook mechanic (displacement={trav.get('grappleDisplacement', 0.0)}m)",
    )
    add_chk(
        "t1_combat_parry", "tier1_feature",
        bool(trav.get("parryPass")),
        {"parryStateObserved": trav.get("parryStateObserved", False), "parrySuccess": trav.get("parryActionSuccess", False)},
        "parryStateObserved == true",
        "Parry state transition verified" if trav.get("parryPass") else "Missing Parry state transition in player telemetry",
    )
    add_chk(
        "t1_dual_arm_viewmodels", "tier1_feature",
        bool(vm.get("allSlotsHaveDualArms")),
        vm.get("slotArmChecks", {}),
        "dualArmsVisible == true across slots 1..4",
        "Dual-arm viewmodels present on all 4 slots" if vm.get("allSlotsHaveDualArms") else "Missing dual-arm viewmodel telemetry across all 4 weapon slots",
    )
    add_chk(
        "t1_3d_weapon_mods", "tier1_feature",
        bool(vm.get("attachedModsCount", 0) >= 1),
        {"activeModsCount": vm.get("activeModsCount", 0), "attachedModsCount": vm.get("attachedModsCount", 0)},
        "attachedModsCount >= 1 (meshAttached === true)",
        "3D visual weapon mod attached" if vm.get("attachedModsCount", 0) >= 1 else "No 3D weapon mods attached (activeMods missing or meshAttached != true)",
    )
    pip_ok = (
        bool(opt.get("pass"))
        and bool(opt.get("renderTargetActive"))
        and bool(opt.get("weaponRigVisibleInAds"))
        and ads_roi.get("center_roi_diff", 0.0) >= 0.02
        and center_roi_entropy >= 2.2
        and ads_vision_toggle_diff >= 0.015
    )
    add_chk(
        "t1_true_3d_pip_scope", "tier1_feature",
        pip_ok,
        {**opt, **ads_roi, "center_roi_entropy": center_roi_entropy, "ads_vision_toggle_diff": ads_vision_toggle_diff, "ads_vision_toggle_full_diff": ads_vision_toggle_full_diff},
        "optic.pipActive && optic.renderTargetActive && optic.weaponRigVisible && visionToggleWorked && centerRoiDiff >= 0.02 && centerRoiEntropy >= 2.2 && adsVisionToggleDiff >= 0.015",
        "True 3D PiP sniper scope with visible weaponRig & vision toggle verified" if pip_ok else f"2D scope overlay or unverified PiP/vision toggle (renderTarget={opt.get('renderTargetActive')}, rig={opt.get('weaponRigVisibleInAds')}, roiDiff={ads_roi.get('center_roi_diff', 0.0)}, roiEntropy={center_roi_entropy}, toggleDiff={ads_vision_toggle_diff})",
    )
    ads_bleed = hud.get("ads", {}).get("adsBleedCount", 99)
    add_chk(
        "t1_hud_ads_zero_bleed", "tier1_feature",
        bool(ads_bleed == 0),
        {"adsBleedCount": ads_bleed, "bleeding": hud.get("ads", {}).get("adsBleeding", [])},
        "adsBleedCount == 0",
        "Zero peripheral HUD bleed during ADS" if ads_bleed == 0 else f"ADS peripheral HUD bleed detected ({ads_bleed} visible widgets during ADS)",
    )
    add_chk(
        "t1_compliance_static_scan", "tier1_feature",
        bool(compliance.get("pass")),
        {"external_urls_count": compliance.get("external_urls_count"), "forbidden_hits_count": compliance.get("forbidden_hits_count")},
        "0 external URLs (excl. XML/SVG NS) & 0 forbidden tokens",
        "Static offline & token compliance passed" if compliance.get("pass") else f"Static scan violations: {compliance.get('external_urls')} {compliance.get('forbidden_hits')}",
    )

    # --- TIER 2: BOUNDARY ---
    col_ok = bool(col.get("pass")) and not bool(col.get("anyFloorTunneling"))
    add_chk(
        "t2_collision_oob_nan", "tier2_boundary",
        col_ok,
        {"anyNaN": col.get("anyNaN"), "outOfBounds": col.get("anyOutOfBounds"), "floorTunneled": col.get("anyFloorTunneling"), "maxPenetration": col.get("maxPenetration")},
        "0 NaN, 0 OOB, 0 floor tunneling, maxPenetration <= 0.05",
        "Collision & boundary invariants passed" if col_ok else "Collision/OOB/tunneling violation",
    )
    add_chk(
        "t2_navgrid_stuck_bound", "tier2_boundary",
        bool(nav.get("pass")),
        {"navStuckCountPresent": nav.get("navStuckCountPresent"), "navStuckCount": nav.get("navStuckCount"), "externalStallRatio": nav.get("externalStallRatio")},
        "navStuckCount present & <= 3 && externalStallRatio <= 0.25",
        "NavGrid tactical AI pathing bounded" if nav.get("pass") else "Missing NavGrid telemetry (navStuckCount) or high AI stall ratio",
    )
    mob_ov = hud.get("mobile", {}).get("overlapCount", 0)
    comb_ov = hud.get("combat", {}).get("overlapCount", 0)
    ov_ok = (not l1.get("desktopOverflow", True)) and (not l1.get("mobileOverflow", True)) and mob_ov == 0 and comb_ov == 0
    add_chk(
        "t2_hud_crowding_overlap", "tier2_boundary",
        ov_ok,
        {"desktopOverflow": l1.get("desktopOverflow"), "mobileOverflow": l1.get("mobileOverflow"), "combatOverlaps": comb_ov, "mobileOverlaps": mob_ov},
        "0 overflow & 0 pairwise DOM HUD overlaps (desktop & 390x844 mobile)",
        "HUD layout overlap/overflow clean" if ov_ok else f"HUD overlap/overflow detected (mobileOverlaps={mob_ov}, combatOverlaps={comb_ov})",
    )
    add_chk(
        "t2_silhouette_contrast", "tier2_boundary",
        bool(silhouette.get("pass")),
        {"min_delta_l": silhouette.get("min_enemy_contrast_delta_l"), "min_michelson": silhouette.get("min_michelson_contrast"), "has_real_projections": silhouette.get("has_real_projections")},
        "real enemy projections && (min_delta_l >= 14.0 or min_michelson >= 0.12)",
        silhouette.get("detail") or ("Enemy wet-tarmac silhouette contrast sufficient" if silhouette.get("pass") else "Low enemy silhouette contrast on wet tarmac"),
    )
    add_chk(
        "t2_restart_zero_leak_r2", "tier2_boundary",
        bool(rst.get("restartCleanR2")),
        rst,
        "restartClean == true && destructibleCover/puddles/activeMods reset",
        "Zero-leak R1+R2 restart verified" if rst.get("restartCleanR2") else "Missing R2 state reset on Escape->Restart (or R1 restart failed)",
    )
    err_zero = (
        len(l1.get("exceptions", [])) == 0
        and len(l1.get("consoleErrors", [])) == 0
        and len(l1.get("shaderErrors", [])) == 0
        and len(l1.get("linkErrors", [])) == 0
        and not l1.get("webglContextLost", False)
    )
    add_chk(
        "t2_zero_runtime_shader_errors", "tier2_boundary",
        err_zero,
        {"exceptions": len(l1.get("exceptions", [])), "consoleErrors": len(l1.get("consoleErrors", [])), "shaderErrors": len(l1.get("shaderErrors", [])), "linkErrors": len(l1.get("linkErrors", [])), "contextLost": l1.get("webglContextLost", False)},
        "0 JS/console/shader/link errors & !webglContextLost",
        "Zero runtime/WebGL errors" if err_zero else "Runtime or WebGL shader/link errors observed",
    )

    # --- TIER 3: CROSS-FEATURE ---
    add_chk(
        "t3_destructible_cover_los", "tier3_cross_feature",
        bool(cov.get("pass")),
        cov,
        "destroyed === true && obstacleRemoved && hasLineOfSight(false -> true)",
        "Destructible cover destruction & LOS transition verified" if cov.get("pass") else "Missing destructible cover AABB removal / LOS transition",
    )
    add_chk(
        "t3_conductive_puddle_emp", "tier3_cross_feature",
        bool(pud.get("pass")),
        pud,
        "puddle.electrified === true && shockDamageApplied",
        "Conductive wet-puddle elemental reaction verified" if pud.get("pass") else "Missing gameplay conductive puddles / shock damage reaction",
    )
    sectors_vis = r2.get("sectorsVisited", [])
    add_chk(
        "t3_multi_biome_sector_transition", "tier3_cross_feature",
        len(sectors_vis) >= 2,
        {"sectorsVisited": sectors_vis},
        "sectorsVisited.length >= 2",
        "Multi-sector traversal verified" if len(sectors_vis) >= 2 else f"Single/missing sector telemetry (sectorsVisited={sectors_vis})",
    )
    add_chk(
        "t3_boss_weakpoint_mutation", "tier3_cross_feature",
        bool(boss_wp.get("pass")),
        boss_wp,
        "bossWeakpoints.length >= 2 && weakpointDestroyed && salvoMutated",
        "Multi-part Boss weakpoint destruction mutating salvo verified" if boss_wp.get("pass") else "Missing multi-part destructible Boss weakpoints",
    )
    vis_ads_ok = (
        all_non_blank
        and mean_entropy >= 4.2
        and diff_ads >= 0.03
        and diff_move >= 0.02
        and ads_bleed == 0
        and center_roi_entropy >= 2.2
        and ads_vision_toggle_diff >= 0.015
    )
    add_chk(
        "t3_ads_pip_visual_integrity", "tier3_cross_feature",
        vis_ads_ok,
        {"all_non_blank": all_non_blank, "mean_entropy": mean_entropy, "diff_ads": diff_ads, "diff_move": diff_move, "ads_bleed": ads_bleed, "center_roi_entropy": center_roi_entropy, "ads_vision_toggle_diff": ads_vision_toggle_diff},
        "all_non_blank && entropy >= 4.2 && diff_ads >= 0.03 && diff_move >= 0.02 && ads_bleed == 0 && center_roi_entropy >= 2.2 && ads_vision_toggle_diff >= 0.015",
        "Cross-panel pixel diversity & ADS visual integrity passed" if vis_ads_ok else f"Visual integrity failed (ads_bleed={ads_bleed}, center_roi_entropy={center_roi_entropy}, toggle_diff={ads_vision_toggle_diff}, diff_ads={diff_ads})",
    )

    # --- TIER 4: WORKLOAD & GENERALIZATION ---
    perf = l1.get("combatPerf") or {}
    perf_ok = bool(perf.get("fps", 0) >= 25 and perf.get("p99Ms", 999) <= 80)
    add_chk(
        "t4_sustained_combat_perf", "tier4_workload",
        perf_ok,
        perf,
        "fps >= 25 && p99Ms <= 80",
        "Sustained combat framerate passed" if perf_ok else f"Combat perf below threshold: {perf}",
    )
    det_ok = (
        bool(det.get("pass"))
        and bool(det.get("seedMatch"))
        and bool(det.get("hashMatch"))
        and bool(det.get("diffSeedDiverges"))
    )
    add_chk(
        "t4_mulberry32_deterministic_replay", "tier4_workload",
        det_ok,
        det,
        "3 independent fresh Chrome tabs (A1,A2 with ?seed=<seed>; B with ?seed=<seed+1>): seedMatch && hashA1 === hashA2 && hashA1 !== hashB",
        "Mulberry32 deterministic ?seed= replay parity & seed+1 divergence verified" if det_ok else f"Deterministic ?seed= replay check failed (seedA1={det.get('seedA1Reported')}, seedB={det.get('seedBReported')}, hashMatch={det.get('hashMatch')}, diffSeedDiverges={det.get('diffSeedDiverges')})",
    )
    add_chk(
        "t4_rl_trajectory_jsonl_export", "tier4_workload",
        bool(rl.get("pass")),
        rl,
        "frames >= 30 && monotonicTms && finiteObs && validActionReward",
        "Embodied RL trajectory JSONL export validated" if rl.get("pass") else "Missing or invalid RL trajectory JSONL export",
    )

    # Suite check
    if suite_eval is None:
        suite_pass = False
        add_chk(
            "t4_multi_biome_suite", "tier4_workload",
            False,
            {"distinct_biomes": 0, "min_pair_diff": 0.0},
            ">= 3 distinct compiled biome builds, 0 errors, min_pair_diff >= 0.08",
            "Missing --suite-targets / --biomes-dir (>= 3 distinct compiled biome HTML builds required)",
        )
    else:
        suite_pass = bool(suite_eval.get("pass", False))
        add_chk(
            "t4_multi_biome_suite", "tier4_workload",
            suite_pass,
            {
                "targets_count": suite_eval.get("targets_count", 0),
                "distinct_biomes": suite_eval.get("distinct_biomes", []),
                "min_pair_diff": suite_eval.get("min_pair_diff", 0.0),
            },
            ">= 3 distinct compiled biome builds, 0 errors, min_pair_diff >= 0.08",
            suite_eval.get("detail", "Multi-biome compiler suite check"),
        )

    # Summarize tiers
    tiers: dict[str, dict[str, Any]] = {}
    for tname in ("tier1_feature", "tier2_boundary", "tier3_cross_feature", "tier4_workload"):
        tchecks = [c for c in checks.values() if c["tier"] == tname]
        passed_n = sum(1 for c in tchecks if c["passed"])
        tiers[tname] = {
            "total": len(tchecks),
            "passed": passed_n,
            "failed": len(tchecks) - passed_n,
            "pass": passed_n == len(tchecks),
        }

    single_target_r2_checks = [k for k in checks if k != "t4_multi_biome_suite"]
    r2_pass = all(checks[k]["passed"] for k in single_target_r2_checks)
    overall_pass = bool(r1_pass and r2_pass and suite_pass)

    total_checks = len(checks)
    passed_checks = sum(1 for c in checks.values() if c["passed"])
    composite_r2 = round(100.0 * passed_checks / max(1, total_checks), 2)

    anti_reward_hacking = {
        "all_non_blank": all_non_blank,
        "mean_entropy": mean_entropy,
        "mean_inter_panel_diff": mean_panel_diff,
        "canvas_pixel_diff_move": diff_move,
        "canvas_pixel_diff_ads": diff_ads,
        "canvas_pixel_diff_combat": diff_combat,
        "ads_center_roi_diff": ads_roi.get("center_roi_diff", 0.0),
        "ads_outer_roi_diff": ads_roi.get("outer_roi_diff", 0.0),
        "ads_center_roi_entropy": center_roi_entropy,
        "ads_vision_toggle_diff": ads_vision_toggle_diff,
        "ads_vision_toggle_full_diff": ads_vision_toggle_full_diff,
        "zero_hud_bleed_ads": ads_bleed == 0,
        "deterministic_replay_match": det_ok,
        "deterministic_diff_seed_diverges": bool(det.get("diffSeedDiverges")),
        "hash_a": det.get("hashA1") or det.get("hashA"),
        "hash_b": det.get("hashA2") or det.get("hashB"),
        "hash_diff_seed": det.get("hashDiffSeed"),
        "exceptions": len(l1.get("exceptions", [])),
        "console_errors": len(l1.get("consoleErrors", [])),
        "external_requests": len(l1.get("externalRequests", [])),
    }

    return {
        "schema_version": "track3_eval_r2.v1",
        "target": cdp_report.get("target"),
        "overall_pass": overall_pass,
        "r1_pass": r1_pass,
        "r2_pass": r2_pass,
        "suite_pass": suite_pass,
        "composite_score_r1": composite_r1,
        "composite_score_r2": composite_r2,
        "score_breakdown_r1": score_breakdown_r1,
        "tiers": tiers,
        "checks": checks,
        "anti_reward_hacking": anti_reward_hacking,
        "compliance": compliance,
        "silhouette_contrast": silhouette,
        "l1_runtime": l1,
        "l2_playtest": l2,
        "r2_playtest": r2,
        "l3_visual_metrics": {
            "all_non_blank": all_non_blank,
            "mean_entropy": mean_entropy,
            "mean_colorfulness": mean_colorfulness,
            "mean_dark_ratio": mean_dark,
            "mean_inter_panel_diff": mean_panel_diff,
            "panels": visual_panels_r2,
        },
        "suite_results": suite_eval,
        "contact_sheet": str(contact_path),
        "contact_sheet_r2": str(contact_r2_path),
        "shots": shots,
    }
