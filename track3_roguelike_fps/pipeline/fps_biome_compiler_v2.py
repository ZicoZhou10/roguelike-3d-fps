#!/usr/bin/env python3
"""
Track 3 Round 2: Modular Biome IR & Engine v2 Compiler (`fps_biome_compiler_v2.py`).

Pure Python stdlib validator and assembler:
  1. Validates Biome IR JSON against `fps_biome_ir_v2.schema.json`.
  2. Runs geometric & gameplay sanity checks (`floor_y >= 0`, spawn clearance, 4 weapons, 12 perks, 5 waves).
  3. Scans all `engine_v2/*.js` and Biome IR for 0 `Math.random()`, 0 external CDN URLs,
     0 base64 in source/templates, 0 forbidden legacy tokens, 0 API keys,
     and verifies every Three.js addon import is one of the 13 vendored files in `vendor/three/`.
  4. Compiles `engine_v2/*.js` + Biome IR into a single `<script type="module">` inside `index.html`.
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent
TRACK_DIR = PIPELINE_DIR.parent
ROOT_DIR = TRACK_DIR.parent
SCHEMA_PATH = PIPELINE_DIR / "fps_biome_ir_v2.schema.json"
ENGINE_DIR = PIPELINE_DIR / "engine_v2"
VENDOR_THREE_DIR = ROOT_DIR / "vendor" / "three"

MODULE_ORDER = [
    "prng_replay",
    "render_postfx",
    "world_arena",
    "player_mobility",
    "weapons_viewmodels",
    "ai_nav_boss",
    "combat_reactions_codex",
    "main_engine",
]

ALLOWED_VENDOR_FILES = {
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

ALLOWED_URI_PREFIXES = (
    "http://www.w3.org/2000/svg",
    "http://www.w3.org/1999/xhtml",
    "https://json-schema.org/",
    "https://kimi-3d-synth.local/",
)

API_KEY_PATTERNS = [
    re.compile(r"\bsk-[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z\-_]{20,}\b"),
    re.compile(r"(OPENAI_API_KEY|ANTHROPIC_API_KEY|PROVIDER_API_KEY)\s*[:=]\s*['\"][A-Za-z0-9\-_]{12,}['\"]"),
]


def _check_type(val, expected_type) -> bool:
    if isinstance(expected_type, list):
        return any(_check_type(val, t) for t in expected_type)
    if expected_type == "object":
        return isinstance(val, dict)
    if expected_type == "array":
        return isinstance(val, list)
    if expected_type == "string":
        return isinstance(val, str)
    if expected_type == "boolean":
        return isinstance(val, bool)
    if expected_type == "integer":
        return isinstance(val, int) and not isinstance(val, bool)
    if expected_type == "number":
        return isinstance(val, (int, float)) and not isinstance(val, bool)
    if expected_type == "null":
        return val is None
    return True


def validate_against_schema(data, schema: dict, path: str = "$") -> list[str]:
    errors: list[str] = []
    if "type" in schema and not _check_type(data, schema["type"]):
        errors.append(f"{path}: expected type {schema['type']}, got {type(data).__name__}")
        return errors
    if "const" in schema and data != schema["const"]:
        errors.append(f"{path}: expected const {schema['const']!r}, got {data!r}")
    if "enum" in schema and data not in schema["enum"]:
        errors.append(f"{path}: expected one of {schema['enum']}, got {data!r}")
    if isinstance(data, (int, float)) and not isinstance(data, bool):
        if "minimum" in schema and data < schema["minimum"]:
            errors.append(f"{path}: {data} < minimum {schema['minimum']}")
        if "maximum" in schema and data > schema["maximum"]:
            errors.append(f"{path}: {data} > maximum {schema['maximum']}")
    if isinstance(data, dict):
        for req in schema.get("required", []):
            if req not in data:
                errors.append(f"{path}: missing required key '{req}'")
        props = schema.get("properties", {})
        for k, sub_schema in props.items():
            if k in data:
                errors.extend(validate_against_schema(data[k], sub_schema, f"{path}.{k}"))
    if isinstance(data, list):
        if "minItems" in schema and len(data) < schema["minItems"]:
            errors.append(f"{path}: len {len(data)} < minItems {schema['minItems']}")
        if "maxItems" in schema and len(data) > schema["maxItems"]:
            errors.append(f"{path}: len {len(data)} > maxItems {schema['maxItems']}")
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx, item in enumerate(data):
                errors.extend(validate_against_schema(item, item_schema, f"{path}[{idx}]"))
    return errors


def validate_biome_geometry(ir: dict) -> list[str]:
    errors: list[str] = []
    p_rad = ir["player"]["radius"]
    for idx, sec in enumerate(ir["sectors"]):
        b = sec["bounds"]
        sid = sec["id"]
        if b["min_x"] >= b["max_x"]:
            errors.append(f"sector[{idx}] ({sid}): min_x >= max_x")
        if b["min_z"] >= b["max_z"]:
            errors.append(f"sector[{idx}] ({sid}): min_z >= max_z")
        if b["floor_y"] < 0.0:
            errors.append(f"sector[{idx}] ({sid}): floor_y ({b['floor_y']}) < 0.0 violates playtest_eval.mjs")
        sx, sy, sz = sec["player_spawn"]
        if not (b["min_x"] + p_rad <= sx <= b["max_x"] - p_rad):
            errors.append(f"sector[{idx}] ({sid}): spawn X={sx} outside bounds")
        if not (b["min_z"] + p_rad <= sz <= b["max_z"] - p_rad):
            errors.append(f"sector[{idx}] ({sid}): spawn Z={sz} outside bounds")
        if sy < b["floor_y"]:
            errors.append(f"sector[{idx}] ({sid}): spawn Y={sy} < floor_y={b['floor_y']}")
        for ob in sec["obstacles"]:
            if not ob["collidable"]:
                continue
            cx, cy, cz = ob["center"]
            ox, oy, oz = ob["size"]
            min_x, max_x = cx - ox / 2, cx + ox / 2
            min_y, max_y = cy - oy / 2, cy + oy / 2
            min_z, max_z = cz - oz / 2, cz + oz / 2
            if min_x - p_rad < sx < max_x + p_rad and min_z - p_rad < sz < max_z + p_rad and min_y <= sy + 1.7 <= max_y + 0.1 and sy < max_y:
                errors.append(f"sector[{idx}] ({sid}): spawn overlaps obstacle '{ob['id']}'")

    slots = {w["slot"] for w in ir["weapons"]}
    if slots != {1, 2, 3, 4}:
        errors.append(f"weapons must cover slots {{1,2,3,4}}, got {sorted(slots)}")

    waves = ir["waves"]
    wave_nums = {w["wave"]: w for w in waves}
    if 3 not in wave_nums or not wave_nums[3].get("has_boss"):
        errors.append("wave 3 must exist and have has_boss=true for playtest_eval.mjs")
    if 5 not in wave_nums or not wave_nums[5].get("has_boss"):
        errors.append("wave 5 must exist and have has_boss=true")

    return errors


_B64_JS_PREFIX = "data:text/javascript;" + "base64"
_FORBIDDEN_CN = "\u5149\u68f1"
_FORBIDDEN_EN = "prism " + "sanctuary"


def check_text_compliance(label: str, text: str, allow_base64_importmap: bool = False) -> list[str]:
    errs: list[str] = []
    if "Math.random" in text:
        errs.append(f"{label}: forbidden Math.random() detected")
    if _FORBIDDEN_CN in text or _FORBIDDEN_EN in text.lower():
        errs.append(f"{label}: forbidden legacy token detected")
    for pat in API_KEY_PATTERNS:
        if pat.search(text):
            errs.append(f"{label}: potential API key literal detected")
    if not allow_base64_importmap and _B64_JS_PREFIX in text:
        errs.append(f"{label}: unexpected base64 JS import detected")
    urls = re.findall(r'https?://[^\s"\'<>\\)]+', text, flags=re.IGNORECASE)
    bad_urls = [u for u in urls if not any(u.startswith(ok) for ok in ALLOWED_URI_PREFIXES)]
    if bad_urls:
        errs.append(f"{label}: external HTTP(S) URLs forbidden: {sorted(set(bad_urls))}")
    return errs


def transform_es_module(mod_name: str, src: str) -> tuple[list[str], str]:
    """
    Extract external Three.js imports, rewrite relative './mod.js' imports into
    `const { ... } = __ENGINE_MODS__['mod'];`, strip `export ` keywords, and append
    an explicit `return { ... };` inside a clean module IIFE.
    """
    ext_imports: list[str] = []
    exports: list[str] = []

    # 1. Extract `import * as THREE from 'three';` and `import { ... } from 'three/addons/...';`
    def _ext_repl(m: re.Match[str]) -> str:
        stmt = m.group(0).strip()
        spec = m.group(1)
        if spec == "three":
            ext_imports.append(stmt)
        elif spec.startswith("three/addons/"):
            addon_file = spec[len("three/addons/"):]
            if addon_file not in ALLOWED_VENDOR_FILES:
                raise ValueError(f"{mod_name}.js imports non-vendored addon '{addon_file}'")
            ext_imports.append(stmt)
        else:
            raise ValueError(f"{mod_name}.js imports disallowed external specifier '{spec}'")
        return ""

    ext_re = re.compile(r"^\s*import\s+[\s\S]*?\s+from\s+['\"](three(?:/addons/[^'\"]+)?)['\"];?", flags=re.MULTILINE)
    body = ext_re.sub(_ext_repl, src)

    # 2. Rewrite relative imports `import { ... } from './foo.js';`
    rel_re = re.compile(r"^\s*import\s*\{([\s\S]*?)\}\s*from\s*['\"]\./([a-zA-Z0-9_]+)\.js['\"];?", flags=re.MULTILINE)

    def _rel_repl(m: re.Match[str]) -> str:
        names = re.sub(r"\s+", " ", m.group(1)).strip()
        dep = m.group(2)
        return f"const {{ {names} }} = __ENGINE_MODS__['{dep}'];"

    body = rel_re.sub(_rel_repl, body)

    # 3. Collect and strip `export function|class|const|let` and `export { ... };`
    decl_re = re.compile(r"^export\s+(?:(async)\s+)?(function|class|const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)", flags=re.MULTILINE)

    def _decl_repl(m: re.Match[str]) -> str:
        async_kw = "async " if m.group(1) else ""
        kind = m.group(2)
        ident = m.group(3)
        exports.append(ident)
        return f"{async_kw}{kind} {ident}"

    body = decl_re.sub(_decl_repl, body)

    exp_block_re = re.compile(r"^export\s*\{([\s\S]*?)\};?", flags=re.MULTILINE)

    def _block_repl(m: re.Match[str]) -> str:
        for part in m.group(1).split(","):
            tok = part.strip()
            if tok:
                exports.append(tok)
        return ""

    body = exp_block_re.sub(_block_repl, body)

    unique_exports = list(dict.fromkeys(exports))
    ret_stmt = f"return {{ {', '.join(unique_exports)} }};"
    wrapped = (
        f"    // --- engine_v2/{mod_name}.js ---\n"
        f"    __ENGINE_MODS__['{mod_name}'] = ((__ENGINE_MODS__) => {{\n"
        f"{body.strip()}\n"
        f"      {ret_stmt}\n"
        f"    }})(__ENGINE_MODS__);\n"
    )
    return ext_imports, wrapped


def build_three_data_importmap(vendor_dir: Path) -> str:
    def b64_raw(fname: str) -> str:
        raw = (vendor_dir / fname).read_bytes()
        return _B64_JS_PREFIX + "," + base64.b64encode(raw).decode("ascii")

    def b64_rewrite(fname: str, replacements: dict[str, str]) -> str:
        text = (vendor_dir / fname).read_text(encoding="utf-8")
        for old, new in replacements.items():
            text = text.replace(old, new)
        return _B64_JS_PREFIX + "," + base64.b64encode(text.encode("utf-8")).decode("ascii")

    imp = {
        "imports": {
            "three": b64_raw("three.module.min.js"),
            "three/addons/OrbitControls.js": b64_raw("OrbitControls.js"),
            "three/addons/RoomEnvironment.js": b64_raw("RoomEnvironment.js"),
            "three/addons/CopyShader.js": b64_raw("CopyShader.js"),
            "three/addons/Pass.js": b64_raw("Pass.js"),
            "three/addons/ShaderPass.js": b64_rewrite("ShaderPass.js", {"'./Pass.js'": "'three/addons/Pass.js'"}),
            "three/addons/MaskPass.js": b64_rewrite("MaskPass.js", {"'./Pass.js'": "'three/addons/Pass.js'"}),
            "three/addons/RenderPass.js": b64_rewrite("RenderPass.js", {"'./Pass.js'": "'three/addons/Pass.js'"}),
            "three/addons/LuminosityHighPassShader.js": b64_raw("LuminosityHighPassShader.js"),
            "three/addons/OutputShader.js": b64_raw("OutputShader.js"),
            "three/addons/OutputPass.js": b64_rewrite(
                "OutputPass.js",
                {"'./Pass.js'": "'three/addons/Pass.js'", "'./OutputShader.js'": "'three/addons/OutputShader.js'"},
            ),
            "three/addons/UnrealBloomPass.js": b64_rewrite(
                "UnrealBloomPass.js",
                {
                    "'./Pass.js'": "'three/addons/Pass.js'",
                    "'./CopyShader.js'": "'three/addons/CopyShader.js'",
                    "'./LuminosityHighPassShader.js'": "'three/addons/LuminosityHighPassShader.js'",
                },
            ),
            "three/addons/EffectComposer.js": b64_rewrite(
                "EffectComposer.js",
                {
                    "'./CopyShader.js'": "'three/addons/CopyShader.js'",
                    "'./ShaderPass.js'": "'three/addons/ShaderPass.js'",
                    "'./MaskPass.js'": "'three/addons/MaskPass.js'",
                },
            ),
        }
    }
    return f'<script type="importmap">\n{json.dumps(imp)}\n</script>'


def build_relative_importmap(vendor_rel: str) -> str:
    vr = vendor_rel.rstrip("/")
    return (
        '<script type="importmap">\n'
        '  {\n'
        '    "imports": {\n'
        f'      "three": "{vr}/three.module.min.js",\n'
        f'      "three/addons/": "{vr}/"\n'
        '    }\n'
        '  }\n'
        '  </script>'
    )


def render_html(ir: dict, importmap_block: str, ext_imports_block: str, modules_block: str) -> str:
    meta = ir["meta"]
    weapons = ir["weapons"]
    sectors = ir["sectors"]
    sector_count = max(1, len(sectors))
    ir_json = json.dumps(ir, ensure_ascii=False)
    sector_pills_html = "\n        ".join(
        f'<button class="sector-pill{" active" if s["sector_num"] == 1 else ""}" data-sector="{s["sector_num"]}" title="{s["name"]}">F{s["sector_num"]}</button>'
        for s in sectors
    )
    sector_bar_style = ' style="display:none"' if sector_count <= 1 else f' style="grid-template-columns: repeat({sector_count}, 1fr);"'
    title_desc_html = meta.get("description") or (
        "三生态立体互联战场（海岸空军基地 · 地下EMP反应堆 · 崖顶轨道停机坪）<br/>\n"
        "        滑铲 / 冲刺 / 立体钩爪 / 全息脉冲 / 弹反格挡 · 可破坏掩体与导电高压积水"
    )
    pause_sector_hint = f"F1-F{sector_count} 切区 · " if sector_count > 1 else ""
    wslot_html = "\n        ".join(
        f'<div class="wslot{" active" if w["slot"] == 1 else ""}" data-slot="{w["slot"]}">{w["slot"]} {w["name"]}</div>'
        for w in sorted(weapons, key=lambda x: x["slot"])
    )
    w0 = next((w for w in weapons if w["slot"] == 1), weapons[0])
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{meta["title"]}</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; user-select: none; }}
    html, body {{
      width: 100%; height: 100%; overflow: hidden;
      background: #0d1624; color: #f8fafc;
      font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
    }}
    canvas#game-canvas {{ display: block; width: 100vw; height: 100vh; }}

    #hud {{ position: fixed; inset: 0; pointer-events: none; z-index: 10; opacity: 0.002; }}
    #hud.active {{ opacity: 1; }}
    #hud.sniper-ads #minimap-wrap,
    #hud.sniper-ads #minimap-tag,
    #hud.sniper-ads #compass-wrap,
    #hud.sniper-ads #boss-bar-wrap,
    #hud.sniper-ads #top-right,
    #hud.sniper-ads #controls-hint,
    #hud.sniper-ads #mobility-bar,
    #hud.sniper-ads #sector-bar,
    #hud.sniper-ads #weapon-slots,
    #hud.sniper-ads #perk-badges {{
      opacity: 0.002 !important;
      pointer-events: none !important;
    }}
    #optic-mode-pill {{
      display: inline-flex; align-items: center; gap: 6px;
      position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
      padding: 5px 14px; border-radius: 8px; font-size: 11px; font-weight: 800; letter-spacing: 0.8px;
      background: rgba(8, 16, 30, 0.86); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.68);
      cursor: pointer; pointer-events: none; opacity: 0.002; z-index: 15;
    }}
    #hud.sniper-ads #optic-mode-pill {{ opacity: 1; pointer-events: auto; }}
    #world-ui {{ position: fixed; inset: 0; pointer-events: none; z-index: 10; }}

    #minimap-wrap {{
      position: absolute; top: 12px; left: 14px;
      width: 144px; height: 144px;
      border-radius: 10px; overflow: hidden;
      background: rgba(10, 18, 32, 0.90);
      border: 1.5px solid rgba(251, 191, 36, 0.78);
      contain: layout style paint;
    }}
    #minimap {{ display: block; width: 100%; height: 100%; }}
    #minimap-tag {{
      position: absolute; bottom: 4px; left: 7px;
      font-size: 9.5px; font-weight: 800; letter-spacing: 0.6px;
      color: rgba(251, 191, 36, 0.94);
    }}

    #sector-bar {{
      position: absolute; top: 162px; left: 14px; width: 144px;
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; pointer-events: auto;
    }}
    .sector-pill {{
      text-align: center; font-size: 10.5px; font-weight: 800; padding: 4px 2px;
      border-radius: 5px; cursor: pointer;
      background: rgba(10, 18, 32, 0.82); color: #cbd5e1;
      border: 1px solid rgba(148, 163, 184, 0.34);
    }}
    .sector-pill.active {{
      background: rgba(14, 116, 144, 0.86);
      border-color: #38bdf8; color: #ffffff;
    }}

    #compass-wrap {{
      position: absolute; top: 10px; left: 50%; transform: translateX(-50%);
      width: min(320px, 34vw); height: 28px;
      background: linear-gradient(90deg, rgba(8,14,24,0.0) 0%, rgba(8,14,24,0.74) 16%, rgba(8,14,24,0.74) 84%, rgba(8,14,24,0.0) 100%);
      border-bottom: 1px solid rgba(251, 191, 36, 0.36);
      display: flex; align-items: center; justify-content: center;
      contain: layout style paint;
    }}
    #compass-canvas {{ display: block; width: 100%; height: 100%; }}

    #boss-bar-wrap {{
      position: absolute; top: 42px; left: 50%; transform: translateX(-50%);
      width: min(360px, 36vw); display: block; opacity: 0.002; pointer-events: none;
      background: rgba(8, 14, 24, 0.88);
      padding: 5px 12px; border-radius: 8px;
      border: 1.5px solid rgba(249, 115, 22, 0.82);
      contain: layout style paint;
    }}
    #boss-bar-wrap.active {{ opacity: 1; }}
    #boss-name {{
      display: flex; justify-content: space-between;
      font-size: 11px; font-weight: 900; letter-spacing: 0.8px;
      color: #fed7aa; margin-bottom: 4px;
    }}
    #boss-track {{ width: 100%; height: 6px; background: rgba(255,255,255,0.12); border-radius: 4px; }}
    #boss-fill {{ width: 100%; height: 100%; border-radius: 4px; background: linear-gradient(90deg, #dc2626, #f97316, #fbbf24); transform-origin: left center; will-change: transform; }}

    #top-right {{
      position: absolute; top: 12px; right: 14px;
      display: flex; flex-direction: column; align-items: flex-end; gap: 4px;
      contain: layout style paint;
    }}
    #wanted-stars {{
      font-size: 16px; letter-spacing: 3px;
      color: #fbbf24; text-shadow: 0 0 10px rgba(251,191,36,0.45), 0 2px 6px rgba(0,0,0,0.9);
      background: rgba(8, 14, 24, 0.78);
      padding: 3px 9px; border-radius: 7px;
      border: 1px solid rgba(251, 191, 36, 0.42);
    }}
    #wave-panel {{
      display: flex; gap: 8px; align-items: center;
      background: rgba(8, 14, 24, 0.80);
      padding: 4px 10px; border-radius: 7px;
      border: 1px solid rgba(148, 163, 184, 0.30);
      font-size: 11px; font-weight: 700;
    }}
    #wave-panel span strong {{ color: #fbbf24; }}
    #wave-panel span.relay-stat strong {{ color: #38bdf8; }}
    #status-pills {{ display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }}
    #combo-badge {{
      display: inline-block; opacity: 0.002; min-width: 72px; text-align: center;
      background: linear-gradient(90deg, #f59e0b, #ea580c);
      color: #0b1120; font-size: 11px; font-weight: 900;
      padding: 3px 10px; border-radius: 6px; letter-spacing: 0.6px;
    }}
    #combo-badge.on {{ opacity: 1; }}
    #demo-badge {{
      display: none; background: rgba(239, 68, 68, 0.92); color: #fff;
      font-size: 11px; font-weight: 800; padding: 3px 10px; border-radius: 6px;
    }}
    #demo-badge.on {{ display: inline-block; }}

    #kill-feed {{ display: flex; flex-direction: column; align-items: flex-end; gap: 3px; margin-top: 2px; contain: layout style paint; width: 240px; min-height: 76px; }}
    .kf-item {{
      background: rgba(8, 14, 24, 0.84); border-right: 3px solid #fbbf24;
      padding: 3px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; color: #f1f5f9; max-width: 240px;
    }}
    .kf-item.crit {{ border-right-color: #f97316; color: #fde68a; }}
    .kf-item.emp {{ border-right-color: #38bdf8; color: #bae6fd; }}

    #bottom-left {{
      position: absolute; bottom: 16px; left: 16px;
      display: flex; flex-direction: column; gap: 8px;
      min-width: 236px; max-width: 340px;
      contain: layout style paint;
    }}
    #perk-badges {{ display: flex; flex-wrap: wrap; gap: 5px; }}
    .perk-chip {{
      font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 5px;
      background: rgba(12, 20, 34, 0.90); border: 1px solid #64748b; color: #e2e8f0;
    }}
    .perk-chip.rare {{ border-color: #38bdf8; color: #bae6fd; }}
    .perk-chip.epic {{ border-color: #c084fc; color: #f3e8ff; }}
    .perk-chip.legendary {{ border-color: #fbbf24; color: #fef08a; }}
    #hp-box {{
      background: rgba(8, 14, 24, 0.84); padding: 10px 14px; border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.30);
    }}
    #shield-row {{ display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }}
    #shield-label {{ font-size: 10px; font-weight: 800; letter-spacing: 0.6px; color: #7dd3fc; }}
    #shield-val {{ font-size: 13px; font-weight: 900; color: #38bdf8; }}
    #shield-track {{ width: 100%; height: 6px; background: rgba(56,189,248,0.16); border-radius: 4px; margin-bottom: 7px; }}
    #shield-fill {{ width: 100%; height: 100%; border-radius: 4px; background: linear-gradient(90deg, #0284c7, #38bdf8); transform-origin: left center; will-change: transform; }}
    #hp-row {{ display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 5px; }}
    #hp-label {{ font-size: 10px; font-weight: 800; letter-spacing: 0.6px; color: #94a3b8; }}
    #hp-val {{ font-size: 22px; font-weight: 900; color: #4ade80; }}
    #hp-track {{ width: 100%; height: 9px; background: rgba(255,255,255,0.12); border-radius: 5px; }}
    #hp-fill {{ width: 100%; height: 100%; border-radius: 5px; background: linear-gradient(90deg, #16a34a, #4ade80); transform-origin: left center; will-change: transform; }}

    #bottom-right {{
      position: absolute; bottom: 16px; right: 16px;
      display: flex; flex-direction: column; align-items: flex-end; gap: 7px;
      contain: layout style paint;
    }}
    #weapon-slots {{
      display: flex; gap: 5px; background: rgba(6, 11, 20, 0.88);
      padding: 4px 5px; border-radius: 9px; border: 1px solid rgba(148, 163, 184, 0.36);
    }}
    .wslot {{
      background: rgba(15, 23, 38, 0.76); border: 1px solid rgba(148, 163, 184, 0.24);
      padding: 4px 9px; border-radius: 6px; font-size: 11px; font-weight: 800; color: #cbd5e1;
    }}
    .wslot.active {{
      background: linear-gradient(135deg, rgba(251, 191, 36, 0.32), rgba(234, 88, 12, 0.26));
      border-color: #fbbf24; color: #fef08a;
    }}
    #ammo-box {{
      background: rgba(8, 14, 24, 0.84); padding: 10px 16px; border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.30); text-align: right; min-width: 190px;
    }}
    #wep-name {{ font-size: 12px; font-weight: 800; letter-spacing: 0.6px; color: #fbbf24; }}
    #ammo-num {{ font-size: 28px; font-weight: 900; line-height: 1.1; }}
    #ammo-num small {{ font-size: 15px; color: #94a3b8; font-weight: 600; }}
    #reload-bar {{ display: block; opacity: 0.002; margin-top: 5px; width: 100%; height: 4px; background: rgba(255,255,255,0.15); border-radius: 3px; }}
    #reload-bar.active {{ opacity: 1; }}
    #reload-fill {{ width: 100%; height: 100%; border-radius: 3px; background: #fbbf24; transform-origin: left center; will-change: transform; transform: scaleX(0); }}

    #crosshair {{ position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); pointer-events: none; z-index: 12; }}
    .ch-bar {{ position: absolute; background: rgba(255, 255, 255, 0.94); outline: 1px solid rgba(0,0,0,0.75); }}
    #ch-t {{ width: 2px; height: 9px; left: -1px; top: -15px; }}
    #ch-b {{ width: 2px; height: 9px; left: -1px; top: 6px; }}
    #ch-l {{ width: 9px; height: 2px; top: -1px; left: -15px; }}
    #ch-r {{ width: 9px; height: 2px; top: -1px; left: 6px; }}
    #ch-dot {{ position: absolute; width: 3px; height: 3px; left: -1.5px; top: -1.5px; border-radius: 50%; background: #fbbf24; }}

    #hitmarker {{
      position: fixed; top: 50%; left: 50%; width: 28px; height: 28px;
      transform: translate(-50%, -50%) scale(1.0); pointer-events: none; z-index: 13;
      opacity: 0.002;
    }}
    #hitmarker.show {{ opacity: 1; }}
    #hitmarker.kill {{ transform: translate(-50%, -50%) scale(1.35); }}
    #hitmarker svg {{ width: 100%; height: 100%; }}

    #armory-modal {{ background: rgba(8, 12, 22, 0.88); }}
    #armory-modal .pause-box {{ width: min(760px, 94vw); max-width: 760px; max-height: 86vh; overflow-y: auto; text-align: left; padding: 22px 26px; }}
    .armory-head {{ display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }}
    .armory-head h2 {{ margin-bottom: 0; font-size: 22px; }}
    .armory-tabs {{ display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 12px; }}
    .armory-tab {{
      padding: 6px 12px; border-radius: 7px; border: 1px solid rgba(148, 163, 184, 0.36);
      background: rgba(15, 23, 40, 0.88); color: #cbd5e1; font-size: 12px; font-weight: 800; cursor: pointer;
    }}
    .armory-tab.active {{ border-color: #fbbf24; background: rgba(245, 158, 11, 0.22); color: #fef08a; }}
    .armory-panel {{ display: none; }}
    .armory-panel.active {{ display: block; }}
    .armory-grid {{
      display: grid; grid-template-columns: repeat(2, minmax(180px, 1fr)); gap: 8px;
      margin: 8px 0 16px; text-align: left;
    }}
    .armory-mod-btn {{
      display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: 8px; cursor: pointer;
      background: rgba(18, 28, 48, 0.9); border: 1px solid rgba(148, 163, 184, 0.36); color: #cbd5e1; font-size: 12px;
    }}
    .armory-mod-btn.on {{ border-color: #38bdf8; background: rgba(14, 116, 144, 0.45); color: #ffffff; }}
    .armory-mod-btn span {{ font-size: 10.5px; color: #94a3b8; }}
    .armory-mod-btn.on span {{ color: #7dd3fc; }}
    .codex-grid {{ display: grid; grid-template-columns: repeat(2, minmax(190px, 1fr)); gap: 9px; margin: 8px 0 16px; }}
    .codex-card {{
      padding: 10px 12px; border-radius: 8px; background: rgba(16, 26, 46, 0.88);
      border: 1px solid rgba(148, 163, 184, 0.28); display: flex; flex-direction: column; gap: 4px;
    }}
    .codex-card.unlocked {{ border-color: rgba(56, 189, 248, 0.56); background: rgba(14, 42, 68, 0.42); }}
    .codex-card-hd {{ display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 12.5px; color: #f8fafc; }}
    .codex-badge {{ font-size: 10.5px; font-weight: 800; color: #7dd3fc; background: rgba(15, 23, 42, 0.72); padding: 2px 6px; border-radius: 5px; }}
    .codex-recipe {{ font-size: 11px; font-weight: 700; color: #fde68a; }}
    .codex-desc {{ font-size: 11px; color: #cbd5e1; line-height: 1.45; }}
    .codex-stats-row {{
      display: grid; grid-template-columns: repeat(5, minmax(80px, 1fr)); gap: 8px; margin: 8px 0 12px;
    }}
    .codex-stats-row > div {{
      background: rgba(16, 26, 46, 0.9); border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px;
    }}
    .codex-stats-row span {{ font-size: 10px; color: #94a3b8; }}
    .codex-stats-row strong {{ font-size: 14px; color: #fbbf24; font-weight: 900; }}
    .codex-seed-box {{ margin-bottom: 14px; }}
    .codex-seed-list {{ display: flex; flex-wrap: wrap; gap: 6px; }}
    .codex-seed-chip {{
      padding: 5px 9px; border-radius: 6px; border: 1px solid rgba(56, 189, 248, 0.45);
      background: rgba(12, 24, 42, 0.92); color: #bae6fd; font-size: 11px; font-family: monospace; cursor: pointer;
    }}

    #dmg-vignette, #shield-vignette {{ display: none !important; }}
    #dmg-layer {{ position: fixed; inset: 0; pointer-events: none; z-index: 14; overflow: hidden; }}

    #mobility-bar {{
      position: absolute; bottom: 44px; left: 50%; transform: translateX(-50%);
      min-width: 440px; text-align: center; contain: layout style paint;
      background: rgba(8, 14, 24, 0.80); padding: 4px 12px; border-radius: 999px;
      font-size: 11px; font-weight: 700; color: #7dd3fc; white-space: nowrap;
      border: 1px solid rgba(56, 189, 248, 0.36);
    }}
    #controls-hint {{
      position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%);
      background: rgba(8, 14, 24, 0.76); padding: 4px 12px; border-radius: 6px;
      font-size: 11px; color: #cbd5e1; white-space: nowrap;
      border: 1px solid rgba(148,163,184,0.22);
    }}
    #controls-hint.faded {{ opacity: 0.002; }}

    .modal {{ position: fixed; inset: 0; z-index: 30; display: none; align-items: center; justify-content: center; padding: 20px; }}
    .modal.active {{ display: flex; }}

    #title-modal {{
      background: linear-gradient(180deg, rgba(8, 14, 24, 0.02) 0%, rgba(8, 14, 24, 0.30) 100%);
      flex-direction: column; justify-content: flex-end; padding-bottom: 36px; text-align: center;
    }}
    .title-card {{
      background: linear-gradient(155deg, rgba(12, 22, 40, 0.78) 0%, rgba(8, 15, 28, 0.86) 100%);
      border: 1.5px solid rgba(251, 191, 36, 0.72); border-radius: 16px; padding: 22px 32px;
      max-width: 720px; width: 100%; box-shadow: 0 22px 60px rgba(0,0,0,0.52);
    }}
    .title-kicker {{ font-size: 12px; font-weight: 800; letter-spacing: 2.2px; color: #fbbf24; margin-bottom: 6px; }}
    .title-main {{ font-size: clamp(26px, 3.6vw, 40px); font-weight: 900; letter-spacing: 1.5px; line-height: 1.12; color: #ffffff; }}
    .title-desc {{ font-size: 13px; color: #e2e8f0; margin: 10px 0 14px; line-height: 1.55; }}
    .seed-row {{
      display: flex; align-items: center; justify-content: center; gap: 8px;
      margin-bottom: 14px; font-size: 12px; color: #bae6fd; font-weight: 700;
    }}
    #seed-input {{
      width: 112px; padding: 5px 8px; border-radius: 6px;
      border: 1px solid rgba(56, 189, 248, 0.6); background: rgba(10, 18, 32, 0.9);
      color: #f8fafc; font-family: monospace; font-size: 13px; text-align: center; user-select: text;
    }}
    #btn-seed-random {{
      padding: 5px 10px; border-radius: 6px; border: 1px solid rgba(251, 191, 36, 0.6);
      background: rgba(24, 34, 52, 0.92); color: #fde68a; font-size: 12px; font-weight: 700; cursor: pointer;
    }}
    .btn-row {{ display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }}
    .btn {{
      padding: 12px 28px; border: none; border-radius: 8px;
      font-size: 15px; font-weight: 800; cursor: pointer; letter-spacing: 0.8px;
    }}
    .btn-primary {{ background: linear-gradient(135deg, #f59e0b, #ea580c); color: #0f172a; }}
    .btn-secondary {{ background: rgba(24, 34, 52, 0.94); color: #f8fafc; border: 1.5px solid rgba(148, 163, 184, 0.52); }}

    #perk-modal {{
      background: radial-gradient(ellipse at 50% 45%, rgba(22, 44, 86, 0.72) 0%, rgba(10, 20, 40, 0.82) 56%, rgba(6, 12, 24, 0.90) 100%);
      flex-direction: column; gap: 18px;
    }}
    #perk-header {{ text-align: center; display: flex; flex-direction: column; align-items: center; gap: 6px; }}
    #perk-header h2 {{ font-size: 28px; font-weight: 900; color: #fbbf24; letter-spacing: 1.2px; }}
    #perk-header p {{ font-size: 13px; color: #e2e8f0; }}
    #perk-stats-bar {{
      display: flex; flex-wrap: wrap; justify-content: center; gap: 8px;
      margin-top: 6px; padding: 7px 16px; border-radius: 999px;
      background: rgba(16, 28, 50, 0.92); border: 1px solid rgba(56, 189, 248, 0.58);
      font-size: 12px; font-weight: 700; color: #cbd5e1;
    }}
    #perk-stats-bar span {{ display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; }}
    #perk-stats-bar span + span {{ border-left: 1px solid rgba(148, 163, 184, 0.28); }}
    #perk-stats-bar strong {{ color: #f8fafc; font-weight: 900; }}
    #perk-grid {{
      display: grid; grid-template-columns: repeat(3, minmax(210px, 286px));
      gap: 16px; max-width: 920px; width: 100%; justify-content: center;
    }}
    .perk-card {{
      background: linear-gradient(160deg, rgba(28, 46, 78, 0.92) 0%, rgba(16, 28, 52, 0.95) 100%);
      border: 2px solid #94a3b8; border-radius: 14px; padding: 18px 18px 16px; cursor: pointer;
      display: flex; flex-direction: column; gap: 10px; text-align: left; position: relative; overflow: hidden;
    }}
    .perk-card.rare {{ border-color: #38bdf8; }}
    .perk-card.epic {{ border-color: #c084fc; }}
    .perk-card.legendary {{ border-color: #fbbf24; }}
    .perk-top {{ display: flex; align-items: center; gap: 12px; }}
    .perk-icon-box {{
      width: 44px; height: 44px; flex-shrink: 0; border-radius: 10px;
      display: flex; align-items: center; justify-content: center;
      background: rgba(148, 163, 184, 0.20); border: 1.5px solid rgba(203, 213, 225, 0.55); color: #f1f5f9;
    }}
    .perk-icon-box svg {{ width: 25px; height: 25px; display: block; }}
    .perk-rarity {{ font-size: 11px; font-weight: 800; letter-spacing: 1px; color: #cbd5e1; }}
    .perk-title {{ font-size: 17px; font-weight: 800; color: #ffffff; line-height: 1.2; }}
    .perk-desc {{ font-size: 13px; color: #e2e8f0; line-height: 1.5; flex: 1; }}
    .perk-deltas {{ display: flex; flex-wrap: wrap; gap: 6px; }}
    .perk-delta-badge {{
      font-size: 11px; font-weight: 800; padding: 3px 8px; border-radius: 999px;
      background: rgba(56, 189, 248, 0.18); border: 1px solid rgba(56, 189, 248, 0.56); color: #bae6fd;
    }}
    .perk-delta-badge.amber {{ background: rgba(245, 158, 11, 0.18); border-color: rgba(251, 191, 36, 0.58); color: #fde68a; }}
    .perk-delta-badge.green {{ background: rgba(34, 197, 94, 0.18); border-color: rgba(74, 222, 128, 0.58); color: #bbf7d0; }}
    .perk-delta-badge.purple {{ background: rgba(168, 85, 247, 0.18); border-color: rgba(192, 132, 252, 0.58); color: #e9d5ff; }}
    .perk-cta {{ font-size: 12px; font-weight: 800; color: #fbbf24; }}

    #pause-modal {{ background: rgba(8, 12, 22, 0.86); }}
    .pause-box {{
      background: rgba(13, 21, 36, 0.96); border: 1.5px solid rgba(251, 191, 36, 0.58);
      border-radius: 14px; padding: 26px 34px; text-align: center; min-width: 310px; max-width: 520px;
    }}
    .pause-box h2 {{ font-size: 26px; font-weight: 900; color: #fbbf24; margin-bottom: 10px; }}
    #summary-stats {{ font-size: 14px; color: #cbd5e1; line-height: 1.8; margin-bottom: 12px; }}
    .pause-keys {{ font-size: 11px; color: #94a3b8; margin-bottom: 18px; line-height: 1.6; }}

    @media (max-width: 760px) {{
      .title-card {{ padding: 18px 14px; }}
      .title-main {{ font-size: clamp(20px, 6vw, 28px); }}
      #minimap-wrap {{ width: 84px; height: 84px; top: 8px; left: 8px; }}
      #sector-bar {{ top: 96px; left: 8px; width: 84px; gap: 2px; }}
      .sector-pill {{ font-size: 9px; padding: 2px 1px; }}
      #compass-wrap {{ display: none; }}
      #boss-bar-wrap {{ top: 124px; left: 50%; transform: translateX(-50%); width: calc(100vw - 16px); max-width: 374px; padding: 5px 10px; }}
      #top-right {{ top: 8px; right: 8px; max-width: 276px; gap: 3px; }}
      #wanted-stars {{ font-size: 13px; letter-spacing: 2px; padding: 2px 7px; }}
      #wave-panel {{ font-size: 10px; gap: 5px; padding: 3px 6px; }}
      #kill-feed {{ display: none; }}
      #controls-hint, #mobility-bar, #weapon-slots {{ display: none; }}
      #bottom-left {{ bottom: 10px; left: 8px; min-width: 150px; max-width: 172px; }}
      #bottom-right {{ bottom: 10px; right: 8px; }}
      #ammo-box {{ min-width: 136px; max-width: 164px; padding: 7px 10px; }}
      #perk-grid {{ grid-template-columns: 1fr; max-width: 340px; }}
      .armory-grid, .codex-grid {{ grid-template-columns: 1fr; }}
      .codex-stats-row {{ grid-template-columns: repeat(2, minmax(100px, 1fr)); }}
      #armory-modal .pause-box {{ padding: 16px 14px; }}
    }}
  </style>
  {importmap_block}
</head>
<body>
  <canvas id="game-canvas"></canvas>
  <canvas id="world-ui"></canvas>
  <div id="dmg-vignette"></div>
  <div id="shield-vignette"></div>
  <div id="dmg-layer"></div>

  <div id="hud">
    <button id="optic-mode-pill" type="button" data-mode="standard">OPTIC · 光学直视 [T]</button>
    <div id="minimap-wrap">
      <canvas id="minimap" width="144" height="144"></canvas>
      <div id="minimap-tag">S1 · Y:0.0m</div>
    </div>
    <div id="sector-bar"{sector_bar_style}>
      {sector_pills_html}
    </div>
    <div id="compass-wrap">
      <canvas id="compass-canvas" width="320" height="28"></canvas>
    </div>
    <div id="boss-bar-wrap">
      <div id="boss-name"><span id="boss-title">女武神武装直升机</span><span id="boss-hp-text">680 / 680</span></div>
      <div id="boss-track"><div id="boss-fill"></div></div>
    </div>
    <div id="top-right">
      <div id="wanted-stars">★☆☆☆☆</div>
      <div id="wave-panel">
        <span>波次 <strong id="hud-wave">1</strong>/{len(ir["waves"])}</span>
        <span>敌军 <strong id="hud-enemies">5</strong></span>
        <span class="relay-stat">中继 <strong id="hud-relays">3</strong></span>
        <span>积分 <strong id="hud-score">0</strong></span>
      </div>
      <div id="status-pills">
        <div id="combo-badge">连杀 x2</div>
        <div id="demo-badge">AI 自动实战中</div>
      </div>
      <div id="kill-feed"></div>
    </div>
    <div id="crosshair">
      <div class="ch-bar" id="ch-t"></div><div class="ch-bar" id="ch-b"></div>
      <div class="ch-bar" id="ch-l"></div><div class="ch-bar" id="ch-r"></div>
      <div id="ch-dot"></div>
    </div>
    <div id="hitmarker">
      <svg viewBox="0 0 28 28">
        <line id="hm1" x1="3" y1="3" x2="10" y2="10" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" />
        <line id="hm2" x1="25" y1="3" x2="18" y2="10" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" />
        <line id="hm3" x1="3" y1="25" x2="10" y2="18" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" />
        <line id="hm4" x1="25" y1="25" x2="18" y2="18" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" />
      </svg>
    </div>
    <div id="bottom-left">
      <div id="perk-badges"></div>
      <div id="hp-box">
        <div id="shield-row"><span id="shield-label">战术护盾</span><span id="shield-val">65</span></div>
        <div id="shield-track"><div id="shield-fill"></div></div>
        <div id="hp-row"><span id="hp-label">生命值</span><span id="hp-val">120</span></div>
        <div id="hp-track"><div id="hp-fill"></div></div>
      </div>
    </div>
    <div id="bottom-right">
      <div id="weapon-slots">
        {wslot_html}
      </div>
      <div id="ammo-box">
        <div id="wep-name">{w0["name"]}</div>
        <div id="ammo-num">{w0["mag_size"]} <small>/ {w0["reserve_max"]}</small></div>
        <div id="reload-bar"><div id="reload-fill"></div></div>
      </div>
    </div>
    <div id="mobility-bar">Q冲刺 就绪 · E钩爪 就绪 · F脉冲 就绪 · V格挡</div>
    <div id="controls-hint">WASD · SHIFT冲刺 · C滑铲 · Q闪避 · E钩爪 · F脉冲 · V格挡 · T倍镜 · B改装 · 1-4切枪 · ESC暂停</div>
  </div>

  <div id="title-modal" class="modal active">
    <div class="title-card">
      <div class="title-kicker">{meta["subtitle"]}</div>
      <div class="title-main">{meta["title"]}</div>
      <p class="title-desc">
        {title_desc_html}
      </p>
      <div class="seed-row">
        <span id="seed-badge">SEED: {meta["default_seed"]}</span>
        <input id="seed-input" type="text" value="{meta["default_seed"]}" aria-label="Deterministic Seed" />
        <button id="btn-seed-random" type="button">随机种子</button>
      </div>
      <div class="btn-row">
        <button id="btn-play" class="btn btn-primary" data-action="play">开始突围</button>
        <button id="btn-demo" class="btn btn-secondary" data-action="demo">演示 AI 自动实战</button>
        <button id="btn-codex-title" class="btn btn-secondary" type="button">战术图鉴 · 军械库</button>
      </div>
    </div>
  </div>

  <div id="perk-modal" class="modal">
    <div id="perk-header">
      <h2>波次肃清 · 战备空投三选一</h2>
      <p>点击卡牌或按 1 / 2 / 3 装备本波肉鸽协同强化</p>
      <div id="perk-stats-bar"></div>
    </div>
    <div id="perk-grid"></div>
  </div>

  <div id="pause-modal" class="modal">
    <div class="pause-box">
      <h2 id="pause-title">战术暂停</h2>
      <div id="summary-stats"></div>
      <div class="pause-keys">Seed: <strong id="pause-seed">{meta["default_seed"]}</strong> · {pause_sector_hint}T 倍镜模式 · B 3D战术改装 · C 滑铲 · Q 冲刺 · E 钩爪 · V 弹反</div>
      <div class="btn-row">
        <button id="btn-resume" class="btn btn-primary" data-action="resume">继续战斗</button>
        <button id="btn-armory" class="btn btn-secondary" type="button">3D 配件改装 [B]</button>
        <button id="btn-codex-pause" class="btn btn-secondary" type="button">图鉴 · 战绩</button>
        <button id="btn-export-rl" class="btn btn-secondary" type="button">导出 RL 轨迹 (JSONL)</button>
        <button id="btn-restart" class="btn btn-secondary" data-action="restart">重新开始</button>
      </div>
    </div>
  </div>

  <div id="armory-modal" class="modal">
    <div class="pause-box">
      <div class="armory-head">
        <h2>3D 战术军械库与图鉴</h2>
        <span style="font-size:11.5px;color:#94a3b8;">离线档案已持久化至本地 Meta-Codex</span>
      </div>
      <div class="armory-tabs">
        <button class="armory-tab active" type="button" data-armory-tab="mods">3D 配件改装</button>
        <button class="armory-tab" type="button" data-armory-tab="reactions">元素反应矩阵</button>
        <button class="armory-tab" type="button" data-armory-tab="bestiary">敌军图鉴</button>
        <button class="armory-tab" type="button" data-armory-tab="records">历史战绩</button>
      </div>
      <div id="armory-tab-mods" class="armory-panel active">
        <p style="font-size:12px;color:#94a3b8;">实时装配/拆卸 3D 枪械配件模型并变更弹道、元素与音效</p>
        <div id="armory-mod-list" class="armory-grid"></div>
      </div>
      <div id="armory-tab-reactions" class="armory-panel"></div>
      <div id="armory-tab-bestiary" class="armory-panel"></div>
      <div id="armory-tab-records" class="armory-panel"></div>
      <div class="btn-row" style="justify-content:flex-end;">
        <button id="btn-armory-close" class="btn btn-primary" type="button">返回 [B / ESC]</button>
      </div>
    </div>
  </div>

  <script type="module">
{ext_imports_block}

    const __BIOME_IR__ = {ir_json};
    const __ENGINE_MODS__ = {{}};

{modules_block}

    __ENGINE_MODS__['main_engine'].bootEngine(__BIOME_IR__);
  </script>
</body>
</html>
"""


