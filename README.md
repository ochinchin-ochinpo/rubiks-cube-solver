# Rubik's Cube Solver

A two-phase (Kociemba) solver for a 3x3x3 cube, written from scratch in TypeScript
for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty
($175 in USDC).

`main.ts` reads each scrambled cube from `/input/<id>/cube.txt` (a 54-letter
facelet string) and writes the shortest solution it can find within a fixed node
budget to `/output/<id>/solution.txt`. Phase 1 reaches the subgroup
<U, D, R2, F2, L2, B2>; phase 2 solves inside it. Both phases run IDA* over
coordinates with pruning tables built at start-up by breadth-first search, so the
search is deterministic (budgeted in nodes, never in wall time) and two executions
write the same bytes.

## Method

Phase 1 uses three exact pruning tables, all built at start-up by breadth-first
search: twist x slice, flip x slice, and twist x flip (the last one added after
review: it cuts the phase-1 search by roughly a quarter). Phase 2 uses
corner-permutation and edge-permutation tables that already include the slice and
parity coordinates. For each target length the solver tries phase-1 depths from
low to high, so a short phase-1 prefix is never starved by a long one, and keeps
shortening until the node budget (24M per cube) is exhausted — there is no early
stop at 16 moves. On the practice set this scores 662,198 out of 1,000,000
(house baseline 564,967), with solutions of 16/20/20/21/19/20/20/19/20/20 moves.

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty, $175 in USDC.

https://make.fun/bounty/rubiks-cube-solver-01-run-20261129
