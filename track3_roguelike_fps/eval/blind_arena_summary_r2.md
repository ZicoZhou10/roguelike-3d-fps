> **Methodological Disclosure**: Judges were two isolated multimodal subagents within the same model family (not human or cross-family external evaluators).

# Track 3 R2 Blind Arena Summary (`v0_baseline` vs `v9_saltline_sovereign` vs `v11_omni_breach`)

- **Generated (UTC)**: `2026-12-01T19:05:17Z`
- **Protocol**: R2 Symmetric Position-Swapped Blind Pairwise Gameplay Evaluation (6 symmetric AB/BA matchups × 2 independent isolated judges = 12 decisions)
- **Champion**: **`v11_omni_breach`** (`8-0-0`, `100.0%` win rate, `35.50/40` mean score, `1628.00` 1-step Batch Elo, `1783.83` Laplace BT Elo)

---

## 1. Standings & Elo Leaderboard

| Rank | Candidate | W-L-T | Win % | Mean /40 | J1 /40 | J2 /40 | D1 | D2 | D3 | D4 | Seq Elo (K=32) | 1-Step Batch Elo (K=32) | Laplace BT Elo (α=0.5) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `v11_omni_breach` | 8-0-0 | 100.0% | 35.50 | 35.00 | 36.00 | 9.00 | 8.50 | 9.00 | 9.00 | 1603.47 | 1628.00 | 1783.83 |
| 2 | `v9_saltline_sovereign` | 4-4-0 | 50.0% | 32.50 | 33.00 | 32.00 | 8.00 | 8.50 | 8.00 | 8.00 | 1499.26 | 1500.00 | 1500.00 |
| 3 | `v0_baseline` | 0-8-0 | 0.0% | 12.50 | 14.00 | 11.00 | 2.50 | 1.50 | 5.00 | 3.50 | 1397.27 | 1372.00 | 1216.17 |

> **Elo Notes**: Sequential Elo (`K=32`) processes the 12 decisions in canonical `(judge_1: PAIR_01_AB..PAIR_03_BA, judge_2: PAIR_01_AB..PAIR_03_BA)` order (sensitivity check in interleaved `(PAIR_01_AB J1, J2, ...)` order: `v0_baseline`=1396.98, `v9_saltline_sovereign`=1498.65, `v11_omni_breach`=1604.37). 1-Step Batch Elo (`K=32`) evaluates all 12 games simultaneously from `1500.0`. Laplace-smoothed Bradley-Terry Elo (`α=0.5` pseudo-wins per ordered pair, centered at `1500.0`, max gradient norm `< 1e-10`) provides order-invariant ratings without MLE divergence on undefeated/winless records.

---

## 2. Head-to-Head Matrix

| Matchup | Record (A vs B) | A Win % | Mean Score (A vs B) | Mean Margin | J1 (AB & BA) | J2 (AB & BA) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `v11_omni_breach` vs `v9_saltline_sovereign` | 4-0-0 | 100.0% | 35.50 vs 32.50 | +3.00 | 35/40 vs 33/40 | 36/40 vs 32/40 |
| `v11_omni_breach` vs `v0_baseline` | 4-0-0 | 100.0% | 35.50 vs 12.50 | +23.00 | 35/40 vs 14/40 | 36/40 vs 11/40 |
| `v9_saltline_sovereign` vs `v0_baseline` | 4-0-0 | 100.0% | 32.50 vs 12.50 | +20.00 | 33/40 vs 14/40 | 32/40 vs 11/40 |

---

## 3. Unblinded 12-Decision Table

