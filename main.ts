// A two-phase Rubik's cube solver, written from scratch for make.fun's rubiks-cube-solver-01.
//
// The cube model is the subject's published one: a 54-letter facelet string in Kociemba order
// (faces U, R, F, D, L, B, nine each) and the six face turns as cubie permutations with
// orientation deltas.  The search is Herbert Kociemba's two-phase algorithm: phase 1 drives the
// cube into the subgroup <U, D, R2, F2, L2, B2> (corner twist, edge flip and the UD-slice edge
// positions solved) and phase 2 finishes inside that subgroup.  Coordinates, move tables, pruning
// tables, the IDA* driver and its node budget are our own.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------------------------
// Cubie geometry, as the subject defines it.
// ---------------------------------------------------------------------------------------------

// Facelet positions of the eight corners (URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB), U/D first.
const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COLOURS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];

// Facelet positions of the twelve edges (UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR).
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COLOURS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Turn {
  cp: Int8Array; // destination corner slot -> source corner slot
  co: Int8Array; // orientation added at the destination slot
  ep: Int8Array;
  eo: Int8Array;
}

// One clockwise quarter turn of each face (U, R, F, D, L, B), in the subject's cubie numbering.
const QUARTER: Turn[] = (() => {
  const mk = (cp: number[], co: number[], ep: number[], eo: number[]): Turn => ({
    cp: Int8Array.from(cp), co: Int8Array.from(co), ep: Int8Array.from(ep), eo: Int8Array.from(eo),
  });
  return [
    mk([3, 0, 1, 2, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0],
       [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    mk([4, 1, 2, 0, 7, 5, 6, 3], [2, 0, 0, 1, 1, 0, 0, 2],
       [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    mk([1, 5, 2, 3, 0, 4, 6, 7], [1, 2, 0, 0, 2, 1, 0, 0],
       [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]),
    mk([0, 1, 2, 3, 5, 6, 7, 4], [0, 0, 0, 0, 0, 0, 0, 0],
       [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    mk([0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 2, 0, 0, 2, 1, 0],
       [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    mk([0, 1, 3, 7, 4, 5, 2, 6], [0, 0, 1, 2, 0, 0, 2, 1],
       [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]),
  ];
})();

// apply a, then b
function compose(a: Turn, b: Turn): Turn {
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let t = 0; t < 8; t++) {
    const s = b.cp[t];
    cp[t] = a.cp[s];
    co[t] = (a.co[s] + b.co[t]) % 3;
  }
  for (let t = 0; t < 12; t++) {
    const s = b.ep[t];
    ep[t] = a.ep[s];
    eo[t] = (a.eo[s] + b.eo[t]) % 2;
  }
  return { cp, co, ep, eo };
}

// The eighteen half-turn-metric moves: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES: Turn[] = (() => {
  const out: Turn[] = [];
  for (const q of QUARTER) {
    const half = compose(q, q);
    out.push(q, half, compose(half, q));
  }
  return out;
})();

const MOVE_CP: Int8Array[] = MOVES.map((m) => m.cp);
const MOVE_CO: Int8Array[] = MOVES.map((m) => m.co);
const MOVE_EP: Int8Array[] = MOVES.map((m) => m.ep);
const MOVE_EO: Int8Array[] = MOVES.map((m) => m.eo);

const FACE_LETTERS = 'URFDLB';
const POWER_SUFFIX = ['', '2', "'"];
const moveName = (m: number): string => FACE_LETTERS[(m / 3) | 0] + POWER_SUFFIX[m % 3];

interface Cubie {
  cp: Int8Array; co: Int8Array; ep: Int8Array; eo: Int8Array;
}

function solvedCubie(): Cubie {
  return {
    cp: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    co: new Int8Array(8),
    ep: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    eo: new Int8Array(12),
  };
}

// ---------------------------------------------------------------------------------------------
// Facelet string -> cubies.
// ---------------------------------------------------------------------------------------------

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_LETTERS[i]) return null;
  const cube = solvedCubie();
  const seenC = new Uint8Array(8);
  for (let slot = 0; slot < 8; slot++) {
    const f = CORNER_FACELETS[slot];
    let ori = 0;
    while (ori < 3 && s[f[ori]] !== 'U' && s[f[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[f[ori]], c1 = s[f[(ori + 1) % 3]], c2 = s[f[(ori + 2) % 3]];
    let piece = -1;
    for (let j = 0; j < 8; j++) {
      const col = CORNER_COLOURS[j];
      if (col[0] === c0 && col[1] === c1 && col[2] === c2) { piece = j; break; }
    }
    if (piece < 0 || seenC[piece]) return null;
    seenC[piece] = 1;
    cube.cp[slot] = piece;
    cube.co[slot] = ori;
  }
  const seenE = new Uint8Array(12);
  for (let slot = 0; slot < 12; slot++) {
    const f = EDGE_FACELETS[slot];
    const a = s[f[0]], b = s[f[1]];
    let piece = -1, ori = 0;
    for (let j = 0; j < 12; j++) {
      const col = EDGE_COLOURS[j];
      if (col[0] === a && col[1] === b) { piece = j; ori = 0; break; }
      if (col[0] === b && col[1] === a) { piece = j; ori = 1; break; }
    }
    if (piece < 0 || seenE[piece]) return null;
    seenE[piece] = 1;
    cube.ep[slot] = piece;
    cube.eo[slot] = ori;
  }
  return cube;
}

// ---------------------------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------------------------

const N_TWIST = 2187;   // 3^7 corner orientations
const N_FLIP = 2048;    // 2^11 edge orientations
const N_SLICE = 495;    // 12 choose 4 UD-slice edge positions
const N_PERM8 = 40320;  // 8!
const N_SPERM = 24;     // 4!

// factorial and binomial tables
const FACT = new Int32Array(13);
FACT[0] = 1;
for (let i = 1; i < 13; i++) FACT[i] = FACT[i - 1] * i;
const BINOM = new Int32Array(13 * 13);
for (let n = 0; n < 13; n++) {
  BINOM[n * 13] = 1;
  for (let k = 1; k <= n; k++) BINOM[n * 13 + k] = BINOM[(n - 1) * 13 + k] + BINOM[(n - 1) * 13 + k - 1];
}
const C = (n: number, k: number): number => (n < k || k < 0 ? 0 : BINOM[n * 13 + k]);

function twistOf(co: Int8Array): number {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function writeTwist(v: number, co: Int8Array): void {
  let x = v, sum = 0;
  for (let i = 0; i < 7; i++) { const d = x % 3; x = (x / 3) | 0; co[i] = d; sum += d; }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo: Int8Array): number {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function writeFlip(v: number, eo: Int8Array): void {
  let x = v, sum = 0;
  for (let i = 0; i < 11; i++) { const d = x & 1; x >>= 1; eo[i] = d; sum += d; }
  eo[11] = sum & 1;
}

// Rank of a permuted list of n distinct values 0..n-1 (Lehmer code, 0..n!-1).
function permRank(p: Int8Array, n: number): number {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
const UNRANK_AVAIL = new Int8Array(8);
function permUnrank(r: number, n: number, out: Int8Array): void {
  for (let i = 0; i < n; i++) UNRANK_AVAIL[i] = i;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (r / f) | 0;
    r -= k * f;
    out[i] = UNRANK_AVAIL[k];
    for (let j = k; j < n - 1 - i; j++) UNRANK_AVAIL[j] = UNRANK_AVAIL[j + 1];
  }
}

// UD-slice edge positions: a rank of the four sorted positions of pieces 8..11 with the solved
// arrangement (positions 8,9,10,11) ranked 0.
function sliceOf(ep: Int8Array): number {
  let p0 = -1, p1 = -1, p2 = -1, p3 = -1, n = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      if (n === 0) p0 = i; else if (n === 1) p1 = i; else if (n === 2) p2 = i; else p3 = i;
      n++;
    }
  }
  return C(11 - p3, 1) + C(11 - p2, 2) + C(11 - p1, 3) + C(11 - p0, 4);
}

// inverse of sliceOf
const SLICE_POSITIONS = new Int8Array(N_SLICE * 4);
for (let a = 0; a < 12; a++) {
  for (let b = a + 1; b < 12; b++) {
    for (let c = b + 1; c < 12; c++) {
      for (let d = c + 1; d < 12; d++) {
        const r = C(11 - d, 1) + C(11 - c, 2) + C(11 - b, 3) + C(11 - a, 4);
        SLICE_POSITIONS[r * 4] = a;
        SLICE_POSITIONS[r * 4 + 1] = b;
        SLICE_POSITIONS[r * 4 + 2] = c;
        SLICE_POSITIONS[r * 4 + 3] = d;
      }
    }
  }
}

function writeSlice(rank: number, ep: Int8Array): void {
  const inSlice = new Uint8Array(12);
  for (let i = 0; i < 4; i++) inSlice[SLICE_POSITIONS[rank * 4 + i]] = 1;
  let next = 0;
  for (let i = 0; i < 12; i++) ep[i] = inSlice[i] ? -1 : next++;
  let piece = 8;
  for (let i = 0; i < 12; i++) if (inSlice[i]) ep[i] = piece++;
}

// ---------------------------------------------------------------------------------------------
// Move tables.
// ---------------------------------------------------------------------------------------------

const M2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2
const M2_INDEX = new Int8Array(18).fill(-1);
for (let i = 0; i < M2_MOVES.length; i++) M2_INDEX[M2_MOVES[i]] = i;
const IN_M2 = new Uint8Array(18);
for (const m of M2_MOVES) IN_M2[m] = 1;

let twistMove!: Uint16Array; // N_TWIST * 18
let flipMove!: Uint16Array;  // N_FLIP * 18
let sliceMove!: Uint16Array; // N_SLICE * 18
let cpMove18!: Uint16Array;  // N_PERM8 * 18
let cpMove2!: Uint16Array;   // N_PERM8 * 10
let epMove2!: Uint16Array;   // N_PERM8 * 10
let spMove2!: Uint8Array;    // N_SPERM * 10

const SCRATCH_CO = new Int8Array(8);
const SCRATCH_EO = new Int8Array(12);
const SCRATCH_CP = new Int8Array(8);
const SCRATCH_EP = new Int8Array(12);

function buildTwistMove(): Uint16Array {
  const t = new Uint16Array(N_TWIST * 18);
  for (let i = 0; i < N_TWIST; i++) {
    writeTwist(i, SCRATCH_CO);
    for (let m = 0; m < 18; m++) {
      const mcp = MOVE_CP[m], mco = MOVE_CO[m];
      const co = new Int8Array(8);
      for (let to = 0; to < 8; to++) co[to] = (SCRATCH_CO[mcp[to]] + mco[to]) % 3;
      t[i * 18 + m] = twistOf(co);
    }
  }
  return t;
}

function buildFlipMove(): Uint16Array {
  const t = new Uint16Array(N_FLIP * 18);
  for (let i = 0; i < N_FLIP; i++) {
    writeFlip(i, SCRATCH_EO);
    for (let m = 0; m < 18; m++) {
      const mep = MOVE_EP[m], meo = MOVE_EO[m];
      const eo = new Int8Array(12);
      for (let to = 0; to < 12; to++) eo[to] = (SCRATCH_EO[mep[to]] + meo[to]) % 2;
      t[i * 18 + m] = flipOf(eo);
    }
  }
  return t;
}

function buildSliceMove(): Uint16Array {
  const t = new Uint16Array(N_SLICE * 18);
  for (let i = 0; i < N_SLICE; i++) {
    writeSlice(i, SCRATCH_EP);
    for (let m = 0; m < 18; m++) {
      const mep = MOVE_EP[m];
      const ep = new Int8Array(12);
      for (let to = 0; to < 12; to++) ep[to] = SCRATCH_EP[mep[to]];
      t[i * 18 + m] = sliceOf(ep);
    }
  }
  return t;
}

function buildCpMove(): Uint16Array {
  const t = new Uint16Array(N_PERM8 * 18);
  for (let i = 0; i < N_PERM8; i++) {
    permUnrank(i, 8, SCRATCH_CP);
    for (let m = 0; m < 18; m++) {
      const mcp = MOVE_CP[m], mco = MOVE_CO[m];
      const cp = new Int8Array(8), co = new Int8Array(8);
      for (let to = 0; to < 8; to++) { cp[to] = SCRATCH_CP[mcp[to]]; co[to] = mco[to]; }
      // corner orientation does not matter for a permutation-only table
      t[i * 18 + m] = permRank(cp, 8);
    }
  }
  return t;
}

// Permutation of the eight UD edges among the first eight slots.
function ep8Of(ep: Int8Array, out: Int8Array): number {
  for (let i = 0; i < 8; i++) out[i] = ep[i];
  return permRank(out, 8);
}
// Permutation of the four slice edges among the last four slots (pieces 8..11 -> 0..3).
function spOf(ep: Int8Array, out: Int8Array): number {
  for (let i = 0; i < 4; i++) out[i] = ep[8 + i] - 8;
  return permRank(out, 4);
}

function buildEpMove2(): Uint16Array {
  const t = new Uint16Array(N_PERM8 * 10);
  const perm = new Int8Array(8);
  const ep = new Int8Array(12);
  for (let i = 0; i < N_PERM8; i++) {
    permUnrank(i, 8, perm);
    // full edge permutation: UD edges 0..7 in the first eight slots, slice edges 8..11 in the last four
    for (let s = 0; s < 8; s++) ep[s] = perm[s];
    for (let s = 0; s < 4; s++) ep[8 + s] = 8 + s;
    for (let mi = 0; mi < 10; mi++) {
      const mep = MOVE_EP[M2_MOVES[mi]];
      const next = new Int8Array(12);
      for (let to = 0; to < 12; to++) next[to] = ep[mep[to]];
      t[i * 10 + mi] = ep8Of(next, perm);
    }
  }
  return t;
}

function buildSpMove2(): Uint8Array {
  const t = new Uint8Array(N_SPERM * 10);
  const perm = new Int8Array(4);
  const ep = new Int8Array(12);
  for (let i = 0; i < N_SPERM; i++) {
    permUnrank(i, 4, perm);
    for (let s = 0; s < 8; s++) ep[s] = s;
    for (let s = 0; s < 4; s++) ep[8 + s] = 8 + perm[s];
    for (let mi = 0; mi < 10; mi++) {
      const mep = MOVE_EP[M2_MOVES[mi]];
      const next = new Int8Array(12);
      for (let to = 0; to < 12; to++) next[to] = ep[mep[to]];
      t[i * 10 + mi] = spOf(next, perm);
    }
  }
  return t;
}

// ---------------------------------------------------------------------------------------------
// Pruning tables (breadth-first distances over each coordinate pair).
// ---------------------------------------------------------------------------------------------

function buildPruneTwistSlice(): Uint8Array {
  const size = N_TWIST * N_SLICE;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const twist = (idx / N_SLICE) | 0;
    const slice = idx - twist * N_SLICE;
    const nextDepth = table[idx] + 1;
    const tb = twist * 18, sb = slice * 18;
    for (let m = 0; m < 18; m++) {
      const j = twistMove[tb + m] * N_SLICE + sliceMove[sb + m];
      if (table[j] === 255) { table[j] = nextDepth; queue[tail++] = j; }
    }
  }
  if (tail !== size) throw new Error(`twist/slice table incomplete: ${tail}/${size}`);
  return table;
}

function buildPruneFlipSlice(): Uint8Array {
  const size = N_FLIP * N_SLICE;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const flip = (idx / N_SLICE) | 0;
    const slice = idx - flip * N_SLICE;
    const nextDepth = table[idx] + 1;
    const fb = flip * 18, sb = slice * 18;
    for (let m = 0; m < 18; m++) {
      const j = flipMove[fb + m] * N_SLICE + sliceMove[sb + m];
      if (table[j] === 255) { table[j] = nextDepth; queue[tail++] = j; }
    }
  }
  if (tail !== size) throw new Error(`flip/slice table incomplete: ${tail}/${size}`);
  return table;
}

function buildPruneCpSlice(): Uint8Array {
  const size = N_PERM8 * N_SPERM;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const cp = (idx / N_SPERM) | 0;
    const sp = idx - cp * N_SPERM;
    const nextDepth = table[idx] + 1;
    const cb = cp * 10, sb = sp * 10;
    for (let mi = 0; mi < 10; mi++) {
      const j = cpMove2[cb + mi] * N_SPERM + spMove2[sb + mi];
      if (table[j] === 255) { table[j] = nextDepth; queue[tail++] = j; }
    }
  }
  if (tail !== size) throw new Error(`cp/slice table incomplete: ${tail}/${size}`);
  return table;
}

function buildPruneEpSlice(): Uint8Array {
  const size = N_PERM8 * N_SPERM;
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const ep = (idx / N_SPERM) | 0;
    const sp = idx - ep * N_SPERM;
    const nextDepth = table[idx] + 1;
    const eb = ep * 10, sb = sp * 10;
    for (let mi = 0; mi < 10; mi++) {
      const j = epMove2[eb + mi] * N_SPERM + spMove2[sb + mi];
      if (table[j] === 255) { table[j] = nextDepth; queue[tail++] = j; }
    }
  }
  if (tail !== size) throw new Error(`ep/slice table incomplete: ${tail}/${size}`);
  return table;
}

let pTwistSlice!: Uint8Array;
let pFlipSlice!: Uint8Array;
let pCpSlice!: Uint8Array;
let pEpSlice!: Uint8Array;

function initTables(): void {
  twistMove = buildTwistMove();
  flipMove = buildFlipMove();
  sliceMove = buildSliceMove();
  cpMove18 = buildCpMove();
  // phase-2 projections of the corner move table
  cpMove2 = new Uint16Array(N_PERM8 * 10);
  for (let i = 0; i < N_PERM8; i++) {
    for (let mi = 0; mi < 10; mi++) cpMove2[i * 10 + mi] = cpMove18[i * 18 + M2_MOVES[mi]];
  }
  epMove2 = buildEpMove2();
  spMove2 = buildSpMove2();
  pTwistSlice = buildPruneTwistSlice();
  pFlipSlice = buildPruneFlipSlice();
  pCpSlice = buildPruneCpSlice();
  pEpSlice = buildPruneEpSlice();
}

// ---------------------------------------------------------------------------------------------
// Move restrictions.
// ---------------------------------------------------------------------------------------------

const OPPOSITE = [3, 4, 5, 0, 1, 2];

// Next moves after a face: never the same face twice; opposite faces in one canonical order only
// (they commute, so no shortest sequence needs both orders).
// Move restrictions, indexed by (last face, face before it), 7 values each with 6 = none.
//  - no face twice running;
//  - opposite faces in one canonical order only (they commute).
// (An A-B-A prune was tried and reverted: although A^p B^q A^r = B^q A^(p+r) in the full
//  group, the reduction moves moves across the phase-1/phase-2 split, so the shortened
//  sequence may have no valid two-phase split within maxPhase1. Empirically it cost
//  ~2 moves per cube on the practice set.)
function allowedNext(last: number, prev2: number, moves: readonly number[]): Int8Array {
  const list: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (face === last) continue;
    if (OPPOSITE[face] === last && face < last) continue;
    list.push(m);
  }
  return Int8Array.from(list);
}
const ALL_MOVES: number[] = Array.from({ length: 18 }, (_, m) => m);
const NEXT1: Int8Array[] = new Array(49);
const NEXT2: Int8Array[] = new Array(49);
for (let last = 0; last <= 6; last++) {
  for (let prev2 = 0; prev2 <= 6; prev2++) {
    const idx = last * 7 + prev2;
    NEXT1[idx] = allowedNext(last, prev2, ALL_MOVES);
    NEXT2[idx] = allowedNext(last, prev2, M2_MOVES);
  }
}

// ---------------------------------------------------------------------------------------------
// The search.
// ---------------------------------------------------------------------------------------------

const MAX_PATH = 32;
const PATH = new Int8Array(MAX_PATH);
const EP_TRAIL = new Uint8Array(MAX_PATH * 12);

let nodeBudget = 0;
let nodes = 0;
let stopSearch = false;
let bestLength = 99;
let bestMoves: number[] | null = null;
let bestPhase1 = 0;
let stopAtFirst = false;

// phase-2 IDA* from the current phase-1 boundary
function phase2(depth: number, togo: number, cp: number, ep: number, sp: number, lastFace: number, prevFace: number): boolean {
  if (++nodes > nodeBudget) { stopSearch = true; return false; }
  const dc = pCpSlice[cp * N_SPERM + sp];
  const de = pEpSlice[ep * N_SPERM + sp];
  const h = dc > de ? dc : de;
  if (h > togo) return false;
  if (togo === 0) return true;
  const moves = NEXT2[lastFace * 7 + prevFace];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    PATH[depth] = m;
    const mi = M2_INDEX[m];
    if (phase2(depth + 1, togo - 1, cpMove2[cp * 10 + mi], epMove2[ep * 10 + mi], spMove2[sp * 10 + mi], (m / 3) | 0, lastFace)) return true;
    if (stopSearch) return false;
  }
  return false;
}

