import { useState } from 'react';
import { Download } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="w-full h-10 rounded-xl bg-[#1B1F25] hover:bg-[#242A32] border border-white/12 text-xs font-medium text-[#E2DDD2] flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F0C451]"
      >
        <Download className="w-3.5 h-3.5 text-[#D4A34A]" />
        <span>Install app on this device</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full h-10 rounded-xl bg-[#1B1F25] hover:bg-[#242A32] border border-white/12 text-xs font-medium text-[#E2DDD2] flex items-center justify-center gap-2 transition-colors"
        >
          <Download className="w-3.5 h-3.5 text-[#D4A34A]" />
          <span>Add to iPhone / iPad home screen</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowIOSGuide(false);
            }}
          >
            <div className="bg-[#1B1F25] border border-white/12 rounded-2xl p-6 max-w-sm w-full shadow-2xl">
              <h3 className="font-display text-lg font-semibold text-[#F1ECE2]">
                Install on iPhone or iPad
              </h3>
              <p className="mt-2 text-sm text-[#9AA0A6] leading-relaxed">
                1. Tap the <strong className="text-[#F1ECE2]">Share</strong> icon in Safari.
                <br />
                2. Scroll down and choose{' '}
                <strong className="text-[#F1ECE2]">Add to Home Screen</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full h-10 rounded-lg bg-[#D4A34A] text-[#14171B] text-sm font-semibold"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineBanner() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 px-3.5 py-2 rounded-lg bg-[#2B2418] border border-[#D4A34A]/50 text-xs font-medium text-[#F0C451] shadow-xl"
    >
      Offline mode · Computer & local play ready
    </div>
  );
}