| Matchup ID | Judge | TOP Candidate | BOTTOM Candidate | Winner | TOP/BOTTOM (/40) | TOP D1..D4 | BOTTOM D1..D4 |
| :--- | :---: | :--- | :--- | :--- | :---: | :---: | :---: |
| `PAIR_01_AB` | `judge_1` | `v0_baseline` | `v9_saltline_sovereign` | **`v9_saltline_sovereign`** (BOTTOM) | 14/33 (+19) | 3/2/5/4 | 8/9/8/8 |
| `PAIR_01_BA` | `judge_1` | `v9_saltline_sovereign` | `v0_baseline` | **`v9_saltline_sovereign`** (TOP) | 33/14 (+19) | 8/9/8/8 | 3/2/5/4 |
| `PAIR_02_AB` | `judge_1` | `v0_baseline` | `v11_omni_breach` | **`v11_omni_breach`** (BOTTOM) | 14/35 (+21) | 3/2/5/4 | 9/8/9/9 |
| `PAIR_02_BA` | `judge_1` | `v11_omni_breach` | `v0_baseline` | **`v11_omni_breach`** (TOP) | 35/14 (+21) | 9/8/9/9 | 3/2/5/4 |
| `PAIR_03_AB` | `judge_1` | `v9_saltline_sovereign` | `v11_omni_breach` | **`v11_omni_breach`** (BOTTOM) | 33/35 (+2) | 8/9/8/8 | 9/8/9/9 |
| `PAIR_03_BA` | `judge_1` | `v11_omni_breach` | `v9_saltline_sovereign` | **`v11_omni_breach`** (TOP) | 35/33 (+2) | 9/8/9/9 | 8/9/8/8 |
| `PAIR_01_AB` | `judge_2` | `v0_baseline` | `v9_saltline_sovereign` | **`v9_saltline_sovereign`** (BOTTOM) | 11/32 (+21) | 2/1/5/3 | 8/8/8/8 |
| `PAIR_01_BA` | `judge_2` | `v9_saltline_sovereign` | `v0_baseline` | **`v9_saltline_sovereign`** (TOP) | 32/11 (+21) | 8/8/8/8 | 2/1/5/3 |
| `PAIR_02_AB` | `judge_2` | `v0_baseline` | `v11_omni_breach` | **`v11_omni_breach`** (BOTTOM) | 11/36 (+25) | 2/1/5/3 | 9/9/9/9 |
| `PAIR_02_BA` | `judge_2` | `v11_omni_breach` | `v0_baseline` | **`v11_omni_breach`** (TOP) | 36/11 (+25) | 9/9/9/9 | 2/1/5/3 |
| `PAIR_03_AB` | `judge_2` | `v9_saltline_sovereign` | `v11_omni_breach` | **`v11_omni_breach`** (BOTTOM) | 32/36 (+4) | 8/8/8/8 | 9/9/9/9 |
| `PAIR_03_BA` | `judge_2` | `v11_omni_breach` | `v9_saltline_sovereign` | **`v11_omni_breach`** (TOP) | 36/32 (+4) | 9/9/9/9 | 8/8/8/8 |

---

## 4. AB/BA Swap Consistency & Pixel-Level Symmetry Verification

- **Winner Symmetry (6 AB/BA pairs)**: `6/6` (**100.0%**) — zero position-flip reversals.
- **Dimension Symmetry (24 pair-dimension comparisons across 6 pairs × 4 dims)**: `24/24` (**100.0%**); across all 48 candidate-dimension pairs: `48/48` (**100.0%**).
- **Positional Drift (`/40`)**: Mean `|AB - BA|` = `0.0`, Max `|AB - BA|` = `0` (exact zero score drift across every position swap).

### Pixel-Level `sheet.jpg` AB/BA Swap Fidelity (`MAE / 255`)

