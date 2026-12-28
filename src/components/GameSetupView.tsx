import { useState } from 'react';
import { Monitor, Users, Cpu, Tv, ShieldCheck, ArrowRight } from 'lucide-react';
import type {
  DifficultyLevel,
  GameMode,
  PlayerColor,
  TimeControlOption,
} from '../shared/types.ts';
import { DIFFICULTY_META, TIME_CONTROLS } from '../shared/types.ts';
import { Board } from './Board.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

const PREVIEW_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

interface GameSetupViewProps {
  isTvMode: boolean;
  initialJoinCode?: string;
  onStartComputer: (opts: { difficulty: DifficultyLevel; side: PlayerColor | 'random'; timeControl: TimeControlOption }) => void;
  onCreateFriendRoom: (opts: { hostColor: PlayerColor | 'random'; timeControl: TimeControlOption; hostName: string }) => void;
  onJoinFriendRoom: (code: string, name: string) => void;
  onStartLocal: (opts: { timeControl: TimeControlOption; flipEachTurn: boolean }) => void;
  busy: boolean;
  errorMessage: string | null;
}

export function GameSetupView({
  isTvMode,
  initialJoinCode = '',
  onStartComputer,
  onCreateFriendRoom,
  onJoinFriendRoom,
  onStartLocal,
  busy,
  errorMessage,
}: GameSetupViewProps) {
  const [selectedMode, setSelectedMode] = useState<GameMode>(initialJoinCode ? 'friend' : 'computer');
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('intermediate');
  const [side, setSide] = useState<PlayerColor | 'random'>('w');
  const [timeControl, setTimeControl] = useState<TimeControlOption>(TIME_CONTROLS[3]); // 10 min
  const [joinCode, setJoinCode] = useState<string>(initialJoinCode);
  const [playerName, setPlayerName] = useState<string>('');
  const [flipEachTurn, setFlipEachTurn] = useState<boolean>(true);

  const modes: Array<{ id: GameMode; title: string; subtitle: string; icon: typeof Cpu }> = [
    {
      id: 'computer',
      title: 'Play vs. Computer',
      subtitle: 'Embedded engine with coach hints & evaluation',
      icon: Cpu,
    },
    {
      id: 'friend',
      title: 'Play with Friends',
      subtitle: 'Private room code & QR · Strict fair-play rules',
      icon: Users,
    },
    {
      id: 'local',
      title: 'Local Pass & Play',
      subtitle: 'Two players on one screen, hints off by default',
      icon: Monitor,
    },
  ];

  const handlePrimarySubmit = () => {
    if (selectedMode === 'computer') {
      onStartComputer({ difficulty, side, timeControl });
    } else if (selectedMode === 'friend') {
      if (joinCode.trim().length >= 4) {
        onJoinFriendRoom(joinCode.trim().toUpperCase(), playerName.trim() || 'Guest');
      } else {
        onCreateFriendRoom({ hostColor: side, timeControl, hostName: playerName.trim() || 'Host' });
      }
    } else {
      onStartLocal({ timeControl, flipEachTurn });
    }
  };

  return (
    <div
      className={`w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 ${
        isTvMode ? 'py-6 sm:py-10' : 'py-8 sm:py-12 lg:py-16'
      }`}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        {/* Left: Focal Board Showcase (Desktop / TV) */}
        <div className="lg:col-span-6 order-2 lg:order-1">
          <div className="w-full max-w-[500px] mx-auto">
            <Board
              fen={PREVIEW_FEN}
              orientation="w"
              theme="walnut"
              lastMove={{ from: 'f1', to: 'c4' }}
              interactive={false}
              allowedColor="none"
              hintArrow={null}
              focusedSquare={null}
              isTvMode={isTvMode}
              onAttemptMove={() => {}}
            />
            <div className="mt-4 flex items-center justify-between text-xs text-[#9AA0A6]">
              <span>Italian Game · 1. e4 e5 2. Nf3 Nc6 3. Bc4</span>
              <span>{isTvMode ? 'D-Pad Ready' : 'Touch & Drag'}</span>
            </div>
          </div>
        </div>

        {/* Right: Single Clear Setup Console */}
        <div className="lg:col-span-6 order-1 lg:order-2 flex flex-col">
          <h1
            className={`font-display font-semibold tracking-tight text-[#F1ECE2] leading-[1.08] ${
              isTvMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl lg:text-[42px]'
            }`}
            style={{ textWrap: 'balance' }}
          >
            Classic chess, built for every screen
          </h1>
          <p className="mt-3 text-[#9AA0A6] text-sm sm:text-base max-w-lg leading-relaxed">
            Play on Android TV with remote focus navigation, on mobile with touch and haptics, or share a private room code with fair-play protection.
          </p>

          {/* Mode Selector Tabs */}
          <div className="mt-7 grid grid-cols-1 gap-2.5">
            {modes.map((m) => {
              const Icon = m.icon;
              const active = selectedMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedMode(m.id)}
                  className={`w-full text-left px-4 py-3.5 rounded-xl border transition-all duration-150 flex items-center gap-3.5 min-h-[58px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451] ${
                    active
                      ? 'bg-[#22272E] border-[#D4A34A] text-[#F1ECE2]'
                      : 'bg-[#1B1F25] border-white/8 text-[#C5C0B6] hover:bg-[#20252C] hover:border-white/15'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                      active ? 'bg-[#D4A34A]/20 text-[#F0C451]' : 'bg-white/5 text-[#9AA0A6]'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={`font-semibold ${isTvMode ? 'text-lg' : 'text-sm sm:text-base'}`}>
                      {m.title}
                    </div>
                    <div className="text-xs text-[#9AA0A6] truncate">{m.subtitle}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Mode-Specific Options */}
          <div className="mt-6 space-y-5 border-t border-white/8 pt-5">
            {selectedMode === 'computer' && (
              <>
                <div>
                  <div className="flex items-baseline justify-between mb-2">
                    <span className="text-xs font-medium text-[#C5C0B6]">Engine strength</span>
                    <span className="text-xs font-mono-tabular text-[#D4A34A]">
                      {DIFFICULTY_META[difficulty].rating} · {DIFFICULTY_META[difficulty].label}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5 bg-[#1B1F25] p-1 rounded-lg border border-white/8">
                    {(Object.keys(DIFFICULTY_META) as DifficultyLevel[]).map((level) => (
                      <button
                        key={level}
                        type="button"
                        onClick={() => setDifficulty(level)}
                        className={`py-2 px-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451] ${
                          difficulty === level
                            ? 'bg-[#D4A34A] text-[#14171B] font-semibold'
                            : 'text-[#9AA0A6] hover:text-[#F1ECE2]'
                        }`}
                      >
                        {DIFFICULTY_META[level].label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] text-[#9AA0A6]">
                    {DIFFICULTY_META[difficulty].description}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <span className="block text-xs font-medium text-[#C5C0B6] mb-2">Play as</span>
                    <div className="grid grid-cols-3 gap-1 bg-[#1B1F25] p-1 rounded-lg border border-white/8">
                      {([
                        { id: 'w', label: 'White' },
                        { id: 'random', label: 'Random' },
                        { id: 'b', label: 'Black' },
                      ] as const).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSide(opt.id)}
                          className={`py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451] ${
                            side === opt.id
                              ? 'bg-[#2B313A] text-[#F1ECE2]'
                              : 'text-[#9AA0A6] hover:text-[#F1ECE2]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="block text-xs font-medium text-[#C5C0B6] mb-2">Time control</span>
                    <select
                      aria-label="Time control"
                      value={timeControl.id}
                      onChange={(e) => {
                        const found = TIME_CONTROLS.find((t) => t.id === e.target.value);
                        if (found) setTimeControl(found);
                      }}
                      className="w-full h-[40px] rounded-lg bg-[#1B1F25] border border-white/10 px-3 text-sm text-[#F1ECE2] focus:outline-none focus:ring-2 focus:ring-[#F0C451]"
                    >
                      {TIME_CONTROLS.map((tc) => (
                        <option key={tc.id} value={tc.id}>
                          {tc.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </>
            )}

            {selectedMode === 'friend' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="player-name" className="block text-xs font-medium text-[#C5C0B6] mb-1.5">
                      Display name
                    </label>
                    <input
                      id="player-name"
                      type="text"
                      maxLength={24}
                      value={playerName}
                      onChange={(e) => setPlayerName(e.target.value)}
                      placeholder="Your name"
                      className="w-full h-11 rounded-lg bg-[#1B1F25] border border-white/12 px-3.5 text-sm text-[#F1ECE2] placeholder:text-[#6E747C] focus:outline-none focus:ring-2 focus:ring-[#F0C451]"
                    />
                  </div>
                  <div>
                    <label htmlFor="room-code" className="block text-xs font-medium text-[#C5C0B6] mb-1.5">
                      Join with room code (optional)
                    </label>
                    <input
                      id="room-code"
                      type="text"
                      maxLength={6}
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                      placeholder="e.g. K7M4PR"
                      className="w-full h-11 rounded-lg bg-[#1B1F25] border border-white/12 px-3.5 text-sm font-mono-tabular tracking-[0.18em] text-[#F1ECE2] placeholder:text-[#6E747C] placeholder:tracking-normal focus:outline-none focus:ring-2 focus:ring-[#F0C451]"
                    />
                  </div>
                </div>

                {!joinCode && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <span className="block text-xs font-medium text-[#C5C0B6] mb-1.5">Host color</span>
                      <div className="grid grid-cols-3 gap-1 bg-[#1B1F25] p-1 rounded-lg border border-white/8">
                        {([
                          { id: 'w', label: 'White' },
                          { id: 'random', label: 'Random' },
                          { id: 'b', label: 'Black' },
                        ] as const).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSide(opt.id)}
                            className={`py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                              side === opt.id
                                ? 'bg-[#2B313A] text-[#F1ECE2]'
                                : 'text-[#9AA0A6] hover:text-[#F1ECE2]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <span className="block text-xs font-medium text-[#C5C0B6] mb-1.5">Clock</span>
                      <select
                        aria-label="Room time control"
                        value={timeControl.id}
                        onChange={(e) => {
                          const found = TIME_CONTROLS.find((t) => t.id === e.target.value);
                          if (found) setTimeControl(found);
                        }}
                        className="w-full h-[40px] rounded-lg bg-[#1B1F25] border border-white/10 px-3 text-sm text-[#F1ECE2] focus:outline-none focus:ring-2 focus:ring-[#F0C451]"
                      >
                        {TIME_CONTROLS.map((tc) => (
                          <option key={tc.id} value={tc.id}>
                            {tc.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                <div className="flex items-start gap-2.5 text-xs text-[#A8B2BC] bg-[#1B1F25] border border-white/8 rounded-lg px-3.5 py-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#D4A34A] shrink-0 mt-0.5" />
                  <span>
                    Fair-play enforced: Best Move hints, evaluation bars, and coaching lines are blocked on both clients and server until the game ends.
                  </span>
                </div>
              </div>
            )}

            {selectedMode === 'local' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs font-medium text-[#C5C0B6] mb-2">Time control</span>
                  <select
                    aria-label="Local time control"
                    value={timeControl.id}
                    onChange={(e) => {
                      const found = TIME_CONTROLS.find((t) => t.id === e.target.value);
                      if (found) setTimeControl(found);
                    }}
                    className="w-full h-[42px] rounded-lg bg-[#1B1F25] border border-white/10 px-3 text-sm text-[#F1ECE2] focus:outline-none focus:ring-2 focus:ring-[#F0C451]"
                  >
                    {TIME_CONTROLS.map((tc) => (
                      <option key={tc.id} value={tc.id}>
                        {tc.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => setFlipEachTurn((v) => !v)}
                    className={`w-full h-[42px] px-3.5 rounded-lg border text-sm font-medium transition-colors flex items-center justify-between ${
                      flipEachTurn
                        ? 'bg-[#22272E] border-[#D4A34A]/60 text-[#F1ECE2]'
                        : 'bg-[#1B1F25] border-white/10 text-[#9AA0A6]'
                    }`}
                  >
                    <span>Auto-flip board</span>
                    <span className="text-xs font-mono-tabular text-[#D4A34A]">
                      {flipEachTurn ? 'On' : 'Off'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {errorMessage && (
              <p className="text-xs text-[#F87171] font-medium" role="alert">
                {errorMessage}
              </p>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handlePrimarySubmit}
              className={`w-full rounded-xl bg-[#D4A34A] hover:bg-[#DFB25E] active:scale-[0.99] disabled:opacity-60 text-[#14171B] font-semibold flex items-center justify-center gap-2 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#14171B] focus-visible:ring-[#F0C451] ${
                isTvMode ? 'h-14 text-lg' : 'h-12 text-sm sm:text-base'
              }`}
            >
              <span>
                {busy
                  ? 'Connecting…'
                  : selectedMode === 'computer'
                    ? 'Start Match'
                    : selectedMode === 'friend'
                      ? joinCode.trim().length >= 4
                        ? `Join Room ${joinCode.trim().toUpperCase()}`
                        : 'Create Private Room'
                      : 'Start Pass & Play'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <PWAInstallButton />

            {isTvMode && (
              <div className="flex items-center gap-2 text-xs text-[#9AA0A6] pt-1">
                <Tv className="w-3.5 h-3.5 text-[#F0C451]" />
                <span>Use arrow keys or remote D-pad to navigate · Enter to select · Esc to go back</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
