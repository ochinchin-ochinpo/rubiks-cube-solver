// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 29 November 2026"
// bounty (rubiks-cube-solver-01-run-20261129). Written from scratch by an AI agent.
//
// Method: Herbert Kociemba's two-phase algorithm, implemented here directly:
//   phase 1 reaches the subgroup H = <U, D, R2, F2, L2, B2> (oriented corners and
//   edges, middle-slice edges in their slice), phase 2 solves inside H. Both phases
//   run IDA* over coordinates with pruning tables built at start-up by breadth-first
//   search (exact depths of coordinate pairs), so the search is strong and the node
//   budget below is the only stopping rule: no clock is read, the run is fully
//   deterministic, and two executions write the same bytes.
//
// The six face turns are the cube's own definition (the competition's kit defines
// the same 18 moves); everything else here - coordinates, move tables, pruning
// tables, the search and its budgets - is this file's own work.
//
// Input:  /input/<id>/cube.txt, a 54-letter facelet string (Kociemba order U,R,F,D,L,B).
// Output: /output/<id>/solution.txt, moves in the half-turn metric, as short as the
//         node budget finds (the search first secures a solution of at most 22 moves,
//         then spends the remaining budget trying to shorten it).
// Runtime: one run answers all 10 cubes of a set inside a fixed node budget; the
//          tables are built once at start-up. No network, no files outside the
//          program's own directory, /input, /output and /tmp.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corners URF=0, UFL=1, ULB=2, UBR=3, DFR=4, DLF=5, DBL=6, DRB=7.
// Edges   UR=0, UF=1, UL=2, UB=3, DR=4, DF=5, DL=6, DB=7, FR=8, FL=9, BL=10, BR=11.
// A cube is { cp, co, ep, eo }; a move is the same shape. Applying move m to cube c:
//   newCp[to] = c.cp[m.cp[to]], newCo[to] = (c.co[m.cp[to]] + m.co[to]) % 3, and
//   the same for edges with % 2. A move followed by another composes the same way.
const FACES = 'URFDLB';

// The six clockwise face turns (seen from outside the face). cp/co/ep/eo as above.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

type Move = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
type Cube = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function multiplyMove(a: Move, b: Move): Move {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function applyMove(c: Cube, m: Move): Cube {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power, power 0 = quarter, 1 = half, 2 = counter.
const MOVES18: Move[] = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f];
  const h = multiplyMove(q, q);
  MOVES18.push(q, h, multiplyMove(h, q));
}
const FACE18 = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];
// Opposite face of f (U<->D, R<->L, F<->B).
const OPP = [3, 4, 5, 0, 1, 2];
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Phase 2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2 (as 18-move numbers).
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 2, 4, 5];
// A phase-2 quarter turn flips the corner/edge permutation parity; a half turn does not.
const P2QUARTER = [1, 0, 1, 1, 0, 1, 0, 0, 0, 0];

// ---------------------------------------------------------------- facelets
const fIdx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cube | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c: Cube = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function toFacelets(c: Cube): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

const SOLVED: Cube = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
function cloneCube(c: Cube): Cube {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function isSolved(c: Cube): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function parityOf(p: number[]): number {
  let inv = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) inv++;
  return inv & 1;
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner orientation, base 3 over the first 7 corners: 0..2186.
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCo(t: number): number[] {
  const co = new Array(8);
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
// Edge orientation, base 2 over the first 11 edges: 0..2047.
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f: number): number[] {
  const eo = new Array(12);
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
  return eo;
}
// UD-slice coordinate: which 4 of the 12 edge positions hold the middle-slice edges
// (FR=8, FL=9, BL=10, BR=11), as a combination index: 0..494. Solved = 494.
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function sliceToEp(idx: number): number[] {
  const pos = new Array(4);
  let rest = idx;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (Cnk(p + 1, k + 1) <= rest) p++;
    pos[k] = p;
    rest -= Cnk(p, k + 1);
  }
  const ep = new Array(12);
  const sliceSet = new Set(pos);
  let u = 0;
  let s = 0;
  for (let i = 0; i < 12; i++) {
    if (sliceSet.has(i)) ep[i] = 8 + s++;
    else ep[i] = u++;
  }
  return ep;
}
// Corner permutation as a Lehmer code: 0..40319.
function permIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (rest / f) | 0;
    rest -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}
