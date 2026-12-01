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

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty, $175 in USDC.

https://make.fun/bounty/rubiks-cube-solver-01-run-20261129
