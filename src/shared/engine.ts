import { Chess, type Move, type PieceSymbol, type Color } from 'chess.js';
import type {
  DifficultyLevel,
  EngineMoveSuggestion,
  HintPolicyContext,
  LastMoveAnalysis,
  MoveQuality,
  PlayerColor,
  PromotionPiece,
} from './types.ts';
import { DIFFICULTY_META } from './types.ts';
import { assertHintAllowed } from './hintPolicy.ts';

// ---------------------------------------------------------------------------
// Fast Internal Chess Engine (64-square Int8Array + PeSTO Tapered Eval +
// Iterative Deepening + PVS + Zobrist TT + NMP + LMR + Killers + History)
// ---------------------------------------------------------------------------

// Piece codes: 0 empty, +1..+6 white P N B R Q K, -1..-6 black P N B R Q K
const EMPTY = 0;
const WP = 1, WN = 2, WB = 3, WR = 4, WQ = 5, WK = 6;
const BP = -1, BN = -2, BB = -3, BR = -4, BQ = -5, BK = -6;

const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

// Material values indexed by abs piece type (1..6) for move ordering & phase
const MVV_VALUES = [0, 100, 325, 345, 500, 975, 20000];
const PHASE_INC = [0, 0, 1, 1, 2, 4, 0];

// Rofchade / PeSTO Tapered Piece Values (Midgame & Endgame)
const MG_VAL = [0, 82, 337, 365, 477, 1025, 0];
const EG_VAL = [0, 94, 281, 297, 512, 936, 0];

// PeSTO Piece-Square Tables from White's perspective (index 0 = a8 .. 63 = h1)
const MG_PAWN = [
    0,   0,   0,   0,   0,   0,  0,   0,
   98, 134,  61,  95,  68, 126, 34, -11,
   -6,   7,  26,  31,  65,  56, 25, -20,
  -14,  13,   6,  21,  23,  12, 17, -23,
  -27,  -2,  -5,  12,  17,   6, 10, -25,
  -26,  -4,  -4, -10,   3,   3, 33, -12,
  -35,  -1, -20, -23, -15,  24, 38, -22,
    0,   0,   0,   0,   0,   0,  0,   0,
];
const EG_PAWN = [
    0,   0,   0,   0,   0,   0,   0,   0,
  178, 173, 158, 134, 147, 132, 165, 187,
   94, 100,  85,  67,  56,  53,  82,  84,
   32,  24,  13,   5,  -2,   4,  17,  17,
   13,   9,  -3,  -7,  -7,  -8,   3,  -1,
    4,   7,  -6,   1,   0,  -5,  -1,  -8,
   13,   8,   8,  10,  13,   0,   2,  -7,
    0,   0,   0,   0,   0,   0,   0,   0,
];
const MG_KNIGHT = [
  -167, -89, -34, -49,  61, -97, -15, -107,
   -73, -41,  72,  36,  23,  62,   7,  -17,
   -47,  60,  37,  65,  84, 129,  73,   44,
    -9,  17,  19,  53,  37,  69,  18,   22,
   -13,   4,  16,  13,  28,  19,  21,   -8,
   -23,  -9,  12,  10,  19,  17,  25,  -16,
   -29, -53, -12,  -3,  -1,  18, -14,  -19,
  -105, -21, -58, -33, -17, -28, -19,  -23,
];
const EG_KNIGHT = [
  -58, -38, -13, -28, -31, -27, -63, -99,
  -25,  -8, -25,  -2,  -9, -25, -24, -52,
  -24, -20,  10,   9,  -1,  -9, -19, -41,
  -17,   3,  22,  22,  22,  11,   8, -18,
  -18,  -6,  16,  25,  16,  17,   4, -18,
  -23,  -3,  -1,  15,  10,  -3, -20, -22,
  -42, -20, -10,  -5,  -2, -20, -23, -44,
  -29, -51, -23, -15, -22, -18, -50, -64,
];
const MG_BISHOP = [
  -29,   4, -82, -37, -25, -42,   7,  -8,
  -26,  16, -18, -13,  30,  59,  18, -47,
  -16,  37,  43,  40,  35,  50,  37,  -2,
   -4,   5,  19,  50,  37,  37,   7,  -2,
   -6,  13,  13,  26,  34,  12,  10,   4,
    0,  15,  15,  15,  14,  27,  18,  10,
    4,  15,  16,   0,   7,  21,  33,   1,
  -33,  -3, -14, -21, -13, -12, -39, -21,
];
const EG_BISHOP = [
  -14, -21, -11,  -8, -7,  -9, -17, -24,
   -8,  -4,   7, -12, -3, -13,  -4, -14,
    2,  -8,   0,  -1, -2,   6,   0,   4,
   -3,   9,  12,   9, 14,  10,   3,   2,
   -6,   3,  13,  19,  7,  10,  -3,  -9,
  -12,  -3,   8,  10, 13,   3,  -7, -15,
  -14, -18,  -7,  -1,  4,  -9, -15, -27,
  -23,  -9, -23,  -5, -9, -16,  -5, -17,
];
const MG_ROOK = [
   32,  42,  32,  51, 63,  9,  31,  43,
   27,  32,  58,  62, 80, 67,  26,  44,
   -5,  19,  26,  36, 17, 45,  61,  16,
  -24, -11,   7,  26, 24, 35,  -8, -20,
  -36, -26, -12,  -1,  9, -7,   6, -23,
  -45, -25, -16, -17,  3,  0,  -5, -33,
  -44, -16, -20,  -9, -1, 11,  -6, -71,
  -19, -13,   1,  17, 16,  7, -37, -26,
];
const EG_ROOK = [
  13, 10, 18, 15, 12,  12,   8,   5,
  11, 13, 13, 11, -3,   3,   8,   3,
   7,  7,  7,  5,  4,  -3,  -5,  -3,
   4,  3, 13,  1,  2,   1,  -1,   2,
   3,  5,  8,  4, -5,  -6,  -8, -11,
  -4,  0, -5, -1, -7, -12,  -8, -16,
  -6, -6,  0,  2, -9,  -9, -11,  -3,
  -9,  2,  3, -1, -5, -13,   4, -20,
];
const MG_QUEEN = [
  -28,   0,  29,  12,  59,  44,  43,  45,
  -24, -39,  -5,   1, -16,  57,  28,  54,
  -13, -17,   7,   8,  29,  56,  47,  57,
  -27, -27, -16, -16,  -1,  17,  -2,   1,
   -9, -26,  -9, -10,  -2,  -4,   3,  -3,
  -14,   2, -11,  -2,  -5,   2,  14,   5,
  -35,  -8,  11,   2,   8,  15,  -3,   1,
   -1, -18,  -9,  10, -15, -25, -31, -50,
];
const EG_QUEEN = [
   -9,  22,  22,  27,  27,  19,  10,  20,
  -17,  20,  32,  41,  58,  25,  30,   0,
  -20,   6,   9,  49,  47,  35,  19,   9,
    3,  22,  24,  45,  57,  40,  57,  36,
  -18,  28,  19,  47,  31,  34,  39,  23,
  -16, -27,  15,   6,   9,  17,  10,   5,
  -22, -23, -30, -16, -16, -23, -36, -32,
  -33, -28, -22, -43,  -5, -32, -20, -41,
];
const MG_KING = [
  -65,  23,  16, -15, -56, -34,   2,  13,
   29,  -1, -20,  -7,  -8,  -4, -38, -29,
   -9,  24,   2, -16, -20,   6,  22, -22,
  -17, -20, -12, -27, -30, -25, -14, -36,
  -49,  -1, -27, -39, -46, -44, -33, -51,
  -14, -14, -22, -46, -44, -30, -15, -27,
    1,   7,  -8, -64, -43, -16,   9,   8,
  -15,  36,  12, -54,   8, -28,  24,  14,
];
const EG_KING = [
  -74, -35, -18, -18, -11,  15,   4, -17,
  -12,  17,  14,  17,  17,  38,  23,  11,
   10,  17,  23,  15,  20,  45,  44,  13,
   -8,  22,  24,  27,  26,  33,  26,   3,
  -18,  -4,  21,  24,  27,  23,   9, -11,
  -19,  -3,  11,  21,  23,  16,   7,  -9,
  -27, -11,   4,  13,  14,   4,  -5, -17,
  -53, -34, -21, -11, -28, -14, -24, -43,
];

const MG_TABLES = [
  new Int16Array(64),
  Int16Array.from(MG_PAWN),
  Int16Array.from(MG_KNIGHT),
  Int16Array.from(MG_BISHOP),
  Int16Array.from(MG_ROOK),
  Int16Array.from(MG_QUEEN),
  Int16Array.from(MG_KING),
];
const EG_TABLES = [
  new Int16Array(64),
  Int16Array.from(EG_PAWN),
  Int16Array.from(EG_KNIGHT),
  Int16Array.from(EG_BISHOP),
  Int16Array.from(EG_ROOK),
  Int16Array.from(EG_QUEEN),
  Int16Array.from(EG_KING),
];

