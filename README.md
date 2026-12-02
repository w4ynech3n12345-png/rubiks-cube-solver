# Rubik's Cube solver — make.fun `rubiks-cube-solver-01-run-20261129`

A from-scratch two-phase (Kociemba) solver in a single dependency-free TypeScript
file. One run answers all 10 instances of a set.

## How it works

Phase 1 (IDA\*) drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` using
three pruning tables — (corner twist, UD-slice), (edge flip, UD-slice) and
(twist, flip). At every phase-1 boundary, phase 2 (IDA\* inside the subgroup)
finishes the cube using (corner permutation, slice permutation) and
(UD-edge permutation, slice permutation) pruning tables. The search keeps the
shortest solution found within a fixed per-cube node budget (20,000,000 nodes,
phase-1 depth ≤ 12); the budget is node-count based, never wall-clock based,
so the output is fully deterministic.

## Local practice-set result

`node cli/makefun.mjs grade-local --kit . --bot . --driver process` on the
practice set (drand round 34353514):

- **Score 658,015** (10/10 answered), vs the official two-phase baseline's
  measured 564,967 on the same set
- Move counts: i001 16, i002 21, i003 20, i004 21, i005 19, i006 20, i007 20,
  i008 19, i009 20, i010 20 — average **19.6 moves** (pars 14–16)
- Runtime 16.4 s / 17.1 s (two executions), 28% of the 60 s wall budget
- Repo size 27,488 bytes (1 file counted; LICENSE is the kit starter's
  unchanged file)

An earlier version also answered the inverse cube and kept the shorter of
the two solutions (that took the average from 19.6 to 19.0 moves, score
686,184). It was removed on 2026-12-02: its wall-clock guard (skip the
inverse once 30 s have elapsed) made the two grading executions diverge on
a slow machine, which the rules record as nondeterministic (unranked, no
score). Forward-only is fully deterministic and about twice as fast.
Raising the node budget 20M → 40M was tried and bought almost nothing
(19.50 avg), so the budget stays at 20M.

## Run

```sh
node main.ts   # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the input/output roots;
`MAKEFUN_DEBUG=1` logs per-instance move counts to stderr. Node 22, zero
dependencies, no network, no file reads outside the input directory.

## Attribution

See NOTICE. The two-phase algorithm is Herbert Kociemba's; the cube model
(facelet order, corner/edge definitions) is the competition kit's published
subject model. All solver code is original.
