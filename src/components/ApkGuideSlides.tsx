import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  X,
} from 'lucide-react';

interface ApkGuideSlidesProps {
  onClose: () => void;
  onOpenFlutterKit: () => void;
}

interface VisualSlide {
  step: string;
  title: string;
  caption: string;
  image: string;
  alt: string;
  tips: string[];
  linkButton?: { label: string; href: string };
}

const SLIDES: VisualSlide[] = [
  {
    step: 'Welcome',
    title: 'Turn this game into a phone & TV app',
    caption: 'No coding needed. Follow these 5 simple picture steps using free websites on any computer.',
    image: '/src/assets/images/apk_slide_overview_1798448725280.jpg',
    alt: 'Laptop chess board converting to Android phone and TV app',
    tips: [
      'Works on Android phones, tablets, and Android TV',
      'Completely free — no credit card or paid plan needed',
    ],
  },
  {
    step: 'Step 1 of 5',
    title: 'Save your game to GitHub',
    caption: 'Click the GitHub button in chat (in AI Studio), sign in to a free GitHub account, and save this project there.',
    image: '/src/assets/images/apk_slide_github_1798450398308.jpg',
    alt: 'Golden chess board saving into a GitHub folder with a green checkmark',
    tips: [
      'If you don’t have GitHub yet, make a free account at github.com',
      'Pick a simple name like "crownline-chess" and click Create / Push',
    ],
    linkButton: { label: 'Open GitHub (Free)', href: 'https://github.com/signup' },
  },
  {
    step: 'Step 2 of 5',
    title: 'Turn it into a free public link on Netlify',
    caption: 'Sign in to Netlify with GitHub, choose your new chess folder, and click Deploy.',
    image: '/src/assets/images/apk_slide_netlify_import_1798450400338.jpg',
    alt: 'GitHub folder flowing through Netlify into a live public globe website with green checkmark',
    tips: [
      'Click "Add new site" → "Import an existing project" → "GitHub"',
      'Wait ~1 minute, then copy your new https://….netlify.app link',
    ],
    linkButton: { label: 'Open Netlify (Free)', href: 'https://app.netlify.com/' },
  },
  {
    step: 'Step 3 of 5',
    title: 'Paste your Netlify link on PWABuilder',
    caption: 'Paste your new https://….netlify.app link into the box and click the green Android button.',
    image: '/src/assets/images/apk_slide_create_btn_1798448727137.jpg',
    alt: 'Pasting link into box with green checkmark and golden Create APK button',
    tips: [
      'Click "Start" (do NOT paste the ais-dev preview link)',
      'Click "Package for stores" → choose "Android" → click "Generate"',
    ],
    linkButton: { label: 'Open PWABuilder (Free)', href: 'https://www.pwabuilder.com/' },
  },
  {
    step: 'Step 4 of 5',
    title: 'Open the ZIP and grab the APK file',
    caption: 'Double-click the downloaded ZIP folder. Inside you will find the .apk app file.',
    image: '/src/assets/images/apk_slide_transfer_file_1798448728653.jpg',
    alt: 'Unzipping folder to pull out Android APK file and sending to USB or phone',
    tips: [
      'For Phone: send the .apk file via USB cable, Google Drive, or WhatsApp',
      'For Android TV: copy the .apk file onto a USB pen drive and plug it into the TV',
    ],
  },
  {
    step: 'Step 5 of 5',
    title: 'Tap to install and play!',
    caption: 'Tap the .apk file on your phone or TV. If asked, tap "Allow" once, then tap "Install".',
    image: '/src/assets/images/apk_slide_install_done_1798448726684.jpg',
    alt: 'Android phone and TV both displaying the installed Crownline Chess crown icon with green checkmarks',
    tips: [
      'On Android TV, turn on "TV Mode" at the top so your remote arrows move pieces',
      'You’re all set — enjoy Crownline Chess!',
    ],
  },
];

