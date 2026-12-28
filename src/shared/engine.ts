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

// Piece values in centipawns
const PIECE_VALUES: Record<PieceSymbol, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

// Piece-square tables from White's perspective (index 0 = a8 ... 63 = h1)
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 27, 27, 10, 5, 5,
  0, 0, 0, 24, 24, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 12, 16, 16, 12, 0, -30,
  -30, 5, 16, 22, 22, 16, 5, -30,
  -30, 0, 16, 22, 22, 16, 0, -30,
  -30, 5, 12, 16, 16, 12, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const BISHOP_PST = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 8, 12, 12, 8, 0, -10,
  -10, 5, 8, 12, 12, 8, 5, -10,
  -10, 0, 12, 12, 12, 12, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 6, 0, 0, 0, 0, 6, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const ROOK_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  6, 12, 12, 12, 12, 12, 12, 6,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 2, 8, 8, 2, 0, 0,
];

const QUEEN_PST = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20,
];

const KING_MID_PST = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 32, 10, 0, 0, 10, 32, 20,
];

const KING_END_PST = [
  -50, -40, -30, -20, -20, -30, -40, -50,
  -30, -20, -10, 0, 0, -10, -20, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -30, 0, 0, 0, 0, -30, -30,
  -50, -30, -30, -30, -30, -30, -30, -50,
];

// Curated opening book keyed by first 4 FEN fields (pieces turn castling ep)
const OPENING_BOOK: Record<string, string[]> = {
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -': ['e4', 'd4', 'Nf3', 'c4'],
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -': ['e5', 'c5', 'e6', 'c6'],
  'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -': ['d5', 'Nf6', 'e6'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['Nf3', 'Bc4', 'Nc3'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -': ['Nc6', 'Nf6'],
  'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -': ['Bb5', 'Bc4', 'd4'],
  'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq -': ['a6', 'Nf6', 'Bc5'],
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq -': ['Bc5', 'Nf6'],
  'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -': ['Nf3', 'Nc3', 'c3'],
  'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -': ['d6', 'Nc6', 'e6'],
  'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -': ['c4', 'Nf3', 'Bf4'],
  'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq -': ['e6', 'c6', 'dxc4'],
  'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq -': ['d5', 'Nf6', 'c5'],
  'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq -': ['e5', 'Nf6', 'c5'],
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

function isEndgame(board: ReturnType<Chess['board']>): boolean {
  let queens = 0;
  let minors = 0;
  for (const row of board) {
    for (const sq of row) {
      if (!sq) continue;
      if (sq.type === 'q') queens++;
      if (sq.type === 'n' || sq.type === 'b') minors++;
    }
  }
  return queens === 0 || (queens <= 2 && minors <= 2);
}

/**
 * Evaluates board from White's perspective in centipawns.
 */
export function evaluatePosition(chess: Chess): number {
  if (chess.isCheckmate()) {
    // Side to move is mated
    return chess.turn() === 'w' ? -99999 : 99999;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition() || chess.isInsufficientMaterial()) {
    return 0;
  }

  const board = chess.board();
  const endgame = isEndgame(board);
  let score = 0;
  let whiteBishops = 0;
  let blackBishops = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (!piece) continue;

      const idx = piece.color === 'w' ? r * 8 + c : (7 - r) * 8 + c;
      let pst = 0;
      switch (piece.type) {
        case 'p':
          pst = PAWN_PST[idx];
          break;
        case 'n':
          pst = KNIGHT_PST[idx];
          break;
        case 'b':
          pst = BISHOP_PST[idx];
          if (piece.color === 'w') whiteBishops++;
          else blackBishops++;
          break;
        case 'r':
          pst = ROOK_PST[idx];
          break;
        case 'q':
          pst = QUEEN_PST[idx];
          break;
        case 'k':
          pst = endgame ? KING_END_PST[idx] : KING_MID_PST[idx];
          break;
      }

      const value = PIECE_VALUES[piece.type] + pst;
      score += piece.color === 'w' ? value : -value;
    }
  }

  // Bishop pair bonus
  if (whiteBishops >= 2) score += 32;
  if (blackBishops >= 2) score -= 32;

  return score;
}

function scoreMoveOrder(m: Move): number {
  let s = 0;
  if (m.captured) {
    // MVV-LVA: Most Valuable Victim - Least Valuable Attacker
    s += 10 * PIECE_VALUES[m.captured] - PIECE_VALUES[m.piece] + 1000;
  }
  if (m.promotion) {
    s += 800 + PIECE_VALUES[m.promotion];
  }
  if (m.san.includes('#')) s += 50000;
  else if (m.san.includes('+')) s += 450;
  if (m.isKingsideCastle() || m.isQueensideCastle()) s += 260;
  if (CENTER_SQUARES.has(m.to)) s += 80;
  return s;
}

const MATE_THRESHOLD = 90000;

function quiescence(chess: Chess, alpha: number, beta: number, maximizing: boolean, depthLeft: number): number {
  const standPat = evaluatePosition(chess);
  if (depthLeft === 0 || chess.isGameOver()) return standPat;

  if (maximizing) {
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;
  } else {
    if (standPat <= alpha) return alpha;
    if (standPat < beta) beta = standPat;
  }

  const tacticalMoves = chess
    .moves({ verbose: true })
    .filter((m) => m.captured || m.promotion)
    .sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));

  for (const move of tacticalMoves) {
    chess.move(move);
    const evalScore = quiescence(chess, alpha, beta, !maximizing, depthLeft - 1);
    chess.undo();

    if (maximizing) {
      if (evalScore >= beta) return beta;
      if (evalScore > alpha) alpha = evalScore;
    } else {
      if (evalScore <= alpha) return alpha;
      if (evalScore < beta) beta = evalScore;
    }
  }

  return maximizing ? alpha : beta;
}