const EP8_TMP = new Int8Array(8);
const SP_TMP = new Int8Array(4);

function boundary(depth: number): void {
  const base = depth * 12;
  for (let i = 0; i < 8; i++) EP8_TMP[i] = EP_TRAIL[base + i];
  const ep = permRank(EP8_TMP, 8);
  for (let i = 0; i < 4; i++) SP_TMP[i] = EP_TRAIL[base + 8 + i] - 8;
  const sp = permRank(SP_TMP, 4);
  const cp = currentCp;
  const dc = pCpSlice[cp * N_SPERM + sp];
  const de = pEpSlice[ep * N_SPERM + sp];
  const h = dc > de ? dc : de;
  if (depth + h >= bestLength) return;
  const lastFace = depth === 0 ? 6 : (PATH[depth - 1] / 3) | 0;
  const prevFace = depth <= 1 ? 6 : (PATH[depth - 2] / 3) | 0;
  for (let d2 = h; depth + d2 < bestLength; d2++) {
    if (phase2(depth, d2, cp, ep, sp, lastFace, prevFace)) {
      const total = depth + d2;
      bestLength = total;
      bestPhase1 = depth;
      bestMoves = Array.from(PATH.subarray(0, total));
      if (stopAtFirst) stopSearch = true;
      return;
    }
    if (stopSearch) return;
  }
}