// Precomputed flat MG/EG tables per (colorIndex 0=white,1=black, pieceType 1..6, sq 0..63)
const W_MG_SCORE = Array.from({ length: 7 }, (_, pt) => {
  const arr = new Int16Array(64);
  if (pt >= 1) {
    for (let sq = 0; sq < 64; sq++) arr[sq] = MG_VAL[pt] + MG_TABLES[pt][sq];
  }
  return arr;
});
const W_EG_SCORE = Array.from({ length: 7 }, (_, pt) => {
  const arr = new Int16Array(64);
  if (pt >= 1) {
    for (let sq = 0; sq < 64; sq++) arr[sq] = EG_VAL[pt] + EG_TABLES[pt][sq];
  }
  return arr;
});
const B_MG_SCORE = Array.from({ length: 7 }, (_, pt) => {
  const arr = new Int16Array(64);
  if (pt >= 1) {
    for (let sq = 0; sq < 64; sq++) {
      const r = sq >> 3;
      const c = sq & 7;
      arr[sq] = MG_VAL[pt] + MG_TABLES[pt][(7 - r) * 8 + c];
    }
  }
  return arr;
});
const B_EG_SCORE = Array.from({ length: 7 }, (_, pt) => {
  const arr = new Int16Array(64);
  if (pt >= 1) {
    for (let sq = 0; sq < 64; sq++) {
      const r = sq >> 3;
      const c = sq & 7;
      arr[sq] = EG_VAL[pt] + EG_TABLES[pt][(7 - r) * 8 + c];
    }
  }
  return arr;
});

// Deterministic Zobrist hashing keys (split 32-bit lo/hi for fast bitwise ops)
let zobristSeed = 0x9e3779b9;
function nextRand32(): number {
  let x = zobristSeed;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  zobristSeed = x;
  return x | 0;
}

// 13 piece slots (-6..+6 shifted by +6) * 64 squares
const Z_PIECE_LO = new Int32Array(13 * 64);
const Z_PIECE_HI = new Int32Array(13 * 64);
for (let i = 0; i < 13 * 64; i++) {
  Z_PIECE_LO[i] = nextRand32();
  Z_PIECE_HI[i] = nextRand32();
}
const Z_CASTLE_LO = new Int32Array(16);
const Z_CASTLE_HI = new Int32Array(16);
for (let i = 0; i < 16; i++) {
  Z_CASTLE_LO[i] = nextRand32();
  Z_CASTLE_HI[i] = nextRand32();
}
const Z_EP_LO = new Int32Array(65);
const Z_EP_HI = new Int32Array(65);
for (let i = 0; i < 65; i++) {
  Z_EP_LO[i] = nextRand32();
  Z_EP_HI[i] = nextRand32();
}
const Z_SIDE_LO = nextRand32();
const Z_SIDE_HI = nextRand32();

// Expanded Grandmaster Opening Book (keyed by first 4 FEN fields)
const OPENING_BOOK: Record<string, string[]> = {
  // Start position
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -': ['e4', 'd4', 'Nf3', 'c4'],
  // 1. e4 responses
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -': ['e5', 'c5', 'e6', 'c6'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['Nf3', 'Bc4', 'Nc3', 'd4'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -': ['Nc6', 'Nf6'],
  // Italian & Ruy Lopez
  'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -': ['Bb5', 'Bc4', 'd4'],
  'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq -': ['a6', 'Nf6', 'Bc5'],
  'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq -': ['Ba4', 'Bxc6'],
  'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq -': ['Nf6', 'b5'],
  'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R w KQkq -': ['O-O', 'd3'],
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq -': ['Bc5', 'Nf6'],
  'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq -': ['c3', 'd3', 'O-O'],
  'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/2P2N2/PP1P1PPP/RNBQK2R b KQkq -': ['Nf6', 'd6'],
  'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq -': ['d3', 'Ng5', 'Nc3'],
  'r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq -': ['exd4'],
  'r1bqkbnr/pppp1ppp/2n5/8/3pP3/5N2/PPP2PPP/RNBQKB1R w KQkq -': ['Nxd4'],
  // Petrov
  'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -': ['Nxe5', 'd4'],
  'rnbqkb1r/pppp1ppp/5n2/4N3/4P3/8/PPPP1PPP/RNBQKB1R b KQkq -': ['d6'],
  // Sicilian Defense
  'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['Nf3', 'Nc3', 'c3'],
  'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -': ['d6', 'Nc6', 'e6'],
  'rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -': ['d4', 'Bb5+'],
  'rnbqkbnr/pp2pppp/3p4/2p5/3PP3/5N2/PPP2PPP/RNBQKB1R b KQkq -': ['cxd4'],
  'rnbqkbnr/pp2pppp/3p4/8/3pP3/5N2/PPP2PPP/RNBQKB1R w KQkq -': ['Nxd4'],
  'rnbqkbnr/pp2pppp/3p4/8/3NP3/8/PPP2PPP/RNBQKB1R b KQkq -': ['Nf6'],
  'rnbqkb1r/pp2pppp/3p1n2/8/3NP3/8/PPP2PPP/RNBQKB1R w KQkq -': ['Nc3'],
  'rnbqkb1r/pp2pppp/3p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R b KQkq -': ['a6', 'g6', 'e6', 'Nc6'],
  'r1bqkbnr/pp1ppppp/2n5/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -': ['d4', 'Bb5'],
  // French Defense
  'rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['d4', 'Nf3'],
  'rnbqkbnr/pppp1ppp/4p3/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq -': ['d5'],
  'rnbqkbnr/ppp2ppp/4p3/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq -': ['Nc3', 'Nd2', 'e5', 'exd5'],
  // Caro-Kann Defense
  'rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['d4', 'Nf3'],
  'rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq -': ['d5'],
  'rnbqkbnr/pp2pppp/2p5/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq -': ['Nc3', 'e5', 'exd5', 'Nd2'],
  // 1. d4 responses
  'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -': ['d5', 'Nf6', 'e6'],
  'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -': ['c4', 'Nf3', 'Bf4'],
  'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq -': ['e6', 'c6', 'dxc4'],
  'rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -': ['Nc3', 'Nf3'],
  'rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR b KQkq -': ['Nf6', 'Be7'],
  'rnbqkbnr/pp2pppp/2p5/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -': ['Nf3', 'Nc3'],
  // King's Indian / Nimzo / Queen's Indian
  'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -': ['c4', 'Nf3', 'Bf4'],
  'rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b KQkq -': ['e6', 'g6', 'c5'],
  'rnbqkb1r/pppppp1p/5np1/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -': ['Nc3', 'Nf3'],
  'rnbqkb1r/pppppp1p/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR b KQkq -': ['Bg7', 'd5'],
  'rnbqkb1r/pppp1ppp/4pn2/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -': ['Nc3', 'Nf3', 'g3'],
  'rnbqkb1r/pppp1ppp/4pn2/8/2PP4/2N5/PP2PPPP/R1BQKBNR b KQkq -': ['Bb4', 'd5'],
  // London System
  'rnbqkbnr/ppp1pppp/8/3p4/3P1B2/8/PPP1PPPP/RN1QKBNR b KQkq -': ['Nf6', 'c5', 'Bf5'],
  // English & Reti
  'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq -': ['d5', 'Nf6', 'c5'],
  'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq -': ['e5', 'Nf6', 'c5', 'e6'],
  'rnbqkbnr/pppp1ppp/8/4p3/2P5/8/PP1PPPPP/RNBQKBNR w KQkq -': ['Nc3', 'g3'],
};

const CENTER_SQUARES = new Set(['d4', 'e4', 'd5', 'e5']);
const EXTENDED_CENTER = new Set(['c3', 'd3', 'e3', 'f3', 'c4', 'f4', 'c5', 'f5', 'c6', 'd6', 'e6', 'f6']);

const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const FILE_CHARS = 'abcdefgh';
const PROMO_CHARS: PromotionPiece[] = ['q', 'r', 'b', 'n'];

function sqToAlgebraic(sq: number): string {
  const r = sq >> 3;
  const c = sq & 7;
  return `${FILE_CHARS[c]}${8 - r}`;
}

function algebraicToSq(a: string): number {
  const c = a.charCodeAt(0) - 97;
  const r = 8 - (a.charCodeAt(1) - 48);
  return r * 8 + c;
}

// Move encoding into a single 32-bit int (zero allocations!)
// bits 0..5   : from (0..63)
// bits 6..11  : to (0..63)
// bits 12..14 : promo (0=none, 2=N, 3=B, 4=R, 5=Q)
// bits 15..17 : captured abs type (0..6)
// bits 18..20 : flags (1=ep, 2=castle, 4=doublePush)
const FLAG_EP = 1;
const FLAG_CASTLE = 2;
const FLAG_DOUBLE_PUSH = 4;

