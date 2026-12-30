import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Square } from 'chess.js';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Flag,
  FlipVertical2,
  Handshake,
  Lightbulb,
  Palette,
  RotateCcw,
  ShieldCheck,
  Tv,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  BoardTheme,
  ClientWsMessage,
  DifficultyLevel,
  EngineMoveSuggestion,
  GameEndReason,
  GameMode,
  GameStatus,
  LastMoveAnalysis,
  MoveRecord,
  PlayerColor,
  PromotionPiece,
  PublicRoomState,
  ServerWsMessage,
  TimeControlOption,
} from './shared/types.ts';
import { DIFFICULTY_META, TIME_CONTROLS } from './shared/types.ts';
import {
  isEvalBarAllowed,
  isHintAllowed,
  isMoveAnalysisAllowed,
} from './shared/hintPolicy.ts';
import {
  analyzeLastMoveGuarded,
  computeEngineBestMove,
  evaluatePosition,
  getCapturedMaterial,
  requestGuardedHint,
} from './shared/engine.ts';
import { Board } from './components/Board.tsx';
import { EvalBar } from './components/EvalBar.tsx';
import { ChessPiece } from './components/ChessPiece.tsx';
import { GameSetupView } from './components/GameSetupView.tsx';
import { MultiplayerLobby } from './components/MultiplayerLobby.tsx';
import { PostGameModal } from './components/PostGameModal.tsx';
import { FlutterBlueprintModal } from './components/FlutterBlueprintModal.tsx';
import { ApkGuideSlides } from './components/ApkGuideSlides.tsx';
import { OfflineBanner } from './components/PWAInstallButton.tsx';
import { P2PRoomClient, P2PRoomHost } from './utils/p2pRoom.ts';
import {
  playCaptureSound,
  playCastleSound,
  playCheckSound,
  playFocusTickSound,
  playGameEndSound,
  playMoveSound,
  setSoundEnabled,
} from './utils/sound.ts';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const BOARD_THEMES: BoardTheme[] = ['walnut', 'forest', 'slate'];

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function resolveResultFromChess(chess: Chess): { winner: PlayerColor | 'draw'; reason: GameEndReason } | null {
  if (chess.isCheckmate()) {
    return { winner: chess.turn() === 'w' ? 'b' : 'w', reason: 'checkmate' };
  }
  if (chess.isStalemate()) return { winner: 'draw', reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { winner: 'draw', reason: 'insufficient_material' };
  if (chess.isThreefoldRepetition()) return { winner: 'draw', reason: 'threefold_repetition' };
  if (chess.isDrawByFiftyMoves()) return { winner: 'draw', reason: 'fifty_move_rule' };
  return null;
}

const QUALITY_LABELS: Record<LastMoveAnalysis['quality'], { label: string; color: string }> = {
  best: { label: 'Best', color: '#10B981' },
  excellent: { label: 'Excellent', color: '#34D399' },
  good: { label: 'Good', color: '#94A3B8' },
  inaccuracy: { label: 'Inaccuracy', color: '#F59E0B' },
  mistake: { label: 'Mistake', color: '#F97316' },
  blunder: { label: 'Blunder', color: '#EF4444' },
};

const START_FEN = new Chess().fen();

function getInitialRoomParam(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  return (params.get('room') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function getSavedSeatToken(code: string): string | undefined {
  try {
    return localStorage.getItem(`crownline_seat_${code}`) ?? undefined;
  } catch {
    return undefined;
  }
}

function saveSeatToken(code: string, token: string): void {
  try {
    localStorage.setItem(`crownline_seat_${code}`, token);
  } catch {
    // Ignore storage errors
  }
}

export default function App() {
  const initialRoomParam = useMemo(() => getInitialRoomParam(), []);

  // Platform & appearance (auto-detect Android TV / Google TV / Fire TV / Smart TV)
  const [isTvMode, setIsTvMode] = useState(() => {
    if (typeof navigator === 'undefined') return false;
    return /(tv|aft|bravia|smarttv|androidtv|googletv|shield|mibox|crkey|webos|tizen)/i.test(
      navigator.userAgent,
    );
  });
  const [boardTheme, setBoardTheme] = useState<BoardTheme>('walnut');
  const [soundOn, setSoundOn] = useState(true);
  const [showBlueprint, setShowBlueprint] = useState(false);
  const [showApkSlides, setShowApkSlides] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  }));

  useEffect(() => {
    const updateViewport = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
    };
  }, []);

  // High-level game state
  const [mode, setMode] = useState<GameMode>('computer');
  const [status, setStatus] = useState<GameStatus>('setup');
  const [isPostGameReview, setIsPostGameReview] = useState(false);
  const [showEndModal, setShowEndModal] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Game settings
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('intermediate');
  const [playerColor, setPlayerColor] = useState<PlayerColor>('w');
  const [orientation, setOrientation] = useState<PlayerColor>('w');
  const [flipLocalEachTurn, setFlipLocalEachTurn] = useState(true);
  const [timeControl, setTimeControl] = useState<TimeControlOption>(TIME_CONTROLS[3]);

  // Board state (shared for local & computer, mirrored from server in friend mode)
  const [fen, setFen] = useState<string>(START_FEN);
  const [moves, setMoves] = useState<MoveRecord[]>([]);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [result, setResult] = useState<{ winner: PlayerColor | 'draw'; reason: GameEndReason } | null>(null);
  const [clocksMs, setClocksMs] = useState<{ w: number; b: number } | null>(null);
  const [reviewPly, setReviewPly] = useState<number | null>(null);

  // Computer mode coaching toggles
  const [showBestMove, setShowBestMove] = useState(false);
  const [showEvalBar, setShowEvalBar] = useState(true);
  const [analyzeLastEnabled, setAnalyzeLastEnabled] = useState(true);
  const [localHintsEnabled] = useState(false); // Strictly disabled by default in Local mode
  const [hintSuggestion, setHintSuggestion] = useState<EngineMoveSuggestion | null>(null);
  const [evalScore, setEvalScore] = useState<{ scoreCp: number; mateIn: number | null }>({
    scoreCp: 0,
    mateIn: null,
  });
  const [lastAnalysis, setLastAnalysis] = useState<LastMoveAnalysis | null>(null);
  const [engineThinking, setEngineThinking] = useState(false);
  const engineWorkerRef = useRef<Worker | null>(null);
  const engineReqIdRef = useRef(0);
  const lastAnalysisTimerRef = useRef<number | null>(null);
  const lastAnalysisReqIdRef = useRef(0);

  // Multiplayer state
  const [roomState, setRoomState] = useState<PublicRoomState | null>(null);
  const [myRole, setMyRole] = useState<PlayerColor | 'spectator'>('w');
  const [myToken, setMyToken] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const p2pHostRef = useRef<P2PRoomHost | null>(null);
  const p2pClientRef = useRef<P2PRoomClient | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const activeRoomCodeRef = useRef<string | null>(null);

  // Android TV D-pad cursor state
  const [focusedSquare, setFocusedSquare] = useState<string>('e2');
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  // Derive authoritative Fair-Play Policy Context
  const policyContext = useMemo(
    () => ({
      mode,
      status,
      isPostGameReview,
      localHintsEnabled,
    }),
    [mode, status, isPostGameReview, localHintsEnabled],
  );

  // HARD FAIR-PLAY GATES: Strictly false during any active Friend match
  const hintsPermitted = isHintAllowed(policyContext);
  const evalPermitted = isEvalBarAllowed(policyContext);
  const analysisPermitted = isMoveAnalysisAllowed(policyContext);

  // Current displayed FEN (supports stepping through move history during post-game review)
  const displayedFen = useMemo(() => {
    if (reviewPly === null) return fen;
    if (reviewPly <= 0) return START_FEN;
    const entry = moves[reviewPly - 1];
    return entry ? entry.fenAfter : fen;
  }, [fen, moves, reviewPly]);

  const displayedLastMove = useMemo(() => {
    if (reviewPly === null) return lastMove;
    if (reviewPly <= 0) return null;
    const entry = moves[reviewPly - 1];
    return entry ? { from: entry.from, to: entry.to } : null;
  }, [lastMove, moves, reviewPly]);

  const liveChess = useMemo(() => new Chess(displayedFen), [displayedFen]);
  const captured = useMemo(() => getCapturedMaterial(displayedFen), [displayedFen]);

  // Keep audio preference synced
  useEffect(() => {
    setSoundEnabled(soundOn);
  }, [soundOn]);

  // Immediately clear any engine hints/analysis whenever fair-play forbids them
  useEffect(() => {
    if (!hintsPermitted) {
      setHintSuggestion(null);
      setShowBestMove(false);
    }
    if (!analysisPermitted) {
      setLastAnalysis(null);
    }
  }, [hintsPermitted, analysisPermitted]);

  const triggerSoundForMove = useCallback((san: string, capturedPiece?: string, isGameOver = false) => {
    if (isGameOver) {
      playGameEndSound();
    } else if (san.includes('+')) {
      playCheckSound();
    } else if (san.startsWith('O-O')) {
      playCastleSound();
    } else if (capturedPiece) {
      playCaptureSound();
    } else {
      playMoveSound();
    }
  }, []);

  // Apply authoritative room state received from WebSocket server
  const prevMovesLenRef = useRef(0);
  const prevStatusRef = useRef<GameStatus>('setup');

  const applyRoomState = useCallback(
    (room: PublicRoomState) => {
      setRoomState(room);
      setStatus(room.status);
      setFen(room.fen);
      setMoves(room.moves);
      setLastMove(room.lastMove);
      setResult(room.result);
      setClocksMs(room.clocksMs);
      setTimeControl(room.timeControl);

      if (room.moves.length > prevMovesLenRef.current) {
        const latest = room.moves[room.moves.length - 1];
        triggerSoundForMove(latest.san, latest.captured, room.status === 'ended');
      } else if (prevStatusRef.current === 'active' && room.status === 'ended') {
        playGameEndSound();
      }

      if (room.status === 'active' && prevStatusRef.current === 'ended') {
        // Rematch restarted! Wipe review state & immediately hide hints again
        setIsPostGameReview(false);
        setShowEndModal(false);
        setReviewPly(null);
        setHintSuggestion(null);
        setShowBestMove(false);
        setLastAnalysis(null);
      }

      if (room.status === 'ended' && prevStatusRef.current !== 'ended') {
        setShowEndModal(true);
      }

      prevMovesLenRef.current = room.moves.length;
      prevStatusRef.current = room.status;
    },
    [triggerSoundForMove],
  );

  // WebSocket & PeerJS Direct Room connection manager for Friend Multiplayer
  const closeWebSocket = useCallback(() => {
    activeRoomCodeRef.current = null;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    if (p2pHostRef.current) {
      p2pHostRef.current.destroy();
      p2pHostRef.current = null;
    }
    if (p2pClientRef.current) {
      p2pClientRef.current.destroy();
      p2pClientRef.current = null;
    }
    setWsConnected(false);
  }, []);

  const handleServerMessage = useCallback(
    (msg: ServerWsMessage) => {
      switch (msg.type) {
        case 'room:joined': {
          setMyRole(msg.role);
          if (msg.playerToken) {
            setMyToken(msg.playerToken);
            saveSeatToken(msg.room.code, msg.playerToken);
          }
          if (msg.role === 'w' || msg.role === 'b') {
            setPlayerColor(msg.role);
            setOrientation(msg.role);
          }
          applyRoomState(msg.room);
          break;
        }
        case 'room:state': {
          applyRoomState(msg.room);
          break;
        }
        case 'clock:sync': {
          setClocksMs(msg.clocksMs);
          break;
        }
        case 'move:rejected': {
          setFen(msg.fen);
          showToast(msg.reason);
          break;
        }
        case 'hint:blocked': {
          setHintSuggestion(null);
          setShowBestMove(false);
          showToast(msg.message);
          break;
        }
        case 'error': {
          setSetupError(msg.message);
          showToast(msg.message);
          break;
        }
      }
    },
    [applyRoomState, showToast],
  );

  const sendRoomMessage = useCallback((msg: ClientWsMessage): boolean => {
    if (p2pHostRef.current) {
      p2pHostRef.current.handleLocalHostMessage(msg);
      return true;
    }
    if (p2pClientRef.current) {
      p2pClientRef.current.send(msg);
      return true;
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  const connectToRoomSocket = useCallback(
    (code: string, token?: string, displayName?: string) => {
      closeWebSocket();
      activeRoomCodeRef.current = code;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const socket = new WebSocket(wsUrl);
      wsRef.current = socket;

      socket.onopen = () => {
        setWsConnected(true);
        const joinPayload: ClientWsMessage = {
          type: 'room:join',
          code,
          playerToken: token ?? getSavedSeatToken(code),
          name: displayName,
        };
        socket.send(JSON.stringify(joinPayload));
      };

      socket.onmessage = (event) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(event.data) as ServerWsMessage;
        } catch {
          return;
        }
        handleServerMessage(msg);
      };

      socket.onclose = () => {
        setWsConnected(false);
        // Auto-reconnect seamlessly if user is still in this room
        if (activeRoomCodeRef.current === code) {
          reconnectTimerRef.current = window.setTimeout(() => {
            connectToRoomSocket(code, getSavedSeatToken(code), displayName);
          }, 1800);
        }
      };
    },
    [closeWebSocket, handleServerMessage],
  );

  // Clean up WebSocket on unmount
  useEffect(() => {
    return () => {
      closeWebSocket();
    };
  }, [closeWebSocket]);

  // Update URL room param when inside Friend lobby/match for easy refresh/reconnect
  useEffect(() => {
    if (mode === 'friend' && roomState?.code) {
      const url = new URL(window.location.href);
      if (url.searchParams.get('room') !== roomState.code) {
        url.searchParams.set('room', roomState.code);
        window.history.replaceState({}, '', url.toString());
      }
    }
  }, [mode, roomState?.code]);

  // Local clock timer for Computer and Pass-and-Play modes
  useEffect(() => {
    if (mode === 'friend' || status !== 'active' || !clocksMs || reviewPly !== null) return;
    const chess = new Chess(fen);
    const turn = chess.turn() as PlayerColor;
    const id = window.setInterval(() => {
      setClocksMs((prev) => {
        if (!prev) return prev;
        const nextVal = Math.max(0, prev[turn] - 250);
        if (nextVal <= 0) {
          setStatus('ended');
          setResult({ winner: turn === 'w' ? 'b' : 'w', reason: 'timeout' });
          setShowEndModal(true);
          playGameEndSound();
        }
        return { ...prev, [turn]: nextVal };
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [mode, status, fen, clocksMs !== null, reviewPly]);

  // Cleanup background AI worker and pending analysis timer on unmount
  useEffect(() => {
    return () => {
      if (engineWorkerRef.current) {
        engineWorkerRef.current.terminate();
        engineWorkerRef.current = null;
      }
      if (lastAnalysisTimerRef.current !== null) {
        window.clearTimeout(lastAnalysisTimerRef.current);
        lastAnalysisTimerRef.current = null;
      }
    };
  }, []);

  // Computer mode: trigger upgraded AI engine move in background Web Worker (with fallback)
  useEffect(() => {
    if (mode !== 'computer' || status !== 'active' || reviewPly !== null) return;
    const chess = new Chess(fen);
    if (chess.isGameOver()) return;
    if (chess.turn() === playerColor) return;

    const reqId = ++engineReqIdRef.current;
    let cancelled = false;
    setEngineThinking(true);

    const applyBestMove = (best: EngineMoveSuggestion | null) => {
      if (cancelled || reqId !== engineReqIdRef.current) return;
      setEngineThinking(false);
      if (!best) return;

      const updated = new Chess(fen);
      const executed = updated.move({
        from: best.from,
        to: best.to,
        promotion: best.promotion,
      });
      if (!executed) return;

      const record: MoveRecord = {
        ply: moves.length + 1,
        san: executed.san,
        from: executed.from,
        to: executed.to,
        color: executed.color as PlayerColor,
        fenAfter: updated.fen(),
        promotion: executed.promotion as PromotionPiece | undefined,
        captured: executed.captured,
      };

      setFen(updated.fen());
      setMoves((prev) => [...prev, record]);
      setLastMove({ from: executed.from, to: executed.to });
      if (clocksMs && timeControl.incrementSeconds > 0) {
        const mover = executed.color as PlayerColor;
        setClocksMs((prev) =>
          prev ? { ...prev, [mover]: prev[mover] + timeControl.incrementSeconds * 1000 } : prev,
        );
      }

      const endRes = resolveResultFromChess(updated);
      triggerSoundForMove(executed.san, executed.captured, Boolean(endRes));
      if (endRes) {
        setStatus('ended');
        setResult(endRes);
        setShowEndModal(true);
      }
    };

    const budgetMs = DIFFICULTY_META[difficulty].timeBudgetMs;
    const startTimer = window.setTimeout(() => {
      if (cancelled) return;
      // Use a background Web Worker when supported so UI, clocks, and TV remote stay smooth
      if (typeof Worker !== 'undefined') {
        try {
          if (!engineWorkerRef.current) {
            engineWorkerRef.current = new Worker(
              new URL('./workers/engineWorker.ts', import.meta.url),
              { type: 'module' },
            );
          }
          const worker = engineWorkerRef.current;
          worker.onmessage = (event: MessageEvent<{ requestId: number; result: EngineMoveSuggestion | null }>) => {
            if (event.data.requestId === reqId) {
              applyBestMove(event.data.result);
            }
          };
          worker.onerror = () => {
            worker.terminate();
            engineWorkerRef.current = null;
            applyBestMove(computeEngineBestMove(fen, difficulty, budgetMs));
          };
          worker.postMessage({ requestId: reqId, fen, difficulty, timeBudgetMs: budgetMs });
          return;
        } catch {
          engineWorkerRef.current = null;
        }
      }

      // Synchronous fallback for older Android TV WebViews
      applyBestMove(computeEngineBestMove(fen, difficulty, budgetMs));
    }, 900);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      setEngineThinking(false);
    };
  }, [mode, status, fen, playerColor, difficulty, reviewPly, moves.length, timeControl.incrementSeconds, triggerSoundForMove]);

  // Guarded Evaluation Bar & Best Move Hint calculation (never executes during active Friend match!)
  useEffect(() => {
    if (!evalPermitted || status === 'setup' || status === 'waiting') {
      return;
    }

    const evalTimer = window.setTimeout(() => {
      const chess = new Chess(displayedFen);
      const rawEval = evaluatePosition(chess);
      const mate = Math.abs(rawEval) >= 90000 ? (rawEval > 0 ? 1 : -1) : null;
      setEvalScore({ scoreCp: rawEval, mateIn: mate });
    }, 120);

    let hintTimer: number | null = null;
    if (hintsPermitted && (showBestMove || isPostGameReview)) {
      // Wait until the smooth piece slide finishes before running deeper coach search
      hintTimer = window.setTimeout(() => {
        try {
          const hint = requestGuardedHint(displayedFen, policyContext, 'master');
          setHintSuggestion(hint);
          if (hint) {
            setEvalScore({ scoreCp: hint.scoreCp, mateIn: hint.mateIn });
          }
        } catch {
          setHintSuggestion(null);
        }
      }, 720);
    } else {
      setHintSuggestion(null);
    }

    return () => {
      window.clearTimeout(evalTimer);
      if (hintTimer !== null) window.clearTimeout(hintTimer);
    };
  }, [displayedFen, evalPermitted, hintsPermitted, showBestMove, isPostGameReview, status, policyContext]);

  // Attempt a move (works identically for drag, tap, and Android TV D-pad)
  const handleAttemptMove = useCallback(
    (from: string, to: string, promotion?: PromotionPiece) => {
      if (reviewPly !== null) {
        showToast('Jump to the latest move to continue playing.');
        return;
      }
      if (status !== 'active') return;

      if (mode === 'friend') {
        if (!roomState || !myToken) {
          showToast('Reconnecting to room…');
          return;
        }
        const sent = sendRoomMessage({
          type: 'move:submit',
          code: roomState.code,
          playerToken: myToken,
          from,
          to,
          promotion,
        });
        if (!sent) {
          showToast('Reconnecting to room…');
        }
        return;
      }

      const fenBefore = fen;
      const chess = new Chess(fenBefore);
      let executed;
      try {
        executed = chess.move({ from, to, promotion });
      } catch {
        executed = null;
      }
      if (!executed) return;

      const fenAfter = chess.fen();
      const moverColor = executed.color as PlayerColor;
      const record: MoveRecord = {
        ply: moves.length + 1,
        san: executed.san,
        from: executed.from,
        to: executed.to,
        color: moverColor,
        fenAfter,
        promotion: executed.promotion as PromotionPiece | undefined,
        captured: executed.captured,
      };

      setFen(fenAfter);
      setMoves((prev) => [...prev, record]);
      setLastMove({ from: executed.from, to: executed.to });
      setHintSuggestion(null);
      setSelectedSquare(null);

      if (clocksMs && timeControl.incrementSeconds > 0) {
        setClocksMs((prev) =>
          prev ? { ...prev, [moverColor]: prev[moverColor] + timeControl.incrementSeconds * 1000 } : prev,
        );
      }

      const endRes = resolveResultFromChess(chess);
      if (mode === 'local' && flipLocalEachTurn && !endRes) {
        const nextTurn = chess.turn() as PlayerColor;
        window.setTimeout(() => {
          setOrientation(nextTurn);
        }, 680);
      }
      triggerSoundForMove(executed.san, executed.captured, Boolean(endRes));
      if (endRes) {
        setStatus('ended');
        setResult(endRes);
        setShowEndModal(true);
      }

      // Compute guarded Last-Move Analysis ONLY if permitted (never in active Friend matches)
      // Defer until after the 560ms piece glide completes so the move never stutters mid-animation
      if (lastAnalysisTimerRef.current !== null) {
        window.clearTimeout(lastAnalysisTimerRef.current);
        lastAnalysisTimerRef.current = null;
      }
      if (mode === 'computer' && analyzeLastEnabled && analysisPermitted) {
        const analysisReqId = ++lastAnalysisReqIdRef.current;
        lastAnalysisTimerRef.current = window.setTimeout(() => {
          lastAnalysisTimerRef.current = null;
          if (analysisReqId !== lastAnalysisReqIdRef.current) return;
          try {
            const analysis = analyzeLastMoveGuarded(
              fenBefore,
              fenAfter,
              executed.from,
              executed.to,
              executed.san,
              moverColor,
              policyContext,
            );
            if (analysisReqId === lastAnalysisReqIdRef.current) {
              setLastAnalysis(analysis);
            }
          } catch {
            if (analysisReqId === lastAnalysisReqIdRef.current) {
              setLastAnalysis(null);
            }
          }
        }, 720);
      }
    },
    [
      mode,
      status,
      fen,
      moves.length,
      reviewPly,
      roomState,
      myToken,
      sendRoomMessage,
      clocksMs,
      timeControl.incrementSeconds,
      flipLocalEachTurn,
      analyzeLastEnabled,
      analysisPermitted,
      policyContext,
      triggerSoundForMove,
      showToast,
    ],
  );

  // Android TV D-pad & Keyboard Remote Navigation
  useEffect(() => {
    if (!isTvMode || showBlueprint || showApkSlides || showEndModal) return;
    if (status !== 'active' && !(status === 'ended' && isPostGameReview)) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      const flipped = orientation === 'b';
      const fileIdx = focusedSquare.charCodeAt(0) - 97;
      const rankNum = Number(focusedSquare[1]); // 1..8

      const moveCursor = (df: number, dr: number) => {
        const nextFile = Math.max(0, Math.min(7, fileIdx + (flipped ? -df : df)));
        const nextRank = Math.max(1, Math.min(8, rankNum + (flipped ? -dr : dr)));
        const sq = `${FILES[nextFile]}${nextRank}`;
        if (sq !== focusedSquare) {
          setFocusedSquare(sq);
          playFocusTickSound();
        }
      };

      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          moveCursor(0, 1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          moveCursor(0, -1);
          break;
        case 'ArrowLeft':
          e.preventDefault();
          moveCursor(-1, 0);
          break;
        case 'ArrowRight':
          e.preventDefault();
          moveCursor(1, 0);
          break;
        case 'Enter':
        case ' ': {
          if (status !== 'active' || reviewPly !== null) return;
          e.preventDefault();
          const chess = new Chess(fen);
          const piece = chess.get(focusedSquare as Square);

          if (!selectedSquare) {
            if (piece) {
              const canPick =
                mode === 'local'
                  ? piece.color === chess.turn()
                  : piece.color === playerColor && chess.turn() === playerColor;
              if (canPick) {
                setSelectedSquare(focusedSquare);
                playFocusTickSound();
              }
            }
          } else if (selectedSquare === focusedSquare) {
            setSelectedSquare(null);
          } else {
            const legalMoves = chess.moves({ square: selectedSquare as Square, verbose: true });
            const matched = legalMoves.filter((m) => m.to === focusedSquare);
            if (matched.length > 0) {
              const promo: PromotionPiece | undefined = matched.some((m) => Boolean(m.promotion))
                ? 'q'
                : undefined;
              handleAttemptMove(selectedSquare, focusedSquare, promo);
              setSelectedSquare(null);
            } else if (piece && piece.color === chess.turn()) {
              setSelectedSquare(focusedSquare);
            } else {
              setSelectedSquare(null);
            }
          }
          break;
        }
        case 'Escape':
        case 'Backspace':
          if (selectedSquare) {
            e.preventDefault();
            setSelectedSquare(null);
          }
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isTvMode,
    showBlueprint,
    showApkSlides,
    showEndModal,
    status,
    isPostGameReview,
    orientation,
    focusedSquare,
    selectedSquare,
    fen,
    mode,
    playerColor,
    reviewPly,
    handleAttemptMove,
  ]);

  // Setup Actions
  const startComputerGame = (opts: {
    difficulty: DifficultyLevel;
    side: PlayerColor | 'random';
    timeControl: TimeControlOption;
  }) => {
    closeWebSocket();
    const chosenSide: PlayerColor =
      opts.side === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : opts.side;
    setMode('computer');
    setDifficulty(opts.difficulty);
    setPlayerColor(chosenSide);
    setOrientation(chosenSide);
    setTimeControl(opts.timeControl);
    setClocksMs(
      opts.timeControl.initialSeconds
        ? { w: opts.timeControl.initialSeconds * 1000, b: opts.timeControl.initialSeconds * 1000 }
        : null,
    );
    setFen(START_FEN);
    setMoves([]);
    setLastMove(null);
    setResult(null);
    setReviewPly(null);
    setIsPostGameReview(false);
    setShowEndModal(false);
    setHintSuggestion(null);
    setLastAnalysis(null);
    setShowBestMove(false);
    setRoomState(null);
    setStatus('active');
    setFocusedSquare(chosenSide === 'w' ? 'e2' : 'e7');
  };

  const startLocalGame = (opts: { timeControl: TimeControlOption; flipEachTurn: boolean }) => {
    closeWebSocket();
    setMode('local');
    setPlayerColor('w');
    setOrientation('w');
    setFlipLocalEachTurn(opts.flipEachTurn);
    setTimeControl(opts.timeControl);
    setClocksMs(
      opts.timeControl.initialSeconds
        ? { w: opts.timeControl.initialSeconds * 1000, b: opts.timeControl.initialSeconds * 1000 }
        : null,
    );
    setFen(START_FEN);
    setMoves([]);
    setLastMove(null);
    setResult(null);
    setReviewPly(null);
    setIsPostGameReview(false);
    setShowEndModal(false);
    setHintSuggestion(null);
    setLastAnalysis(null);
    setShowBestMove(false);
    setRoomState(null);
    setStatus('active');
    setFocusedSquare('e2');
  };

  const createFriendRoom = async (opts: {
    hostColor: PlayerColor | 'random';
    timeControl: TimeControlOption;
    hostName: string;
  }) => {
    setSetupBusy(true);
    setSetupError(null);
    closeWebSocket();

    const enterRoomAsHost = (room: PublicRoomState, role: PlayerColor, token: string) => {
      saveSeatToken(room.code, token);
      setMode('friend');
      setMyRole(role);
      setMyToken(token);
      setPlayerColor(role);
      setOrientation(role);
      setIsPostGameReview(false);
      setShowBestMove(false);
      setHintSuggestion(null);
      setLastAnalysis(null);
      setReviewPly(null);
      setShowEndModal(false);
      prevMovesLenRef.current = 0;
      prevStatusRef.current = room.status;
      applyRoomState(room);
    };

    try {
      // 1) Primary: Global serverless PeerJS room (works identically across Vercel, APK, phones, PC & TV — no login, no 404!)
      let p2pErr: unknown = null;
      try {
        const host = new P2PRoomHost({
          hostColor: opts.hostColor,
          timeControl: opts.timeControl,
          hostName: opts.hostName,
          onMessage: handleServerMessage,
        });
        p2pHostRef.current = host;
        const room = await host.start();
        activeRoomCodeRef.current = room.code;
        setWsConnected(true);
        enterRoomAsHost(room, host.hostColor, host.hostToken);
        return;
      } catch (err) {
        p2pErr = err;
        closeWebSocket();
      }

      // 2) Fallback: Try Express backend if running locally/full-stack
      try {
        const controller = new AbortController();
        const tid = window.setTimeout(() => controller.abort(), 2000);
        const res = await fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            timeControlId: opts.timeControl.id,
            hostColor: opts.hostColor,
            hostName: opts.hostName,
          }),
          signal: controller.signal,
        });
        window.clearTimeout(tid);
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = (await res.json()) as {
            room: PublicRoomState;
            role: PlayerColor;
            playerToken: string;
          };
          enterRoomAsHost(data.room, data.role, data.playerToken);
          connectToRoomSocket(data.room.code, data.playerToken, opts.hostName);
          return;
        }
      } catch {
        // ignore fallback error, show primary error below
      }

      throw p2pErr instanceof Error ? p2pErr : new Error('Unable to create room.');
    } catch (err) {
      closeWebSocket();
      setSetupError(err instanceof Error ? err.message : 'Unable to create room.');
    } finally {
      setSetupBusy(false);
    }
  };

  const joinFriendRoom = async (rawCode: string, name: string) => {
    const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    setSetupBusy(true);
    setSetupError(null);
    closeWebSocket();

    const prepareJoinState = () => {
      setMode('friend');
      setIsPostGameReview(false);
      setShowBestMove(false);
      setHintSuggestion(null);
      setLastAnalysis(null);
      setReviewPly(null);
      setShowEndModal(false);
      prevMovesLenRef.current = 0;
      prevStatusRef.current = 'waiting';
    };

    try {
      // 1) Primary: Connect directly via global PeerJS room
      let p2pErr: unknown = null;
      try {
        prepareJoinState();
        const client = new P2PRoomClient({
          onMessage: handleServerMessage,
          onClose: () => {
            setWsConnected(false);
            showToast('Host disconnected from the room.');
          },
        });
        p2pClientRef.current = client;
        activeRoomCodeRef.current = code;
        await client.connect(code, getSavedSeatToken(code), name);
        setWsConnected(true);
        return;
      } catch (err) {
        p2pErr = err;
        closeWebSocket();
      }

      // 2) Fallback: Check Express backend server if running
      try {
        const controller = new AbortController();
        const tid = window.setTimeout(() => controller.abort(), 2000);
        const res = await fetch(`/api/rooms/${code}`, { signal: controller.signal });
        window.clearTimeout(tid);
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          prepareJoinState();
          connectToRoomSocket(code, getSavedSeatToken(code), name);
          return;
        }
      } catch {
        // ignore fallback error
      }

      throw p2pErr instanceof Error ? p2pErr : new Error(`Room ${code} was not found.`);
    } catch (err) {
      closeWebSocket();
      setSetupError(err instanceof Error ? err.message : `Room ${code} was not found.`);
    } finally {
      setSetupBusy(false);
    }
  };

  const returnToLobby = () => {
    closeWebSocket();
    setStatus('setup');
    setIsPostGameReview(false);
    setShowEndModal(false);
    setReviewPly(null);
    setHintSuggestion(null);
    setLastAnalysis(null);
    setShowBestMove(false);
    setRoomState(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  };

  const handleUndo = () => {
    if (mode !== 'computer' || status !== 'active' || moves.length === 0) return;
    const stepsBack = liveChess.turn() === playerColor && moves.length >= 2 ? 2 : 1;
    const nextMoves = moves.slice(0, Math.max(0, moves.length - stepsBack));
    const targetFen = nextMoves.length > 0 ? nextMoves[nextMoves.length - 1].fenAfter : START_FEN;
    const targetLast =
      nextMoves.length > 0
        ? { from: nextMoves[nextMoves.length - 1].from, to: nextMoves[nextMoves.length - 1].to }
        : null;
    setMoves(nextMoves);
    setFen(targetFen);
    setLastMove(targetLast);
    setHintSuggestion(null);
    setLastAnalysis(null);
    setSelectedSquare(null);
  };

  const handleResign = () => {
    if (status !== 'active') return;
    if (mode === 'friend') {
      if (roomState && myToken) {
        sendRoomMessage({ type: 'game:resign', code: roomState.code, playerToken: myToken });
      }
      return;
    }
    const loser = mode === 'computer' ? playerColor : (liveChess.turn() as PlayerColor);
    setStatus('ended');
    setResult({ winner: loser === 'w' ? 'b' : 'w', reason: 'resignation' });
    setShowEndModal(true);
    playGameEndSound();
  };

  const handleDrawOfferOrAccept = (accept?: boolean) => {
    if (mode !== 'friend' || !roomState || !myToken) return;
    if (roomState.drawOfferBy && roomState.drawOfferBy !== myRole) {
      sendRoomMessage({
        type: 'draw:respond',
        code: roomState.code,
        playerToken: myToken,
        accept: accept ?? true,
      });
    } else {
      sendRoomMessage({ type: 'draw:offer', code: roomState.code, playerToken: myToken });
      showToast('Draw offer sent.');
    }
  };

  const handleRematch = () => {
    if (mode === 'friend') {
      if (roomState && myToken) {
        sendRoomMessage({
          type: 'rematch:vote',
          code: roomState.code,
          playerToken: myToken,
          accept: true,
        });
      }
      return;
    }
    if (mode === 'computer') {
      startComputerGame({ difficulty, side: playerColor === 'w' ? 'b' : 'w', timeControl });
    } else {
      startLocalGame({ timeControl, flipEachTurn: flipLocalEachTurn });
    }
  };

  const allowedBoardControl: PlayerColor | 'both' | 'none' = useMemo(() => {
    if (status !== 'active' || reviewPly !== null) return 'none';
    if (mode === 'local') return 'both';
    if (mode === 'friend') return myRole === 'spectator' ? 'none' : myRole;
    return playerColor;
  }, [status, reviewPly, mode, myRole, playerColor]);

  // Paired move rows for clean SAN notation table
  const movePairs = useMemo(() => {
    const rows: Array<{ num: number; white?: MoveRecord; black?: MoveRecord }> = [];
    for (let i = 0; i < moves.length; i += 2) {
      rows.push({
        num: Math.floor(i / 2) + 1,
        white: moves[i],
        black: moves[i + 1],
      });
    }
    return rows;
  }, [moves]);

  const topColor: PlayerColor = orientation === 'w' ? 'b' : 'w';
  const bottomColor: PlayerColor = orientation;

  const getPlayerLabel = (color: PlayerColor) => {
    if (mode === 'friend' && roomState) {
      const slot = roomState.players[color];
      return slot?.name || (color === 'w' ? 'White' : 'Black');
    }
    if (mode === 'computer') {
      const meta = DIFFICULTY_META[difficulty];
      return color === playerColor ? 'You' : `AI · ${meta.label} (${meta.rating})`;
    }
    return color === 'w' ? 'White' : 'Black';
  };

  const getCapturedFor = (color: PlayerColor) =>
    color === 'w' ? captured.capturedByWhite : captured.capturedByBlack;

  const getAdvantageFor = (color: PlayerColor) => {
    const adv = color === 'w' ? captured.materialDiff : -captured.materialDiff;
    return adv > 0 ? `+${adv}` : '';
  };

  const cycleTheme = () => {
    const idx = BOARD_THEMES.indexOf(boardTheme);
    setBoardTheme(BOARD_THEMES[(idx + 1) % BOARD_THEMES.length]);
  };

  const incomingDrawOffer =
    mode === 'friend' && roomState?.drawOfferBy && roomState.drawOfferBy !== myRole;

  const rematchStatus =
    mode === 'friend' && roomState && (myRole === 'w' || myRole === 'b')
      ? {
          myVote: roomState.rematchVotes[myRole],
          opponentVote: roomState.rematchVotes[myRole === 'w' ? 'b' : 'w'],
        }
      : null;

  // Compute generous full-screen pixel board size (works on every Android TV WebView)
  const isSideBySide = viewport.w >= 768;
  const isPlayingFullScreen = status === 'active' || status === 'ended';
  const sidebarWidth = viewport.w >= 1024 ? 252 : 228;
  const evalBarReserve = isSideBySide && evalPermitted && showEvalBar ? 28 : 0;
  const reservedVertical = isSideBySide ? 20 : 184;
  const reservedHorizontal = isSideBySide ? sidebarWidth + evalBarReserve + 44 : 24;
  const boardMaxPx = Math.round(
    Math.max(
      240,
      Math.min(960, viewport.h - reservedVertical, viewport.w - reservedHorizontal),
    ),
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#14171B] text-[#F1ECE2] overflow-x-hidden">
      {/* Clean 3-Zone Top Bar (hidden during full-screen active/ended play) */}
      {!isPlayingFullScreen && (
      <header className="w-full border-b border-white/8 bg-[#14171B]/95 backdrop-blur-sm sticky top-0 z-30 pt-safe">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-13 flex items-center justify-between gap-6 sm:gap-8">
          <button
            type="button"
            onClick={returnToLobby}
            className="font-display text-lg sm:text-xl font-semibold tracking-tight text-[#F1ECE2] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451] rounded"
          >
            Crownline
          </button>

          <nav className="flex items-center gap-5 sm:gap-7 text-xs sm:text-sm font-medium text-[#9AA0A6]">
            <button
              type="button"
              onClick={() => {
                if (status !== 'setup') returnToLobby();
              }}
              className={`hover:text-[#F1ECE2] transition-colors whitespace-nowrap shrink-0 ${
                status === 'setup' ? 'text-[#F1ECE2]' : ''
              }`}
            >
              Play
            </button>
            <button
              type="button"
              onClick={() => setIsTvMode((v) => !v)}
              className={`hover:text-[#F1ECE2] transition-colors whitespace-nowrap shrink-0 ${
                isTvMode ? 'text-[#F0C451]' : ''
              }`}
            >
              TV Mode
            </button>
            <button
              type="button"
              onClick={() => setShowApkSlides(true)}
              className="hover:text-[#F1ECE2] transition-colors whitespace-nowrap shrink-0"
            >
              APK Guide
            </button>
            <button
              type="button"
              onClick={() => setShowBlueprint(true)}
              className="hover:text-[#F1ECE2] transition-colors whitespace-nowrap shrink-0"
            >
              Flutter Kit
            </button>
          </nav>

          <button
            type="button"
            onClick={returnToLobby}
            className="px-4 py-2 rounded-lg bg-[#D4A34A] hover:bg-[#DFB25E] text-[#14171B] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451]"
          >
            New Game
          </button>
        </div>
      </header>
      )}

      {/* Main Content */}
      <main className="flex-1 flex flex-col">
        {status === 'setup' && (
          <GameSetupView
            isTvMode={isTvMode}
            initialJoinCode={initialRoomParam}
            onStartComputer={startComputerGame}
            onCreateFriendRoom={createFriendRoom}
            onJoinFriendRoom={joinFriendRoom}
            onStartLocal={startLocalGame}
            busy={setupBusy}
            errorMessage={setupError}
          />
        )}

        {status === 'waiting' && roomState && (
          <MultiplayerLobby
            roomCode={roomState.code}
            hostColor={myRole === 'b' ? 'b' : 'w'}
            isTvMode={isTvMode}
            onCancel={returnToLobby}
          />
        )}

        {(status === 'active' || status === 'ended') && (
          <div className="flex-1 w-full min-h-screen flex items-center justify-center px-2 sm:px-3 py-2 pt-safe pb-safe">
            <div className="w-full max-w-[1400px] flex flex-col md:flex-row items-center justify-center gap-2.5 md:gap-4">
              {/* Left: Full-Screen Maximum Chessboard */}
              <div className="w-full flex flex-col items-center md:flex-1 min-w-0">
                <div
                  className="w-full flex flex-col gap-1.5"
                  style={{ maxWidth: `${boardMaxPx}px` }}
                >
                  {/* Mobile-only Slim Back + TV Bar */}
                  <div className="flex md:hidden items-center justify-between gap-2 px-0.5">
                    <button
                      type="button"
                      onClick={returnToLobby}
                      className="h-7 px-2.5 rounded-md bg-[#1B1F25] border border-white/10 text-[11px] font-medium text-[#CFCAC0] flex items-center gap-1"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      <span>Lobby</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsTvMode((v) => !v)}
                      className={`h-7 px-2.5 rounded-md bg-[#1B1F25] border border-white/10 text-[11px] font-medium flex items-center gap-1 ${
                        isTvMode ? 'text-[#F0C451] border-[#D4A34A]/40' : 'text-[#9AA0A6]'
                      }`}
                    >
                      <Tv className="w-3 h-3" />
                      <span>TV</span>
                    </button>
                  </div>

                  {/* Mobile-only Top Player Strip */}
                  <div className="flex md:hidden items-center justify-between gap-2 px-0.5">
                    <div className="min-w-0">
                      <div className="font-semibold text-xs text-[#F1ECE2] truncate">
                        {getPlayerLabel(topColor)}
                      </div>
                      <div className="text-[10px] text-[#9AA0A6]">
                        {mode === 'friend' && roomState
                          ? roomState.players[topColor]?.connected
                            ? 'Connected'
                            : 'Reconnecting'
                          : mode === 'computer' && engineThinking && topColor !== playerColor
                            ? 'Thinking…'
                            : topColor === 'w'
                              ? 'White'
                              : 'Black'}
                      </div>
                    </div>
                    {clocksMs && (
                      <div
                        className={`font-mono-tabular font-semibold px-2.5 py-0.5 rounded-md text-xs min-w-[60px] text-center ${
                          liveChess.turn() === topColor && status === 'active'
                            ? 'bg-[#F1ECE2] text-[#14171B]'
                            : 'bg-[#1B1F25] text-[#9AA0A6] border border-white/8'
                        }`}
                      >
                        {formatClock(clocksMs[topColor])}
                      </div>
                    )}
                  </div>

                  {/* Board + Optional Eval Bar */}
                  <div className="flex items-stretch gap-2 w-full">
                    {evalPermitted && showEvalBar && (
                      <EvalBar
                        scoreCp={evalScore.scoreCp}
                        mateIn={evalScore.mateIn}
                        flipped={orientation === 'b'}
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <Board
                        fen={displayedFen}
                        orientation={orientation}
                        theme={boardTheme}
                        lastMove={displayedLastMove}
                        interactive={status === 'active' && reviewPly === null}
                        allowedColor={allowedBoardControl}
                        hintArrow={hintsPermitted ? hintSuggestion : null}
                        focusedSquare={isTvMode ? focusedSquare : null}
                        isTvMode={isTvMode}
                        onAttemptMove={handleAttemptMove}
                        onSquareFocus={setFocusedSquare}
                        externalSelected={selectedSquare}
                        onSelectChange={setSelectedSquare}
                      />
                    </div>
                  </div>

                  {/* Mobile-only Bottom Player Strip */}
                  <div className="flex md:hidden items-center justify-between gap-2 px-0.5">
                    <div className="min-w-0">
                      <div className="font-semibold text-xs text-[#F1ECE2] truncate">
                        {getPlayerLabel(bottomColor)}
                      </div>
                      <div className="text-[10px] text-[#D4A34A]">
                        {liveChess.turn() === bottomColor && status === 'active'
                          ? 'Your turn'
                          : bottomColor === 'w'
                            ? 'White'
                            : 'Black'}
                      </div>
                    </div>
                    {clocksMs && (
                      <div
                        className={`font-mono-tabular font-semibold px-2.5 py-0.5 rounded-md text-xs min-w-[60px] text-center ${
                          liveChess.turn() === bottomColor && status === 'active'
                            ? 'bg-[#F1ECE2] text-[#14171B]'
                            : 'bg-[#1B1F25] text-[#9AA0A6] border border-white/8'
                        }`}
                      >
                        {formatClock(clocksMs[bottomColor])}
                      </div>
                    )}
                  </div>

                  {/* Incoming Draw Offer Bar (Multiplayer) */}
                  {incomingDrawOffer && (
                    <div className="mt-1 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#22272E] border border-[#D4A34A]/50">
                      <span className="text-xs text-[#F1ECE2]">Opponent offered a draw</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDrawOfferOrAccept(true)}
                          className="px-2.5 py-1 rounded-md bg-[#D4A34A] text-[#14171B] text-[11px] font-semibold"
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDrawOfferOrAccept(false)}
                          className="px-2.5 py-1 rounded-md bg-white/10 text-[#F1ECE2] text-[11px] font-medium"
                        >
                          Decline
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Right Sidebar: Slim, Compact Help Tools */}
              <div className="w-full md:w-[228px] lg:w-[252px] shrink-0 flex flex-col gap-2">
                {/* Desktop / TV Slim Back + TV Toggle Row */}
                <div className="hidden md:flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={returnToLobby}
                    className="h-8 px-2.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border border-white/10 text-[11px] font-medium text-[#E2DDD2] flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                    <span>Lobby</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsTvMode((v) => !v)}
                    className={`h-8 px-2.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      isTvMode
                        ? 'border-[#D4A34A]/50 text-[#F0C451]'
                        : 'border-white/10 text-[#9AA0A6]'
                    }`}
                  >
                    <Tv className="w-3.5 h-3.5 shrink-0" />
                    <span>{isTvMode ? 'TV On' : 'TV'}</span>
                  </button>
                </div>

                {/* Desktop / TV Compact Player Matchup Card */}
                <div className="hidden md:flex flex-col rounded-lg bg-[#1B1F25] border border-white/10 divide-y divide-white/8 overflow-hidden">
                  {([topColor, bottomColor] as PlayerColor[]).map((color) => {
                    const isTurn = liveChess.turn() === color && status === 'active';
                    const capPieces = getCapturedFor(color);
                    const adv = getAdvantageFor(color);
                    return (
                      <div
                        key={color}
                        className={`px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                          isTurn ? 'bg-[#22272E]' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-[#F1ECE2] truncate leading-tight">
                            {getPlayerLabel(color)}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#9AA0A6] leading-tight min-h-[14px]">
                            <span className={isTurn ? 'text-[#D4A34A] font-medium' : ''}>
                              {mode === 'computer' && engineThinking && color !== playerColor
                                ? 'Thinking…'
                                : isTurn
                                  ? 'To move'
                                  : color === 'w'
                                    ? 'White'
                                    : 'Black'}
                            </span>
                            {capPieces.length > 0 && (
                              <span className="flex items-center -space-x-1">
                                {capPieces.slice(0, 6).map((p, idx) => (
                                  <ChessPiece
                                    key={`${p}-${idx}`}
                                    type={p}
                                    color={color === 'w' ? 'b' : 'w'}
                                    className="w-3 h-3 opacity-90"
                                  />
                                ))}
                              </span>
                            )}
                            {adv && <span className="font-mono-tabular text-[#CFCAC0]">{adv}</span>}
                          </div>
                        </div>

                        {clocksMs && (
                          <div
                            className={`font-mono-tabular font-semibold px-2 py-1 rounded-md text-xs min-w-[54px] text-center shrink-0 ${
                              isTurn
                                ? 'bg-[#F1ECE2] text-[#14171B]'
                                : 'bg-[#14171B] text-[#9AA0A6] border border-white/8'
                            }`}
                          >
                            {formatClock(clocksMs[color])}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Compact Board Utility Controls */}
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                    className="h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border border-white/8 text-[11px] text-[#CFCAC0] flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                  >
                    <FlipVertical2 className="w-3 h-3 shrink-0" />
                    <span>Flip</span>
                  </button>
                  <button
                    type="button"
                    onClick={cycleTheme}
                    className="h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border border-white/8 text-[11px] text-[#CFCAC0] flex items-center justify-center gap-1 capitalize transition-colors whitespace-nowrap"
                  >
                    <Palette className="w-3 h-3 shrink-0" />
                    <span>{boardTheme}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoundOn((s) => !s)}
                    className="h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border border-white/8 text-[11px] text-[#CFCAC0] flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                  >
                    {soundOn ? <Volume2 className="w-3 h-3 shrink-0" /> : <VolumeX className="w-3 h-3 shrink-0" />}
                    <span>{soundOn ? 'Sound' : 'Muted'}</span>
                  </button>

                  {status === 'active' && mode === 'computer' && (
                    <button
                      type="button"
                      onClick={handleUndo}
                      disabled={moves.length === 0}
                      className="h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] disabled:opacity-40 border border-white/8 text-[11px] text-[#CFCAC0] flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <Undo2 className="w-3 h-3 shrink-0" />
                      <span>Undo</span>
                    </button>
                  )}

                  {status === 'active' && mode === 'friend' && myRole !== 'spectator' && (
                    <button
                      type="button"
                      onClick={() => handleDrawOfferOrAccept()}
                      className="h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#252B33] border border-white/8 text-[11px] text-[#CFCAC0] flex items-center justify-center gap-1 transition-colors whitespace-nowrap"
                    >
                      <Handshake className="w-3 h-3 shrink-0" />
                      <span>Draw</span>
                    </button>
                  )}

                  {status === 'active' && myRole !== 'spectator' && (
                    <button
                      type="button"
                      onClick={handleResign}
                      className={`h-8 px-1.5 rounded-lg bg-[#1B1F25] hover:bg-[#3A2224] border border-white/8 text-[11px] text-[#E5989B] flex items-center justify-center gap-1 transition-colors whitespace-nowrap ${
                        mode === 'local' ? 'col-span-3' : 'col-span-2'
                      }`}
                    >
                      <Flag className="w-3 h-3 shrink-0" />
                      <span>Resign</span>
                    </button>
                  )}
                </div>

                {/* Fair-Play Shield Banner (Active Friend Match) — strictly NO hints or eval */}
                {mode === 'friend' && status === 'active' && (
                  <div className="rounded-lg bg-[#1B1F25] border border-white/10 p-2.5 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#D4A34A] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#F1ECE2]">
                        Fair Play · {roomState?.code}
                      </div>
                      <p className="text-[11px] text-[#9AA0A6] mt-0.5 leading-snug">
                        Hints and eval bar are disabled until the match ends.
                      </p>
                      <div className="mt-1 text-[10px] font-mono-tabular text-[#9AA0A6]">
                        {wsConnected ? 'Live sync' : 'Reconnecting…'} ·{' '}
                        {myRole === 'spectator' ? 'Spectating' : `Playing ${myRole === 'w' ? 'White' : 'Black'}`}
                      </div>
                    </div>
                  </div>
                )}

                {/* Compact Coach Panel (ONLY rendered when allowed by HintPolicyGuard) */}
                {hintsPermitted && (
                  <div className="rounded-lg bg-[#1B1F25] border border-white/10 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold text-[#F1ECE2]">
                        {isPostGameReview ? 'Post-game review' : 'Coach'}
                      </h2>
                      <button
                        type="button"
                        onClick={() => setShowEvalBar((v) => !v)}
                        className="text-[11px] text-[#9AA0A6] hover:text-[#F1ECE2] transition-colors"
                      >
                        Eval: {showEvalBar ? 'On' : 'Off'}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowBestMove((v) => !v)}
                      className={`w-full h-8 rounded-md text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors border ${
                        showBestMove
                          ? 'bg-[#10B981]/15 border-[#10B981]/50 text-[#6EE7B7]'
                          : 'bg-[#252B33] hover:bg-[#2F3640] border-white/10 text-[#F1ECE2]'
                      }`}
                    >
                      <Lightbulb className="w-3.5 h-3.5" />
                      <span>{showBestMove ? 'Hide best move' : 'Show best move'}</span>
                    </button>

                    {showBestMove && hintSuggestion && (
                      <div className="rounded-md bg-[#14171B] border border-white/8 p-2 text-[11px] leading-snug">
                        <div className="flex items-center justify-between mb-0.5">
                          <span className="font-mono-tabular font-semibold text-[#6EE7B7]">
                            Best: {hintSuggestion.san}
                          </span>
                          <span className="font-mono-tabular text-[10px] text-[#9AA0A6]">
                            d{hintSuggestion.depth}
                          </span>
                        </div>
                        <p className="text-[#CFCAC0]">{hintSuggestion.explanation}</p>
                        {hintSuggestion.pv.length > 1 && (
                          <div className="mt-1.5 pt-1.5 border-t border-white/6 font-mono-tabular text-[10px] text-[#9AA0A6] truncate">
                            {hintSuggestion.pv.join(' ')}
                          </div>
                        )}
                      </div>
                    )}

                    {mode === 'computer' && (
                      <div className="pt-1 border-t border-white/6 space-y-1.5">
                        <button
                          type="button"
                          onClick={() => setAnalyzeLastEnabled((v) => !v)}
                          className="w-full flex items-center justify-between text-[11px] text-[#9AA0A6] hover:text-[#F1ECE2]"
                        >
                          <span>Analyze last move</span>
                          <span className="font-mono-tabular text-[#D4A34A]">
                            {analyzeLastEnabled ? 'On' : 'Off'}
                          </span>
                        </button>

                        {analyzeLastEnabled && lastAnalysis && (
                          <div className="rounded-md bg-[#14171B] border border-white/8 p-2 text-[11px]">
                            <div className="flex items-center justify-between mb-0.5">
                              <span className="font-mono-tabular font-semibold text-[#F1ECE2]">
                                {lastAnalysis.playedSan}
                              </span>
                              <span
                                className="font-semibold"
                                style={{ color: QUALITY_LABELS[lastAnalysis.quality].color }}
                              >
                                {QUALITY_LABELS[lastAnalysis.quality].label}
                              </span>
                            </div>
                            <p className="text-[#9AA0A6] leading-snug">{lastAnalysis.summary}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Compact Move History (SAN) */}
                <div className="rounded-lg bg-[#1B1F25] border border-white/10 overflow-hidden flex flex-col">
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/8">
                    <span className="text-[11px] font-semibold text-[#C5C0B6]">Moves</span>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        aria-label="Previous move"
                        disabled={moves.length === 0 || (reviewPly !== null && reviewPly <= 0)}
                        onClick={() => {
                          setReviewPly((prev) =>
                            prev === null ? Math.max(0, moves.length - 1) : Math.max(0, prev - 1),
                          );
                        }}
                        className="w-6 h-6 rounded hover:bg-white/8 disabled:opacity-35 flex items-center justify-center text-[#C5C0B6]"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Next move"
                        disabled={reviewPly === null}
                        onClick={() => {
                          setReviewPly((prev) => {
                            if (prev === null) return null;
                            return prev + 1 >= moves.length ? null : prev + 1;
                          });
                        }}
                        className="w-6 h-6 rounded hover:bg-white/8 disabled:opacity-35 flex items-center justify-center text-[#C5C0B6]"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[160px] md:max-h-[190px] overflow-y-auto px-2 py-1.5">
                    {movePairs.length === 0 ? (
                      <div className="text-[11px] text-[#6E747C] text-center py-3">
                        No moves yet
                      </div>
                    ) : (
                      <div className="space-y-0.5 font-mono-tabular text-[11px]">
                        {movePairs.map((pair) => (
                          <div key={pair.num} className="grid grid-cols-[24px_1fr_1fr] items-center gap-0.5">
                            <span className="text-[#6E747C] text-right pr-1">{pair.num}.</span>
                            {pair.white ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setReviewPly(
                                    pair.white!.ply === moves.length ? null : pair.white!.ply,
                                  )
                                }
                                className={`text-left px-1.5 py-0.5 rounded transition-colors ${
                                  (reviewPly === null && pair.white.ply === moves.length) ||
                                  reviewPly === pair.white.ply
                                    ? 'bg-[#D4A34A]/22 text-[#F0C451] font-semibold'
                                    : 'text-[#E2DDD2] hover:bg-white/5'
                                }`}
                              >
                                {pair.white.san}
                              </button>
                            ) : (
                              <span />
                            )}
                            {pair.black ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setReviewPly(
                                    pair.black!.ply === moves.length ? null : pair.black!.ply,
                                  )
                                }
                                className={`text-left px-1.5 py-0.5 rounded transition-colors ${
                                  (reviewPly === null && pair.black.ply === moves.length) ||
                                  reviewPly === pair.black.ply
                                    ? 'bg-[#D4A34A]/22 text-[#F0C451] font-semibold'
                                    : 'text-[#E2DDD2] hover:bg-white/5'
                                }`}
                              >
                                {pair.black.san}
                              </button>
                            ) : (
                              <span />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {status === 'ended' && !showEndModal && (
                    <div className="border-t border-white/8 p-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleRematch}
                        className="flex-1 h-8 rounded-md bg-[#D4A34A] text-[#14171B] text-[11px] font-semibold flex items-center justify-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Rematch</span>
                      </button>
                      <button
                        type="button"
                        onClick={returnToLobby}
                        className="h-8 px-2.5 rounded-md bg-white/8 text-[#F1ECE2] text-[11px] font-medium"
                      >
                        Lobby
                      </button>
                    </div>
                  )}
                </div>

                {isTvMode && (
                  <div className="rounded-lg bg-[#1B1F25] border border-white/8 px-2.5 py-2 text-[10px] text-[#9AA0A6] leading-snug">
                    Arrows: move · Enter: select · Esc: cancel
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Post-Game Modal */}
      {showEndModal && result && (
        <PostGameModal
          mode={mode}
          winner={result.winner}
          reason={result.reason}
          rematchStatus={rematchStatus}
          onRematch={handleRematch}
          onReview={() => {
            setShowEndModal(false);
            setIsPostGameReview(true);
            setShowBestMove(true);
          }}
          onNewGame={returnToLobby}
        />
      )}

      {/* Flutter Blueprint & Deliverables Modal */}
      {showBlueprint && <FlutterBlueprintModal onClose={() => setShowBlueprint(false)} />}

      {/* Interactive APK Build Guide Slide Deck */}
      {showApkSlides && (
        <ApkGuideSlides
          onClose={() => setShowApkSlides(false)}
          onOpenFlutterKit={() => setShowBlueprint(true)}
        />
      )}

      {/* Offline connectivity indicator */}
      <OfflineBanner />

      {/* Subtle Transient Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#252B33] border border-white/15 text-xs sm:text-sm text-[#F1ECE2] shadow-2xl animate-subtle-pop whitespace-nowrap"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
