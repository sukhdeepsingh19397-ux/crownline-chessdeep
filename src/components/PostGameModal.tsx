import { RotateCcw, Search, Home } from 'lucide-react';
import type { GameEndReason, GameMode, PlayerColor } from '../shared/types.ts';

const REASON_LABELS: Record<GameEndReason, string> = {
  checkmate: 'by checkmate',
  stalemate: 'by stalemate',
  insufficient_material: 'by insufficient material',
  threefold_repetition: 'by threefold repetition',
  fifty_move_rule: 'by 50-move rule',
  draw_agreement: 'by agreement',
  resignation: 'by resignation',
  timeout: 'on time',
  abandoned: 'by abandonment',
};

interface PostGameModalProps {
  mode: GameMode;
  winner: PlayerColor | 'draw';
  reason: GameEndReason;
  rematchStatus?: { myVote: boolean; opponentVote: boolean } | null;
  onRematch: () => void;
  onReview: () => void;
  onNewGame: () => void;
}

export function PostGameModal({
  mode,
  winner,
  reason,
  rematchStatus,
  onRematch,
  onReview,
  onNewGame,
}: PostGameModalProps) {
  const headline =
    winner === 'draw' ? 'Game drawn' : winner === 'w' ? 'White wins' : 'Black wins';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[3px] flex items-center justify-center p-4 animate-subtle-pop"
      role="dialog"
      aria-modal="true"
      aria-label="Game over summary"
    >
      <div className="bg-[#1B1F25] border border-white/12 rounded-2xl p-6 sm:p-8 max-w-sm w-full text-center shadow-2xl">
        <div className="text-xs font-medium text-[#D4A34A] mb-1">Game over</div>
        <h2 className="font-display text-3xl font-semibold text-[#F1ECE2]">{headline}</h2>
        <p className="text-sm text-[#9AA0A6] mt-1">{REASON_LABELS[reason]}</p>

        {mode === 'friend' && (
          <p className="mt-4 text-xs text-[#A8B2BC] bg-[#14171B] border border-white/8 rounded-lg px-3 py-2">
            Match complete — post-game engine review and best-move suggestions are now unlocked.
          </p>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onRematch}
            disabled={Boolean(rematchStatus?.myVote && !rematchStatus?.opponentVote)}
            className="w-full h-11 rounded-xl bg-[#D4A34A] hover:bg-[#DFB25E] disabled:opacity-70 text-[#14171B] font-semibold text-sm flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451]"
          >
            <RotateCcw className="w-4 h-4" />
            <span>
              {rematchStatus?.myVote && !rematchStatus?.opponentVote
                ? 'Waiting for opponent…'
                : rematchStatus?.opponentVote
                  ? 'Accept rematch'
                  : 'Rematch'}
            </span>
          </button>

          <button
            type="button"
            onClick={onReview}
            className="w-full h-11 rounded-xl bg-[#262C35] hover:bg-[#313844] text-[#F1ECE2] font-medium text-sm flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451]"
          >
            <Search className="w-4 h-4" />
            <span>Review with engine</span>
          </button>

          <button
            type="button"
            onClick={onNewGame}
            className="w-full h-10 rounded-xl text-[#9AA0A6] hover:text-[#F1ECE2] text-sm font-medium flex items-center justify-center gap-2 transition-colors"
          >
            <Home className="w-4 h-4" />
            <span>Back to lobby</span>
          </button>
        </div>
      </div>
    </div>
  );
}