function encodeMove(from: number, to: number, promo: number, captured: number, flags: number): number {
  return from | (to << 6) | (promo << 12) | (captured << 15) | (flags << 18);
}
function moveFrom(m: number): number { return m & 63; }
function moveTo(m: number): number { return (m >> 6) & 63; }
function movePromo(m: number): number { return (m >> 12) & 7; }
function moveCaptured(m: number): number { return (m >> 15) & 7; }
function moveFlags(m: number): number { return (m >> 18) & 7; }

const KNIGHT_DIRS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];
const KING_DIRS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1],
];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

interface UndoInfo {
  move: number;
  capturedPiece: number;
  castling: number;
  ep: number;
  halfmove: number;
  hashLo: number;
  hashHi: number;
  wkSq: number;
  bkSq: number;
}

class FastPosition {
  board = new Int8Array(64);
  side = 1; // 1 = white, -1 = black
  castling = 0; // bit 0=WK, 1=WQ, 2=BK, 3=BQ
  ep = -1;
  halfmove = 0;
  hashLo = 0;
  hashHi = 0;
  wkSq = -1;
  bkSq = -1;
  undoStack: UndoInfo[] = [];
  hashHistoryLo: number[] = [];
  hashHistoryHi: number[] = [];

  static fromFen(fen: string): FastPosition {
    const pos = new FastPosition();
    const parts = fen.trim().split(/\s+/);
    const placement = parts[0];
    let r = 0;
    let c = 0;
    for (let i = 0; i < placement.length; i++) {
      const ch = placement[i];
      if (ch === '/') {
        r++;
        c = 0;
      } else if (ch >= '1' && ch <= '8') {
        c += ch.charCodeAt(0) - 48;
      } else {
        const sq = r * 8 + c;
        let p = 0;
        switch (ch) {
          case 'P': p = WP; break;
          case 'N': p = WN; break;
          case 'B': p = WB; break;
          case 'R': p = WR; break;
          case 'Q': p = WQ; break;
          case 'K': p = WK; pos.wkSq = sq; break;
          case 'p': p = BP; break;
          case 'n': p = BN; break;
          case 'b': p = BB; break;
          case 'r': p = BR; break;
          case 'q': p = BQ; break;
          case 'k': p = BK; pos.bkSq = sq; break;
        }
        pos.board[sq] = p;
        c++;
      }
    }
    pos.side = parts[1] === 'b' ? -1 : 1;
    const castleStr = parts[2] || '-';
    if (castleStr.includes('K')) pos.castling |= 1;
    if (castleStr.includes('Q')) pos.castling |= 2;
    if (castleStr.includes('k')) pos.castling |= 4;
    if (castleStr.includes('q')) pos.castling |= 8;
    const epStr = parts[3] || '-';
    pos.ep = epStr === '-' ? -1 : algebraicToSq(epStr);
    pos.halfmove = parts[4] ? parseInt(parts[4], 10) || 0 : 0;
    pos.recomputeHash();
    return pos;
  }