let currentCp = 0;

function phase1(depth: number, togo: number, twist: number, flip: number, slice: number, cp: number, lastFace: number, prevFace: number): void {
  if (++nodes > nodeBudget) { stopSearch = true; return; }
  const dt = pTwistSlice[twist * N_SLICE + slice];
  const df = pFlipSlice[flip * N_SLICE + slice];
  const h = dt > df ? dt : df;
  if (h > togo) return;
  if (togo === 0) {
    if (depth === 0 || !IN_M2[PATH[depth - 1]]) {
      currentCp = cp;
      boundary(depth);
    }
    return;
  }
  const moves = NEXT1[lastFace * 7 + prevFace];
  const base = depth * 12;
  const nextBase = base + 12;
  const tb = twist * 18, fb = flip * 18, sb = slice * 18, cb = cp * 18;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    PATH[depth] = m;
    const mep = MOVE_EP[m];
    for (let t = 0; t < 12; t++) EP_TRAIL[nextBase + t] = EP_TRAIL[base + mep[t]];
    phase1(depth + 1, togo - 1, twistMove[tb + m], flipMove[fb + m], sliceMove[sb + m], cpMove18[cb + m], (m / 3) | 0, lastFace);
    if (stopSearch) return;
  }
}

// One depth-first pass to maxPhase1 that checks every G1 node it meets, rather than re-walking
// the tree once per phase-1 length.
function phase1Pass(depth: number, togo: number, twist: number, flip: number, slice: number, cp: number, lastFace: number, prevFace: number): void {
  if (++nodes > nodeBudget) { stopSearch = true; return; }
  const dt = pTwistSlice[twist * N_SLICE + slice];
  const df = pFlipSlice[flip * N_SLICE + slice];
  const h = dt > df ? dt : df;
  if (h > togo) return;
  if (h === 0 && (depth === 0 || !IN_M2[PATH[depth - 1]])) {
    currentCp = cp;
    boundary(depth);
    if (stopSearch) return;
  }
  if (togo === 0) return;
  const moves = NEXT1[lastFace * 7 + prevFace];
  const tb = twist * 18, fb = flip * 18, sb = slice * 18, cb = cp * 18;
  const nextTogo = togo - 1;
  const nextDepth = depth + 1;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    PATH[depth] = m;
    phase1Pass(nextDepth, nextTogo, twistMove[tb + m], flipMove[fb + m], sliceMove[sb + m], cpMove18[cb + m], (m / 3) | 0, lastFace);
    if (stopSearch) return;
  }
}

