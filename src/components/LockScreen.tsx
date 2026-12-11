import {
  AlertTriangle,
  Check,
  Cloud,
  Delete,
  KeyRound,
  Lock,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import { validatePinFormat } from '../lib/pinCrypto';

const MAX_PIN_LENGTH = 6;
const MIN_PIN_LENGTH = 4;
const KEYPAD_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
] as const;

type RecoveryPanel = 'secret' | 'clerk' | 'erase';

/**
 * Full-screen PIN lock overlay with tactile keypad, keyboard support, cooldown timer,
 * and non-destructive / last-resort recovery modal.
 */
export function LockScreen() {
  const {
    settings,
    mode,
    isOnline,
    isClerkSignedIn,
    unlockWithPin,
    recoverPinWithSecret,
    resetPinWithClerk,
    eraseDeviceData,
  } = useAppSession();

  const pinConfig = settings.pinConfig;

  const [pin, setPin] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isShaking, setIsShaking] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number | null>(() => {
    const persisted = pinConfig?.cooldownUntil ?? null;
    return persisted !== null && persisted > Date.now() ? persisted : null;
  });
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Forgot PIN modal state
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [activePanel, setActivePanel] = useState<RecoveryPanel>('secret');
  const [recoverySecret, setRecoverySecret] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [clerkNewPin, setClerkNewPin] = useState('');
  const [clerkDisablePin, setClerkDisablePin] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [isModalBusy, setIsModalBusy] = useState(false);
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
    };
  }, []);

  // Sync persisted cooldown when settings reload
  useEffect(() => {
    const persisted = pinConfig?.cooldownUntil ?? null;
    if (persisted !== null && persisted > Date.now()) {
      setCooldownUntilMs(persisted);
      setNowMs(Date.now());
    } else {
      setCooldownUntilMs(null);
    }
  }, [pinConfig?.cooldownUntil]);

  // Countdown tick during cooldown
  useEffect(() => {
    if (cooldownUntilMs === null) {
      return;
    }
    const interval = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= cooldownUntilMs) {
        setCooldownUntilMs(null);
        setErrorMessage(null);
      }
    }, 250);
    return () => window.clearInterval(interval);
  }, [cooldownUntilMs]);

  const cooldownSeconds =
    cooldownUntilMs !== null && cooldownUntilMs > nowMs
      ? Math.ceil((cooldownUntilMs - nowMs) / 1000)
      : 0;
  const isCooldownActive = cooldownSeconds > 0;

  const triggerShake = useCallback(() => {
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    setIsShaking(true);
    shakeTimerRef.current = window.setTimeout(() => {
      shakeTimerRef.current = null;
      setIsShaking(false);
    }, 520);
  }, []);

  const handleDigit = useCallback(
    (digit: string) => {
      if (isCooldownActive || isVerifying) {
        return;
      }
      setErrorMessage(null);
      setPin((prev) =>
        prev.length < MAX_PIN_LENGTH ? `${prev}${digit}` : prev,
      );
    },
    [isCooldownActive, isVerifying],
  );

  const handleBackspace = useCallback(() => {
    if (isVerifying) {
      return;
    }
    setErrorMessage(null);
    setPin((prev) => prev.slice(0, -1));
  }, [isVerifying]);

  const handleClear = useCallback(() => {
    if (isVerifying) {
      return;
    }
    setErrorMessage(null);
    setPin('');
  }, [isVerifying]);

  const submitPin = useCallback(async () => {
    if (
      pin.length < MIN_PIN_LENGTH ||
      isVerifying ||
      isCooldownActive
    ) {
      return;
    }

    setIsVerifying(true);
    setErrorMessage(null);
    try {
      const result = await unlockWithPin(pin);
      if (!result.ok) {
        setPin('');
        triggerShake();
        if (result.cooldownRemainingMs > 0) {
          const until = Date.now() + result.cooldownRemainingMs;
          setCooldownUntilMs(until);
          setNowMs(Date.now());
          setErrorMessage(null);
        } else {
          setErrorMessage('Incorrect PIN. Please try again.');
        }
      }
    } finally {
      setIsVerifying(false);
    }
  }, [isCooldownActive, isVerifying, pin, triggerShake, unlockWithPin]);

  const closeForgotModal = useCallback(() => {
    if (isModalBusy) {
      return;
    }
    setShowForgotModal(false);
    setModalError(null);
  }, [isModalBusy]);

  // Keyboard digit entry when Forgot PIN modal is closed, Escape closes modal when open
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (showForgotModal) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeForgotModal();
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (/^\d$/.test(event.key)) {
        event.preventDefault();
        handleDigit(event.key);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        handleBackspace();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        handleClear();
      } else if (
        event.key === 'Enter' &&
        target?.tagName !== 'BUTTON'
      ) {
        event.preventDefault();
        void submitPin();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    closeForgotModal,
    handleBackspace,
    handleClear,
    handleDigit,
    showForgotModal,
    submitPin,
  ]);

  const openForgotModal = () => {
    setActivePanel('secret');
    setRecoverySecret('');
    setNewPin('');
    setConfirmNewPin('');
    setClerkNewPin('');
    setClerkDisablePin(false);
    setModalError(null);
    setShowForgotModal(true);
  };

  const handleSecretRecoverySubmit = async (event: FormEvent) => {
    event.preventDefault();
    setModalError(null);

    if (!recoverySecret.trim()) {
      setModalError('Please enter your recovery secret.');
      return;
    }
    if (!validatePinFormat(newPin)) {
      setModalError('New PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (newPin !== confirmNewPin) {
      setModalError('PIN confirmation does not match.');
      return;
    }

    setIsModalBusy(true);
    try {
      const ok = await recoverPinWithSecret(recoverySecret, newPin);
      if (!ok) {
        setModalError('Recovery secret did not match. Your entries remain untouched.');
        return;
      }
      setShowForgotModal(false);
    } finally {
      setIsModalBusy(false);
    }
  };

  const handleClerkRecoverySubmit = async (event: FormEvent) => {
    event.preventDefault();
    setModalError(null);

    if (!clerkDisablePin && !validatePinFormat(clerkNewPin)) {
      setModalError('New PIN must be 4 to 6 numeric digits.');
      return;
    }

    setIsModalBusy(true);
    try {
      const ok = await resetPinWithClerk(clerkDisablePin ? null : clerkNewPin);
      if (!ok) {
        setModalError(
          'Clerk verification was cancelled or failed. Your entries remain safe and locked.',
        );
        return;
      }
      setShowForgotModal(false);
    } finally {
      setIsModalBusy(false);
    }
  };

  const handleConfirmErase = async () => {
    setModalError(null);
    setIsModalBusy(true);
    try {
      await eraseDeviceData();
      setShowForgotModal(false);
    } finally {
      setIsModalBusy(false);
    }
  };

  const isQuestionRecovery = pinConfig?.recoveryType !== 'code';

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8">
      <motion.div
        data-testid="lock-card"
        data-shaking={isShaking ? 'true' : 'false'}
        initial={{ opacity: 0, y: 12 }}
        animate={
          isShaking
            ? { opacity: 1, y: 0, x: [0, -10, 10, -8, 8, -4, 4, 0] }
            : { opacity: 1, y: 0, x: 0 }
        }
        transition={{ duration: isShaking ? 0.42 : 0.22 }}
        className="print-card w-full max-w-sm p-6 sm:p-7 rounded-sm"
      >
        <div className="flex flex-col items-center text-center mb-6">
          <span
            className="inline-flex items-center justify-center w-12 h-12 rounded-sm border-2 mb-3"
            style={{
              borderColor: 'var(--border-ink)',
              backgroundColor: 'var(--bg-alt)',
            }}
          >
            <Lock className="w-5 h-5" />
          </span>
          <h1 className="font-display text-3xl leading-tight">Journal Locked</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-muted)' }}>
            Enter your 4-6 digit PIN to open What&apos;s Up?
          </p>
        </div>

        {/* PIN dot indicator */}
        <div
          className="flex items-center justify-center gap-3 mb-4 py-3 px-4 rounded-sm border-[1.5px]"
          style={{
            borderColor: 'var(--border-ink)',
            backgroundColor: 'var(--bg-alt)',
          }}
          aria-label={`Entered ${pin.length} of up to ${MAX_PIN_LENGTH} PIN digits`}
        >
          {Array.from({ length: MAX_PIN_LENGTH }, (_, index) => {
            const filled = index < pin.length;
            const requiredSlot = index < MIN_PIN_LENGTH;
            return (
              <span
                key={index}
                className="w-3.5 h-3.5 rounded-full border-[1.5px] transition-colors"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: filled
                    ? 'var(--accent)'
                    : requiredSlot
                      ? 'var(--bg-surface)'
                      : 'transparent',
                  opacity: !filled && !requiredSlot ? 0.45 : 1,
                }}
              />
            );
          })}
        </div>

        {(errorMessage || isCooldownActive) && (
          <div
            role="alert"
            className="mb-4 px-3 py-2 rounded-sm border-[1.5px] text-xs sm:text-sm font-medium text-center"
            style={{
              borderColor: 'var(--danger)',
              backgroundColor: 'var(--danger-soft)',
              color: 'var(--danger)',
            }}
          >
            {isCooldownActive
              ? `Too many failed attempts. Try again in ${cooldownSeconds}s.`
              : errorMessage}
          </div>
        )}

        {/* Tactile keypad */}
        <div className="grid grid-cols-3 gap-2.5 mb-4">
          {KEYPAD_ROWS.flat().map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={isCooldownActive || isVerifying}
              onClick={() => handleDigit(digit)}
              className="print-btn print-btn-surface h-12 rounded-sm font-mono-meta text-lg"
            >
              {digit}
            </button>
          ))}

          <button
            type="button"
            disabled={isVerifying || pin.length === 0}
            onClick={handleClear}
            className="print-btn print-btn-surface h-12 rounded-sm text-xs font-mono-meta uppercase"
          >
            Clear
          </button>

          <button
            type="button"
            disabled={isCooldownActive || isVerifying}
            onClick={() => handleDigit('0')}
            className="print-btn print-btn-surface h-12 rounded-sm font-mono-meta text-lg"
          >
            0
          </button>

          <button
            type="button"
            disabled={isVerifying || pin.length === 0}
            onClick={handleBackspace}
            aria-label="Backspace"
            className="print-btn print-btn-surface h-12 rounded-sm"
          >
            <Delete className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          disabled={
            pin.length < MIN_PIN_LENGTH || isVerifying || isCooldownActive
          }
          onClick={() => void submitPin()}
          className="print-btn print-btn-accent w-full py-2.5 rounded-sm text-sm sm:text-base mb-4"
        >
          <Check className="w-4 h-4" />
          <span>{isVerifying ? 'Unlocking...' : 'Unlock'}</span>
        </button>

        <div className="text-center">
          <button
            type="button"
            onClick={openForgotModal}
            className="text-sm underline underline-offset-4 cursor-pointer font-medium"
            style={{ color: 'var(--ink-muted)' }}
          >
            Forgot PIN?
          </button>
        </div>
      </motion.div>

      {/* Forgot PIN Recovery Modal */}
      {showForgotModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'var(--backdrop-color)' }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="forgot-pin-title"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.18 }}
            className="print-card w-full max-w-md p-6 rounded-sm max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h2 id="forgot-pin-title" className="font-display text-2xl">
                  Recover Journal Access
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                  Choose a recovery method to reset your device PIN.
                </p>
              </div>
              <button
                type="button"
                onClick={closeForgotModal}
                aria-label="Close recovery modal"
                className="print-btn print-btn-surface p-1.5 rounded-sm"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Method selector */}
            <div className="flex flex-wrap gap-2 mb-5">
              <button
                type="button"
                onClick={() => {
                  setActivePanel('secret');
                  setModalError(null);
                }}
                className={`print-btn px-3 py-1.5 rounded-sm text-xs ${
                  activePanel === 'secret'
                    ? 'print-btn-accent'
                    : 'print-btn-surface'
                }`}
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>
                  {isQuestionRecovery ? 'Security Question' : 'Recovery Code'}
                </span>
              </button>

              {mode === 'cloud' && (
                <button
                  type="button"
                  onClick={() => {
                    setActivePanel('clerk');
                    setModalError(null);
                  }}
                  className={`print-btn px-3 py-1.5 rounded-sm text-xs ${
                    activePanel === 'clerk'
                      ? 'print-btn-accent'
                      : 'print-btn-surface'
                  }`}
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>Verify via Clerk</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setActivePanel('erase');
                  setModalError(null);
                }}
                className={`print-btn px-3 py-1.5 rounded-sm text-xs ${
                  activePanel === 'erase'
                    ? 'print-btn-accent'
                    : 'print-btn-surface'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Erase Device Data &amp; Reset PIN</span>
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mb-4 px-3 py-2 rounded-sm border-[1.5px] text-xs sm:text-sm"
                style={{
                  borderColor: 'var(--danger)',
                  backgroundColor: 'var(--danger-soft)',
                  color: 'var(--danger)',
                }}
              >
                {modalError}
              </div>
            )}

            {activePanel === 'secret' && (
              <form
                onSubmit={(e) => void handleSecretRecoverySubmit(e)}
                className="space-y-3.5"
              >
                {isQuestionRecovery && pinConfig?.recoveryQuestion && (
                  <div
                    className="p-3 rounded-sm border-[1.5px] text-sm"
                    style={{
                      borderColor: 'var(--border-ink)',
                      backgroundColor: 'var(--bg-alt)',
                    }}
                  >
                    <span
                      className="block font-mono-meta text-[11px] uppercase mb-1"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Security Question
                    </span>
                    <p className="font-medium">{pinConfig.recoveryQuestion}</p>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="recovery-secret-input"
                    className="block text-xs font-mono-meta uppercase mb-1"
                  >
                    {isQuestionRecovery ? 'Recovery Answer' : 'Recovery Code'}
                  </label>
                  <input
                    id="recovery-secret-input"
                    type="text"
                    value={recoverySecret}
                    onChange={(e) => setRecoverySecret(e.target.value)}
                    placeholder={
                      isQuestionRecovery ? 'Enter your answer' : 'XXXX-XXXX-XXXX'
                    }
                    className="print-input px-3 py-2 rounded-sm text-sm"
                    autoComplete="off"
                  />
                </div>

                <div>
                  <label
                    htmlFor="recovery-new-pin"
                    className="block text-xs font-mono-meta uppercase mb-1"
                  >
                    New PIN
                  </label>
                  <input
                    id="recovery-new-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={MAX_PIN_LENGTH}
                    value={newPin}
                    onChange={(e) =>
                      setNewPin(e.target.value.replace(/\D/g, ''))
                    }
                    placeholder="4-6 digits"
                    className="print-input px-3 py-2 rounded-sm text-sm"
                  />
                </div>

                <div>
                  <label
                    htmlFor="recovery-confirm-pin"
                    className="block text-xs font-mono-meta uppercase mb-1"
                  >
                    Confirm New PIN
                  </label>
                  <input
                    id="recovery-confirm-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={MAX_PIN_LENGTH}
                    value={confirmNewPin}
                    onChange={(e) =>
                      setConfirmNewPin(e.target.value.replace(/\D/g, ''))
                    }
                    placeholder="Repeat new PIN"
                    className="print-input px-3 py-2 rounded-sm text-sm"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isModalBusy}
                  className="print-btn print-btn-accent w-full py-2.5 rounded-sm text-sm"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>
                    {isQuestionRecovery
                      ? 'Reset PIN with Answer'
                      : 'Reset PIN with Code'}
                  </span>
                </button>
              </form>
            )}

            {activePanel === 'clerk' && (
              <form
                onSubmit={(e) => void handleClerkRecoverySubmit(e)}
                className="space-y-4"
              >
                <div
                  className="p-3 rounded-sm border-[1.5px] text-xs sm:text-sm leading-relaxed"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--bg-alt)',
                  }}
                >
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0" />
                    <p>
                      Clerk will ask you to re-verify your identity before
                      resetting your device PIN. Your journal entries and voice
                      notes stay intact.
                    </p>
                  </div>
                </div>

                {(!isOnline || !isClerkSignedIn) && (
                  <p className="text-xs font-mono-meta" style={{ color: 'var(--danger)' }}>
                    {!isOnline
                      ? 'An active internet connection is required for Clerk verification.'
                      : 'Sign in with Clerk while online to use account step-up recovery.'}
                  </p>
                )}

                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clerkDisablePin}
                    onChange={(e) => setClerkDisablePin(e.target.checked)}
                  />
                  <span>Remove PIN lock instead of setting a new PIN</span>
                </label>

                {!clerkDisablePin && (
                  <div>
                    <label
                      htmlFor="clerk-new-pin"
                      className="block text-xs font-mono-meta uppercase mb-1"
                    >
                      New PIN (Clerk)
                    </label>
                    <input
                      id="clerk-new-pin"
                      type="password"
                      inputMode="numeric"
                      maxLength={MAX_PIN_LENGTH}
                      value={clerkNewPin}
                      onChange={(e) =>
                        setClerkNewPin(e.target.value.replace(/\D/g, ''))
                      }
                      placeholder="4-6 digits"
                      className="print-input px-3 py-2 rounded-sm text-sm"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isModalBusy || !isOnline || !isClerkSignedIn}
                  className="print-btn print-btn-accent w-full py-2.5 rounded-sm text-sm"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {isModalBusy ? 'Verifying...' : 'Verify & Reset PIN'}
                  </span>
                </button>
              </form>
            )}

            {activePanel === 'erase' && (
              <div className="space-y-4">
                <div
                  className="p-3.5 rounded-sm border-[1.5px] text-xs sm:text-sm leading-relaxed"
                  style={{
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                  }}
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="w-4 h-4 mt-0.5 shrink-0"
                      style={{ color: 'var(--danger)' }}
                    />
                    <div>
                      <p className="font-semibold mb-1">
                        Last-Resort Device Wipe
                      </p>
                      <p>
                        This permanently deletes all journal entries, voice
                        notes, and PIN settings stored on this device. Cloud
                        entries already synced to your account are not deleted.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={isModalBusy}
                    onClick={() => setActivePanel('secret')}
                    className="print-btn print-btn-surface flex-1 py-2.5 rounded-sm text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isModalBusy}
                    onClick={() => void handleConfirmErase()}
                    className="print-btn flex-1 py-2.5 rounded-sm text-sm font-semibold"
                    style={{
                      backgroundColor: 'var(--danger)',
                      color: 'var(--accent-ink)',
                    }}
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Confirm Permanent Erase</span>
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </div>
      )}
    </div>
  );
}