function cpOf(cp: number[]): number {
  return permIndex(cp);
}
function cpToPerm(idx: number): number[] {
  return permFromIndex(idx, 8);
}
// The 8 UD edges (UR,UF,UL,UB,DR,DF,DL,DB) in positions 0..7, as a Lehmer code: 0..40319.
function ep8Of(ep: number[]): number {
  return permIndex(ep.slice(0, 8));
}
function ep8ToEp(idx: number): number[] {
  const ep = permFromIndex(idx, 8);
  ep.push(8, 9, 10, 11);
  return ep;
}
// The 4 middle-slice edges in positions 8..11, as a Lehmer code over 0..3: 0..23.
function spOf(ep: number[]): number {
  return permIndex(ep.slice(8, 12).map((v) => v - 8));
}
function spToEp(idx: number): number[] {
  const ep = [0, 1, 2, 3, 4, 5, 6, 7];
  const p = permFromIndex(idx, 4);
  for (let i = 0; i < 4; i++) ep.push(8 + p[i]);
  return ep;
}

// ---------------------------------------------------------------- move tables
// Built once from representative cubes: for every coordinate value and every move,
// the coordinate after the move. Phase 1 uses all 18 moves; phase 2 the 10 moves
// of H (U, U2, U', D, D2, D', R2, F2, L2, B2).
let TW: Uint16Array;
let FL: Uint16Array;
let SL: Uint16Array;
let CPM: Uint16Array;
let EPM: Uint16Array;
let SPM: Uint16Array;

function buildMoveTables(): void {
  TW = new Uint16Array(2187 * 18);
  FL = new Uint16Array(2048 * 18);
  SL = new Uint16Array(495 * 18);
  CPM = new Uint16Array(40320 * 10);
  EPM = new Uint16Array(40320 * 10);
  SPM = new Uint16Array(24 * 10);
  for (let t = 0; t < 2187; t++) {
    const c: Cube = { cp: SOLVED.cp.slice(), co: twistToCo(t), ep: SOLVED.ep.slice(), eo: SOLVED.eo.slice() };
    for (let m = 0; m < 18; m++) TW[t * 18 + m] = twistOf(applyMove(c, MOVES18[m]).co);
  }
  for (let f = 0; f < 2048; f++) {
    const c: Cube = { cp: SOLVED.cp.slice(), co: SOLVED.co.slice(), ep: SOLVED.ep.slice(), eo: flipToEo(f) };
    for (let m = 0; m < 18; m++) FL[f * 18 + m] = flipOf(applyMove(c, MOVES18[m]).eo);
  }
  for (let s = 0; s < 495; s++) {
    const c: Cube = { cp: SOLVED.cp.slice(), co: SOLVED.co.slice(), ep: sliceToEp(s), eo: SOLVED.eo.slice() };
    for (let m = 0; m < 18; m++) SL[s * 18 + m] = sliceOf(applyMove(c, MOVES18[m]).ep);
  }
  for (let p = 0; p < 40320; p++) {
    const c: Cube = { cp: cpToPerm(p), co: SOLVED.co.slice(), ep: SOLVED.ep.slice(), eo: SOLVED.eo.slice() };
    for (let m = 0; m < 10; m++) CPM[p * 10 + m] = cpOf(applyMove(c, MOVES18[P2MOVES[m]]).cp);
  }
  for (let p = 0; p < 40320; p++) {
    const c: Cube = { cp: SOLVED.cp.slice(), co: SOLVED.co.slice(), ep: ep8ToEp(p), eo: SOLVED.eo.slice() };
    for (let m = 0; m < 10; m++) EPM[p * 10 + m] = ep8Of(applyMove(c, MOVES18[P2MOVES[m]]).ep);
  }
  for (let s = 0; s < 24; s++) {
    const c: Cube = { cp: SOLVED.cp.slice(), co: SOLVED.co.slice(), ep: spToEp(s), eo: SOLVED.eo.slice() };
    for (let m = 0; m < 10; m++) SPM[s * 10 + m] = spOf(applyMove(c, MOVES18[P2MOVES[m]]).ep);
  }
}