  recomputeHash() {
    let lo = 0;
    let hi = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = this.board[sq];
      if (p !== 0) {
        const idx = (p + 6) * 64 + sq;
        lo ^= Z_PIECE_LO[idx];
        hi ^= Z_PIECE_HI[idx];
      }
    }
    lo ^= Z_CASTLE_LO[this.castling];
    hi ^= Z_CASTLE_HI[this.castling];
    const epIdx = this.ep === -1 ? 64 : this.ep;
    lo ^= Z_EP_LO[epIdx];
    hi ^= Z_EP_HI[epIdx];
    if (this.side === -1) {
      lo ^= Z_SIDE_LO;
      hi ^= Z_SIDE_HI;
    }
    this.hashLo = lo;
    this.hashHi = hi;
  }

  isSquareAttacked(sq: number, bySide: number): boolean {
    const b = this.board;
    const r = sq >> 3;
    const c = sq & 7;

    // Pawns
    if (bySide === 1) {
      // White pawns attack upwards (from r+1)
      const pr = r + 1;
      if (pr < 8) {
        if (c > 0 && b[pr * 8 + c - 1] === WP) return true;
        if (c < 7 && b[pr * 8 + c + 1] === WP) return true;
      }
    } else {
      // Black pawns attack downwards (from r-1)
      const pr = r - 1;
      if (pr >= 0) {
        if (c > 0 && b[pr * 8 + c - 1] === BP) return true;
        if (c < 7 && b[pr * 8 + c + 1] === BP) return true;
      }
    }

    // Knights
    const knight = bySide === 1 ? WN : BN;
    for (let i = 0; i < 8; i++) {
      const nr = r + KNIGHT_DIRS[i][0];
      const nc = c + KNIGHT_DIRS[i][1];
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr * 8 + nc] === knight) {
        return true;
      }
    }

    // King
    const king = bySide === 1 ? WK : BK;
    for (let i = 0; i < 8; i++) {
      const nr = r + KING_DIRS[i][0];
      const nc = c + KING_DIRS[i][1];
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr * 8 + nc] === king) {
        return true;
      }
    }

    // Bishops / Queens (diagonals)
    const bishop = bySide === 1 ? WB : BB;
    const queen = bySide === 1 ? WQ : BQ;
    for (let i = 0; i < 4; i++) {
      const dr = BISHOP_DIRS[i][0];
      const dc = BISHOP_DIRS[i][1];
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const p = b[nr * 8 + nc];
        if (p !== 0) {
          if (p === bishop || p === queen) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }

    // Rooks / Queens (orthogonals)
    const rook = bySide === 1 ? WR : BR;
    for (let i = 0; i < 4; i++) {
      const dr = ROOK_DIRS[i][0];
      const dc = ROOK_DIRS[i][1];
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const p = b[nr * 8 + nc];
        if (p !== 0) {
          if (p === rook || p === queen) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }

    return false;
  }

  inCheck(side: number): boolean {
    const kSq = side === 1 ? this.wkSq : this.bkSq;
    if (kSq < 0) return false;
    return this.isSquareAttacked(kSq, -side);
  }

  hasNonPawnMaterial(side: number): boolean {
    const b = this.board;
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (side === 1 ? (p >= WN && p <= WQ) : (p <= BN && p >= BQ)) return true;
    }
    return false;
  }

  makeMove(move: number): boolean {
    const from = moveFrom(move);
    const to = moveTo(move);
    const promo = movePromo(move);
    const flags = moveFlags(move);
    const b = this.board;
    const movingPiece = b[from];
    let capturedPiece = b[to];

    const undo: UndoInfo = {
      move,
      capturedPiece,
      castling: this.castling,
      ep: this.ep,
      halfmove: this.halfmove,
      hashLo: this.hashLo,
      hashHi: this.hashHi,
      wkSq: this.wkSq,
      bkSq: this.bkSq,
    };

    let lo = this.hashLo;
    let hi = this.hashHi;

    // Remove old EP & castle hashes
    const oldEpIdx = this.ep === -1 ? 64 : this.ep;
    lo ^= Z_EP_LO[oldEpIdx];
    hi ^= Z_EP_HI[oldEpIdx];
    lo ^= Z_CASTLE_LO[this.castling];
    hi ^= Z_CASTLE_HI[this.castling];

    // Push current hash for repetition detection
    this.hashHistoryLo.push(this.hashLo);
    this.hashHistoryHi.push(this.hashHi);

    // Move piece off `from`
    const fIdx = (movingPiece + 6) * 64 + from;
    lo ^= Z_PIECE_LO[fIdx];
    hi ^= Z_PIECE_HI[fIdx];
    b[from] = EMPTY;

    // En passant capture removes the passed pawn
    if (flags & FLAG_EP) {
      const capSq = this.side === 1 ? to + 8 : to - 8;
      capturedPiece = b[capSq];
      const epCapIdx = (capturedPiece + 6) * 64 + capSq;
      lo ^= Z_PIECE_LO[epCapIdx];
      hi ^= Z_PIECE_HI[epCapIdx];
      b[capSq] = EMPTY;
      undo.capturedPiece = capturedPiece;
    } else if (capturedPiece !== EMPTY) {
      const cIdx = (capturedPiece + 6) * 64 + to;
      lo ^= Z_PIECE_LO[cIdx];
      hi ^= Z_PIECE_HI[cIdx];
    }

    // Place piece on `to` (with optional promotion)
    const placedPiece = promo ? (this.side === 1 ? promo : -promo) : movingPiece;
    b[to] = placedPiece;
    const tIdx = (placedPiece + 6) * 64 + to;
    lo ^= Z_PIECE_LO[tIdx];
    hi ^= Z_PIECE_HI[tIdx];

    // Castling rook move
    if (flags & FLAG_CASTLE) {
      if (to === 62) { // White O-O: h1->f1
        lo ^= Z_PIECE_LO[(WR + 6) * 64 + 63] ^ Z_PIECE_LO[(WR + 6) * 64 + 61];
        hi ^= Z_PIECE_HI[(WR + 6) * 64 + 63] ^ Z_PIECE_HI[(WR + 6) * 64 + 61];
        b[63] = EMPTY; b[61] = WR;
      } else if (to === 58) { // White O-O-O: a1->d1
        lo ^= Z_PIECE_LO[(WR + 6) * 64 + 56] ^ Z_PIECE_LO[(WR + 6) * 64 + 59];
        hi ^= Z_PIECE_HI[(WR + 6) * 64 + 56] ^ Z_PIECE_HI[(WR + 6) * 64 + 59];
        b[56] = EMPTY; b[59] = WR;
      } else if (to === 6) { // Black O-O: h8->f8
        lo ^= Z_PIECE_LO[(BR + 6) * 64 + 7] ^ Z_PIECE_LO[(BR + 6) * 64 + 5];
        hi ^= Z_PIECE_HI[(BR + 6) * 64 + 7] ^ Z_PIECE_HI[(BR + 6) * 64 + 5];
        b[7] = EMPTY; b[5] = BR;
      } else if (to === 2) { // Black O-O-O: a8->d8
        lo ^= Z_PIECE_LO[(BR + 6) * 64 + 0] ^ Z_PIECE_LO[(BR + 6) * 64 + 3];
        hi ^= Z_PIECE_HI[(BR + 6) * 64 + 0] ^ Z_PIECE_HI[(BR + 6) * 64 + 3];
        b[0] = EMPTY; b[3] = BR;
      }
    }

    // Track king squares
    if (movingPiece === WK) {
      this.wkSq = to;
      this.castling &= ~3;
    } else if (movingPiece === BK) {
      this.bkSq = to;
      this.castling &= ~12;
    }

    // Update castling rights when rooks move or are captured
    if (from === 63 || to === 63) this.castling &= ~1;
    if (from === 56 || to === 56) this.castling &= ~2;
    if (from === 7 || to === 7) this.castling &= ~4;
    if (from === 0 || to === 0) this.castling &= ~8;

    // En passant square
    this.ep = flags & FLAG_DOUBLE_PUSH ? (from + to) >> 1 : -1;

    // Halfmove clock
    const absMoved = movingPiece < 0 ? -movingPiece : movingPiece;
    if (absMoved === 1 || capturedPiece !== EMPTY || (flags & FLAG_EP)) {
      this.halfmove = 0;
    } else {
      this.halfmove++;
    }

    // Hash new castle, EP, and side
    lo ^= Z_CASTLE_LO[this.castling] ^ Z_EP_LO[this.ep === -1 ? 64 : this.ep] ^ Z_SIDE_LO;
    hi ^= Z_CASTLE_HI[this.castling] ^ Z_EP_HI[this.ep === -1 ? 64 : this.ep] ^ Z_SIDE_HI;
    this.hashLo = lo;
    this.hashHi = hi;

    const mover = this.side;
    this.side = -mover;
    this.undoStack.push(undo);

    // Legality check: did mover leave their king in check?
    if (this.inCheck(mover)) {
      this.undoMove();
      return false;
    }
    return true;
  }

  undoMove() {
    const undo = this.undoStack.pop()!;
    this.hashHistoryLo.pop();
    this.hashHistoryHi.pop();

    const move = undo.move;
    const from = moveFrom(move);
    const to = moveTo(move);
    const promo = movePromo(move);
    const flags = moveFlags(move);
    const b = this.board;

    this.side = -this.side;
    const movedPiece = promo ? this.side : b[to];
    b[from] = movedPiece;

    if (flags & FLAG_EP) {
      b[to] = EMPTY;
      const capSq = this.side === 1 ? to + 8 : to - 8;
      b[capSq] = undo.capturedPiece;
    } else {
      b[to] = undo.capturedPiece;
    }

    if (flags & FLAG_CASTLE) {
      if (to === 62) { b[63] = WR; b[61] = EMPTY; }
      else if (to === 58) { b[56] = WR; b[59] = EMPTY; }
      else if (to === 6) { b[7] = BR; b[5] = EMPTY; }
      else if (to === 2) { b[0] = BR; b[3] = EMPTY; }
    }

    this.castling = undo.castling;
    this.ep = undo.ep;
    this.halfmove = undo.halfmove;
    this.hashLo = undo.hashLo;
    this.hashHi = undo.hashHi;
    this.wkSq = undo.wkSq;
    this.bkSq = undo.bkSq;
  }

  makeNullMove(): { ep: number; hashLo: number; hashHi: number } {
    const saved = { ep: this.ep, hashLo: this.hashLo, hashHi: this.hashHi };
    this.hashHistoryLo.push(this.hashLo);
    this.hashHistoryHi.push(this.hashHi);
    const oldEp = this.ep === -1 ? 64 : this.ep;
    this.hashLo ^= Z_EP_LO[oldEp] ^ Z_EP_LO[64] ^ Z_SIDE_LO;
    this.hashHi ^= Z_EP_HI[oldEp] ^ Z_EP_HI[64] ^ Z_SIDE_HI;
    this.ep = -1;
    this.side = -this.side;
    return saved;
  }

  undoNullMove(saved: { ep: number; hashLo: number; hashHi: number }) {
    this.hashHistoryLo.pop();
    this.hashHistoryHi.pop();
    this.side = -this.side;
    this.ep = saved.ep;
    this.hashLo = saved.hashLo;
    this.hashHi = saved.hashHi;
  }

  isRepetition(): boolean {
    const len = this.hashHistoryLo.length;
    const stop = Math.max(0, len - this.halfmove);
    for (let i = len - 2; i >= stop; i -= 2) {
      if (this.hashHistoryLo[i] === this.hashLo && this.hashHistoryHi[i] === this.hashHi) {
        return true;
      }
    }
    return false;
  }

  generateMoves(capturesOnly: boolean, out: number[]) {
    out.length = 0;
    const b = this.board;
    const s = this.side;

    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (p === 0 || (s === 1 ? p < 0 : p > 0)) continue;

      const absP = p < 0 ? -p : p;
      const r = sq >> 3;
      const c = sq & 7;

      if (absP === 1) {
        // Pawn
        const dir = s === 1 ? -1 : 1;
        const startRank = s === 1 ? 6 : 1;
        const promoRank = s === 1 ? 0 : 7;
        const nr = r + dir;

        if (nr >= 0 && nr < 8) {
          // Captures & EP
          for (let dc = -1; dc <= 1; dc += 2) {
            const nc = c + dc;
            if (nc < 0 || nc >= 8) continue;
            const to = nr * 8 + nc;
            const target = b[to];
            if (target !== 0 && (s === 1 ? target < 0 : target > 0)) {
              const capAbs = target < 0 ? -target : target;
              if (nr === promoRank) {
                out.push(encodeMove(sq, to, 5, capAbs, 0));
                if (!capturesOnly) {
                  out.push(encodeMove(sq, to, 4, capAbs, 0));
                  out.push(encodeMove(sq, to, 3, capAbs, 0));
                  out.push(encodeMove(sq, to, 2, capAbs, 0));
                }
              } else {
                out.push(encodeMove(sq, to, 0, capAbs, 0));
              }
            } else if (to === this.ep) {
              out.push(encodeMove(sq, to, 0, 1, FLAG_EP));
            }
          }

          // Pushes
          const fwd = nr * 8 + c;
          if (b[fwd] === EMPTY) {
            if (nr === promoRank) {
              out.push(encodeMove(sq, fwd, 5, 0, 0));
              if (!capturesOnly) {
                out.push(encodeMove(sq, fwd, 4, 0, 0));
                out.push(encodeMove(sq, fwd, 3, 0, 0));
                out.push(encodeMove(sq, fwd, 2, 0, 0));
              }
            } else if (!capturesOnly) {
              out.push(encodeMove(sq, fwd, 0, 0, 0));
              if (r === startRank) {
                const fwd2 = (nr + dir) * 8 + c;
                if (b[fwd2] === EMPTY) {
                  out.push(encodeMove(sq, fwd2, 0, 0, FLAG_DOUBLE_PUSH));
                }
              }
            }
          }
        }
      } else if (absP === 2) {
        for (let i = 0; i < 8; i++) {
          const nr = r + KNIGHT_DIRS[i][0];
          const nc = c + KNIGHT_DIRS[i][1];
          if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
          const to = nr * 8 + nc;
          const target = b[to];
          if (target === EMPTY) {
            if (!capturesOnly) out.push(encodeMove(sq, to, 0, 0, 0));
          } else if (s === 1 ? target < 0 : target > 0) {
            out.push(encodeMove(sq, to, 0, target < 0 ? -target : target, 0));
          }
        }
      } else if (absP === 6) {
        for (let i = 0; i < 8; i++) {
          const nr = r + KING_DIRS[i][0];
          const nc = c + KING_DIRS[i][1];
          if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
          const to = nr * 8 + nc;
          const target = b[to];
          if (target === EMPTY) {
            if (!capturesOnly) out.push(encodeMove(sq, to, 0, 0, 0));
          } else if (s === 1 ? target < 0 : target > 0) {
            out.push(encodeMove(sq, to, 0, target < 0 ? -target : target, 0));
          }
        }
        // Castling (not during quiescence captures-only)
        if (!capturesOnly) {
          if (s === 1 && sq === 60) {
            if ((this.castling & 1) && b[61] === EMPTY && b[62] === EMPTY && b[63] === WR) {
              if (!this.isSquareAttacked(60, -1) && !this.isSquareAttacked(61, -1) && !this.isSquareAttacked(62, -1)) {
                out.push(encodeMove(60, 62, 0, 0, FLAG_CASTLE));
              }
            }
            if ((this.castling & 2) && b[59] === EMPTY && b[58] === EMPTY && b[57] === EMPTY && b[56] === WR) {
              if (!this.isSquareAttacked(60, -1) && !this.isSquareAttacked(59, -1) && !this.isSquareAttacked(58, -1)) {
                out.push(encodeMove(60, 58, 0, 0, FLAG_CASTLE));
              }
            }
          } else if (s === -1 && sq === 4) {
            if ((this.castling & 4) && b[5] === EMPTY && b[6] === EMPTY && b[7] === BR) {
              if (!this.isSquareAttacked(4, 1) && !this.isSquareAttacked(5, 1) && !this.isSquareAttacked(6, 1)) {
                out.push(encodeMove(4, 6, 0, 0, FLAG_CASTLE));
              }
            }
            if ((this.castling & 8) && b[3] === EMPTY && b[2] === EMPTY && b[1] === EMPTY && b[0] === BR) {
              if (!this.isSquareAttacked(4, 1) && !this.isSquareAttacked(3, 1) && !this.isSquareAttacked(2, 1)) {
                out.push(encodeMove(4, 2, 0, 0, FLAG_CASTLE));
              }
            }
          }
        }
      } else {
        // Sliders: B (3), R (4), Q (5)
        const dirs = absP === 3 ? BISHOP_DIRS : absP === 4 ? ROOK_DIRS : KING_DIRS;
        for (let i = 0; i < dirs.length; i++) {
          const dr = dirs[i][0];
          const dc = dirs[i][1];
          let nr = r + dr;
          let nc = c + dc;
          while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
            const to = nr * 8 + nc;
            const target = b[to];
            if (target === EMPTY) {
              if (!capturesOnly) out.push(encodeMove(sq, to, 0, 0, 0));
            } else {
              if (s === 1 ? target < 0 : target > 0) {
                out.push(encodeMove(sq, to, 0, target < 0 ? -target : target, 0));
              }
              break;
            }
            nr += dr;
            nc += dc;
          }
        }
      }
    }
  }

  /**
   * Fast Tapered PeSTO Evaluation + Pawn Structure + Rooks + King Safety.
   * Returns score from the SIDE TO MOVE's perspective (for negamax).
   */
  evaluate(): number {
    const b = this.board;
    let mgW = 0, egW = 0, mgB = 0, egB = 0;
    let phase = 0;
    let wBishops = 0, bBishops = 0;

    // File pawn counts & most advanced/rear pawn ranks for passed/isolated/doubled detection
    const wPawnCount = [0, 0, 0, 0, 0, 0, 0, 0];
    const bPawnCount = [0, 0, 0, 0, 0, 0, 0, 0];
    const wMinRank = [8, 8, 8, 8, 8, 8, 8, 8]; // smallest rank = most advanced for White
    const wMaxRank = [-1, -1, -1, -1, -1, -1, -1, -1];
    const bMaxRank = [-1, -1, -1, -1, -1, -1, -1, -1]; // largest rank = most advanced for Black
    const bMinRank = [8, 8, 8, 8, 8, 8, 8, 8];

    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (p === 0) continue;
      if (p > 0) {
        mgW += W_MG_SCORE[p][sq];
        egW += W_EG_SCORE[p][sq];
        phase += PHASE_INC[p];
        if (p === WB) wBishops++;
        else if (p === WP) {
          const r = sq >> 3;
          const c = sq & 7;
          wPawnCount[c]++;
          if (r < wMinRank[c]) wMinRank[c] = r;
          if (r > wMaxRank[c]) wMaxRank[c] = r;
        }
      } else {
        const ap = -p;
        mgB += B_MG_SCORE[ap][sq];
        egB += B_EG_SCORE[ap][sq];
        phase += PHASE_INC[ap];
        if (ap === 3) bBishops++;
        else if (ap === 1) {
          const r = sq >> 3;
          const c = sq & 7;
          bPawnCount[c]++;
          if (r > bMaxRank[c]) bMaxRank[c] = r;
          if (r < bMinRank[c]) bMinRank[c] = r;
        }
      }
    }

    // Bishop pair bonus
    if (wBishops >= 2) { mgW += 36; egW += 52; }
    if (bBishops >= 2) { mgB += 36; egB += 52; }

    // Pawn structure: doubled, isolated, and passed pawns
    const passedBonusEg = [0, 95, 65, 42, 24, 12, 6, 0];
    const passedBonusMg = [0, 48, 30, 18, 10, 5, 2, 0];
    for (let c = 0; c < 8; c++) {
      if (wPawnCount[c] > 0) {
        if (wPawnCount[c] > 1) {
          const pen = wPawnCount[c] - 1;
          mgW -= 12 * pen;
          egW -= 20 * pen;
        }
        const left = c > 0 ? wPawnCount[c - 1] : 0;
        const right = c < 7 ? wPawnCount[c + 1] : 0;
        if (left === 0 && right === 0) {
          mgW -= 14;
          egW -= 16;
        }
        // Passed pawn check (most advanced white pawn on file c)
        const wr = wMinRank[c];
        const bClearHere = bMinRank[c] >= wr;
        const bClearLeft = c === 0 || bMinRank[c - 1] >= wr;
        const bClearRight = c === 7 || bMinRank[c + 1] >= wr;
        if (bClearHere && bClearLeft && bClearRight) {
          mgW += passedBonusMg[wr];
          egW += passedBonusEg[wr];
        }
      }

      if (bPawnCount[c] > 0) {
        if (bPawnCount[c] > 1) {
          const pen = bPawnCount[c] - 1;
          mgB -= 12 * pen;
          egB -= 20 * pen;
        }
        const left = c > 0 ? bPawnCount[c - 1] : 0;
        const right = c < 7 ? bPawnCount[c + 1] : 0;
        if (left === 0 && right === 0) {
          mgB -= 14;
          egB -= 16;
        }
        const br = bMaxRank[c];
        const invR = 7 - br;
        const wClearHere = wMaxRank[c] <= br;
        const wClearLeft = c === 0 || wMaxRank[c - 1] <= br;
        const wClearRight = c === 7 || wMaxRank[c + 1] <= br;
        if (wClearHere && wClearLeft && wClearRight) {
          mgB += passedBonusMg[invR];
          egB += passedBonusEg[invR];
        }
      }
    }

    // Rooks on open / semi-open files + king pawn shield
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (p === WR) {
        const c = sq & 7;
        if (wPawnCount[c] === 0) {
          mgW += bPawnCount[c] === 0 ? 22 : 12;
          egW += bPawnCount[c] === 0 ? 12 : 6;
        }
      } else if (p === BR) {
        const c = sq & 7;
        if (bPawnCount[c] === 0) {
          mgB += wPawnCount[c] === 0 ? 22 : 12;
          egB += wPawnCount[c] === 0 ? 12 : 6;
        }
      }
    }

    // Basic king pawn shield in midgame
    if (this.wkSq >= 0) {
      const kc = this.wkSq & 7;
      const kr = this.wkSq >> 3;
      if (kr >= 6 && (kc >= 5 || kc <= 2)) {
        for (let dc = -1; dc <= 1; dc++) {
          const fc = kc + dc;
          if (fc >= 0 && fc < 8) {
            if (b[48 + fc] === WP) mgW += 12;
            else if (b[40 + fc] === WP) mgW += 6;
            else mgW -= 14;
          }
        }
      }
    }
    if (this.bkSq >= 0) {
      const kc = this.bkSq & 7;
      const kr = this.bkSq >> 3;
      if (kr <= 1 && (kc >= 5 || kc <= 2)) {
        for (let dc = -1; dc <= 1; dc++) {
          const fc = kc + dc;
          if (fc >= 0 && fc < 8) {
            if (b[8 + fc] === BP) mgB += 12;
            else if (b[16 + fc] === BP) mgB += 6;
            else mgB -= 14;
          }
        }
      }
    }

    // Tempo bonus
    const mgScore = mgW - mgB + (this.side === 1 ? 10 : -10);
    const egScore = egW - egB + (this.side === 1 ? 10 : -10);

    const mgPhase = phase > 24 ? 24 : phase;
    const egPhase = 24 - mgPhase;
    const whiteEval = Math.round((mgScore * mgPhase + egScore * egPhase) / 24);
    return this.side === 1 ? whiteEval : -whiteEval;
  }
}

