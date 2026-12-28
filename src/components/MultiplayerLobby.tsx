import { useState } from 'react';
import { Copy, Check, ShieldCheck, ArrowLeft } from 'lucide-react';
import { QrCodeBox } from './QrCodeBox.tsx';

interface MultiplayerLobbyProps {
  roomCode: string;
  hostColor: 'w' | 'b';
  isTvMode: boolean;
  onCancel: () => void;
}

export function MultiplayerLobby({ roomCode, hostColor, isTvMode, onCancel }: MultiplayerLobbyProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const shareUrl = `${window.location.origin}${window.location.pathname}?room=${roomCode}`;

  const copyText = async (value: string, setter: (v: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(value);
      setter(true);
      setTimeout(() => setter(false), 2000);
    } catch {
      setter(false);
    }
  };

  return (
    <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
      <div className="bg-[#1B1F25] border border-white/10 rounded-2xl p-6 sm:p-10 shadow-2xl">
        <div className="flex flex-col md:flex-row items-center gap-8 md:gap-10">
          <div className="shrink-0 flex flex-col items-center">
            <QrCodeBox value={shareUrl} size={isTvMode ? 220 : 184} />
            <span className="mt-3 text-xs text-[#9AA0A6]">Scan from phone to join immediately</span>
          </div>

          <div className="flex-1 text-center md:text-left min-w-0">
            <div className="text-xs text-[#D4A34A] font-medium mb-1">
              Waiting for opponent · You play {hostColor === 'w' ? 'White' : 'Black'}
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[#F1ECE2]">
              Join via code
            </h2>
            <div
              className={`mt-4 font-mono-tabular font-semibold tracking-[0.26em] text-[#F1ECE2] bg-[#14171B] border border-white/12 rounded-xl px-5 py-4 inline-block ${
                isTvMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'
              }`}
            >
              {roomCode}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-center md:justify-start gap-2.5">
              <button
                type="button"
                onClick={() => copyText(roomCode, setCopiedCode)}
                className="px-4 py-2.5 rounded-lg bg-[#262C35] hover:bg-[#303743] text-sm font-medium text-[#F1ECE2] flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                {copiedCode ? <Check className="w-4 h-4 text-[#10B981]" /> : <Copy className="w-4 h-4" />}
                <span>{copiedCode ? 'Code copied' : 'Copy code'}</span>
              </button>
              <button
                type="button"
                onClick={() => copyText(shareUrl, setCopiedLink)}
                className="px-4 py-2.5 rounded-lg bg-[#D4A34A] hover:bg-[#DFB25E] text-sm font-semibold text-[#14171B] flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedLink ? 'Link copied' : 'Copy invite link'}</span>
              </button>
            </div>

            <div className="mt-6 flex items-center justify-center md:justify-start gap-2 text-xs text-[#9AA0A6]">
              <ShieldCheck className="w-4 h-4 text-[#D4A34A] shrink-0" />
              <span>Engine hints & evaluation are strictly disabled during live Friend play.</span>
            </div>

            <button
              type="button"
              onClick={onCancel}
              className="mt-5 inline-flex items-center gap-1.5 text-xs text-[#9AA0A6] hover:text-[#F1ECE2] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Leave room</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
