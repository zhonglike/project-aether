#!/usr/bin/env python3
"""G15-A A3 spike comparison: implements the pre-registered L0/L1/L2
layers from docs/evidence/g15a-a3/SPIKE_PREREGISTRATION.md exactly
(tolerances are NOT adjustable here). Reads traces from
docs/evidence/g15a-a3/traces/{ts,rust}-{scenario}-run{n}.json and
writes the machine section of spike-comparison.md plus a JSON summary
to stdout. Root-cause analysis is appended by hand after inspection.
"""
import json, math, pathlib, struct, sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
TRACES = ROOT / "docs/evidence/g15a-a3/traces"
OUT = ROOT / "docs/evidence/g15a-a3/spike-comparison.md"
SCENARIOS = ["S1", "S2", "S2b", "S3", "S4"]

def load(side, sc, run):
    p = TRACES / f"{side}-{sc}-run{run}.json"
    return json.loads(p.read_text())

def bits(x):
    return struct.pack("<d", float(x))

def same_side_identical(a, b):
    """Bitwise equality of sampled outputs + event streams."""
    if len(a["samples"]) != len(b["samples"]):
        return False, "sample count differs"
    for sa, sb in zip(a["samples"], b["samples"]):
        if sa["step"] != sb["step"]:
            return False, f"step mismatch {sa['step']} vs {sb['step']}"
        for bid in sa["bodies"]:
            for k in ("pos", "vel", "quat", "angvel"):
                for x, y in zip(sa["bodies"][bid][k], sb["bodies"][bid][k]):
                    if bits(x) != bits(y):
                        return False, f"step {sa['step']} body {bid} {k}: {x} vs {y}"
        va, vb = sa.get("vehicle"), sb.get("vehicle")
        if (va is None) != (vb is None):
            return False, f"step {sa['step']} vehicle presence differs"
        if va:
            for k in ("pos", "quat", "vel", "angvel"):
                for x, y in zip(va[k], vb[k]):
                    if bits(x) != bits(y):
                        return False, f"step {sa['step']} vehicle {k}: {x} vs {y}"
            if va["groundedWheels"] != vb["groundedWheels"]:
                return False, f"step {sa['step']} groundedWheels differs"
        if sa["contacts"] != sb["contacts"]:
            return False, f"step {sa['step']} contacts differ"
    for key in ("events", "rawEvents"):
        if len(a[key]) != len(b[key]):
            return False, f"{key} length differs"
        for ea, eb in zip(a[key], b[key]):
            if ea != eb:
                return False, f"{key} differs: {ea} vs {eb}"
    return True, "identical"

def quat_angle_deg(q1, q2):
    dot = abs(sum(x * y for x, y in zip(q1, q2)))
    dot = min(1.0, dot)
    return math.degrees(2.0 * math.acos(dot))

def norm_pair(e):
    a, b = e["a"], e["b"]
    return (min(a, b), max(a, b), e["started"])

def checkpoint_order(trace, planes):
    order = []
    prev = None
    for s in trace["samples"]:
        z = s["vehicle"]["pos"][2]
        if prev is not None:
            for p in planes:
                if (prev - p) * (z - p) <= 0 and prev != z and p not in order:
                    order.append(p)
        prev = z
    return order