// ---------------------------------------------------------------------------
// Transposition Table (524k entries, fixed typed arrays for minimal GC)
// ---------------------------------------------------------------------------
const TT_SIZE = 1 << 19; // 524,288
const TT_MASK = TT_SIZE - 1;
const TT_EMPTY = 0;
const TT_EXACT = 1;
const TT_LOWER = 2; // fail-high (beta cutoff)
const TT_UPPER = 3; // fail-low

const ttKeyLo = new Int32Array(TT_SIZE);
const ttKeyHi = new Int32Array(TT_SIZE);
const ttScore = new Int32Array(TT_SIZE);
const ttDepth = new Int8Array(TT_SIZE);
const ttFlag = new Uint8Array(TT_SIZE);
const ttMove = new Int32Array(TT_SIZE);

const MATE_SCORE = 30000;
const MATE_THRESHOLD = 28000;
const INF = 32000;

function clearTT() {
  ttFlag.fill(TT_EMPTY);
}

// Killer moves (2 per ply) & history table [sideIdx][from][to]
const MAX_PLY = 64;
const killers = new Int32Array(MAX_PLY * 2);
const historyTable = new Int32Array(2 * 64 * 64);

function scoreFastMove(pos: FastPosition, m: number, ttBest: number, ply: number): number {
  if (m === ttBest) return 10_000_000;

  const promo = movePromo(m);
  const cap = moveCaptured(m);
  const flags = moveFlags(m);

  if (cap !== 0) {
    const from = moveFrom(m);
    const attacker = Math.abs(pos.board[from]);
    return 1_000_000 + MVV_VALUES[cap] * 10 - MVV_VALUES[attacker];
  }
  if (promo === 5) return 900_000;
  if (promo > 0) return 800_000 + MVV_VALUES[promo];

  const kIdx = ply * 2;
  if (ply < MAX_PLY) {
    if (m === killers[kIdx]) return 700_000;
    if (m === killers[kIdx + 1]) return 650_000;
  }

  let s = 0;
  if (flags & FLAG_CASTLE) s += 200;
  const sideIdx = pos.side === 1 ? 0 : 1;
  s += historyTable[sideIdx * 4096 + moveFrom(m) * 64 + moveTo(m)];
  return s;
}