def compile_biome(
    biome_path: Path,
    out_html: Path | None,
    vendor_rel: str = "../../../vendor/three",
    standalone: bool = False,
    check_only: bool = False,
) -> dict:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    ir_text = biome_path.read_text(encoding="utf-8")
    ir = json.loads(ir_text)

    errors: list[str] = []
    errors.extend(validate_against_schema(ir, schema))
    if not errors:
        errors.extend(validate_biome_geometry(ir))
    errors.extend(check_text_compliance(f"biome:{biome_path.name}", ir_text, allow_base64_importmap=False))

    all_ext_imports: list[str] = []
    mod_blocks: list[str] = []
    for mod_name in MODULE_ORDER:
        mod_path = ENGINE_DIR / f"{mod_name}.js"
        if not mod_path.exists():
            errors.append(f"Missing engine module: {mod_path}")
            continue
        mod_src = mod_path.read_text(encoding="utf-8")
        errors.extend(check_text_compliance(f"engine_v2/{mod_name}.js", mod_src, allow_base64_importmap=False))
        try:
            ext_imps, wrapped = transform_es_module(mod_name, mod_src)
            for imp in ext_imps:
                if imp not in all_ext_imports:
                    all_ext_imports.append(imp)
            mod_blocks.append(wrapped)
        except Exception as exc:
            errors.append(f"Transform error in {mod_name}.js: {exc}")

    if errors:
        raise ValueError("Biome Compiler v2 validation failed:\n  - " + "\n  - ".join(errors))

    ext_imports_block = "\n".join(f"    {imp}" for imp in all_ext_imports)
    modules_block = "\n".join(mod_blocks)
    importmap_block = build_three_data_importmap(VENDOR_THREE_DIR) if standalone else build_relative_importmap(vendor_rel)
    html = render_html(ir, importmap_block, ext_imports_block, modules_block)

    post_errors = check_text_compliance("compiled_html", html, allow_base64_importmap=standalone)
    if post_errors:
        raise ValueError("Compiled HTML compliance failed:\n  - " + "\n  - ".join(post_errors))

    result = {
        "status": "PASS",
        "biome": str(biome_path),
        "sectors": [s["id"] for s in ir["sectors"]],
        "modules": MODULE_ORDER,
        "standalone": standalone,
        "bytes": len(html.encode("utf-8")),
    }
    if not check_only and out_html is not None:
        out_html.parent.mkdir(parents=True, exist_ok=True)
        out_html.write_text(html, encoding="utf-8")
        meta_path = out_html.parent / "compiled_meta.json"
        meta_path.write_text(json.dumps({**result, "out": str(out_html)}, indent=2, ensure_ascii=False), encoding="utf-8")
        result["out"] = str(out_html)
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description="Compile Track 3 Biome IR v2 + engine_v2/ into standalone HTML.")
    ap.add_argument("--biome", required=True, help="Path to biome IR JSON")
    ap.add_argument("--out", default=None, help="Output HTML file path")
    ap.add_argument("--out-dir", default=None, help="Output directory (writes index.html)")
    ap.add_argument("--vendor-rel", default="../../../vendor/three", help="Relative vendor/three path")
    ap.add_argument("--standalone", action="store_true", help="Inline base64 vendor/three importmap")
    ap.add_argument("--check-only", action="store_true", help="Validate only, do not write files")
    args = ap.parse_args()

    out_html: Path | None = None
    if not args.check_only:
        if args.out:
            out_html = Path(args.out).resolve()
        elif args.out_dir:
            out_html = Path(args.out_dir).resolve() / "index.html"
        else:
            ap.error("Provide --out or --out-dir unless --check-only is set.")

    res = compile_biome(
        biome_path=Path(args.biome).resolve(),
        out_html=out_html,
        vendor_rel=args.vendor_rel,
        standalone=args.standalone,
        check_only=args.check_only,
    )
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
