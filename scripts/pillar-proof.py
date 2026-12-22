#!/usr/bin/env python3
"""Works out the fewest roof pillars a house with storeys above can stand on, for every room size.

  pip install ortools
  python3 scripts/pillar-proof.py mirrored --out test/fixtures/pillars-fewest.json     # half a minute on four cores
  python3 scripts/pillar-proof.py sparse --mirrored test/fixtures/pillars-fewest.json --out src/pillar-layouts.js   # half an hour

An exact solver (CP-SAT) decides every tile of every size from 4 by 4 to 18 by 18. The rules are the ones in
src/pillars.js: walls hold the outer ring, and every other tile needs a pillar beside it or pillars within three
tiles on two sides. Both files list a size once, width >= height; the other way round is the same.

`mirrored` proves the fewest an arrangement mirrored about both middles of the room can have. An even side has no
middle tile, so there the two middle lines may differ. A size the solver could not close is an error, never a guess.

`sparse` looks for layouts with fewer still: mirrored one way, the same after a half turn, or in no order at all. It
keeps the ones that save a pillar, off the walls and spread out where the count leaves a choice. It gives up on a
question after --seconds, so for the largest sizes it says what was found, not that nothing better exists.

Offline use only: nothing here runs in the tools.
"""
import argparse, json, sys
from multiprocessing import Pool

REACH = 3


def solve(width, height, mirrors, most=None, seconds=300, tidy=None):
    """(status, pillars): the fewest, or any `most` at most, or with `tidy` that many as well placed as can be."""
    from ortools.sat.python import cp_model
    model = cp_model.CpModel()
    tiles = [(x, y) for x in range(1, width + 1) for y in range(1, height + 1)]
    pillar = {c: model.NewBoolVar('') for c in tiles}
    middle = lambda p, side: side % 2 == 0 and p in (side // 2, side // 2 + 1)
    for x, y in tiles:
        if 'x' in mirrors and not middle(x, width): model.Add(pillar[x, y] == pillar[width + 1 - x, y])
        if 'y' in mirrors and not middle(y, height): model.Add(pillar[x, y] == pillar[x, height + 1 - y])
        if mirrors == 'turn': model.Add(pillar[x, y] == pillar[width + 1 - x, height + 1 - y])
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
    if tidy:
        model.Add(sum(pillar.values()) == len(tidy))
        cost = [3 * ((min(x, width + 1 - x) <= 2) + (min(y, height + 1 - y) <= 2)) * pillar[x, y] for x, y in tiles]
        for x in range(1, width - 1):
            for y in range(1, height - 1):   # more than one in a 3 by 3 is a crowd
                crowd = model.NewIntVar(0, 9, ''); model.Add(crowd >= sum(pillar[x + i, y + j] for i in range(3) for j in range(3)) - 1); cost.append(crowd)
        model.Minimize(sum(cost))
        for c in tiles: model.AddHint(pillar[c], c in tidy)
    elif most is None: model.Minimize(sum(pillar.values()))
    else: model.Add(sum(pillar.values()) <= most)
    solver = cp_model.CpSolver(); solver.parameters.num_workers = 1; solver.parameters.max_time_in_seconds = seconds
    status = solver.StatusName(solver.Solve(model))
    return status, [c for c in tiles if solver.Value(pillar[c])] if status in ('OPTIMAL', 'FEASIBLE') else None


def fewest(size):
    status, pillars = solve(*size, 'xy')
    if status != 'OPTIMAL': raise RuntimeError(f'{size} not proved')
    return [*size, len(pillars)]


def sparse(job):
    """The best-placed layout with fewer pillars than a mirrored one, or None."""
    width, height, count, seconds = job
    best = {}
    while True:
        found = {}
        for mirrors in ('x', 'y', 'turn', ''):
            pillars = solve(width, height, mirrors, count - 1, seconds)[1]
            if pillars: found[mirrors] = pillars
        if not found: break
        count = min(len(p) for p in found.values()); best = {m: p for m, p in found.items() if len(p) == count}
    if not best: return None
    mirrors = next(m for m in ('x', 'y', 'turn', '') if m in best)   # the most orderly
    return [width, height, solve(width, height, mirrors, seconds=3 * seconds, tidy=best[mirrors])[1] or best[mirrors]]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('what', choices=['mirrored', 'sparse']); parser.add_argument('--out', required=True)
    parser.add_argument('--mirrored'); parser.add_argument('--seconds', type=int, default=20)
    parser.add_argument('--least', type=int, default=6, help='sparse: skip sizes that need fewer (nothing beats them, proved)')
    args = parser.parse_args()
    if args.what == 'mirrored':
        sizes = sorted(((w, h) for w in range(4, 19) for h in range(4, w + 1)), key=lambda s: -s[0] * s[1])
        with Pool() as pool: found = sorted(pool.imap_unordered(fewest, sizes))
        text = '[\n' + ',\n'.join(json.dumps(r) for r in found) + '\n]\n'
    else:
        jobs = [(w, h, n, args.seconds) for w, h, n in json.load(open(args.mirrored)) if n >= args.least]
        with Pool() as pool: found = sorted(r for r in pool.imap_unordered(sparse, jobs, chunksize=1) if r)
        text = ('// Layouts with fewer pillars than any that mirrors both ways, for houses with storeys above: \'width,height\' -> tiles.\n'
                '// Written by scripts/pillar-proof.py sparse; do not edit.\nexport const SPARSE = {\n'
                + ''.join(f"  '{w},{h}': {json.dumps(p)},\n" for w, h, p in found) + '};\n')
    with open(args.out, 'w', newline='\n') as f: f.write(text)
    print(f'{len(found)} sizes', file=sys.stderr)
