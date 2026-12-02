# roguelike-3d-fps

[English](README.md) | **简体中文**

[![Live Demo](https://img.shields.io/badge/Live_Demo-浏览器直玩三生态_FPS-f97316?style=for-the-badge)](https://zicozhou10.github.io/roguelike-3d-fps/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg?style=for-the-badge)](LICENSE)

基于模块化 **Biome-IR v2 编译器** 构建的 **100% 纯代码 WebGL2 立体 3D Roguelike FPS 引擎与 3 生态战区套组**（零外部 3D 模型、零 CDN 依赖、支持浏览器在线直玩与 `file:///` 双击离线畅玩）。

单套 8 模块 JS 引擎编译产出 **3 个视觉与垂直结构迥异的可玩战区**：
- **桑库多基地（海岸空军基地 · `v11_omni_breach`）**：暴雨暮色停机坪 + 湿滑镜面水洼与导电连锁反应 + 多层塔台与崖顶停机坪；
- **深渊反应堆（地下 EMP 反应堆 · `v11_biome_reactor`）**：封闭工业核心柱 + 液氮冷却槽 + 高空栈桥与激光绊网；
- **极光天际（极光轨道上行站 · `v11_biome_orbital`）**：18m 悬崖高空停机坪 + 四向弹射跳板 + 极光雷暴天穹。

核心特性：冲刺 / 滑铲 / 立体钩爪 / 格挡弹反、**真双渲染 3D Picture-in-Picture（PiP）FLIR/NVG 光学狙击镜**、可装配 3D 肉鸽武器挂件、可破坏掩体、多层 NavGrid/A* 战术小队与 4 弱点武装直升机 Boss、Mulberry32 逐比特确定性种子回放与 20Hz RL 实战轨迹导出。

![Combat M4A1 Storm-Dusk Coastal Airbase](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_02_m4_combat.png)

![True Dual-Render 3D Picture-in-Picture Optical Sniper Scope](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_04_sniper_ads.png)

![Valkyrie Gunship Multi-Weakpoint Boss Encounter](track3_roguelike_fps/runs/v11_omni_breach/eval_r1/shot_06_wave2_boss_action.png)

---

## 10 秒快速体验

- **在线浏览器三生态直玩入口**：[https://zicozhou10.github.io/roguelike-3d-fps/](https://zicozhou10.github.io/roguelike-3d-fps/)
- **本地离线双击 `file:///` 直开**：
  - 桑库多基地（旗舰）：[`standalone/v11_omni_breach_standalone.html`](standalone/v11_omni_breach_standalone.html)
  - 深渊反应堆：[`standalone/v11_biome_reactor_standalone.html`](standalone/v11_biome_reactor_standalone.html)
  - 极光天际：[`standalone/v11_biome_orbital_standalone.html`](standalone/v11_biome_orbital_standalone.html)

---

## 核心实测指标

| 维度 | 实测结果 |
| :--- | :--- |
| **R2 4-Tier 反作弊 Auto-Eval** | **`25 / 25 (100.0 / 100)`** · 三生态全通（`100 / 99 / 100`）· `0` QA 缺陷 |
| **原生画质与帧率** | 原生 `1280×720` @ **`165.8 FPS`**（RTX 3070 165Hz 满帧，均值 `6.03 ms`，`p99 = 7.0 ms`，`adsBleedCount = 0`） |
| **视觉对比度与 PiP 瞄具** | 最低敌军轮廓对比度 `delta_l = 36.79` · 光学/FLIR 切换帧差 `0.2515` |
| **定步重放与 RL 实采** | Mulberry32 `1337 === 1337 !== 1338` + **`6 / 6` 75-tick 定步重放校验（`parityOk`）** · **`6` 局实时 CDP 轨迹共 `1,510` 帧（Schema 校验全过）** |
| **3-Way AB/BA 独立盲评** | **`35.50 / 40`（隔离双子评委 AB/BA 盲评 `8W-0L-0T`，详见 [`blind_arena_summary_r2.md`](track3_roguelike_fps/eval/blind_arena_summary_r2.md)）**，胜过 R1 终版 `v9`（`32.50`）与 `v0` 单轮基线（`12.50`） |
| **合成训练数据** | [`track3_fps_dataset.jsonl`](track3_roguelike_fps/data/track3_fps_dataset.jsonl)（**`45` 条 · `10.61 MB`**，覆盖 SFT / Agent RSI / DPO / RLVR，含正负例及 10 条归档迭代路径元数据） |

---

## 复现命令

> 环境依赖：Python 3.10+（`pip install -r requirements.txt`），无头浏览器自动游玩评测另需 `Node.js 22+` 与本地 Chrome/Edge（或设置 `CHROME_PATH`）。

```bash
# 1. 从 Biome IR 重新编译战区（--vendor-rel 匹配输出目录层级；加 --standalone 生成双击 file:/// 版本）
python track3_roguelike_fps/pipeline/fps_biome_compiler_v2.py \
  --biome track3_roguelike_fps/pipeline/biomes/omni_breach_3sector.json \
  --out _tmp_eval/coastal_rebuild.html --vendor-rel ../vendor/three

# 2. 运行 R2 4-Tier 三生态外部游玩评测
python track3_roguelike_fps/eval/run_eval_r2.py \
  --target track3_roguelike_fps/runs/v11_omni_breach/index.html \
  --out-dir _tmp_eval/eval_r2 --serve-root . \
  --suite-targets \
    track3_roguelike_fps/runs/v11_omni_breach/index.html \
    track3_roguelike_fps/runs/v11_biome_reactor/index.html \
    track3_roguelike_fps/runs/v11_biome_orbital/index.html
```

## 开源协议

[MIT License](LICENSE)。