// ---------------------------------------------------------------- pruning tables
// Exact depths of coordinate pairs, by breadth-first search from the solved pair:
//   P1A[twist * 495 + slice], P1B[flip * 495 + slice]  (phase 1, 18 moves)
//   P1C[twist * 2048 + flip] (phase 1, 18 moves: the twist/flip pair, slice ignored)
//   P2A[(cp * 24 + slice) * 2 + parity], P2B[(ep * 24 + slice) * 2 + parity]
//   (phase 2, the 10 moves of H). Each is an admissible heuristic for its phase.
let P1A: Uint8Array;
let P1B: Uint8Array;
let P1C: Uint8Array;
let P2A: Uint8Array;
let P2B: Uint8Array;

function buildPruningTables(): void {
  P1A = new Uint8Array(2187 * 495).fill(255);
  P1B = new Uint8Array(2048 * 495).fill(255);
  P1C = new Uint8Array(2187 * 2048).fill(255);
  P2A = new Uint8Array(40320 * 24 * 2).fill(255);
  P2B = new Uint8Array(40320 * 24 * 2).fill(255);
  let queue = new Int32Array(2187 * 495);
  let head = 0;
  let tail = 0;
  P1A[494] = 0;
  queue[tail++] = 494;
  while (head < tail) {
    const idx = queue[head++];
    const d = P1A[idx] + 1;
    const tw = (idx / 495) | 0;
    const sl = idx % 495;
    for (let m = 0; m < 18; m++) {
      const nidx = TW[tw * 18 + m] * 495 + SL[sl * 18 + m];
      if (P1A[nidx] === 255) {
        P1A[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  queue = new Int32Array(2048 * 495);
  head = 0;
  tail = 0;
  P1B[494] = 0;
  queue[tail++] = 494;
  while (head < tail) {
    const idx = queue[head++];
    const d = P1B[idx] + 1;
    const fl = (idx / 495) | 0;
    const sl = idx % 495;
    for (let m = 0; m < 18; m++) {
      const nidx = FL[fl * 18 + m] * 495 + SL[sl * 18 + m];
      if (P1B[nidx] === 255) {
        P1B[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  queue = new Int32Array(2187 * 2048);
  head = 0;
  tail = 0;
  P1C[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = P1C[idx] + 1;
    const tw = (idx / 2048) | 0;
    const fl = idx % 2048;
    for (let m = 0; m < 18; m++) {
      const nidx = TW[tw * 18 + m] * 2048 + FL[fl * 18 + m];
      if (P1C[nidx] === 255) {
        P1C[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  queue = new Int32Array(40320 * 24 * 2);
  head = 0;
  tail = 0;
  P2A[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = P2A[idx] + 1;
    const par = idx & 1;
    const cs = (idx / 2) | 0;
    const cp = (cs / 24) | 0;
    const sp = cs % 24;
    for (let m = 0; m < 10; m++) {
      const nidx = (CPM[cp * 10 + m] * 24 + SPM[sp * 10 + m]) * 2 + (par ^ P2QUARTER[m]);
      if (P2A[nidx] === 255) {
        P2A[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  queue = new Int32Array(40320 * 24 * 2);
  head = 0;
  tail = 0;
  P2B[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = P2B[idx] + 1;
    const par = idx & 1;
    const cs = (idx / 2) | 0;
    const ep = (cs / 24) | 0;
    const sp = cs % 24;
    for (let m = 0; m < 10; m++) {
      const nidx = (EPM[ep * 10 + m] * 24 + SPM[sp * 10 + m]) * 2 + (par ^ P2QUARTER[m]);
      if (P2B[nidx] === 255) {
        P2B[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
}

// ---------------------------------------------------------------- search
// Shared node counter: the budget is counted in nodes, never in wall time, so the
// search is deterministic. S.stop is set when the budget runs out; every search
// unwinds at once and the best solution found so far stands.
const S = { nodes: 0, limit: 0, stop: false };

// Phase 1: IDA* over (twist, flip, slice). collect(path) is called for every
// solution of at most maxDepth moves (a solved state is a leaf: extending it can
// only make the phase-1 part longer for the same cube); it returns true to stop
// the enumeration.
function p1Search(tw: number, fl: number, sl: number, depth: number, maxDepth: number, prevFace: number, path: number[], collect: (path: number[]) => boolean): boolean {
  if (S.nodes++ >= S.limit) {
    S.stop = true;
    return true;
  }
  if (tw === 0 && fl === 0 && sl === 494) return collect(path);
  const h = Math.max(P1A[tw * 495 + sl], P1B[fl * 495 + sl], P1C[tw * 2048 + fl]);
  if (depth + h > maxDepth) return false;
  if (depth === maxDepth) return false;
  for (let m = 0; m < 18; m++) {
    if (S.stop) return true;
    const f = FACE18[m];
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    path.push(m);
    if (p1Search(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], depth + 1, maxDepth, f, path, collect)) return true;
    path.pop();
  }
  return false;
}

// Phase 2: IDA* over (corner perm, edge perm, slice perm, parity) with the 10
// moves of H. Returns true when the path solves the cube (a solution of at most
// maxDepth moves: a solved state is a leaf).
function p2Search(cp: number, ep: number, sp: number, par: number, depth: number, maxDepth: number, prevFace: number, path: number[]): boolean {
  if (S.nodes++ >= S.limit) {
    S.stop = true;
    return false;
  }
  if (cp === 0 && ep === 0 && sp === 0) return true;
  const a = P2A[(cp * 24 + sp) * 2 + par];
  const b = P2B[(ep * 24 + sp) * 2 + par];
  const h = a > b ? a : b;
  if (depth + h > maxDepth) return false;
  if (depth === maxDepth) return false;
  for (let m = 0; m < 10; m++) {
    if (S.stop) return false;
    const f = P2FACE[m];
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    path.push(m);
    if (p2Search(CPM[cp * 10 + m], EPM[ep * 10 + m], SPM[sp * 10 + m], par ^ P2QUARTER[m], depth + 1, maxDepth, f, path)) return true;
    path.pop();
  }
  return false;
}

function replay(cube: Cube, moves: number[]): Cube {
  let c = cloneCube(cube);
  for (const m of moves) c = applyMove(c, MOVES18[m]);
  return c;
}

// How many phase-1 solutions to try per phase-1 depth before moving on. Each
// one gets a phase-2 attempt at once: an unpromising one costs phase 2 a single
// node (its lower bound already exceeds the depth left), so trying them in
// enumeration order is cheap. (Collecting hundreds first and then trying phase 2
// does not work: enumerating that many phase-1 solutions alone can eat the whole
// node budget before any phase-2 attempt runs.)
const MAX_P1_SOLUTIONS = 15000;
// Phase 2 never needs more than this depth for the cubes in this bounty.
const MAX_P2_DEPTH = 14;

// Merge adjacent turns of the same face (they only meet at the phase-1 /
// phase-2 join: both searches skip a repeated face). Powers add mod 4, a
// quarter turn counting 1: equal powers cancel, the rest collapse to one
// move. The result solves the same cube, only shorter.
function canonicalize(moves: number[]): number[] {
  const out = moves.slice();
  let i = 0;
  while (i + 1 < out.length) {
    const f0 = (out[i] / 3) | 0;
    const f1 = (out[i + 1] / 3) | 0;
    if (f0 !== f1) {
      i++;
      continue;
    }
    const q = ((out[i] % 3) + 1 + (out[i + 1] % 3) + 1) % 4;
    if (q === 0) out.splice(i, 2);
    else out.splice(i, 2, f0 * 3 + (q - 1));
    if (i > 0) i--;
  }
  return out;
}

// Search for a solution of at most totalLen moves. Tries phase-1 depths from
// low to high: a shallow phase 1 is enumerated cheaply, and the deep phase 2
// it leaves is pruned hard by the exact phase-2 tables. Returns the move
// list (18-move numbers) or null when none was found inside the node budget.
function searchTotal(cube: Cube, totalLen: number): number[] | null {
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const maxD1 = Math.min(12, totalLen);
  // No phase-1 solution is shorter than the root's own lower bound.
  const h1 = Math.max(P1A[tw0 * 495 + sl0], P1B[fl0 * 495 + sl0], P1C[tw0 * 2048 + fl0]);
  const minD1 = Math.max(0, totalLen - MAX_P2_DEPTH, h1);
  for (let d1 = minD1; d1 <= maxD1; d1++) {
    let tried = 0;
    let found: number[] | null = null;
    const path: number[] = [];
    p1Search(tw0, fl0, sl0, 0, d1, -1, path, (p1) => {
      const after = replay(cube, p1);
      const p2path: number[] = [];
      if (p2Search(cpOf(after.cp), ep8Of(after.ep), spOf(after.ep), parityOf(after.cp), 0, totalLen - p1.length, -1, p2path)) {
        found = p1.concat(p2path.map((m) => P2MOVES[m]));
        return true;
      }
      tried++;
      return tried >= MAX_P1_SOLUTIONS;
    });
    if (found) return canonicalize(found);
    if (S.stop) return null;
  }
  return null;
}

// ---------------------------------------------------------------- solve one cube
// Node budget per cube. The first phase secures a solution (at most 22 moves,
// then 24, 26, ...); the second spends the rest of the budget trying to shorten it.
const FIRST_ATTEMPT_NODES = 1000000;
const TOTAL_NODES_PER_CUBE = 24000000;

function solveCube(cube: Cube): number[] | null {
  if (isSolved(cube)) return [];
  S.nodes = 0;
  S.stop = false;
  let best: number[] | null = null;
  for (const t of [22, 24, 26, 28, 30]) {
    S.limit = S.nodes + FIRST_ATTEMPT_NODES;
    S.stop = false;
    const sol = searchTotal(cube, t);
    if (sol) {
      best = sol;
      break;
    }
    if (S.nodes >= TOTAL_NODES_PER_CUBE) break;
  }
  if (!best) return null;
  S.limit = TOTAL_NODES_PER_CUBE;
  // No length floor: keep shortening until the budget runs out or a target
  // length is exhaustively out of reach. (par is the scramble's length less
  // two, which this program never sees, so there is no target to stop at.)
  while (S.nodes < TOTAL_NODES_PER_CUBE) {
    S.stop = false;
    const sol = searchTotal(cube, best.length - 1);
    if (sol) best = sol;
    else break;
  }
  return best;
}

// ---------------------------------------------------------------- main
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruningTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    if (process.env.MAKEFUN_DEBUG) console.error(`${id}: ${moves === null ? 'none' : moves.length} moves, ${S.nodes} nodes`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

export { fromFacelets, toFacelets, applyMove, MOVES18, moveName, cloneCube, SOLVED, isSolved, twistOf, flipOf, sliceOf, cpOf, ep8Of, spOf, buildMoveTables, buildPruningTables, solveCube };

const isMain = process.argv[1] !== undefined && (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.mjs'));
if (isMain) main();