// Shared search control state
let searchDeadlineMs = 0;
let searchNodes = 0;
let searchAborted = false;

function checkTime() {
  if ((++searchNodes & 2047) === 0 && Date.now() >= searchDeadlineMs) {
    searchAborted = true;
  }
}

function qsearch(pos: FastPosition, alpha: number, beta: number, ply: number, depthLeft: number): number {
  checkTime();
  if (searchAborted) return 0;

  if (ply >= MAX_PLY - 1) return pos.evaluate();

  const inCheck = pos.inCheck(pos.side);
  let standPat = -INF;

  if (!inCheck) {
    standPat = pos.evaluate();
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
    if (depthLeft <= 0) return standPat;
  }

  const moves: number[] = [];
  pos.generateMoves(!inCheck, moves);
  const scores = new Int32Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    scores[i] = scoreFastMove(pos, moves[i], 0, ply);
  }

  let legalCount = 0;
  for (let i = 0; i < moves.length; i++) {
    // Selection sort next best move
    let bestIdx = i;
    for (let j = i + 1; j < moves.length; j++) {
      if (scores[j] > scores[bestIdx]) bestIdx = j;
    }
    if (bestIdx !== i) {
      const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
      const ts = scores[i]; scores[i] = scores[bestIdx]; scores[bestIdx] = ts;
    }

    const m = moves[i];

    // Delta pruning (only when not in check and not a promotion)
    if (!inCheck && movePromo(m) === 0) {
      const gain = MVV_VALUES[moveCaptured(m)] + 220;
      if (standPat + gain < alpha) continue;
    }

    if (!pos.makeMove(m)) continue;
    legalCount++;
    const score = -qsearch(pos, -beta, -alpha, ply + 1, depthLeft - 1);
    pos.undoMove();

    if (searchAborted) return 0;
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }

  if (inCheck && legalCount === 0) {
    return -MATE_SCORE + ply;
  }

  return alpha;
}

function negamax(
  pos: FastPosition,
  depth: number,
  alpha: number,
  beta: number,
  ply: number,
  allowNull: boolean,
  useQuiescence: boolean,
): number {
  checkTime();
  if (searchAborted) return 0;

  if (ply > 0 && (pos.halfmove >= 100 || pos.isRepetition())) {
    return 0;
  }

  const inCheck = pos.inCheck(pos.side);
  // Check extension (avoid missing forced mates & forks)
  if (inCheck && ply < MAX_PLY - 4) {
    depth += 1;
  }

  if (depth <= 0 || ply >= MAX_PLY - 1) {
    if (useQuiescence) {
      return qsearch(pos, alpha, beta, ply, 6);
    }
    return pos.evaluate();
  }

  const origAlpha = alpha;
  const ttIdx = (pos.hashLo & TT_MASK) >>> 0;
  let ttBest = 0;

  if (
    ttFlag[ttIdx] !== TT_EMPTY &&
    ttKeyLo[ttIdx] === pos.hashLo &&
    ttKeyHi[ttIdx] === pos.hashHi
  ) {
    ttBest = ttMove[ttIdx];
    if (ttDepth[ttIdx] >= depth && ply > 0) {
      let s = ttScore[ttIdx];
      if (s > MATE_THRESHOLD) s -= ply;
      else if (s < -MATE_THRESHOLD) s += ply;

      const f = ttFlag[ttIdx];
      if (f === TT_EXACT) return s;
      if (f === TT_LOWER && s >= beta) return s;
      if (f === TT_UPPER && s <= alpha) return s;
    }
  }

  // Null-Move Pruning (safe when not in check, not near mate, non-pawn material present)
  if (
    allowNull &&
    !inCheck &&
    depth >= 3 &&
    ply > 0 &&
    beta < MATE_THRESHOLD &&
    pos.hasNonPawnMaterial(pos.side)
  ) {
    const R = depth >= 6 ? 3 : 2;
    const saved = pos.makeNullMove();
    const score = -negamax(pos, depth - 1 - R, -beta, -beta + 1, ply + 1, false, useQuiescence);
    pos.undoNullMove(saved);
    if (searchAborted) return 0;
    if (score >= beta) return beta;
  }

  const moves: number[] = [];
  pos.generateMoves(false, moves);
  const scores = new Int32Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    scores[i] = scoreFastMove(pos, moves[i], ttBest, ply);
  }

  let bestScore = -INF;
  let bestMove = 0;
  let legalMoves = 0;

  for (let i = 0; i < moves.length; i++) {
    let bestIdx = i;
    for (let j = i + 1; j < moves.length; j++) {
      if (scores[j] > scores[bestIdx]) bestIdx = j;
    }
    if (bestIdx !== i) {
      const tm = moves[i]; moves[i] = moves[bestIdx]; moves[bestIdx] = tm;
      const ts = scores[i]; scores[i] = scores[bestIdx]; scores[bestIdx] = ts;
    }

    const m = moves[i];
    if (!pos.makeMove(m)) continue;
    legalMoves++;

    const isQuiet = moveCaptured(m) === 0 && movePromo(m) === 0;
    const givesCheck = pos.inCheck(pos.side);

    let score: number;
    if (legalMoves === 1) {
      score = -negamax(pos, depth - 1, -beta, -alpha, ply + 1, true, useQuiescence);
    } else {
      // Late Move Reductions (LMR) for quiet late moves
      let reduction = 0;
      if (depth >= 3 && legalMoves >= 4 && isQuiet && !inCheck && !givesCheck) {
        reduction = depth >= 6 && legalMoves >= 10 ? 2 : 1;
      }
      score = -negamax(pos, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, true, useQuiescence);
      if (score > alpha && reduction > 0) {
        // Re-search at full depth
        score = -negamax(pos, depth - 1, -alpha - 1, -alpha, ply + 1, true, useQuiescence);
      }
      if (score > alpha && score < beta) {
        // PVS full window re-search
        score = -negamax(pos, depth - 1, -beta, -alpha, ply + 1, true, useQuiescence);
      }
    }

    pos.undoMove();
    if (searchAborted) return 0;

    if (score > bestScore) {
      bestScore = score;
      bestMove = m;
    }
    if (score > alpha) {
      alpha = score;
      if (alpha >= beta) {
        // Update killer & history heuristics on quiet beta cutoff
        if (isQuiet && ply < MAX_PLY) {
          const kIdx = ply * 2;
          if (killers[kIdx] !== m) {
            killers[kIdx + 1] = killers[kIdx];
            killers[kIdx] = m;
          }
          // pos.side is already flipped after makeMove; mover is -pos.side
          const sideIdx = pos.side === 1 ? 1 : 0;
          const hIdx = sideIdx * 4096 + moveFrom(m) * 64 + moveTo(m);
          historyTable[hIdx] = Math.min(historyTable[hIdx] + depth * depth, 500_000);
        }
        break;
      }
    }
  }

  if (legalMoves === 0) {
    return inCheck ? -MATE_SCORE + ply : 0;
  }

  // Store in Transposition Table
  let storeScore = bestScore;
  if (storeScore > MATE_THRESHOLD) storeScore += ply;
  else if (storeScore < -MATE_THRESHOLD) storeScore -= ply;

  let flag = TT_EXACT;
  if (bestScore <= origAlpha) flag = TT_UPPER;
  else if (bestScore >= beta) flag = TT_LOWER;

  ttKeyLo[ttIdx] = pos.hashLo;
  ttKeyHi[ttIdx] = pos.hashHi;
  ttScore[ttIdx] = storeScore;
  ttDepth[ttIdx] = depth;
  ttFlag[ttIdx] = flag;
  ttMove[ttIdx] = bestMove;

  return bestScore;
}

