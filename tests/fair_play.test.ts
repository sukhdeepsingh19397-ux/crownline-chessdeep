import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import {
  assertHintAllowed,
  HintBlockedError,
  isEvalBarAllowed,
  isHintAllowed,
  isMoveAnalysisAllowed,
} from '../src/shared/hintPolicy.ts';
import { analyzeLastMoveGuarded, requestGuardedHint } from '../src/shared/engine.ts';
import { RoomManager } from '../src/server/roomManager.ts';

let passed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

console.log('\nCrownline Chess — Fair-Play, Rules & Authoritative Server Tests\n');

// 1. Strict Hint Policy Tests
test('blocks hints, eval bar, and move analysis during active Friend match', () => {
  const ctx = { mode: 'friend' as const, status: 'active' as const };
  assert.equal(isHintAllowed(ctx), false);
  assert.equal(isEvalBarAllowed(ctx), false);
  assert.equal(isMoveAnalysisAllowed(ctx), false);
  assert.throws(
    () => assertHintAllowed(ctx),
    (err: unknown) => err instanceof HintBlockedError && err.code === 'HINT_BLOCKED_IN_FRIEND_GAME',
  );
});

test('blocks hints during waiting Friend room even if caller sets isPostGameReview=true', () => {
  const ctx = { mode: 'friend' as const, status: 'waiting' as const, isPostGameReview: true };
  assert.equal(isHintAllowed(ctx), false);
  assert.throws(
    () =>
      requestGuardedHint(new Chess().fen(), ctx, 'advanced'),
    HintBlockedError,
  );
});

test('engine wrapper strictly refuses analyzeLastMove during active Friend match', () => {
  const before = new Chess().fen();
  const c = new Chess(before);
  c.move('e4');
  assert.throws(
    () =>
      analyzeLastMoveGuarded(before, c.fen(), 'e2', 'e4', 'e4', 'w', {
        mode: 'friend',
        status: 'active',
      }),
    HintBlockedError,
  );
});

test('unlocks post-game review after Friend match ends', () => {
  const ctx = { mode: 'friend' as const, status: 'ended' as const, isPostGameReview: true };
  assert.equal(isHintAllowed(ctx), true);
  assert.equal(isEvalBarAllowed(ctx), true);
  const suggestion = requestGuardedHint(new Chess().fen(), ctx, 'intermediate');
  assert.ok(suggestion && suggestion.from && suggestion.to, 'Expected valid post-game engine suggestion');
});

test('allows coach hints and evaluation in Play vs. Computer mode', () => {
  const ctx = { mode: 'computer' as const, status: 'active' as const };
  assert.equal(isHintAllowed(ctx), true);
  assert.equal(isEvalBarAllowed(ctx), true);
  const suggestion = requestGuardedHint(new Chess().fen(), ctx, 'club');
  assert.ok(suggestion && suggestion.explanation.length > 10, 'Expected natural-language coach explanation');
});

test('disables hints by default in Local Pass-and-Play unless explicitly toggled', () => {
  assert.equal(isHintAllowed({ mode: 'local', status: 'active' }), false);
  assert.equal(isHintAllowed({ mode: 'local', status: 'active', localHintsEnabled: true }), true);
});

// 2. Authoritative Server RoomManager Anti-Cheat & Validation Tests
test('server blocks /hint unconditionally while Friend game is active, then unlocks after resignation', () => {
  const manager = new RoomManager();
  const created = manager.createRoom({ hostColor: 'w', hostName: 'Alice' });
  const joined = manager.joinRoom(created.room.code, { name: 'Bob' });
  assert.equal(joined.ok, true);
  if (!joined.ok || !joined.playerToken) throw new Error('Join failed');

  assert.equal(created.room.hintsAllowed, false);
  assert.equal(joined.room.hintsAllowed, false);

  const blocked = manager.requestHint(created.room.code);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.status, 403);
    assert.equal(blocked.code, 'HINT_BLOCKED_IN_FRIEND_GAME');
  }

  // End game via resignation -> post-game review unlocks
  const resigned = manager.resign(created.room.code, created.playerToken);
  assert.equal(resigned.ok, true);
  if (!resigned.ok) throw new Error('Resign failed');
  assert.equal(resigned.room.status, 'ended');
  assert.equal(resigned.room.hintsAllowed, true);

  const allowed = manager.requestHint(created.room.code);
  assert.equal(allowed.ok, true);
});