export function ApkGuideSlides({ onClose, onOpenFlutterKit }: ApkGuideSlidesProps) {
  const [index, setIndex] = useState(0);
  const [imgError, setImgError] = useState<Record<number, boolean>>({});

  const current = SLIDES[index];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        setIndex((i) => Math.min(SLIDES.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Simple visual GitHub to APK guide"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl bg-[#181C22] border border-white/12 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-subtle-pop">
        {/* Clean Header */}
        <div className="flex items-center justify-between px-5 sm:px-7 py-3.5 border-b border-white/8 bg-[#14171B]">
          <div className="flex items-center gap-2.5 text-xs sm:text-sm">
            <span className="font-semibold text-[#F1ECE2]">Easy APK Picture Guide</span>
            <span className="text-[#9AA0A6]" aria-hidden="true">·</span>
            <span className="font-mono-tabular text-[#D4A34A]">
              Slide {index + 1} of {SLIDES.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close picture guide"
            className="w-9 h-9 rounded-lg hover:bg-white/10 flex items-center justify-center text-[#9AA0A6] hover:text-[#F1ECE2] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Visual Slide Content */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-5 sm:py-6 flex flex-col gap-5">
          {/* Giant 16:9 Graphic Illustration */}
          <div className="w-full aspect-video max-h-[340px] rounded-xl overflow-hidden bg-[#14171B] border border-white/10 flex items-center justify-center relative mx-auto">
            {!imgError[index] ? (
              <img
                key={current.image}
                src={current.image}
                alt={current.alt}
                referrerPolicy="no-referrer"
                onError={() => setImgError((prev) => ({ ...prev, [index]: true }))}
                className="w-full h-full object-cover animate-subtle-pop"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-[#9AA0A6]">
                <ImageIcon className="w-8 h-8 text-[#D4A34A]" />
                <span className="text-xs">{current.title}</span>
              </div>
            )}
          </div>

          {/* Simple Large Text */}
          <div className="text-center max-w-2xl mx-auto">
            <div className="text-xs font-semibold text-[#D4A34A] mb-1">
              {current.step}
            </div>
            <h2
              className="font-display text-2xl sm:text-3xl font-semibold text-[#F1ECE2] leading-tight"
              style={{ textWrap: 'balance' }}
            >
              {current.title}
            </h2>
            <p className="mt-2 text-sm sm:text-base text-[#C5C0B6] leading-relaxed">
              {current.caption}
            </p>

            {/* Two Short Plain-English Tips */}
            <div className="mt-4 flex flex-col gap-1.5 text-xs sm:text-sm text-[#9AA0A6]">
              {current.tips.map((tip) => (
                <div key={tip} className="flex items-center justify-center gap-2">
                  <span className="text-[#10B981] font-bold" aria-hidden="true">✓</span>
                  <span>{tip}</span>
                </div>
              ))}
            </div>

            {/* One Big Friendly Action Button */}
            {current.linkButton && (
              <div className="mt-5 flex justify-center">
                <a
                  href={current.linkButton.href}
                  target="_blank"
                  rel="noreferrer"
                  className="h-12 px-6 rounded-xl bg-[#D4A34A] hover:bg-[#DFB25E] text-[#14171B] text-sm sm:text-base font-semibold inline-flex items-center gap-2 transition-colors shadow-lg"
                >
                  <span>{current.linkButton.label}</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            )}
          </div>
        </div>

        {/* Big Friendly Navigation Bar */}
        <div className="px-5 sm:px-7 py-4 border-t border-white/8 bg-[#14171B] flex items-center justify-between gap-4">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            className="h-11 px-5 rounded-xl bg-[#22272E] hover:bg-[#2C333D] disabled:opacity-35 text-sm font-medium text-[#F1ECE2] flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Back</span>
          </button>

          <div className="flex flex-col items-center gap-1.5">
            <div className="flex items-center gap-2" role="tablist" aria-label="Slide selector">
              {SLIDES.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={idx === index}
                  aria-label={`Slide ${idx + 1}`}
                  onClick={() => setIndex(idx)}
                  className={`h-2.5 rounded-full transition-all ${
                    idx === index ? 'w-7 bg-[#D4A34A]' : 'w-2.5 bg-white/20 hover:bg-white/40'
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFlutterKit();
              }}
              className="text-[11px] text-[#7D8590] hover:text-[#D4A34A] transition-colors whitespace-nowrap"
            >
              For programmers: open code kit
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (index === SLIDES.length - 1) onClose();
              else setIndex((i) => Math.min(SLIDES.length - 1, i + 1));
            }}
            className="h-11 px-5 rounded-xl bg-[#D4A34A] hover:bg-[#DFB25E] text-sm font-semibold text-[#14171B] flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <span>{index === SLIDES.length - 1 ? 'Play Chess' : 'Next'}</span>
            {index < SLIDES.length - 1 && <ChevronRight className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