interface SearchResult {
  score: number;
  pv: string[];
}

function alphaBeta(
  chess: Chess,
  depth: number,
  alpha: number,
  beta: number,
  maximizing: boolean,
  useQuiescence: boolean,
  plyFromRoot: number,
  deadlineMs: number,
): SearchResult {
  if (chess.isGameOver()) {
    const score = evaluatePosition(chess);
    // Prefer faster mates
    if (score > MATE_THRESHOLD) return { score: score - plyFromRoot * 5, pv: [] };
    if (score < -MATE_THRESHOLD) return { score: score + plyFromRoot * 5, pv: [] };
    return { score, pv: [] };
  }

  if (depth === 0 || Date.now() > deadlineMs) {
    if (useQuiescence && Date.now() <= deadlineMs) {
      return { score: quiescence(chess, alpha, beta, maximizing, 2), pv: [] };
    }
    return { score: evaluatePosition(chess), pv: [] };
  }

  const moves = chess.moves({ verbose: true }).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
  let bestPv: string[] = [];

  if (maximizing) {
    let bestScore = -Infinity;
    for (const move of moves) {
      chess.move(move);
      const child = alphaBeta(chess, depth - 1, alpha, beta, false, useQuiescence, plyFromRoot + 1, deadlineMs);
      chess.undo();

      if (child.score > bestScore) {
        bestScore = child.score;
        bestPv = [move.san, ...child.pv.slice(0, 4)];
      }
      if (bestScore > alpha) alpha = bestScore;
      if (beta <= alpha) break;
    }
    return { score: bestScore, pv: bestPv };
  } else {
    let bestScore = Infinity;
    for (const move of moves) {
      chess.move(move);
      const child = alphaBeta(chess, depth - 1, alpha, beta, true, useQuiescence, plyFromRoot + 1, deadlineMs);
      chess.undo();

      if (child.score < bestScore) {
        bestScore = child.score;
        bestPv = [move.san, ...child.pv.slice(0, 4)];
      }
      if (bestScore < beta) beta = bestScore;
      if (beta <= alpha) break;
    }
    return { score: bestScore, pv: bestPv };
  }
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
      reasons.push(`trades off Black's ${capturedName}`.replace("Black's", `the ${capturedName}`));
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
    return `${san} improves your ${pieceName}'s position and prepares tactical pressure.`;
  }

  const joined =
    reasons.length === 1
      ? reasons[0]
      : `${reasons.slice(0, -1).join(', ')} and ${reasons[reasons.length - 1]}`;

  return `${san} ${joined}.`;
}

