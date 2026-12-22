#!/usr/bin/env python3
"""Proves the fewest roof pillars a house with storeys above can stand on, for every room size.

  pip install ortools
  python3 scripts/pillar-proof.py --out test/fixtures/pillars-fewest.json     # about two minutes on four cores

An exact solver (CP-SAT) decides every tile of every size from 4 by 4 to 18 by 18, over all arrangements that mirror
about both middles of the room. An even side has no middle tile, so there the two middle lines may differ. The rules
are the ones in src/pillars.js: walls hold the outer ring, and every other tile needs a pillar beside it or pillars
within three tiles on two sides. The file lists [width, height, fewest], width >= height; the other way round is the
same. A size the solver could not close is an error, never a guess. Offline use only: nothing here runs in the tools.
"""
import argparse, json, sys
from multiprocessing import Pool

REACH = 3


def fewest(size):
    from ortools.sat.python import cp_model
    width, height = size
    model = cp_model.CpModel()
    tiles = [(x, y) for x in range(1, width + 1) for y in range(1, height + 1)]
    pillar = {c: model.NewBoolVar('') for c in tiles}
    middle = lambda p, side: side % 2 == 0 and p in (side // 2, side // 2 + 1)
    for x, y in tiles:
        if not middle(x, width): model.Add(pillar[x, y] == pillar[width + 1 - x, y])
        if not middle(y, height): model.Add(pillar[x, y] == pillar[x, height + 1 - y])
    sign = lambda d: (d > 0) - (d < 0)
    for x in range(2, width):
        for y in range(2, height):
            near, sides = [], {}
            for px, py in tiles:
                far = max(abs(px - x), abs(py - y))
                if far <= 1: near.append(pillar[px, py])
                elif far <= REACH: sides.setdefault((sign(px - x), sign(py - y)), []).append(pillar[px, py])
            beside = model.NewBoolVar(''); model.AddBoolOr(near + [beside.Not()])
            held = []
            for those in sides.values():
                side = model.NewBoolVar(''); model.AddBoolOr(those + [side.Not()]); held.append(side)
            model.Add(sum(held) + 2 * beside >= 2)
    model.Minimize(sum(pillar.values()))
    solver = cp_model.CpSolver(); solver.parameters.num_workers = 1; solver.parameters.max_time_in_seconds = 300
    if solver.Solve(model) != cp_model.OPTIMAL: raise RuntimeError(f'{width} by {height} not proved')
    return [width, height, int(solver.ObjectiveValue())]


if __name__ == '__main__':
    args = argparse.ArgumentParser(); args.add_argument('--out', required=True); out = args.parse_args().out
    sizes = sorted(((w, h) for w in range(4, 19) for h in range(4, w + 1)), key=lambda s: -s[0] * s[1])
    with Pool() as pool: found = sorted(pool.imap_unordered(fewest, sizes))
    with open(out, 'w', newline='\n') as f: f.write('[\n' + ',\n'.join(json.dumps(r) for r in found) + '\n]\n')
    print(f'{len(found)} sizes proved', file=sys.stderr)