def compare_scenario(sc, ts, rs):
    """Returns dict with L0/L1/L2 findings."""
    r = {"scenario": sc, "l0": [], "l1": [], "l2": {}, "first_divergence_step": None}
    ts_samples = {s["step"]: s for s in ts["samples"]}
    rs_samples = {s["step"]: s for s in rs["samples"]}
    steps = sorted(set(ts_samples) & set(rs_samples))
    is_vehicle = sc in ("S2", "S2b")
    # --- L0 ---
    if sc in ("S1", "S4"):
        ok = ts["final"]["contacts"] == rs["final"]["contacts"]
        r["l0"].append(("final resting contact-pair set", ok,
                        f"ts={ts['final']['contacts']} rust={rs['final']['contacts']}"))
        ok = ts["final"]["ordering"] == rs["final"]["ordering"]
        r["l0"].append(("final box vertical ordering", ok,
                        f"ts={ts['final']['ordering']} rust={rs['final']['ordering']}"))
    if is_vehicle:
        bad = []
        for st in steps:
            a = ts_samples[st]["vehicle"]["groundedWheels"]
            b = rs_samples[st]["vehicle"]["groundedWheels"]
            if a != b:
                bad.append((st, a, b))
        r["l0"].append(("grounded-wheel count at sample points", not bad, f"mismatches={bad[:5]}"))
        planes = [50, 100]
        oa, ob = checkpoint_order(ts, planes), checkpoint_order(rs, planes)
        r["l0"].append(("checkpoint-plane crossing order", oa == ob, f"ts={oa} rust={ob}"))
    if sc == "S3":
        ea = [norm_pair(e) for e in ts["events"]]
        eb = [norm_pair(e) for e in rs["events"]]
        seq_ok = ea == eb
        step_deltas = []
        if seq_ok:
            step_deltas = [abs(a["step"] - b["step"]) for a, b in zip(ts["events"], rs["events"])]
            seq_ok = all(d <= 2 for d in step_deltas)
        r["l0"].append(("collision event pair sequence (step tol ±2)", seq_ok,
                        f"ts_events={len(ea)} rust_events={len(eb)} max_step_delta={max(step_deltas) if step_deltas else 'n/a'}"))
        if ea != eb:
            for i, (x, y) in enumerate(zip(ea, eb)):
                if x != y:
                    r["l0"].append(("first event sequence mismatch", False,
                                    f"index {i}: ts={x} (step {ts['events'][i]['step']}) rust={y} (step {rs['events'][i]['step']})"))
                    break
    # --- L1 ---
    if sc in ("S1", "S4"):
        tol_pos, tol_vel, tol_ang = 0.02, 0.05, 1.0
    elif sc == "S3":
        tol_pos, tol_vel, tol_ang = 0.05, None, None
    else:
        tol_pos = tol_vel = tol_ang = None
    max_pos = max_vel = max_ang = 0.0
    first_bad = None
    for st in steps:
        for bid in ts_samples[st]["bodies"]:
            ba, bb = ts_samples[st]["bodies"][bid], rs_samples[st]["bodies"][bid]
            dp = max(abs(x - y) for x, y in zip(ba["pos"], bb["pos"]))
            dv = max(abs(x - y) for x, y in zip(ba["vel"], bb["vel"]))
            da = quat_angle_deg(ba["quat"], bb["quat"])
            max_pos, max_vel, max_ang = max(max_pos, dp), max(max_vel, dv), max(max_ang, da)
            if tol_pos is not None and first_bad is None:
                if dp > tol_pos or (tol_vel and dv > tol_vel) or (tol_ang and da > tol_ang):
                    first_bad = (st, bid, dp, dv, da)
    if not is_vehicle:
        r["l1"].append((f"body position ≤ {tol_pos} m/axis", max_pos <= tol_pos, f"max={max_pos:.6f} m"))
        if tol_vel:
            r["l1"].append((f"linear velocity ≤ {tol_vel} m/s", max_vel <= tol_vel, f"max={max_vel:.6f} m/s"))
            r["l1"].append((f"orientation ≤ {tol_ang}°", max_ang <= tol_ang, f"max={max_ang:.4f}°"))
        else:
            r["l1"].append(("sphere velocity/orientation (recorded, no prereg tolerance)", True,
                            f"max_vel={max_vel:.6f} m/s max_ang={max_ang:.4f}°"))
    if is_vehicle:
        max_pos = max_speed = max_head = 0.0
        first_bad = None
        for st in steps:
            va, vb = ts_samples[st]["vehicle"], rs_samples[st]["vehicle"]
            dp = max(abs(x - y) for x, y in zip(va["pos"], vb["pos"]))
            sp_a = math.sqrt(sum(x * x for x in va["vel"]))
            sp_b = math.sqrt(sum(x * x for x in vb["vel"]))
            ds = abs(sp_a - sp_b)
            dh = abs(va["headingDeg"] - vb["headingDeg"])
            dh = min(dh, 360.0 - dh)
            max_pos, max_speed, max_head = max(max_pos, dp), max(max_speed, ds), max(max_head, dh)
            if first_bad is None and (dp > 0.5 or ds > 0.5 or dh > 2.0):
                first_bad = (st, "vehicle", dp, ds, dh)
        r["l1"].append(("vehicle position ≤ 0.5 m/axis", max_pos <= 0.5, f"max={max_pos:.6f} m"))
        r["l1"].append(("vehicle speed ≤ 0.5 m/s", max_speed <= 0.5, f"max={max_speed:.6f} m/s"))
        r["l1"].append(("vehicle heading ≤ 2.0°", max_head <= 2.0, f"max={max_head:.4f}°"))
    r["first_divergence_step"] = first_bad[0] if first_bad else None
    r["first_bad_detail"] = first_bad
    # --- L2 ---
    r["l2"] = {
        "ts_solver_iterations": ts.get("solverIterations"),
        "rust_solver_iterations": rs.get("solverIterations"),
        "ts_final_manifolds": ts["samples"][-1]["manifolds"],
        "rust_final_manifolds": rs["samples"][-1]["manifolds"],
        "ts_final_sleeping": ts["samples"][-1]["sleeping"],
        "rust_final_sleeping": rs["samples"][-1]["sleeping"],
        "ts_raw_events": len(ts["rawEvents"]),
        "rust_raw_events": len(rs["rawEvents"]),
    }
    r["l0_pass"] = all(ok for _, ok, _ in r["l0"])
    r["l1_pass"] = all(ok for _, ok, _ in r["l1"])
    return r

