import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Square, type PieceSymbol, type Color } from 'chess.js';
import type { BoardTheme, EngineMoveSuggestion, PlayerColor, PromotionPiece } from '../shared/types.ts';
import { ChessPiece } from './ChessPiece.tsx';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

const BOARD_PALETTES: Record<
  BoardTheme,
  {
    light: string;
    dark: string;
    coordLight: string;
    coordDark: string;
    lastMoveLight: string;
    lastMoveDark: string;
    selectedLight: string;
    selectedDark: string;
  }
> = {
  walnut: {
    light: '#EFE4D0',
    dark: '#8C6247',
    coordLight: '#7B543B',
    coordDark: '#EFE4D0',
    lastMoveLight: '#E8CC79',
    lastMoveDark: '#B99242',
    selectedLight: '#DFBE64',
    selectedDark: '#C39A40',
  },
  forest: {
    light: '#ECEBD9',
    dark: '#56785D',
    coordLight: '#496850',
    coordDark: '#ECEBD9',
    lastMoveLight: '#E6DA7C',
    lastMoveDark: '#9CA84E',
    selectedLight: '#D8CA63',
    selectedDark: '#879B44',
  },
  slate: {
    light: '#E3E6EA',
    dark: '#5C6B7C',
    coordLight: '#4D5B6B',
    coordDark: '#E3E6EA',
    lastMoveLight: '#E5CD7F',
    lastMoveDark: '#8D8953',
    selectedLight: '#D8BE69',
    selectedDark: '#7C7A49',
  },
};

interface PendingPromotion {
  from: string;
  to: string;
  color: PlayerColor;
}

interface BoardProps {
  fen: string;
  orientation: PlayerColor;
  theme: BoardTheme;
  lastMove: { from: string; to: string } | null;
  interactive: boolean;
  /** Restrict dragging/selecting to a specific color (e.g. player's seat in Friend or Computer mode) */
  allowedColor: PlayerColor | 'both' | 'none';
  /** Best move coach arrow — MUST be null whenever fair-play policy forbids hints */
  hintArrow: EngineMoveSuggestion | null;
  /** TV D-pad focus square (e.g. 'e2') when navigating with remote/arrow keys */
  focusedSquare: string | null;
  isTvMode: boolean;
  onAttemptMove: (from: string, to: string, promotion?: PromotionPiece) => void;
  onSquareFocus?: (square: string) => void;
  /** Externally controlled selection for D-pad navigation */
  externalSelected?: string | null;
  onSelectChange?: (square: string | null) => void;
  /** Duration in ms for smooth piece slide animation (default 560ms) */
  moveAnimationMs?: number;
}

interface AnimatedPiece {
  key: string;
  toSquare: string;
  type: PieceSymbol;
  color: Color;
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
}

interface FadingCapture {
  key: string;
  type: PieceSymbol;
  color: Color;
  col: number;
  row: number;
}

function squareToCoords(square: string, flipped: boolean): { col: number; row: number } {
  const fileIdx = square.charCodeAt(0) - 97; // 0..7
  const rankIdx = 8 - Number(square[1]); // 0 (rank 8) .. 7 (rank 1)
  return flipped ? { col: 7 - fileIdx, row: 7 - rankIdx } : { col: fileIdx, row: rankIdx };
}

