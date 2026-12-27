"""Offline element and slot assignment. Requires OR-Tools, never writes to the game."""
import argparse
import json
from pathlib import Path

from ortools.sat.python import cp_model


def plan(snapshot, keep, allow_support_changes=False, seconds=10):
    units = sorted(snapshot["world"]["units"].values(), key=lambda u: u["position"])
    rows = {}
    for unit in units:
        rows.setdefault(unit["position"] // 5, []).append(unit)
    locked = {i for i, _ in snapshot["rows"]}
    # Existing active lines stay intact. Protect the two leading rows and
    # their adjacent support units even if their own row has no bonus.
    leads = sorted(units, key=lambda u: -snapshot["reference"]["dps"][u["id"]])[:2]
    for unit in leads:
        index = unit["position"] // 5
        keep.update(u["id"] for u in units if abs(u["position"] // 5 - index) <= 1)
    changeable = {i: group for i, group in rows.items() if i not in locked}
    pool = [u for i in changeable for u in rows[i]]
    colors = ("fire", "water", "wind", "dark")
    model = cp_model.CpModel()
    on = {(i, c): model.new_bool_var(f"{i}_{c}") for i in changeable for c in colors}
    move = {}
    costs = []
    for unit in pool:
        uid = unit["id"]
        origin = unit["position"] // 5
        fixed = uid in keep and not allow_support_changes
        for i in changeable:
            if fixed and origin != i:
                continue
            here = move[uid, i] = model.new_bool_var(f"{uid}_{i}")
            if i != origin:
                costs.append(100 * here)
            options = set(unit["elementOptions"])
            for c in colors:
                if c not in options and "light" not in options:
                    model.add(here + on[i, c] <= 1)
                elif unit["element"] not in (c, "light"):
                    switch = model.new_bool_var(f"{uid}_{i}_{c}")
                    model.add(switch >= here + on[i, c] - 1)
                    costs.append(switch)
        model.add_exactly_one(v for (k, _), v in move.items() if k == uid)
    for i, group in changeable.items():
        model.add(sum(move.get((u["id"], i), 0) for u in pool) == len(group))
        active = sum(on[i, c] for c in colors)
        model.add(active <= int(len(group) == 5))
        for c in colors:
            natural = [move.get((u["id"], i), 0) for u in pool if c in u["elementOptions"]]
            model.add(sum(natural) >= on[i, c])
    model.maximize(100000 * sum(on.values()) - sum(costs))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = seconds
    solver.parameters.num_search_workers = 2
    solver.parameters.random_seed = 11
    status = solver.solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise ValueError("No complete layout found")
    result = {"status": solver.status_name(status), "rows": len(locked), "positions": {}, "elements": {}}
    for i, group in changeable.items():
        members = [u for u in pool if solver.value(move.get((u["id"], i), 0))]
        new = [u for u in members if u not in group]
        gaps = [u["position"] for u in group if u not in members]
        result["positions"].update({u["id"]: p for u, p in zip(new, gaps, strict=True)})
        color = next((c for c in colors if solver.value(on[i, c])), None)
        if not color:
            continue
        result["rows"] += 1
        chosen = {u["id"]: u["element"] if u["element"] in (color, "light") else
                  color if color in u["elementOptions"] else "light" for u in members}
        if color not in chosen.values():
            chosen[next(u["id"] for u in members if color in u["elementOptions"])] = color
        result["elements"].update({u["id"]: chosen[u["id"]] for u in members if chosen[u["id"]] != u["element"]})
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--free-support", action="store_true", help="comparison only, relax protected positions")
    parser.add_argument("--seconds", type=float, default=10)
    args = parser.parse_args()
    protected = set()
    for file in args.snapshot.parent.glob("formation-group*.json"):
        record = json.loads(file.read_text(encoding="utf-8-sig"))
        for pair in record["pairs"][:record["applied"]]:
            protected.update(u["id"] for u in pair)
    data = json.loads(args.snapshot.read_text(encoding="utf-8-sig"))
    protected.update(u["id"] for u in data["world"]["units"].values() if u["name"] in ("Irise", "Shion"))
    print(json.dumps(plan(data, protected, args.free_support, args.seconds)))