def main():
    results = {}
    lines = []
    lines.append("# G15-A A3 Rapier TS/Rust 浮点分叉尖峰对照报告（机器判定部分）")
    lines.append("")
    lines.append("容差与判定层见预登记 `SPIKE_PREREGISTRATION.md`（运行前落盘，未事后放宽）。")
    lines.append("原始 trace 在 `docs/evidence/g15a-a3/traces/`（每场景每侧 3 次运行）。")
    lines.append("")
    lines.append("## 同侧确定性自检（3 次运行逐字一致性）")
    lines.append("")
    lines.append("| 场景 | TS 侧 | Rust 侧 |")
    lines.append("|---|---|---|")
    det = {}
    for sc in SCENARIOS:
        row = {}
        for side in ("ts", "rust"):
            runs = [load(side, sc, n) for n in (1, 2, 3)]
            ok12, d12 = same_side_identical(runs[0], runs[1])
            ok13, d13 = same_side_identical(runs[0], runs[2])
            row[side] = (ok12 and ok13, d12 if not ok12 else d13)
        det[sc] = row
        lines.append(f"| {sc} | {'PASS' if row['ts'][0] else 'FAIL: ' + row['ts'][1]} | {'PASS' if row['rust'][0] else 'FAIL: ' + row['rust'][1]} |")
    lines.append("")
    for sc in SCENARIOS:
        ts, rs = load("ts", sc, 1), load("rust", sc, 1)
        r = compare_scenario(sc, ts, rs)
        results[sc] = r
        lines.append(f"## {sc}")
        lines.append("")
        lines.append(f"- L0: **{'PASS' if r['l0_pass'] else 'FAIL'}**")
        for name, ok, detail in r["l0"]:
            lines.append(f"  - {'✅' if ok else '❌'} {name} — {detail}")
        lines.append(f"- L1: **{'PASS' if r['l1_pass'] else 'FAIL'}**")
        for name, ok, detail in r["l1"]:
            lines.append(f"  - {'✅' if ok else '❌'} {name} — {detail}")
        if r["first_divergence_step"] is not None:
            lines.append(f"- 首个 L1 越界采样步: {r['first_divergence_step']}（细节 {r['first_bad_detail']}）")
        else:
            lines.append("- 首个 L1 越界采样步: 无")
        lines.append(f"- L2（独立记录，无相等主张）: {json.dumps(r['l2'], ensure_ascii=False)}")
        lines.append("")
    all_l0 = all(r["l0_pass"] for r in results.values())
    all_l1 = all(r["l1_pass"] for r in results.values())
    lines.append("## 机器判定汇总")
    lines.append("")
    lines.append(f"- L0 全过: {all_l0}")
    lines.append(f"- L1 全过: {all_l1}")
    lines.append("")
    lines.append("（根因分析与 R-04 处置建议见本文件末尾人工部分。）")
    OUT.write_text("\n".join(lines) + "\n")
    print(json.dumps({"l0_all": all_l0, "l1_all": all_l1,
                      "scenarios": {k: {"l0": v["l0_pass"], "l1": v["l1_pass"],
                                        "first_divergence_step": v["first_divergence_step"]}
                                    for k, v in results.items()}},
                     ensure_ascii=False, indent=1))

if __name__ == "__main__":
    main()
