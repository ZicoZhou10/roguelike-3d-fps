# roguelike-3d-fps

**English** | [简体中文](README_zh.md)

[![Live Demo](https://img.shields.io/badge/Live_Demo-Play_3_Biomes_in_Browser-f97316?style=for-the-badge)](https://zicozhou10.github.io/roguelike-3d-fps/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=for-the-badge)](LICENSE)

Modular **Biome-IR v2 Procedural WebGL2 3D Roguelike FPS Compiler & 3-Biome Playable Suite** — **100% procedural code, zero external 3D models/textures, zero runtime CDN dependencies**, playable directly in Chrome/Edge via GitHub Pages or double-clicked offline via `file:///`.

One modular 8-file JS engine compiles **3 distinct vertical combat biomes**:
- **Coastal Airbase (`v11_omni_breach`)**: Storm-dusk tarmac with dark wet mirror puddles & conductive EMP chain reactions, hangars, grapple towers, and the 4-weakpoint Valkyrie Gunship Boss.
- **EMP Reactor Vault (`v11_biome_reactor`)**: Enclosed industrial reactor core with elevated catwalks, conductive cryo-coolant channels, and cyclic laser tripwires.
- **Orbital Uplinks (`v11_biome_orbital`)**: 18m cliffside helipad under an aurora thunderstorm sky with 4-way jump pads and high-altitude sniper towers.

Core systems: dash / crouch-slide / grapple / melee parry, **True Dual-Render 3D Picture-in-Picture (PiP) FLIR/NVG optical sniper scope**, attachable 3D Roguelike weapon mods, destructible cover, multi-floor NavGrid/A* squad AI, multi-part weakpoint gunship boss, Mulberry32 bit-exact deterministic replay, and 20 Hz RL gameplay trajectory export.

![Combat M4A1 Storm-Dusk Coastal Airbase](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_02_m4_combat.png)

![True Dual-Render 3D Picture-in-Picture Optical Sniper Scope](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_04_sniper_ads.png)

![Valkyrie Gunship Multi-Weakpoint Boss Encounter](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_06_wave2_boss_action.png)

---

## Quick Start

- **Play All 3 Biomes Live in Browser**: [https://zicozhou10.github.io/roguelike-3d-fps/](https://zicozhou10.github.io/roguelike-3d-fps/)
- **Run Offline (`file:///` double-click standalone bundles)**:
  - Coastal Airbase (Flagship): [`standalone/v11_omni_breach_standalone.html`](standalone/v11_omni_breach_standalone.html)
  - EMP Reactor Vault: [`standalone/v11_biome_reactor_standalone.html`](standalone/v11_biome_reactor_standalone.html)
  - Orbital Uplinks: [`standalone/v11_biome_orbital_standalone.html`](standalone/v11_biome_orbital_standalone.html)

---

## Verified Benchmarks

| Metric | Verified Result |
| :--- | :--- |
| **4-Tier Anti-Reward-Hacking Auto-Eval** | **`25 / 25 (100.0 / 100)`** · `3/3` biomes (`100 / 99 / 100`) · `0` QA defects |
| **Native Rendering & Frame Pacing** | Native `1280×720` @ **`165.8 FPS`** (165 Hz VSync-locked on RTX 3070, `6.03 ms` avg, `7.0 ms` p99, `adsBleedCount = 0`) |
| **Visual Contrast & Dual-Render PiP Scope** | Min enemy silhouette contrast `delta_l = 36.79` · Optic/FLIR mode diff `0.2515` |
| **Deterministic Replay & RL Trajectories** | Mulberry32 `1337 === 1337 !== 1338` + **`6 / 6` 75-tick fixed-step replay parity (`parityOk`)** · **`6` live CDP RL trajectories / `1,510` schema-verified frames** |
| **3-Way AB/BA Blind Arena** | **`35.50 / 40` (`8W-0L-0T` isolated dual-subagent AB/BA blind arena; see [`blind_arena_summary_r2.md`](track3_roguelike_fps/eval/blind_arena_summary_r2.md))** vs R1 `v9` (`32.50`) & single-shot `v0` (`12.50`) |
| **Synthetic Training Dataset** | [`track3_fps_dataset.jsonl`](track3_roguelike_fps/data/track3_fps_dataset.jsonl) (**`45` records · `10.61 MB`**, SFT / Agentic RSI / DPO / RLVR; includes negative trajectories and 10 legacy R1 RLVR metadata rows referencing archived iteration paths) |

---

## Repository Layout

```text
roguelike-3d-fps/
├── index.html                                         # GitHub Pages 3-biome browser launcher
├── vendor/three/                                      # Vendored Three.js r170 (13 files, 100% offline)
├── standalone/                                        # Single-file double-click file:/// offline builds (3 biomes)
└── track3_roguelike_fps/
    ├── pipeline/                                      # Biome-IR v2 compiler, 8-module JS engine & RL recorder
    │   ├── fps_biome_compiler_v2.py                   # Biome IR -> HTTP & standalone HTML compiler
    │   ├── fps_biome_ir_v2.schema.json                # Biome-IR v2 schema
    │   ├── capture_rl_trajectories.mjs                # 20 Hz deterministic bot RL trajectory collector
    │   ├── biomes/                                    # 3 biome IR JSON specifications
    │   └── engine_v2/                                 # 8 modular JS engine subsystems (postfx, arena, mobility, weapons, AI, reactions)
    ├── eval/                                          # External 4-Tier automated bot playtest & anti-cheat evaluator
    ├── data/                                          # 45-record synthetic training JSONL, manifest & RL summary
    └── runs/                                          # Compiled v11 builds, RL trajectories & reference shots (3 biomes)
```

---

## Reproduction Commands

> Prerequisites: Python 3.10+ (`pip install -r requirements.txt`), plus `Node.js 22+` and local Chrome/Edge (or `CHROME_PATH`) for headless browser playtest evaluation.

```bash
# 1. Recompile any biome from Biome-IR v2 (uses --vendor-rel matching output depth; add --standalone for file:/// bundle)
python track3_roguelike_fps/pipeline/fps_biome_compiler_v2.py \
  --biome track3_roguelike_fps/pipeline/biomes/omni_breach_3sector.json \
  --out _tmp_eval/coastal_rebuild.html --vendor-rel ../vendor/three

# 2. Run external 4-Tier 3-biome automated playtest evaluation
python track3_roguelike_fps/eval/run_eval_r2.py \
  --target track3_roguelike_fps/runs/v11_omni_breach/index.html \
  --out-dir _tmp_eval/eval_r2 --serve-root . \
  --suite-targets \
    track3_roguelike_fps/runs/v11_omni_breach/index.html \
    track3_roguelike_fps/runs/v11_biome_reactor/index.html \
    track3_roguelike_fps/runs/v11_biome_orbital/index.html
```

## License

[MIT License](LICENSE).