export function Board({
  fen,
  orientation,
  theme,
  lastMove,
  interactive,
  allowedColor,
  hintArrow,
  focusedSquare,
  isTvMode,
  onAttemptMove,
  onSquareFocus,
  externalSelected,
  onSelectChange,
  moveAnimationMs = 560,
}: BoardProps) {
  const [internalSelected, setInternalSelected] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<PendingPromotion | null>(null);
  const [animPieces, setAnimPieces] = useState<AnimatedPiece[]>([]);
  const [fadingCaptures, setFadingCaptures] = useState<FadingCapture[]>([]);
  const [animStarted, setAnimStarted] = useState(false);
  const [pulseSquare, setPulseSquare] = useState<string | null>(null);
  const prevFenRef = useRef<string>(fen);
  const lastAnimatedKeyRef = useRef<string>('');
  const justDraggedRef = useRef<string | null>(null);
  const animTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);
  const animSeqRef = useRef(0);

  const selectedSquare = externalSelected !== undefined ? externalSelected : internalSelected;
  const setSelectedSquare = (sq: string | null) => {
    if (onSelectChange) onSelectChange(sq);
    setInternalSelected(sq);
  };

  const palette = BOARD_PALETTES[theme];
  const flipped = orientation === 'b';

  const { chess, boardGrid, checkSquare } = useMemo(() => {
    const c = new Chess(fen);
    const grid = c.board();
    let kingSq: string | null = null;
    if (c.inCheck()) {
      const turnColor = c.turn();
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const p = grid[r][f];
          if (p && p.type === 'k' && p.color === turnColor) {
            kingSq = `${FILES[f]}${RANKS[r]}`;
          }
        }
      }
    }
    return { chess: c, boardGrid: grid, checkSquare: kingSq };
  }, [fen]);

  const cancelPendingAnim = () => {
    if (raf1Ref.current !== null) {
      window.cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      window.cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
  };

  // Run before browser paint (useLayoutEffect) so the piece never flashes at the destination before sliding
  useLayoutEffect(() => {
    const prevFen = prevFenRef.current;
    prevFenRef.current = fen;

    if (!lastMove) {
      lastAnimatedKeyRef.current = '';
      justDraggedRef.current = null;
      cancelPendingAnim();
      setAnimPieces([]);
      setFadingCaptures([]);
      setPulseSquare(null);
      return;
    }

    if (prevFen === fen || moveAnimationMs <= 0) {
      return;
    }

    const moveKey = `${lastMove.from}-${lastMove.to}`;
    const animKey = `${fen}|${moveKey}`;
    if (animKey === lastAnimatedKeyRef.current) {
      return;
    }
    lastAnimatedKeyRef.current = animKey;

    // Skip sliding animation when the player physically dragged the piece to the target square
    if (justDraggedRef.current === moveKey) {
      justDraggedRef.current = null;
      cancelPendingAnim();
      setAnimPieces([]);
      setFadingCaptures([]);
      setPulseSquare(null);
      return;
    }
    justDraggedRef.current = null;

    let prevChess: Chess;
    try {
      prevChess = new Chess(prevFen);
    } catch {
      return;
    }

    const movedPrev = prevChess.get(lastMove.from as Square);
    const movedNow = chess.get(lastMove.to as Square);
    if (!movedPrev || !movedNow) return;

    const seq = ++animSeqRef.current;
    const fromC = squareToCoords(lastMove.from, flipped);
    const toC = squareToCoords(lastMove.to, flipped);

    const nextAnims: AnimatedPiece[] = [
      {
        key: `${seq}-main`,
        toSquare: lastMove.to,
        type: movedNow.type,
        color: movedNow.color,
        fromCol: fromC.col,
        fromRow: fromC.row,
        toCol: toC.col,
        toRow: toC.row,
      },
    ];

    // Also animate rook smoothly on castling
    if (movedPrev.type === 'k' && Math.abs(lastMove.from.charCodeAt(0) - lastMove.to.charCodeAt(0)) === 2) {
      const rank = lastMove.from[1];
      const isKingside = lastMove.to[0] === 'g';
      const rookFrom = `${isKingside ? 'h' : 'a'}${rank}`;
      const rookTo = `${isKingside ? 'f' : 'd'}${rank}`;
      const rookNow = chess.get(rookTo as Square);
      if (rookNow) {
        const rFromC = squareToCoords(rookFrom, flipped);
        const rToC = squareToCoords(rookTo, flipped);
        nextAnims.push({
          key: `${seq}-rook`,
          toSquare: rookTo,
          type: rookNow.type,
          color: rookNow.color,
          fromCol: rFromC.col,
          fromRow: rFromC.row,
          toCol: rToC.col,
          toRow: rToC.row,
        });
      }
    }

    // Fade out captured piece (normal capture or en passant)
    const nextFades: FadingCapture[] = [];
    const capturedTarget = prevChess.get(lastMove.to as Square);
    if (capturedTarget) {
      nextFades.push({
        key: `${seq}-cap`,
        type: capturedTarget.type,
        color: capturedTarget.color,
        col: toC.col,
        row: toC.row,
      });
    } else if (movedPrev.type === 'p' && lastMove.from[0] !== lastMove.to[0]) {
      // En passant captured pawn sits on destination file, origin rank
      const epSq = `${lastMove.to[0]}${lastMove.from[1]}` as Square;
      const epPiece = prevChess.get(epSq);
      if (epPiece) {
        const epC = squareToCoords(epSq, flipped);
        nextFades.push({
          key: `${seq}-ep`,
          type: epPiece.type,
          color: epPiece.color,
          col: epC.col,
          row: epC.row,
        });
      }
    }

    cancelPendingAnim();
    setAnimStarted(false);
    setAnimPieces(nextAnims);
    setFadingCaptures(nextFades);
    setPulseSquare(lastMove.to);

    raf1Ref.current = window.requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = window.requestAnimationFrame(() => {
        raf2Ref.current = null;
        setAnimStarted(true);
      });
      animTimerRef.current = window.setTimeout(() => {
        animTimerRef.current = null;
        setAnimPieces([]);
        setFadingCaptures([]);
        setPulseSquare(null);
      }, moveAnimationMs + 60);
    });
  }, [fen, lastMove?.from, lastMove?.to, flipped, chess, moveAnimationMs]);

  useEffect(() => {
    return () => {
      cancelPendingAnim();
    };
  }, []);

  const hiddenAnimatedSquares = useMemo(
    () => new Set(animPieces.map((a) => a.toSquare)),
    [animPieces],
  );

  const legalTargets = useMemo(() => {
    const map = new Map<string, { isCapture: boolean; isPromotion: boolean }>();
    if (!selectedSquare) return map;
    const moves = chess.moves({ square: selectedSquare as Square, verbose: true });
    for (const m of moves) {
      map.set(m.to, {
        isCapture: Boolean(m.captured),
        isPromotion: Boolean(m.promotion),
      });
    }
    return map;
  }, [chess, selectedSquare]);

  const canControlPiece = (pieceColor: Color): boolean => {
    if (!interactive) return false;
    if (allowedColor === 'none') return false;
    if (allowedColor === 'both') return pieceColor === chess.turn();
    return pieceColor === allowedColor && chess.turn() === allowedColor;
  };

  const executeOrPromote = (from: string, to: string) => {
    const legalMoves = chess.moves({ square: from as Square, verbose: true });
    const match = legalMoves.filter((m) => m.to === to);
    if (match.length === 0) {
      setSelectedSquare(null);
      return;
    }
    if (match.some((m) => Boolean(m.promotion))) {
      const piece = chess.get(from as Square);
      setPendingPromotion({
        from,
        to,
        color: (piece?.color ?? chess.turn()) as PlayerColor,
      });
      return;
    }
    setSelectedSquare(null);
    onAttemptMove(from, to);
  };

  const handleSquareClick = (sq: string, piece: { type: PieceSymbol; color: Color } | null) => {
    if (onSquareFocus) onSquareFocus(sq);
    if (!interactive) return;

    if (selectedSquare === sq) {
      setSelectedSquare(null);
      return;
    }

    if (selectedSquare && legalTargets.has(sq)) {
      executeOrPromote(selectedSquare, sq);
      return;
    }

    if (piece && canControlPiece(piece.color)) {
      setSelectedSquare(sq);
    } else {
      setSelectedSquare(null);
    }
  };

  const handleDragStart = (e: React.DragEvent, sq: string, piece: { color: Color }) => {
    if (!canControlPiece(piece.color)) {
      e.preventDefault();
      return;
    }
    setDragFrom(sq);
    setSelectedSquare(sq);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', sq);
  };

  const handleDrop = (e: React.DragEvent, targetSq: string) => {
    e.preventDefault();
    const fromSq = dragFrom || e.dataTransfer.getData('text/plain');
    setDragFrom(null);
    setDragOver(null);
    if (!fromSq || fromSq === targetSq || !interactive) return;
    justDraggedRef.current = `${fromSq}-${targetSq}`;
    executeOrPromote(fromSq, targetSq);
  };

  const orderedRanks = flipped ? [...RANKS].reverse() : RANKS;
  const orderedFiles = flipped ? [...FILES].reverse() : FILES;

  // Arrow coordinates inside an 8x8 SVG viewBox
  const arrowPoints = useMemo(() => {
    if (!hintArrow) return null;
    const from = squareToCoords(hintArrow.from, flipped);
    const to = squareToCoords(hintArrow.to, flipped);
    const x1 = from.col + 0.5;
    const y1 = from.row + 0.5;
    const x2 = to.col + 0.5;
    const y2 = to.row + 0.5;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    // Shorten tip slightly so arrowhead sits cleanly inside target square
    const endX = x2 - (dx / len) * 0.16;
    const endY = y2 - (dy / len) * 0.16;
    return { x1, y1, endX, endY };
  }, [hintArrow, flipped]);

  return (
    <div
      className="relative w-full select-none rounded-lg overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.48)] ring-1 ring-white/10"
      style={{ width: '100%', paddingBottom: '100%', height: 0 }}
    >
      <div
        className="absolute inset-0 grid grid-cols-8 grid-rows-8 w-full h-full touch-manipulation"
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          display: 'grid',
          gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
        }}
      >
        {orderedRanks.map((rank, displayRow) =>
          orderedFiles.map((file, displayCol) => {
            const sq = `${file}${rank}`;
            const boardRow = 8 - Number(rank);
            const boardCol = file.charCodeAt(0) - 97;
            const piece = boardGrid[boardRow][boardCol];
            const isLight = (boardRow + boardCol) % 2 === 0;

            const isLastMove = lastMove?.from === sq || lastMove?.to === sq;
            const isSelected = selectedSquare === sq;
            const isCheck = checkSquare === sq;
            const isFocused = focusedSquare === sq;
            const isDragTarget = dragOver === sq;
            const legal = legalTargets.get(sq);
            const isHintSquare = hintArrow && (hintArrow.from === sq || hintArrow.to === sq);

            let bg = isLight ? palette.light : palette.dark;
            if (isLastMove) bg = isLight ? palette.lastMoveLight : palette.lastMoveDark;
            if (isSelected) bg = isLight ? palette.selectedLight : palette.selectedDark;

            const coordColor = isLight ? palette.coordLight : palette.coordDark;

            return (
              <button
                key={sq}
                type="button"
                data-square={sq}
                aria-label={`${sq}${piece ? ` ${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}` : ''}`}
                onClick={() => handleSquareClick(sq, piece)}
                onDragOver={(e) => {
                  if (!interactive || !dragFrom) return;
                  e.preventDefault();
                  if (dragOver !== sq) setDragOver(sq);
                }}
                onDragLeave={() => {
                  if (dragOver === sq) setDragOver(null);
                }}
                onDrop={(e) => handleDrop(e, sq)}
                style={{ backgroundColor: bg }}
                className={`relative flex items-center justify-center w-full h-full p-0 border-0 focus:outline-none transition-[transform,filter] duration-100 ${
                  isFocused && isTvMode ? 'board-focus-square z-20' : ''
                } ${isDragTarget ? 'ring-inset ring-4 ring-white/70' : ''}`}
              >
                {/* Check radial highlight */}
                {isCheck && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(220,38,38,0.85) 0%, rgba(185,28,28,0.5) 55%, rgba(127,29,29,0) 80%)',
                    }}
                  />
                )}

                {/* Subtle coach highlight tint when a hint is active */}
                {isHintSquare && !isSelected && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      backgroundColor:
                        hintArrow?.to === sq ? 'rgba(16, 185, 129, 0.25)' : 'rgba(212, 163, 74, 0.24)',
                    }}
                  />
                )}

                {/* Rank coordinate on left file */}
                {displayCol === 0 && (
                  <span
                    className="absolute top-[6%] left-[7%] font-semibold leading-none pointer-events-none"
                    style={{
                      color: coordColor,
                      fontSize: isTvMode ? 'clamp(11px, 1.35vw, 15px)' : 'clamp(9px, 1.05vw, 12px)',
                    }}
                  >
                    {rank}
                  </span>
                )}

                {/* File coordinate on bottom rank */}
                {displayRow === 7 && (
                  <span
                    className="absolute bottom-[5%] right-[7%] font-semibold leading-none pointer-events-none"
                    style={{
                      color: coordColor,
                      fontSize: isTvMode ? 'clamp(11px, 1.35vw, 15px)' : 'clamp(9px, 1.05vw, 12px)',
                    }}
                  >
                    {file}
                  </span>
                )}

                {/* Legal move indicator */}
                {legal && !legal.isCapture && (
                  <span
                    className="absolute w-[28%] h-[28%] rounded-full pointer-events-none"
                    style={{
                      backgroundColor: isTvMode ? 'rgba(20, 23, 27, 0.42)' : 'rgba(20, 23, 27, 0.28)',
                    }}
                  />
                )}

                {/* Capture ring */}
                {legal && legal.isCapture && (
                  <span
                    className="absolute inset-[7%] rounded-full border-[4px] sm:border-[5px] pointer-events-none"
                    style={{
                      borderColor: isTvMode ? 'rgba(20, 23, 27, 0.48)' : 'rgba(20, 23, 27, 0.3)',
                    }}
                  />
                )}

                {/* Subtle landing highlight ring while a piece finishes moving */}
                {pulseSquare === sq && (
                  <span
                    className="absolute inset-[4%] rounded-md pointer-events-none transition-opacity duration-500"
                    style={{
                      boxShadow: 'inset 0 0 0 3px rgba(240, 196, 81, 0.85)',
                      opacity: animStarted ? 0.25 : 0.95,
                    }}
                  />
                )}

                {/* Chess Piece SVG */}
                {piece && !hiddenAnimatedSquares.has(sq) && (
                  <div
                    draggable={canControlPiece(piece.color)}
                    onDragStart={(e) => handleDragStart(e, sq, piece)}
                    onDragEnd={() => {
                      setDragFrom(null);
                      setDragOver(null);
                    }}
                    className={`relative z-10 w-[86%] h-[86%] flex items-center justify-center transition-transform duration-150 ${
                      canControlPiece(piece.color) ? 'cursor-grab active:cursor-grabbing hover:scale-[1.04]' : ''
                    } ${dragFrom === sq ? 'opacity-35 scale-95' : ''}`}
                  >
                    <ChessPiece type={piece.type} color={piece.color} />
                  </div>
                )}
              </button>
            );
          }),
        )}
      </div>

      {/* Captured Piece Fade-Out Overlay */}
      {fadingCaptures.map((cap) => (
        <div
          key={cap.key}
          className="absolute pointer-events-none z-10 flex items-center justify-center"
          style={{
            width: '12.5%',
            height: '12.5%',
            left: `${cap.col * 12.5}%`,
            top: `${cap.row * 12.5}%`,
            opacity: animStarted ? 0 : 1,
            transform: animStarted ? 'scale(0.68)' : 'scale(1)',
            transition: `opacity ${Math.round(moveAnimationMs * 0.72)}ms ease-out, transform ${Math.round(moveAnimationMs * 0.72)}ms ease-out`,
          }}
        >
          <div className="w-[86%] h-[86%] flex items-center justify-center">
            <ChessPiece type={cap.type} color={cap.color} />
          </div>
        </div>
      ))}

      {/* Smooth Sliding Piece Animation Overlay */}
      {animPieces.map((ap) => {
        const dxPct = (ap.toCol - ap.fromCol) * 100;
        const dyPct = (ap.toRow - ap.fromRow) * 100;
        return (
          <div
            key={ap.key}
            className="absolute pointer-events-none z-20 flex items-center justify-center"
            style={{
              width: '12.5%',
              height: '12.5%',
              left: `${ap.fromCol * 12.5}%`,
              top: `${ap.fromRow * 12.5}%`,
              transform: animStarted
                ? `translate3d(${dxPct}%, ${dyPct}%, 0)`
                : 'translate3d(0%, 0%, 0)',
              transition: animStarted
                ? `transform ${moveAnimationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`
                : 'none',
            }}
          >
            <div className="w-[86%] h-[86%] flex items-center justify-center drop-shadow-[0_6px_12px_rgba(0,0,0,0.42)]">
              <ChessPiece type={ap.type} color={ap.color} />
            </div>
          </div>
        );
      })}

      {/* Best Move Coach SVG Arrow Overlay — strictly only rendered when hintArrow is non-null */}
      {arrowPoints && (
        <svg
          viewBox="0 0 8 8"
          className="absolute inset-0 w-full h-full pointer-events-none z-10"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="coach-arrowhead"
              markerWidth="3.2"
              markerHeight="3.2"
              refX="1.8"
              refY="1.6"
              orient="auto"
            >
              <polygon points="0 0, 3.2 1.6, 0 3.2" fill="#10B981" />
            </marker>
          </defs>
          <line
            x1={arrowPoints.x1}
            y1={arrowPoints.y1}
            x2={arrowPoints.endX}
            y2={arrowPoints.endY}
            stroke="#10B981"
            strokeWidth="0.22"
            strokeLinecap="round"
            opacity="0.88"
            markerEnd="url(#coach-arrowhead)"
          />
          <circle cx={arrowPoints.x1} cy={arrowPoints.y1} r="0.16" fill="#10B981" opacity="0.85" />
        </svg>
      )}

      {/* Pawn Promotion Picker Overlay */}
      {pendingPromotion && (
        <div
          className="absolute inset-0 z-30 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4 animate-subtle-pop"
          role="dialog"
          aria-label="Choose promotion piece"
        >
          <div className="bg-[#1B1F25] border border-white/15 rounded-xl p-5 shadow-2xl max-w-xs w-full text-center">
            <h3 className="font-display text-lg font-semibold text-[#F1ECE2] mb-1">
              Promote pawn
            </h3>
            <p className="text-xs text-[#9AA0A6] mb-4">Select the piece to continue</p>
            <div className="grid grid-cols-4 gap-2.5">
              {(['q', 'r', 'b', 'n'] as PromotionPiece[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    const { from, to } = pendingPromotion;
                    setPendingPromotion(null);
                    setSelectedSquare(null);
                    onAttemptMove(from, to, p);
                  }}
                  className="aspect-square rounded-lg bg-[#262C35] hover:bg-[#D4A34A]/25 border border-white/10 hover:border-[#D4A34A] flex flex-col items-center justify-center p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451]"
                >
                  <ChessPiece type={p} color={pendingPromotion.color} className="w-10 h-10" />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                justDraggedRef.current = null;
                setPendingPromotion(null);
              }}
              className="mt-4 text-xs text-[#9AA0A6] hover:text-[#F1ECE2] transition-colors px-3 py-1.5"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
