interface EvalBarProps {
  /** Evaluation from White's perspective in centipawns */
  scoreCp: number;
  mateIn: number | null;
  flipped?: boolean;
  orientation?: 'vertical' | 'horizontal';
}

function formatScore(scoreCp: number, mateIn: number | null): string {
  if (mateIn !== null) {
    return `M${Math.abs(mateIn)}`;
  }
  const pawns = scoreCp / 100;
  const abs = Math.abs(pawns);
  const sign = pawns > 0.04 ? '+' : pawns < -0.04 ? '-' : '';
  return `${sign}${abs.toFixed(1)}`;
}

/**
 * Computes percentage fill for White (5% to 95%) using a smooth tanh curve.
 */
function evalToWhitePercent(scoreCp: number, mateIn: number | null): number {
  if (mateIn !== null) {
    return mateIn > 0 ? 96 : 4;
  }
  const clamped = Math.max(-1200, Math.min(1200, scoreCp));
  const normalized = Math.tanh(clamped / 380);
  return Math.round(50 + normalized * 45);
}

export function EvalBar({ scoreCp, mateIn, flipped = false, orientation = 'vertical' }: EvalBarProps) {
  const whitePct = evalToWhitePercent(scoreCp, mateIn);
  const whiteLeading = (mateIn !== null && mateIn > 0) || (mateIn === null && scoreCp >= 0);
  const label = formatScore(scoreCp, mateIn);

  if (orientation === 'horizontal') {
    return (
      <div className="w-full h-6 rounded-md overflow-hidden bg-[#26292F] border border-white/10 relative flex">
        <div
          className="h-full bg-[#EFE8D8] transition-[width] duration-300 ease-out"
          style={{ width: `${whitePct}%` }}
        />
        <span
          className={`absolute top-1/2 -translate-y-1/2 text-[11px] font-mono-tabular font-semibold px-2 ${
            whiteLeading ? 'left-0 text-[#1B1F25]' : 'right-0 text-[#F1ECE2]'
          }`}
        >
          {label}
        </span>
      </div>
    );
  }

  return (
    <div
      className="w-7 sm:w-8 self-stretch min-h-0 rounded-md overflow-hidden bg-[#25282E] border border-white/10 relative flex flex-col justify-end select-none shrink-0"
      aria-label={`Position evaluation ${label}`}
    >
      <div
        className={`w-full bg-[#EFE8D8] transition-[height] duration-300 ease-out ${
          flipped ? 'absolute top-0 left-0 right-0' : 'absolute bottom-0 left-0 right-0'
        }`}
        style={{ height: `${whitePct}%` }}
      />
      <span
        className={`relative z-10 w-full text-center text-[10px] font-mono-tabular font-semibold py-1.5 leading-none ${
          flipped
            ? whiteLeading
              ? 'mb-auto text-[#181B20]'
              : 'mt-auto text-[#F1ECE2]'
            : whiteLeading
              ? 'mt-auto text-[#181B20]'
              : 'mb-auto text-[#F1ECE2]'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
