import {
  ArrowRight,
  Cloud,
  Lock,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import { BrandLogo } from './BrandLogo';

/**
 * First-launch mode selection screen offering Device-Only or Clerk Cloud Sync.
 */
export function OnboardingScreen() {
  const {
    settings,
    isClerkAvailable,
    toggleTheme,
    chooseDeviceOnly,
    triggerSignIn,
  } = useAppSession();
  const [isSubmittingLocal, setIsSubmittingLocal] = useState(false);

  const handleChooseDeviceOnly = async () => {
    setIsSubmittingLocal(true);
    try {
      await chooseDeviceOnly();
    } finally {
      setIsSubmittingLocal(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between px-4 py-6 sm:px-8 sm:py-10">
      <header className="mx-auto w-full max-w-4xl flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span
            className="print-pill px-2.5 py-1.5 rounded-sm font-mono-meta uppercase tracking-wider"
            aria-hidden="true"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Offline-First Journal
          </span>
        </div>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="print-btn print-btn-surface px-3 py-2 rounded-sm text-sm"
          aria-label={
            settings.theme === 'dark'
              ? 'Switch to light theme'
              : 'Switch to dark theme'
          }
        >
          {settings.theme === 'dark' ? (
            <>
              <Sun className="w-4 h-4" />
              <span>Parchment</span>
            </>
          ) : (
            <>
              <Moon className="w-4 h-4" />
              <span>Charcoal</span>
            </>
          )}
        </button>
      </header>

      <main className="mx-auto w-full max-w-4xl my-auto py-8">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="mb-8 sm:mb-10"
        >
          <div className="flex items-center gap-3 mb-3">
            <BrandLogo size={36} />
            <h1 className="font-display text-4xl sm:text-6xl tracking-tight leading-none">
              What&apos;s Up?
            </h1>
          </div>
          <p
            className="text-base sm:text-lg max-w-xl leading-relaxed"
            style={{ color: 'var(--ink-muted)' }}
          >
            Capture your mood, thoughts, and voice notes on paper-warm pages.
            Choose where your journal lives before you write your first entry.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6">
          <motion.section
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.05 }}
            className="print-card p-6 sm:p-7 rounded-sm flex flex-col justify-between gap-6"
          >
            <div>
              <div className="flex items-center justify-between gap-3 mb-4">
                <span
                  className="inline-flex items-center justify-center w-11 h-11 rounded-sm border-[1.5px]"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--bg-alt)',
                  }}
                >
                  <Smartphone className="w-5 h-5" />
                </span>
                <span className="print-pill px-2.5 py-1 rounded-sm">
                  No Account Required
                </span>
              </div>

              <h2 className="font-display text-2xl sm:text-3xl mb-2">
                Device-Only
              </h2>
              <p
                className="text-sm leading-relaxed mb-4"
                style={{ color: 'var(--ink-muted)' }}
              >
                Start writing immediately with zero sign-up. You can still add an
                on-device PIN lock, export JSON backups, or upgrade to Cloud Sync
                whenever you want.
              </p>

              <div
                className="p-3.5 rounded-sm border-[1.5px] text-xs sm:text-sm leading-relaxed"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: 'var(--bg-alt)',
                }}
              >
                <div className="flex items-start gap-2.5">
                  <Lock className="w-4 h-4 mt-0.5 shrink-0" />
                  <p>
                    Your entries and voice notes stay strictly on this device.
                    Clearing browser storage or losing this device removes them
                    unless you export a backup or sign in later.
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={isSubmittingLocal}
              onClick={() => void handleChooseDeviceOnly()}
              className="print-btn print-btn-surface w-full px-4 py-3 rounded-sm text-sm sm:text-base"
            >
              <span>
                {isSubmittingLocal ? 'Preparing Device...' : 'Continue Device-Only'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </motion.section>

          <motion.section
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.12 }}
            className="print-card p-6 sm:p-7 rounded-sm flex flex-col justify-between gap-6"
          >
            <div>
              <div className="flex items-center justify-between gap-3 mb-4">
                <span
                  className="inline-flex items-center justify-center w-11 h-11 rounded-sm border-[1.5px]"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--sage-soft)',
                    color: 'var(--sage)',
                  }}
                >
                  <Cloud className="w-5 h-5" />
                </span>
                <span className="print-pill px-2.5 py-1 rounded-sm">
                  Sync Across Devices
                </span>
              </div>

              <h2 className="font-display text-2xl sm:text-3xl mb-2">
                Cloud Sync
              </h2>
              <p
                className="text-sm leading-relaxed mb-4"
                style={{ color: 'var(--ink-muted)' }}
              >
                Sign in with Clerk to keep an offline-ready local journal that
                automatically backs up your entries and voice notes to your
                private cloud library.
              </p>

              <div
                className="p-3.5 rounded-sm border-[1.5px] text-xs sm:text-sm leading-relaxed"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: 'var(--bg-alt)',
                }}
              >
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0" />
                  <p>
                    Works offline with cached entries and queues edits until your
                    connection returns. Sign-out cleanly clears cached cloud
                    entries from shared devices.
                  </p>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                disabled={!isClerkAvailable}
                onClick={triggerSignIn}
                className="print-btn print-btn-accent w-full px-4 py-3 rounded-sm text-sm sm:text-base"
              >
                <span>Sign In</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              {!isClerkAvailable && (
                <p
                  className="text-xs font-mono-meta text-center"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Cloud sign-in requires VITE_CLERK_PUBLISHABLE_KEY to be set.
                </p>
              )}
            </div>
          </motion.section>
        </div>
      </main>

      <footer
        className="mx-auto w-full max-w-4xl text-xs font-mono-meta flex flex-wrap items-center justify-between gap-2 pt-4"
        style={{ color: 'var(--ink-muted)' }}
      >
        <span>Local IndexedDB storage ready</span>
        <div className="flex items-center gap-3">
          <a href="/privacy" className="underline hover:opacity-80">
            Privacy Policy
          </a>
          <span>·</span>
          <a href="/terms" className="underline hover:opacity-80">
            Terms &amp; Conditions
          </a>
        </div>
        <span>Supports 4-6 digit PIN lock &amp; JSON backups</span>
      </footer>
    </div>
  );
}
