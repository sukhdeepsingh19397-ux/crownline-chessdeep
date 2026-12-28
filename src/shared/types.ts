export type GameMode = 'computer' | 'friend' | 'local';

export type GameStatus = 'setup' | 'waiting' | 'active' | 'ended';

export type PlayerColor = 'w' | 'b';

export type PromotionPiece = 'q' | 'r' | 'b' | 'n';

export type DifficultyLevel = 'beginner' | 'club' | 'intermediate' | 'advanced' | 'master';

export type PlatformMode = 'standard' | 'tv';

export type BoardTheme = 'walnut' | 'forest' | 'slate';

export type TimeControlOption = {
  id: string;
  label: string;
  initialSeconds: number | null; // null = untimed
  incrementSeconds: number;
};

export const TIME_CONTROLS: TimeControlOption[] = [
  { id: 'untimed', label: 'Untimed', initialSeconds: null, incrementSeconds: 0 },
  { id: '3+2', label: '3 + 2', initialSeconds: 180, incrementSeconds: 2 },
  { id: '5+3', label: '5 + 3', initialSeconds: 300, incrementSeconds: 3 },
  { id: '10+0', label: '10 min', initialSeconds: 600, incrementSeconds: 0 },
  { id: '15+10', label: '15 + 10', initialSeconds: 900, incrementSeconds: 10 },
];

export const DIFFICULTY_META: Record<
  DifficultyLevel,
  { label: string; rating: string; depth: number; randomness: number; quiescence: boolean; description: string }
> = {
  beginner: {
    label: 'Beginner',
    rating: '~700',
    depth: 1,
    randomness: 180,
    quiescence: false,
    description: 'Learns basic pieces and makes friendly mistakes',
  },
  club: {
    label: 'Club',
    rating: '~1100',
    depth: 2,
    randomness: 75,
    quiescence: false,
    description: 'Spotted captures and straightforward tactics',
  },
  intermediate: {
    label: 'Intermediate',
    rating: '~1450',
    depth: 2,
    randomness: 20,
    quiescence: true,
    description: 'Solid opening play and tactical awareness',
  },
  advanced: {
    label: 'Advanced',
    rating: '~1750',
    depth: 3,
    randomness: 8,
    quiescence: true,
    description: 'Strong positional play and sharp calculations',
  },
  master: {
    label: 'Master',
    rating: '~2050',
    depth: 4,
    randomness: 0,
    quiescence: true,
    description: 'Deep search with opening book and endgame precision',
  },
};

export interface HintPolicyContext {
  mode: GameMode;
  status: GameStatus;
  /** True only when user is reviewing a finished match after checkmate/resignation/draw/timeout */
  isPostGameReview?: boolean;
  /** Explicit user preference for local pass-and-play (defaults to false) */
  localHintsEnabled?: boolean;
}

export interface EngineMoveSuggestion {
  from: string;
  to: string;
  promotion?: PromotionPiece;
  san: string;
  uci: string;
  scoreCp: number; // Always from White's perspective (+ favours White, - favours Black)
  mateIn: number | null; // Positive = White mates in N, Negative = Black mates in N
  depth: number;
  pv: string[];
  explanation: string;
}

export type MoveQuality = 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export interface LastMoveAnalysis {
  playedSan: string;
  playedFrom: string;
  playedTo: string;
  bestSan: string;
  bestFrom: string;
  bestTo: string;
  evalBeforeCp: number;
  evalAfterCp: number;
  cpLoss: number;
  quality: MoveQuality;
  summary: string;
  moverColor: PlayerColor;
}

export interface MoveRecord {
  ply: number;
  san: string;
  from: string;
  to: string;
  color: PlayerColor;
  fenAfter: string;
  promotion?: PromotionPiece;
  captured?: string;
}

export type GameEndReason =
  | 'checkmate'
  | 'stalemate'
  | 'insufficient_material'
  | 'threefold_repetition'
  | 'fifty_move_rule'
  | 'draw_agreement'
  | 'resignation'
  | 'timeout'
  | 'abandoned';

export interface PlayerSlot {
  connected: boolean;
  name: string;
  lastSeenAt: number;
}

export interface PublicRoomState {
  code: string;
  status: GameStatus;
  fen: string;
  pgn: string;
  turn: PlayerColor;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  inCheck: boolean;
  result: {
    winner: PlayerColor | 'draw';
    reason: GameEndReason;
  } | null;
  players: {
    w: PlayerSlot | null;
    b: PlayerSlot | null;
  };
  timeControl: TimeControlOption;
  clocksMs: {
    w: number;
    b: number;
  } | null;
  lastTickAt: number | null;
  drawOfferBy: PlayerColor | null;
  rematchVotes: {
    w: boolean;
    b: boolean;
  };
  /** Always strictly false while status !== 'ended' in Friend mode */
  hintsAllowed: boolean;
  updatedAt: number;
}

export type ClientWsMessage =
  | { type: 'room:join'; code: string; playerToken?: string; name?: string; preferredColor?: PlayerColor | 'random' }
  | { type: 'move:submit'; code: string; playerToken: string; from: string; to: string; promotion?: PromotionPiece; clientSeq?: number }
  | { type: 'game:resign'; code: string; playerToken: string }
  | { type: 'draw:offer'; code: string; playerToken: string }
  | { type: 'draw:respond'; code: string; playerToken: string; accept: boolean }
  | { type: 'rematch:vote'; code: string; playerToken: string; accept: boolean }
  | { type: 'hint:request'; code: string }
  | { type: 'ping' };

export type ServerWsMessage =
  | { type: 'room:joined'; room: PublicRoomState; role: PlayerColor | 'spectator'; playerToken?: string }
  | { type: 'room:state'; room: PublicRoomState }
  | { type: 'move:rejected'; reason: string; code: string; fen: string; clientSeq?: number }
  | { type: 'clock:sync'; clocksMs: { w: number; b: number }; turn: PlayerColor; serverTime: number }
  | { type: 'error'; code: string; message: string }
  | { type: 'hint:blocked'; code: 'HINT_BLOCKED_IN_FRIEND_GAME'; message: string }
  | { type: 'pong' };
