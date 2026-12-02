#!/usr/bin/env python3
"""
Track 3 R2 Autonomous Playtest, Multi-Biome Compiler Verification & Visual QA Runner.
Executes `playtest_eval_r2.mjs` + `game_metrics_r2.py`, writes `eval_report_r2.json`,
and exits with code 0 iff `overall_pass == True` (else 1).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

from game_metrics_r2 import (
    evaluate_r2,
    pair_diff_ratio,
    static_compliance_scan,
)

EVAL_DIR = Path(__file__).resolve().parent
NODE_HARNESS = EVAL_DIR / "playtest_eval_r2.mjs"


def resolve_html_target(raw_path: str) -> Path:
    p = Path(raw_path).resolve()
    if p.is_dir():
        return p / "index.html"
    return p


def discover_suite_targets(suite_targets: list[str] | None, biomes_dir: str | None, primary_target: Path) -> list[Path]:
    found: list[Path] = []
    seen: set[Path] = set()

    def add_cand(p: Path):
        rp = p.resolve()
        if rp.exists() and rp.is_file() and rp not in seen:
            seen.add(rp)
            found.append(rp)

    if suite_targets:
        for item in suite_targets:
            for part in item.split(","):
                part = part.strip()
                if part:
                    add_cand(resolve_html_target(part))

    if biomes_dir:
        bdir = Path(biomes_dir).resolve()
        if bdir.is_dir():
            for sub in sorted(bdir.iterdir()):
                if sub.is_dir():
                    cand = sub / "index.html"
                    if cand.exists():
                        add_cand(cand)
                elif sub.is_file() and sub.suffix.lower() == ".html":
                    add_cand(sub)

    # Ensure primary target is counted if user passed only the secondary biomes in --suite-targets
    if found and primary_target.resolve() not in seen:
        found.insert(0, primary_target.resolve())

    return found


def run_biome_suite(targets: list[Path], out_dir: Path, serve_root: Path | None, seed: int) -> dict[str, Any]:
    suite_dir = out_dir / "suite_biomes"
    suite_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    shots: list[Path] = []
    biomes_seen: set[str] = set()

    for idx, html_path in enumerate(targets):
        parent_name = html_path.parent.name or "root"
        name = f"{idx:02d}_{parent_name}_{html_path.stem}"
        b_out = suite_dir / name
        b_out.mkdir(parents=True, exist_ok=True)

        cmd = [
            "node",
            str(NODE_HARNESS),
            "--suite-probe",
            "--target", str(html_path),
            "--out-dir", str(b_out),
            "--seed", str(seed),
        ]
        if serve_root:
            cmd.extend(["--serve-root", str(serve_root)])

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        probe_path = b_out / "suite_probe.json"
        probe_data: dict[str, Any] = {}
        if probe_path.exists():
            probe_data = json.loads(probe_path.read_text(encoding="utf-8"))

        compliance = static_compliance_scan(html_path)
        biome_id = probe_data.get("biome")
        if isinstance(biome_id, str) and biome_id:
            biomes_seen.add(biome_id)
        shot_p = probe_data.get("shot")
        if shot_p and Path(shot_p).exists():
            shots.append(Path(shot_p))

        item_pass = bool(
            proc.returncode == 0
            and probe_data.get("bootPass")
            and compliance.get("pass")
            and bool(biome_id)
        )
        items.append({
            "name": name,
            "target": str(html_path),
            "biome": biome_id,
            "boot_pass": bool(probe_data.get("bootPass")),
            "compliance_pass": bool(compliance.get("pass")),
            "external_urls_count": compliance.get("external_urls_count", -1),
            "fps": probe_data.get("fps", 0),
            "shot": shot_p,
            "pass": item_pass,
        })

    pair_diffs: list[float] = []
    for i in range(len(shots)):
        for j in range(i + 1, len(shots)):
            pair_diffs.append(pair_diff_ratio(shots[i], shots[j]))

    min_pair_diff = round(min(pair_diffs), 4) if pair_diffs else 0.0
    all_boot_pass = len(items) >= 3 and all(it["pass"] for it in items)
    distinct_ok = len(biomes_seen) >= 3
    visual_diff_ok = len(pair_diffs) >= 3 and min_pair_diff >= 0.08
    passed = bool(all_boot_pass and distinct_ok and visual_diff_ok)

    reasons = []
    if len(items) < 3:
        reasons.append(f"need >=3 biome builds, got {len(items)}")
    if not all_boot_pass:
        reasons.append("one or more biome builds failed offline boot/compliance")
    if not distinct_ok:
        reasons.append(f"distinct biome/sector IDs={sorted(biomes_seen)} (<3)")
    if not visual_diff_ok:
        reasons.append(f"min inter-biome pair_diff_ratio={min_pair_diff} (<0.08)")

    return {
        "pass": passed,
        "targets_count": len(items),
        "distinct_biomes": sorted(biomes_seen),
        "pair_diffs": pair_diffs,
        "min_pair_diff": min_pair_diff,
        "items": items,
        "detail": "Multi-biome compiler suite passed (>=3 distinct offline biomes)" if passed else "; ".join(reasons),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Run Track 3 R2 autonomous playtest & anti-reward-hacking eval.")
    ap.add_argument("--target", required=True, help="Path to index.html or run directory")
    ap.add_argument("--out-dir", required=True, help="Output directory for shots, contact sheets, and eval_report_r2.json")
    ap.add_argument("--serve-root", default=None, help="Optional static server root")
    ap.add_argument("--suite-targets", nargs="+", default=None, help="Additional compiled biome HTML builds for multi-biome verification")
    ap.add_argument("--biomes-dir", default=None, help="Directory containing compiled biome runs")
    ap.add_argument("--skip-suite", action="store_true", help="Explicitly mark multi-biome suite skipped (suite_pass=False)")
    ap.add_argument("--seed", type=int, default=1337, help="Deterministic Mulberry32 seed for replay check")
    ap.add_argument("--max-combat-sec", type=int, default=38)
    ap.add_argument("--banner", default="", help="Optional contact sheet header title")
    args = ap.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    target = resolve_html_target(args.target)
    serve_root = Path(args.serve_root).resolve() if args.serve_root else None

    cmd = [
        "node",
        str(NODE_HARNESS),
        "--target", str(target),
        "--out-dir", str(out_dir),
        "--max-combat-sec", str(args.max_combat_sec),
        "--seed", str(args.seed),
    ]
    if serve_root:
        cmd.extend(["--serve-root", str(serve_root)])

    print(f"[Track3 Eval R2] Running headless playtester on {target}...")
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.stdout:
        print(proc.stdout.strip())
    if proc.stderr:
        print(proc.stderr.strip(), file=sys.stderr)
    if proc.returncode != 0:
        print(f"[Track3 Eval R2] Node harness failed with exit code {proc.returncode}", file=sys.stderr)
        return proc.returncode

    cdp_json_path = out_dir / "cdp_playtest_r2.json"
    cdp_report = json.loads(cdp_json_path.read_text(encoding="utf-8"))

    suite_eval: dict[str, Any] | None = None
    if args.skip_suite:
        suite_eval = {
            "pass": False,
            "skipped": True,
            "targets_count": 0,
            "distinct_biomes": [],
            "min_pair_diff": 0.0,
            "detail": "Multi-biome suite explicitly skipped via --skip-suite (suite_pass=False)",
        }
    elif args.suite_targets or args.biomes_dir:
        suite_paths = discover_suite_targets(args.suite_targets, args.biomes_dir, target)
        suite_eval = run_biome_suite(suite_paths, out_dir, serve_root, args.seed)

    banner = args.banner or f"TRACK 3 EVAL R2 | {target.parent.name}"
    final_report = evaluate_r2(cdp_report, out_dir, suite_eval=suite_eval, title_banner=banner)

    report_path = out_dir / "eval_report_r2.json"
    report_path.write_text(json.dumps(final_report, indent=2, ensure_ascii=False), encoding="utf-8")

    print("\n=== TRACK 3 R2 PLAYTEST SUMMARY ===")
    print(json.dumps({
        "version": target.parent.name,
        "overall_pass": final_report["overall_pass"],
        "r1_pass": final_report["r1_pass"],
        "r2_pass": final_report["r2_pass"],
        "suite_pass": final_report["suite_pass"],
        "composite_score_r1": final_report["composite_score_r1"],
        "composite_score_r2": final_report["composite_score_r2"],
        "tiers": final_report["tiers"],
        "exceptions": final_report["anti_reward_hacking"]["exceptions"],
        "console_errors": final_report["anti_reward_hacking"]["console_errors"],
        "contact_sheet": final_report["contact_sheet"],
        "contact_sheet_r2": final_report["contact_sheet_r2"],
        "report_path": str(report_path),
    }, indent=2, ensure_ascii=False))

    return 0 if final_report["overall_pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