function solveCube(cube: Cubie, budget: number, maxPhase1: number, mode = 0): { moves: number[] | null; nodes: number; phase1: number } {
  nodeBudget = budget;
  nodes = 0;
  stopSearch = false;
  bestLength = 99;
  bestMoves = null;
  bestPhase1 = 0;
  stopAtFirst = false;

  const twist0 = twistOf(cube.co);
  const flip0 = flipOf(cube.eo);
  const slice0 = sliceOf(cube.ep);
  const cp0 = permRank(cube.cp, 8);
  for (let i = 0; i < 12; i++) EP_TRAIL[i] = cube.ep[i];

  if (mode === 0) {
    for (let d1 = 0; d1 <= maxPhase1 && !stopSearch && d1 < bestLength; d1++) {
      phase1(0, d1, twist0, flip0, slice0, cp0, 6, 6);
    }
  } else {
    // a short IDA* pass first, for a first solution; then one deep DFS for improvements
    stopAtFirst = true;
    const quick = Math.min(budget, 400000);
    nodeBudget = quick;
    for (let d1 = 0; d1 <= maxPhase1 && !stopSearch && d1 < bestLength; d1++) {
      phase1(0, d1, twist0, flip0, slice0, cp0, 6, 6);
    }
    stopAtFirst = false;
    nodeBudget = budget;
    stopSearch = false;
    if (bestMoves === null) {
      // the quick pass found nothing: fall back to the full IDA*
      for (let d1 = 0; d1 <= maxPhase1 && !stopSearch && d1 < bestLength; d1++) {
        phase1(0, d1, twist0, flip0, slice0, cp0, 6, 6);
      }
    } else {
      phase1Pass(0, maxPhase1, twist0, flip0, slice0, cp0, 6, 6);
    }
  }
  return { moves: bestMoves, nodes, phase1: bestPhase1 };
}