function extractPv(fen: string, firstMove: number, maxLen = 6): string[] {
  const pv: string[] = [];
  const chess = new Chess(fen);
  const pos = FastPosition.fromFen(fen);
  let curMove = firstMove;

  for (let i = 0; i < maxLen && curMove !== 0; i++) {
    const fromAlg = sqToAlgebraic(moveFrom(curMove));
    const toAlg = sqToAlgebraic(moveTo(curMove));
    const promoCode = movePromo(curMove);
    const promoMap: Record<number, PromotionPiece> = { 2: 'n', 3: 'b', 4: 'r', 5: 'q' };
    const promo = promoCode ? promoMap[promoCode] : undefined;

    try {
      const played = chess.move({ from: fromAlg, to: toAlg, promotion: promo });
      if (!played) break;
      pv.push(played.san);
      if (!pos.makeMove(curMove)) break;
      const ttIdx = (pos.hashLo & TT_MASK) >>> 0;
      if (
        ttFlag[ttIdx] !== TT_EMPTY &&
        ttKeyLo[ttIdx] === pos.hashLo &&
        ttKeyHi[ttIdx] === pos.hashHi
      ) {
        curMove = ttMove[ttIdx];
      } else {
        break;
      }
    } catch {
      break;
    }
  }
  return pv;
}

function moveToUci(m: number): string {
  const from = sqToAlgebraic(moveFrom(m));
  const to = sqToAlgebraic(moveTo(m));
  const p = movePromo(m);
  const promoChar = p === 5 ? 'q' : p === 4 ? 'r' : p === 3 ? 'b' : p === 2 ? 'n' : '';
  return `${from}${to}${promoChar}`;
}

