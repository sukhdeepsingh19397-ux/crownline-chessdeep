import type { HintPolicyContext } from './types.ts';

export class HintBlockedError extends Error {
  public readonly code: 'HINT_BLOCKED_IN_FRIEND_GAME' | 'HINT_DISABLED_IN_MODE';

  constructor(message: string, code: 'HINT_BLOCKED_IN_FRIEND_GAME' | 'HINT_DISABLED_IN_MODE') {
    super(message);
    this.name = 'HintBlockedError';
    this.code = code;
  }
}

/**
 * Single authoritative fair-play gate shared across the client UI,
 * embedded engine wrapper, server API endpoints, and WebSocket handlers.
 *
 * HARD ANTI-CHEAT RULE:
 * During any Friend / Multiplayer match that has not ended, Best Move hints,
 * evaluation bars, PV lines, and coaching suggestions are unconditionally
 * blocked — regardless of client flags or requests.
 */
export function isHintAllowed(ctx: HintPolicyContext): boolean {
  if (ctx.mode === 'friend') {
    // Only unlock hints/review AFTER the match has concluded
    return ctx.status === 'ended' && ctx.isPostGameReview !== false;
  }

  if (ctx.mode === 'local') {
    if (ctx.status === 'ended') return true;
    return ctx.localHintsEnabled === true;
  }

  // Play vs Computer mode: coaching hints are allowed during active play & post-game
  if (ctx.mode === 'computer') {
    return ctx.status === 'active' || ctx.status === 'ended';
  }

  return false;
}

export function isEvalBarAllowed(ctx: HintPolicyContext): boolean {
  return isHintAllowed(ctx);
}

export function isMoveAnalysisAllowed(ctx: HintPolicyContext): boolean {
  return isHintAllowed(ctx);
}

export function assertHintAllowed(ctx: HintPolicyContext): void {
  if (ctx.mode === 'friend' && ctx.status !== 'ended') {
    throw new HintBlockedError(
      'Hints, engine evaluations, and best-move suggestions are strictly blocked during active Friend matches.',
      'HINT_BLOCKED_IN_FRIEND_GAME',
    );
  }

  if (!isHintAllowed(ctx)) {
    throw new HintBlockedError(
      'Hints are disabled in the current game mode.',
      'HINT_DISABLED_IN_MODE',
    );
  }
}