function scoreToMate(scoreCp: number): number | null {
  if (Math.abs(scoreCp) >= MATE_THRESHOLD) {
    const dist = Math.max(1, Math.round((99999 - Math.abs(scoreCp)) / 10));
    return scoreCp > 0 ? dist : -dist;
  }
  return null;
}

/**
 * Computes the best engine move WITHOUT checking hint policy (used internally for computer opponent turns).
 */
export function computeEngineBestMove(
  fen: string,
  difficulty: DifficultyLevel = 'intermediate',
  timeBudgetMs = 900,
): EngineMoveSuggestion | null {
  const chess = new Chess(fen);
  if (chess.isGameOver()) return null;

  const cfg = DIFFICULTY_META[difficulty];
  const bookKey = fen.split(' ').slice(0, 4).join(' ');
  const bookChoices = OPENING_BOOK[bookKey];

  // Use opening book for intermediate+ strengths for crisp realistic openings
  if (bookChoices && bookChoices.length > 0 && difficulty !== 'beginner') {
    const choice = bookChoices[Math.floor(Math.random() * bookChoices.length)];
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

  const maximizing = chess.turn() === 'w';
  const moves = chess.moves({ verbose: true }).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
  if (moves.length === 0) return null;

  const deadlineMs = Date.now() + timeBudgetMs;
  const scored: Array<{ move: Move; score: number; pv: string[] }> = [];

  for (const move of moves) {
    chess.move(move);
    const res = alphaBeta(
      chess,
      Math.max(0, cfg.depth - 1),
      -Infinity,
      Infinity,
      !maximizing,
      cfg.quiescence,
      1,
      deadlineMs,
    );
    chess.undo();
    scored.push({ move, score: res.score, pv: [move.san, ...res.pv] });
  }

  scored.sort((a, b) => (maximizing ? b.score - a.score : a.score - b.score));

  // Add controlled randomness for lower difficulties
  let chosen = scored[0];
  if (cfg.randomness > 0 && scored.length > 1) {
    const top = scored.slice(0, Math.min(4, scored.length));
    const weighted = top.map((item) => {
      const delta = Math.abs(item.score - scored[0].score);
      const acceptable = delta <= cfg.randomness;
      return acceptable ? item : null;
    }).filter((x): x is (typeof scored)[number] => x !== null);
    if (weighted.length > 0) {
      chosen = weighted[Math.floor(Math.random() * weighted.length)];
    }
  }

  return {
    from: chosen.move.from,
    to: chosen.move.to,
    promotion: chosen.move.promotion as PromotionPiece | undefined,
    san: chosen.move.san,
    uci: `${chosen.move.from}${chosen.move.to}${chosen.move.promotion ?? ''}`,
    scoreCp: chosen.score,
    mateIn: scoreToMate(chosen.score),
    depth: cfg.depth,
    pv: chosen.pv.slice(0, 5),
    explanation: explainMove(chess, chosen.move),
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
  return computeEngineBestMove(fen, difficulty, 700);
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

  const bestBefore = computeEngineBestMove(fenBefore, 'advanced', 500);
  if (!bestBefore) return null;

  const evalBeforeCp = bestBefore.scoreCp;
  const chessAfter = new Chess(fenAfter);
  const reply = computeEngineBestMove(fenAfter, 'intermediate', 400);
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
