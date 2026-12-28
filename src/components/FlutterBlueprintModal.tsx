import { useState } from 'react';
import { X, Copy, Check } from 'lucide-react';

interface BlueprintFile {
  id: string;
  label: string;
  path: string;
  description: string;
  code: string;
}

const BLUEPRINT_FILES: BlueprintFile[] = [
  {
    id: 'structure',
    label: 'Structure & Setup',
    path: 'pubspec.yaml',
    description: 'Shared Flutter project layout targeting Android Mobile, Android TV (Leanback), and iPhone (iOS) from one Dart codebase.',
    code: `# Project structure
crownline_chess/
├── android/app/src/main/
│   ├── AndroidManifest.xml       # Mobile + Leanback TV launcher & banner
│   └── res/drawable-xhdpi/tv_banner.png  # 320x180 TV home banner
├── ios/Runner/Info.plist         # iOS portrait/landscape & safe-area setup
├── lib/
│   ├── main.dart
│   ├── core/
│   │   └── platform_profile.dart # Detects TV (10-foot Leanback) vs Touch
│   ├── domain/
│   │   ├── chess_rules.dart      # FIDE engine wrapper (package:chess)
│   │   ├── hint_policy_guard.dart# Hard anti-cheat gate (blocks Friend hints)
│   │   ├── engine_service.dart   # Stockfish FFI isolate + coaching text
│   │   └── room_service.dart     # Firestore / WebSocket authoritative sync
│   └── presentation/
│       ├── tv_focus_board.dart   # D-pad / DPAD_CENTER square traversal
│       └── touch_board.dart      # Drag/drop + tap + HapticFeedback
└── test/
    └── hint_policy_test.dart     # Verifies hints blocked during Friend games

# pubspec.yaml dependencies
name: crownline_chess
environment:
  sdk: ">=3.4.0 <4.0.0"

dependencies:
  flutter:
    sdk: flutter
  flutter_riverpod: ^2.6.1
  chess: ^0.8.1                 # Full FIDE rules & SAN generation
  stockfish: ^1.6.1             # Embedded native UCI engine via FFI
  web_socket_channel: ^3.0.1    # Authoritative room-code multiplayer
  qr_flutter: ^4.1.0            # Mobile scan-to-join QR for TV lobby
  shared_preferences: ^2.3.3    # Reconnect seat token storage

dev_dependencies:
  flutter_test:
    sdk: flutter
  mocktail: ^1.0.4`,
  },
  {
    id: 'android_tv',
    label: 'Android TV Manifest',
    path: 'android/app/src/main/AndroidManifest.xml',
    description: 'Enables both phone/tablet touch devices and Android TV Leanback boxes from the same APK/AAB.',
    code: `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.VIBRATE" />

  <!-- Optional touchscreen so Android TV boxes can install the app -->
  <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
  <uses-feature android:name="android.software.leanback" android:required="false" />

  <application
    android:label="Crownline Chess"
    android:banner="@drawable/tv_banner"
    android:icon="@mipmap/ic_launcher">
    <activity
      android:name=".MainActivity"
      android:exported="true"
      android:configChanges="orientation|keyboardHidden|keyboard|screenSize|uiMode"
      android:launchMode="singleTop">
      <!-- Phone & Tablet launcher -->
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
      <!-- Android TV Leanback home screen launcher -->
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LEANBACK_LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>`,
  },
  {
    id: 'guard',
    label: 'Hint Policy Guard',
    path: 'lib/domain/hint_policy_guard.dart',
    description: 'Hard fair-play gate enforced in UI, engine isolate, and server API so Best Move hints can never leak during Friend matches.',
    code: `enum GameMode { computer, friend, local }
enum MatchStatus { setup, waiting, active, ended }

class HintBlockedException implements Exception {
  final String code;
  final String message;
  const HintBlockedException(this.code, this.message);
}

class HintPolicyGuard {
  const HintPolicyGuard._();

  static bool isHintAllowed({
    required GameMode mode,
    required MatchStatus status,
    bool isPostGameReview = false,
    bool localHintsEnabled = false,
  }) {
    if (mode == GameMode.friend) {
      // HARD ANTI-CHEAT RULE: Never allow hints during active/waiting Friend play
      return status == MatchStatus.ended && isPostGameReview;
    }
    if (mode == GameMode.local) {
      if (status == MatchStatus.ended) return true;
      return localHintsEnabled;
    }
    return status == MatchStatus.active || status == MatchStatus.ended;
  }

  static void assertAllowed({
    required GameMode mode,
    required MatchStatus status,
    bool isPostGameReview = false,
    bool localHintsEnabled = false,
  }) {
    if (mode == GameMode.friend && status != MatchStatus.ended) {
      throw const HintBlockedException(
        'HINT_BLOCKED_IN_FRIEND_GAME',
        'Engine hints and evaluations are strictly blocked during active Friend matches.',
      );
    }
    if (!isHintAllowed(
      mode: mode,
      status: status,
      isPostGameReview: isPostGameReview,
      localHintsEnabled: localHintsEnabled,
    )) {
      throw const HintBlockedException(
        'HINT_DISABLED_IN_MODE',
        'Hints are disabled in this mode.',
      );
    }
  }
}`,
  },
  {
    id: 'engine',
    label: 'Engine Service',
    path: 'lib/domain/engine_service.dart',
    description: 'Wraps Stockfish UCI in a background isolate with configurable Skill Level (Beginner to Master) and guarded coaching hints.',
    code: `import 'dart:async';
import 'package:stockfish/stockfish.dart';
import 'hint_policy_guard.dart';

class EngineSuggestion {
  final String uci;
  final String explanation;
  final int scoreCp;
  final List<String> pv;
  const EngineSuggestion({
    required this.uci,
    required this.explanation,
    required this.scoreCp,
    required this.pv,
  });
}

class EngineService {
  Stockfish? _sf;

  Future<void> init() async {
    _sf ??= await stockfishAsync();
    _sf!.stdin = 'uci';
  }

  Future<EngineSuggestion> requestHintGuarded({
    required String fen,
    required GameMode mode,
    required MatchStatus status,
    bool isPostGameReview = false,
    int skillLevel = 16, // 0 Beginner .. 20 Master
  }) async {
    // Reject BEFORE sending any command to Stockfish
    HintPolicyGuard.assertAllowed(
      mode: mode,
      status: status,
      isPostGameReview: isPostGameReview,
    );

    await init();
    _sf!.stdin = 'setoption name Skill Level value $skillLevel';
    _sf!.stdin = 'position fen $fen';
    _sf!.stdin = 'go depth 12';
    // Parse "info score cp ... pv ..." & "bestmove ..." stream
    return _awaitBestMove(fen);
  }
}`,
  },
  {
    id: 'tv_board',
    label: 'TV D-Pad Board',
    path: 'lib/presentation/tv_focus_board.dart',
    description: 'Full remote navigation with Arrow Keys / DPAD_CENTER, high-visibility focus rings, and 10-foot QR join support.',
    code: `import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class TvFocusBoard extends StatefulWidget {
  final void Function(String from, String to) onMove;
  const TvFocusBoard({super.key, required this.onMove});

  @override
  State<TvFocusBoard> createState() => _TvFocusBoardState();
}

class _TvFocusBoardState extends State<TvFocusBoard> {
  int focusFile = 4; // e-file
  int focusRank = 1; // 2nd rank (e2)
  String? selectedSquare;

  String get currentSquare => '\${String.fromCharCode(97 + focusFile)}\${focusRank + 1}';

  KeyEventResult _handleKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;

    if (key == LogicalKeyboardKey.arrowUp) {
      setState(() => focusRank = (focusRank + 1).clamp(0, 7));
      return KeyEventResult.handled;
    } else if (key == LogicalKeyboardKey.arrowDown) {
      setState(() => focusRank = (focusRank - 1).clamp(0, 7));
      return KeyEventResult.handled;
    } else if (key == LogicalKeyboardKey.arrowLeft) {
      setState(() => focusFile = (focusFile - 1).clamp(0, 7));
      return KeyEventResult.handled;
    } else if (key == LogicalKeyboardKey.arrowRight) {
      setState(() => focusFile = (focusFile + 1).clamp(0, 7));
      return KeyEventResult.handled;
    } else if (key == LogicalKeyboardKey.select ||
        key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.gameButtonA) {
      if (selectedSquare == null) {
        setState(() => selectedSquare = currentSquare);
      } else {
        widget.onMove(selectedSquare!, currentSquare);
        setState(() => selectedSquare = null);
      }
      return KeyEventResult.handled;
    } else if (key == LogicalKeyboardKey.escape ||
        key == LogicalKeyboardKey.goBack) {
      setState(() => selectedSquare = null);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    return Focus(
      autofocus: true,
      onKeyEvent: _handleKey,
      child: AspectRatio(
        aspectRatio: 1,
        child: GridView.builder(
          physics: const NeverScrollableScrollPhysics(),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 8),
          itemCount: 64,
          itemBuilder: (context, idx) {
            final rank = 7 - (idx ~/ 8);
            final file = idx % 8;
            final isFocused = file == focusFile && rank == focusRank;
            return Container(
              decoration: BoxDecoration(
                border: isFocused ? Border.all(color: const Color(0xFFF0C451), width: 4) : null,
              ),
            );
          },
        ),
      ),
    );
  }
}`,
  },
  {
    id: 'tests',
    label: 'Fair-Play Tests',
    path: 'test/hint_policy_test.dart',
    description: 'Unit tests proving Best Move hints and evaluations are unconditionally blocked during active Friend matches.',
    code: `import 'package:flutter_test/flutter_test.dart';
import 'package:crownline_chess/domain/hint_policy_guard.dart';

void main() {
  group('Fair-Play Anti-Cheat Hint Policy', () {
    test('strictly blocks hints during active Friend matches', () {
      expect(
        HintPolicyGuard.isHintAllowed(
          mode: GameMode.friend,
          status: MatchStatus.active,
        ),
        isFalse,
      );
      expect(
        () => HintPolicyGuard.assertAllowed(
          mode: GameMode.friend,
          status: MatchStatus.active,
        ),
        throwsA(isA<HintBlockedException>()),
      );
    });

    test('unlocks post-game review after Friend match ends', () {
      expect(
        HintPolicyGuard.isHintAllowed(
          mode: GameMode.friend,
          status: MatchStatus.ended,
          isPostGameReview: true,
        ),
        isTrue,
      );
    });

    test('allows coaching hints in Play vs. Computer mode', () {
      expect(
        HintPolicyGuard.isHintAllowed(
          mode: GameMode.computer,
          status: MatchStatus.active,
        ),
        isTrue,
      );
    });

    test('disables hints by default in Local Pass-and-Play', () {
      expect(
        HintPolicyGuard.isHintAllowed(
          mode: GameMode.local,
          status: MatchStatus.active,
        ),
        isFalse,
      );
    });
  });
}`,
  },
];