test('server rejects illegal moves, out-of-turn moves, and tampered tokens', () => {
  const manager = new RoomManager();
  const host = manager.createRoom({ hostColor: 'w', hostName: 'Host' });
  const guest = manager.joinRoom(host.room.code, { name: 'Guest' });
  assert.equal(guest.ok, true);
  if (!guest.ok || !guest.playerToken) throw new Error('Join failed');

  // Black trying to move on White's turn
  const wrongTurn = manager.submitMove(host.room.code, guest.playerToken, { from: 'e7', to: 'e5' });
  assert.equal(wrongTurn.ok, false);
  if (!wrongTurn.ok) assert.equal(wrongTurn.code, 'NOT_YOUR_TURN');

  // Tampered token trying to move White's pawn
  const badToken = manager.submitMove(host.room.code, 'fake-token', { from: 'e2', to: 'e4' });
  assert.equal(badToken.ok, false);
  if (!badToken.ok) assert.equal(badToken.code, 'UNAUTHORIZED');

  // Illegal pawn teleport e2 -> e5
  const illegal = manager.submitMove(host.room.code, host.playerToken, { from: 'e2', to: 'e5' });
  assert.equal(illegal.ok, false);
  if (!illegal.ok) assert.equal(illegal.code, 'ILLEGAL_MOVE');

  // Legal opening move succeeds
  const legal = manager.submitMove(host.room.code, host.playerToken, { from: 'e2', to: 'e4' });
  assert.equal(legal.ok, true);
});

test('server detects checkmate (Scholar Mate) and enables post-game review', () => {
  const manager = new RoomManager();
  const host = manager.createRoom({ hostColor: 'w' });
  const guest = manager.joinRoom(host.room.code);
  assert.equal(guest.ok, true);
  if (!guest.ok || !guest.playerToken) throw new Error('Join failed');

  const moves: Array<[string, string, string]> = [
    [host.playerToken, 'e2', 'e4'],
    [guest.playerToken, 'e7', 'e5'],
    [host.playerToken, 'd1', 'h5'],
    [guest.playerToken, 'b8', 'c6'],
    [host.playerToken, 'f1', 'c4'],
    [guest.playerToken, 'g8', 'f6'],
    [host.playerToken, 'h5', 'f7'],
  ];

  let lastState = host.room;
  for (const [token, from, to] of moves) {
    const res = manager.submitMove(host.room.code, token, { from, to });
    assert.equal(res.ok, true);
    if (res.ok) lastState = res.room;
  }

  assert.equal(lastState.status, 'ended');
  assert.deepEqual(lastState.result, { winner: 'w', reason: 'checkmate' });
  assert.equal(lastState.hintsAllowed, true);
});

// 3. FIDE Rule Verification (Castling, En Passant, Promotion, Stalemate, Threefold, Insufficient Material)
test('validates castling, en passant, promotion, threefold repetition, stalemate, and insufficient material', () => {
  // Kingside castling
  const castleGame = new Chess();
  for (const m of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']) {
    assert.ok(castleGame.move(m), `Expected ${m} to be legal`);
  }
  assert.equal(castleGame.get('g1')?.type, 'k');
  assert.equal(castleGame.get('f1')?.type, 'r');

  // En passant
  const epGame = new Chess();
  for (const m of ['e4', 'a6', 'e5', 'd5', 'exd6']) {
    assert.ok(epGame.move(m), `Expected ${m} to be legal`);
  }
  assert.equal(epGame.get('d5'), undefined);

  // Pawn promotion
  const promoGame = new Chess('7k/P7/8/8/8/8/8/6K1 w - - 0 1');
  const promoted = promoGame.move({ from: 'a7', to: 'a8', promotion: 'q' });
  assert.ok(promoted);
  assert.equal(promoGame.get('a8')?.type, 'q');

  // Stalemate
  const stalemate = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(stalemate.isStalemate(), true);

  // Insufficient material (K vs K)
  const insuff = new Chess('7k/8/8/8/8/8/8/6K1 w - - 0 1');
  assert.equal(insuff.isInsufficientMaterial(), true);

  // Threefold repetition
  const rep = new Chess();
  const cycle = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'];
  for (const m of cycle) rep.move(m);
  assert.equal(rep.isThreefoldRepetition(), true);
});

console.log(`\nAll ${passed} tests passed.\n`);