function scoreToMate(whiteScoreCp: number): number | null {
  if (Math.abs(whiteScoreCp) >= MATE_THRESHOLD) {
    const pliesToMate = Math.max(1, MATE_SCORE - Math.abs(whiteScoreCp));
    const movesToMate = Math.max(1, Math.ceil(pliesToMate / 2));
    return whiteScoreCp > 0 ? movesToMate : -movesToMate;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public API (preserving 100% compatibility with App, Server & Tests)
// ---------------------------------------------------------------------------

/**
 * Evaluates board from White's perspective in centipawns (fast PeSTO tapered eval).
 */
export function evaluatePosition(chess: Chess): number {
  if (chess.isCheckmate()) {
    return chess.turn() === 'w' ? -MATE_SCORE : MATE_SCORE;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition() || chess.isInsufficientMaterial()) {
    return 0;
  }
  const pos = FastPosition.fromFen(chess.fen());
  const sideScore = pos.evaluate();
  return pos.side === 1 ? sideScore : -sideScore;
}

export function explainMove(chessBefore: Chess, move: Move): string {
  const san = move.san;
  const pieceName = PIECE_NAMES[move.piece];

  if (san.includes('#')) {
    return `${san} delivers checkmate and wins the game immediately.`;
  }
  if (move.isKingsideCastle()) {
    return 'O-O castles kingside to tuck the king away safely and activate the rook.';
  }
  if (move.isQueensideCastle()) {
    return 'O-O-O castles queenside, safeguarding the king and bringing the rook toward the center.';
  }
  if (move.promotion) {
    const promoName = PIECE_NAMES[move.promotion];
    return `${san} promotes your pawn into a ${promoName}, creating decisive material advantage.`;
  }

  const reasons: string[] = [];

  if (move.captured) {
    const capturedName = PIECE_NAMES[move.captured];
    const diff = PIECE_VALUES[move.captured] - PIECE_VALUES[move.piece];
    if (diff > 100) {
      reasons.push(`wins the ${capturedName} for a favorable trade`);
    } else if (diff === 0) {
      reasons.push(`trades off the ${capturedName}`);
    } else {
      reasons.push(`captures the ${capturedName}`);
    }
  }

  const isFromBackRank =
    (move.color === 'w' && move.from[1] === '1') || (move.color === 'b' && move.from[1] === '8');
  if (isFromBackRank && (move.piece === 'n' || move.piece === 'b')) {
    reasons.push(`develops the ${pieceName} off the back rank`);
  }

  if (CENTER_SQUARES.has(move.to)) {
    reasons.push('claims key central space');
  } else if (EXTENDED_CENTER.has(move.to) && (move.piece === 'n' || move.piece === 'b')) {
    reasons.push('controls the center');
  }

  if (move.piece === 'r') {
    const destRank = move.to[1];
    if ((move.color === 'w' && destRank === '7') || (move.color === 'b' && destRank === '2')) {
      reasons.push('invades the 7th rank');
    } else if (move.from[1] === move.to[1]) {
      reasons.push('shifts the rook toward an active file');
    }
  }

  if (move.piece === 'p' && !move.captured) {
    if ((move.color === 'w' && move.to[1] === '7') || (move.color === 'b' && move.to[1] === '2')) {
      reasons.push('pushes dangerously close to promotion');
    } else if (reasons.length === 0) {
      reasons.push('opens lines and strengthens your structure');
    }
  }

  if (san.includes('+')) {
    reasons.push('gives check to disrupt the opponent');
  }

  if (reasons.length === 0) {
    return `${san} improves your ${pieceName}'s position and builds tactical pressure.`;
  }

  const joined =
    reasons.length === 1
      ? reasons[0]
      : `${reasons.slice(0, -1).join(', ')} and ${reasons[reasons.length - 1]}`;

  return `${san} ${joined}.`;
}

/**
 * Selects a move calibrated to the target AI difficulty using multi-move root scores.
 * Master/Advanced play accurately; lower tiers use controlled softmax & occasional mistakes.
 */
function pickCalibratedMove(
  scored: Array<{ move: number; score: number }>,
  randomness: number,
  blunderChance: number,
): { move: number; score: number } {
  if (scored.length === 1) return scored[0];

  const best = scored[0];
  // Never blunder away an immediate mate-in-1/2 or throw away winning mate on Advanced/Master
  if (randomness === 0 || best.score >= MATE_THRESHOLD - 6) {
    return best;
  }

  // Occasional realistic mistake/inaccuracy for Beginner / Club / Intermediate
  if (blunderChance > 0 && Math.random() < blunderChance) {
    const pool = scored.slice(1, Math.min(6, scored.length));
    // Avoid picking moves that immediately get mated if possible
    const nonMatePool = pool.filter((m) => m.score > -MATE_THRESHOLD + 6);
    const pickFrom = nonMatePool.length > 0 ? nonMatePool : pool;
    if (pickFrom.length > 0) {
      // Bias slightly toward closer-ranked moves
      return pickFrom[Math.floor(Math.random() * Math.min(pickFrom.length, 4))];
    }
  }

  // Softmax / window filter around best score
  const candidates = scored.filter((item) => best.score - item.score <= randomness);
  if (candidates.length <= 1) return best;

  const temp = Math.max(12, randomness * 0.55);
  let totalWeight = 0;
  const weights = candidates.map((c) => {
    const w = Math.exp(-(best.score - c.score) / temp);
    totalWeight += w;
    return w;
  });

  let roll = Math.random() * totalWeight;
  for (let i = 0; i < candidates.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return candidates[i];
  }
  return best;
}

/**
 * Computes the best engine move WITHOUT checking hint policy (used internally for computer opponent turns).
 * Uses Iterative Deepening + PVS + Transposition Table + Null-Move Pruning + LMR + PeSTO Eval.
 */
export function computeEngineBestMove(
  fen: string,
  difficulty: DifficultyLevel = 'intermediate',
  timeBudgetMs?: number,
): EngineMoveSuggestion | null {
  const chess = new Chess(fen);
  if (chess.isGameOver()) return null;

  const cfg = DIFFICULTY_META[difficulty];
  const budget = timeBudgetMs ?? cfg.timeBudgetMs;

  // Grandmaster Opening Book (for Club+)
  if (cfg.useBook) {
    const bookKey = fen.split(' ').slice(0, 4).join(' ');
    const bookChoices = OPENING_BOOK[bookKey];
    if (bookChoices && bookChoices.length > 0) {
      // On higher strengths, prefer top mainlines more often
      const maxChoices = difficulty === 'master' ? Math.min(2, bookChoices.length) : bookChoices.length;
      const choice = bookChoices[Math.floor(Math.random() * maxChoices)];
      const legal = chess.moves({ verbose: true }).find((m) => m.san === choice);
      if (legal) {
        const scoreCp = evaluatePosition(chess);
        return {
          from: legal.from,
          to: legal.to,
          promotion: legal.promotion as PromotionPiece | undefined,
          san: legal.san,
          uci: `${legal.from}${legal.to}${legal.promotion ?? ''}`,
          scoreCp,
          mateIn: null,
          depth: cfg.depth,
          pv: [legal.san],
          explanation: explainMove(chess, legal),
        };
      }
    }
  }

  const pos = FastPosition.fromFen(fen);
  const rootMovesPseudo: number[] = [];
  pos.generateMoves(false, rootMovesPseudo);

  // Filter to strictly legal root moves
  const legalMoves: number[] = [];
  for (let i = 0; i < rootMovesPseudo.length; i++) {
    if (pos.makeMove(rootMovesPseudo[i])) {
      pos.undoMove();
      legalMoves.push(rootMovesPseudo[i]);
    }
  }
  if (legalMoves.length === 0) return null;

  // Reset search heuristics for clean calibration per turn
  clearTT();
  killers.fill(0);
  historyTable.fill(0);

  searchDeadlineMs = Date.now() + budget;
  searchNodes = 0;
  searchAborted = false;

  let completedDepth = 0;
  let lastRootScored: Array<{ move: number; score: number }> = legalMoves.map((m) => ({
    move: m,
    score: 0,
  }));

  // Iterative Deepening from depth 1 up to target depth
  for (let depth = 1; depth <= cfg.depth; depth++) {
    const currentScored: Array<{ move: number; score: number }> = [];
    // Order root moves from previous iteration (PV first!)
    const orderedMoves = lastRootScored.map((r) => r.move);
    let alpha = -INF;
    const beta = INF;

    for (let i = 0; i < orderedMoves.length; i++) {
      const m = orderedMoves[i];
      pos.makeMove(m);
      let score: number;
      if (i === 0 || cfg.randomness > 0) {
        // For lower difficulties, keep exact full-window root scores for calibration
        score = -negamax(pos, depth - 1, -beta, -alpha, 1, true, cfg.quiescence);
        if (cfg.randomness === 0 && score > alpha) alpha = score;
      } else {
        score = -negamax(pos, depth - 1, -alpha - 1, -alpha, 1, true, cfg.quiescence);
        if (score > alpha) {
          score = -negamax(pos, depth - 1, -beta, -alpha, 1, true, cfg.quiescence);
        }
        if (score > alpha) alpha = score;
      }
      pos.undoMove();

      if (searchAborted) break;
      currentScored.push({ move: m, score });
    }

    if (searchAborted && depth > 1) {
      // Discard incomplete iteration and keep the last rock-solid completed depth!
      break;
    }

    if (currentScored.length === orderedMoves.length) {
      currentScored.sort((a, b) => b.score - a.score);
      lastRootScored = currentScored;
      completedDepth = depth;

      // Early exit if forced mate already found on exact depth
      if (cfg.randomness === 0 && Math.abs(currentScored[0].score) >= MATE_THRESHOLD) {
        break;
      }
    }

    if (Date.now() >= searchDeadlineMs) break;
  }

  // Pick move calibrated to difficulty level
  const chosen = pickCalibratedMove(lastRootScored, cfg.randomness, cfg.blunderChance);
  const fromAlg = sqToAlgebraic(moveFrom(chosen.move));
  const toAlg = sqToAlgebraic(moveTo(chosen.move));
  const promoCode = movePromo(chosen.move);
  const promoMap: Record<number, PromotionPiece> = { 2: 'n', 3: 'b', 4: 'r', 5: 'q' };
  const promo = promoCode ? promoMap[promoCode] : undefined;

  // Verify against chess.js legal move list to guarantee 100% accuracy
  const chessLegal = chess.moves({ verbose: true });
  const matched = chessLegal.find(
    (m) => m.from === fromAlg && m.to === toAlg && (m.promotion || undefined) === promo,
  ) ?? chessLegal.find((m) => m.from === fromAlg && m.to === toAlg);

  if (!matched) {
    // Ultra-safe fallback
    const fallback = chessLegal[0];
    if (!fallback) return null;
    return {
      from: fallback.from,
      to: fallback.to,
      promotion: fallback.promotion as PromotionPiece | undefined,
      san: fallback.san,
      uci: `${fallback.from}${fallback.to}${fallback.promotion ?? ''}`,
      scoreCp: evaluatePosition(chess),
      mateIn: null,
      depth: Math.max(1, completedDepth),
      pv: [fallback.san],
      explanation: explainMove(chess, fallback),
    };
  }

  const whiteScoreCp = pos.side === 1 ? chosen.score : -chosen.score;
  const pv = extractPv(fen, chosen.move, 6);
  if (pv.length === 0) pv.push(matched.san);

  return {
    from: matched.from,
    to: matched.to,
    promotion: matched.promotion as PromotionPiece | undefined,
    san: matched.san,
    uci: moveToUci(chosen.move),
    scoreCp: whiteScoreCp,
    mateIn: scoreToMate(whiteScoreCp),
    depth: Math.max(1, completedDepth),
    pv,
    explanation: explainMove(chess, matched),
  };
}

/**
 * FAIR-PLAY GUARDED Hint API.
 * Always checks `assertHintAllowed(policy)` BEFORE touching the engine.
 * Throws `HintBlockedError` if called during an active Friend match.
 */
export function requestGuardedHint(
  fen: string,
  policy: HintPolicyContext,
  difficulty: DifficultyLevel = 'master',
): EngineMoveSuggestion | null {
  assertHintAllowed(policy);
  return computeEngineBestMove(fen, difficulty, Math.min(DIFFICULTY_META[difficulty].timeBudgetMs, 950));
}

/**
 * FAIR-PLAY GUARDED Last-Move Analysis.
 */
export function analyzeLastMoveGuarded(
  fenBefore: string,
  fenAfter: string,
  playedFrom: string,
  playedTo: string,
  playedSan: string,
  moverColor: PlayerColor,
  policy: HintPolicyContext,
): LastMoveAnalysis | null {
  assertHintAllowed(policy);

  const bestBefore = computeEngineBestMove(fenBefore, 'advanced', 550);
  if (!bestBefore) return null;

  const evalBeforeCp = bestBefore.scoreCp;
  const chessAfter = new Chess(fenAfter);
  const reply = computeEngineBestMove(fenAfter, 'advanced', 450);
  const evalAfterCp = reply ? reply.scoreCp : evaluatePosition(chessAfter);

  const perspectiveBefore = moverColor === 'w' ? evalBeforeCp : -evalBeforeCp;
  const perspectiveAfter = moverColor === 'w' ? evalAfterCp : -evalAfterCp;
  const rawLoss = Math.max(0, Math.round(perspectiveBefore - perspectiveAfter));
  const isBestMove = playedFrom === bestBefore.from && playedTo === bestBefore.to;
  const cpLoss = isBestMove ? 0 : rawLoss;

  let quality: MoveQuality = 'good';
  let summary = '';

  if (isBestMove || cpLoss <= 15) {
    quality = 'best';
    summary = `${playedSan} matches the engine's top choice.`;
  } else if (cpLoss <= 45) {
    quality = 'excellent';
    summary = `${playedSan} is very strong, keeping your position right on track.`;
  } else if (cpLoss <= 95) {
    quality = 'good';
    summary = `${playedSan} is playable, though ${bestBefore.san} was slightly stronger.`;
  } else if (cpLoss <= 190) {
    quality = 'inaccuracy';
    summary = `${playedSan} gives up a bit of edge. Consider ${bestBefore.san} instead.`;
  } else if (cpLoss <= 340) {
    quality = 'mistake';
    summary = `${playedSan} drops significant momentum. ${bestBefore.san} kept better control.`;
  } else {
    quality = 'blunder';
    summary = `${playedSan} allows a major tactical swing. ${bestBefore.san} was much safer.`;
  }

  return {
    playedSan,
    playedFrom,
    playedTo,
    bestSan: bestBefore.san,
    bestFrom: bestBefore.from,
    bestTo: bestBefore.to,
    evalBeforeCp,
    evalAfterCp,
    cpLoss,
    quality,
    summary,
    moverColor,
  };
}

/**
 * Computes captured pieces and net material balance from a FEN string.
 */
export function getCapturedMaterial(fen: string): {
  capturedByWhite: PieceSymbol[];
  capturedByBlack: PieceSymbol[];
  materialDiff: number; // Positive = White ahead
} {
  const chess = new Chess(fen);
  const initial: Record<Color, Record<PieceSymbol, number>> = {
    w: { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 },
    b: { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 },
  };
  const current: Record<Color, Record<PieceSymbol, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
  };

  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq) current[sq.color][sq.type]++;
    }
  }

  const order: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];
  const capturedByWhite: PieceSymbol[] = [];
  const capturedByBlack: PieceSymbol[] = [];
  let materialDiff = 0;

  for (const type of order) {
    const missingBlack = Math.max(0, initial.b[type] - current.b[type]);
    const missingWhite = Math.max(0, initial.w[type] - current.w[type]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(type);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(type);
    materialDiff += (current.w[type] - current.b[type]) * (PIECE_VALUES[type] / 100);
  }

  return {
    capturedByWhite,
    capturedByBlack,
    materialDiff: Math.round(materialDiff),
  };
}