interface FlutterBlueprintModalProps {
  onClose: () => void;
}

export function FlutterBlueprintModal({ onClose }: FlutterBlueprintModalProps) {
  const [activeId, setActiveId] = useState<string>('structure');
  const [copied, setCopied] = useState(false);

  const activeFile = BLUEPRINT_FILES.find((f) => f.id === activeId) ?? BLUEPRINT_FILES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Flutter cross-platform blueprint"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-[#1B1F25] border border-white/12 rounded-2xl w-full max-w-4xl max-h-[86vh] flex flex-col overflow-hidden shadow-2xl animate-subtle-pop">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/8">
          <div>
            <h2 className="font-display text-xl font-semibold text-[#F1ECE2]">
              Flutter & Platform Deliverables
            </h2>
            <p className="text-xs text-[#9AA0A6] mt-0.5">
              Production Dart architecture, Android TV Leanback manifest, iOS setup, and fair-play unit tests
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Flutter blueprint"
            className="w-9 h-9 rounded-lg hover:bg-white/8 flex items-center justify-center text-[#9AA0A6] hover:text-[#F1ECE2] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* File Tabs */}
        <div className="flex items-center gap-1 px-4 py-2.5 border-b border-white/8 overflow-x-auto">
          {BLUEPRINT_FILES.map((file) => (
            <button
              key={file.id}
              type="button"
              onClick={() => {
                setActiveId(file.id);
                setCopied(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                activeId === file.id
                  ? 'bg-[#D4A34A] text-[#14171B] font-semibold'
                  : 'text-[#9AA0A6] hover:text-[#F1ECE2] hover:bg-white/5'
              }`}
            >
              {file.label}
            </button>
          ))}
        </div>

        {/* Code Body */}
        <div className="flex-1 overflow-auto p-5 bg-[#121519]">
          <div className="flex items-start justify-between gap-4 mb-3">
            <div>
              <div className="text-xs font-mono-tabular text-[#D4A34A]">{activeFile.path}</div>
              <p className="text-xs text-[#9AA0A6] mt-1">{activeFile.description}</p>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="px-3 py-1.5 rounded-lg bg-[#22272E] hover:bg-[#2C333D] text-xs font-medium text-[#F1ECE2] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="text-[12px] leading-relaxed font-mono text-[#E2DDD2] whitespace-pre overflow-x-auto rounded-lg bg-[#0D1013] border border-white/8 p-4">
            {activeFile.code}
          </pre>
        </div>
      </div>
    </div>
  );
}