// ---------------------------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------------------------

export { initTables, moveName, fromFacelets, solveCube, twistOf, flipOf, sliceOf, permRank, ep8Of, spOf, M2_INDEX };
export const __slicePositions = () => SLICE_POSITIONS;
export const __writeSliceProbe = (r) => { const e = new Int8Array(12); writeSlice(r, e); return Array.from(e); };
export const __tables = () => ({ twistMove, flipMove, sliceMove, cpMove18, cpMove2, epMove2, spMove2, pTwistSlice, pFlipSlice, pCpSlice, pEpSlice });

export function solveFromFacelets(text: string, budget: number, maxPhase1: number, mode = 0): { moves: number[] | null; nodes: number; phase1: number } {
  const cube = fromFacelets(text);
  if (cube === null) throw new Error('not a cube');
  return solveCube(cube, budget, maxPhase1, mode);
}

// Inverse-cube trick: if M solves the inverse cube, M^-1 solves this cube.
// Solving both and keeping the shorter one regularly saves moves at ~2x runtime.
// Wall-clock guard: only attempt the inverse while there is ample headroom,
// so a slower grader machine never risks the 60 s wall budget.
function invertCubie(c: Cubie): Cubie {
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = (2 - c.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

function invertMoves(moves: number[]): number[] {
  const out = new Array<number>(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (2 - (m % 3));
  }
  return out;
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  initTables();

  const t0 = Date.now();
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt is not a cube`);
    const result = solveCube(cube, 20000000, 12);
    let moves = result.moves;
    if (moves !== null && Date.now() - t0 < 30000) {
      const inv = solveCube(invertCubie(cube), 20000000, 12);
      if (inv.moves !== null && inv.moves.length < moves.length) moves = invertMoves(inv.moves);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    const line = moves === null ? '' : moves.map(moveName).join(' ');
    writeFileSync(join(outputDir, id, 'solution.txt'), line + '\n');
    if (process.env.MAKEFUN_DEBUG === '1') {
      console.error(`${id}: ${moves === null ? 'none' : moves.length} moves (phase1 ${result.phase1}, ${result.nodes} nodes)`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();