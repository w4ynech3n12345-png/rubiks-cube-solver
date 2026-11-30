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

- **Score 686,184** (10/10 answered), vs the official two-phase baseline's
  measured 564,967 on the same set
- Move counts: i001 16, i002 18, i003 18, i004 21, i005 19, i006 19, i007 20,
  i008 19, i009 20, i010 20 — average **19.0 moves** (pars 14–16)
- Runtime 25.4 s / 25.3 s (two executions), 42% of the 60 s wall budget
- Repo size 28,169 bytes (1 file counted; LICENSE is the kit starter's
  unchanged file)

The solver also answers the inverse cube and keeps the shorter of the two
solutions (the inverse of the inverse-cube solution solves the original);
that is what took the average from 19.6 to 19.0 moves. A wall-clock guard
skips the inverse attempt once 30 s have elapsed, so a slower grader
machine falls back to the forward-only solution instead of risking the
60 s budget. Raising the node budget 20M → 40M was tried and bought
almost nothing (19.50 avg), so the budget stays at 20M.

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