| Pair | Sheet Size | `AB_TOP vs BA_BOT` Content MAE (`/255`) | `AB_BOT vs BA_TOP` Content MAE (`/255`) | `AB_TOP vs BA_BOT` Full-Half MAE (`/255`) | `AB_BOT vs BA_TOP` Full-Half MAE (`/255`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `PAIR_01` | 1668x1520 | 1.2096 | 1.5567 | 1.4939 | 1.8147 |
| `PAIR_02` | 1668x1520 | 1.2096 | 1.3684 | 1.4808 | 1.6413 |
| `PAIR_03` | 1668x1520 | 1.5567 | 1.3684 | 1.8123 | 1.6382 |

- **Content vs Full-Half Note**: Content crop (`1668×704`) excludes the 44px top banner (`PAIR_XX_AB — TOP: TOKEN` vs `PAIR_XX_BA — BOTTOM: TOKEN`). Residual `1.2096–1.5567 / 255` (`<0.61%`) on content crop reflects JPEG `quality=92` recompression across the `y=772` (`mod 8 = 4`) MCU offset when stacking TOP vs BOTTOM, confirming pixel-identical panel content across AB and BA.
- **`v11_omni_breach` Panel 2 vs Panel 5 Distinctness Check**: `raw_eval/v11_omni_breach/shot_02_m4_combat.png` vs `shot_05_perk_draft.png` (`1280x720`) yields **MAE = `34.1078` / 255** (`normalized diff ratio = 0.1338`), confirming **Panel 2 does NOT duplicate Panel 5**.

---

## 5. `v11_omni_breach` vs `v9_saltline_sovereign` Analysis & `qa_visual_audit_r2.json` Cross-Reference

### Automated Visual QA Audit (`qa_visual_audit_r2.json`)

| Candidate | QA Pass | Runtime Exceptions | ADS HUD Bleed | Mobile Overlap | Min Enemy Contrast `ΔL` / Michelson | Silhouette Pass | Defects |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `v0_baseline` | FAIL | 8 | 4 | 3 | 59.83 / 0.439 | FAIL | `runtime_exceptions:8, ads_hud_bleed:4, hud_overlap:combat=0,mobile=3, low_silhouette_contrast:deltaL=59.83` |
| `v9_saltline_sovereign` | FAIL | 0 | 5 | 0 | 8.99 / 0.061 | FAIL | `ads_hud_bleed:5, low_silhouette_contrast:deltaL=8.99` |
| `v11_omni_breach` | PASS | 0 | 0 | 0 | 34.61 / 0.357 | PASS | `None` |

### Judge-Noted Strengths & Minor Defects (`v11_omni_breach` vs `v9_saltline_sovereign`)

- **`v11_omni_breach` Key Wins**:
  - D1 enemy silhouette & figure-ground contrast: bright white/silver armored troopers and quad-drones pop cleanly against dark tarmac/dusk backdrop (J1: 9/10, J2: 9/10; aligns with QA silhouette_contrast pass: min delta_L=34.61, shot_02 delta_L=61.98..124.7).
  - D2/D3 FLIR thermal ADS optic & zero HUD bleed: circular FLIR thermal sniper scope isolates hot thermal silhouettes with zero peripheral HUD bleed (aligns with QA hud_ads_bleed_count=0, optic_state.hudBleedFree=true).
  - D3 bug-free 3-choose-1 perk modal: fixes v9's '已强强化 0' typo to '已选强化 0' and restores sequential '[1]'/'[2]'/'[3]' hotkey badges while adding '配件解锁：3D 改件'.
  - D3/D4 unobstructed conductive-plasma barrel blast: translucent cyan shockwave rings ('电浆引爆!' + '高压积水导电杀伤!') preserve arena sightlines without blocking center viewport.
  - D4 architectural verticality & weapon mod progression: S1/S2/S3 multi-floor rooftop helipad ('S3 · Y:10.8m'), SEED: 2050 selector, Tactical Armory button, and visible 3D weapon attachments on M4A1 in Panel 6.
- **`v11_omni_breach` Minor Defects / Divergences Noted by Judges**:
  - Panel 6 boss HP readout at capture timestamp remains full (J1 reads '600 / 600' with blue tracer angled slightly right of hull; J2 reads '680 / 680' with flanking drones & tracers).
  - Panel 4 FLIR scope target framing divergence across judges: J1 notes close target cropped toward right edge without laser rangefinder readout (scoring D2=8/10), whereas J2 notes two glowing thermal enemy silhouettes framed inside the mil-dot reticle (scoring D2=9/10).
  - Panel 1/2 modal & keybind density: J2 notes slightly denser Panel 1 title text block and Panel 2 lower-center Q/E/F/V keybind strip; J1 notes bright cyan ground holographic ring slightly competes with feet area and faint dimmed HUD behind Panel 5 modal.
- **`v9_saltline_sovereign` Strengths & Confirmed Defects**:
  - *Strength*: Strong combat feedback & Panel 3 fiery volumetric orange barrel explosion ('红油桶链式引爆!', '连杀 x3') and direct Panel 6 Valkyrie Gunship damage confirmation (HP 641/680 with golden tracer sparks; J1 D2=9/10).
  - *Strength*: Panel 4 NVG 4.2x circular optic includes laser rangefinder telemetry ('8.3m · 电磁穿甲 x2.5').
  - *Defect*: Panel 4 ADS peripheral HUD bleed (J1 observed kill feed, wave box, and bottom weapon bar faintly visible around scope perimeter -> confirmed by QA hud_ads_bleed_count=5, optic_state.pass=false).
  - *Defect*: Panel 2 darker trooper armor blending into dusk/wet-tarmac shadows (J1 noted troopers blend into dusk shadows -> confirmed by QA low_silhouette_contrast: delta_L=8.99, michelson=0.061).
  - *Defect*: Panel 3 opaque fireball occludes ~40% of center background sightlines (J1 & J2).
  - *Defect*: Panel 5 UI defects caught by J2: stat pill typo '已强强化 0' and Card 3 duplicate '普通 · 按键 [1]' instead of '[3]'.
  - *Defect*: Panel 4 NVG scope aims at blank shipping container wall in J2's observation (note: J1 observed an enemy silhouette inside NVG lens, while J2 saw container wall; single-floor arena lacks S1/S2/S3 verticality).
- **`v0_baseline` Critical Failures**:
  - Critical multi-panel state omissions across Panels 2-6: zero visible 3D enemies/hitmarkers in P2, no barrel blast in P3, no ADS scope overlay in P4 (hip-fire Barrett with red arc), no 3-choose-1 perk modal in P5, and no Wave 2+/Boss in P6 ('波次 1 / 剩余敌军 7 / 得分 0').
  - Confirmed by QA audit: visual_qa_pass=false, 8 runtime exceptions (PointerLock WrongDocumentError), 4 ADS HUD bleeds, 3 mobile HUD overlaps, and no enemy world-to-screen projections.
