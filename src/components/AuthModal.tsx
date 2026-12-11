import { useSignIn, useSignUp } from '@clerk/react/legacy';
import {
  AlertCircle,
  ArrowLeft,
  KeyRound,
  Loader2,
  Mail,
  UserPlus,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import { BrandLogo } from './BrandLogo';

type AuthTab = 'sign-in' | 'sign-up';
type SignInMethod = 'password' | 'email-code';

function extractClerkErrorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'errors' in error &&
    Array.isArray((error as { errors?: unknown[] }).errors)
  ) {
    const first = (error as { errors: Array<{ longMessage?: string; message?: string }> })
      .errors[0];
    if (first?.longMessage) {
      return first.longMessage;
    }
    if (first?.message) {
      return first.message;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Authentication failed. Please check your details and try again.';
}

function ClerkAuthForm({ onClose }: { onClose: () => void }) {
  const { isLoaded: isSignInLoaded, signIn, setActive: setSignInActive } = useSignIn();
  const { isLoaded: isSignUpLoaded, signUp, setActive: setSignUpActive } = useSignUp();

  const [tab, setTab] = useState<AuthTab>('sign-in');
  const [signInMethod, setSignInMethod] = useState<SignInMethod>('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [pendingEmailCodeSignIn, setPendingEmailCodeSignIn] = useState(false);
  const [pendingEmailVerification, setPendingEmailVerification] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const resetMessages = () => {
    setErrorMessage(null);
  };

  const handleTabChange = (nextTab: AuthTab) => {
    setTab(nextTab);
    setPendingEmailCodeSignIn(false);
    setPendingEmailVerification(false);
    setVerificationCode('');
    resetMessages();
  };

  const handleGoogleOAuth = async () => {
    if (!isSignInLoaded || !signIn) {
      return;
    }
    resetMessages();
    setIsSubmitting(true);
    try {
      await signIn.authenticateWithRedirect({
        strategy: 'oauth_google',
        redirectUrl: `${window.location.origin}/sso-callback`,
        redirectUrlComplete: window.location.origin,
      });
    } catch (error) {
      setErrorMessage(extractClerkErrorMessage(error));
      setIsSubmitting(false);
    }
  };

  const handleSignInSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isSignInLoaded || !signIn) {
      return;
    }
    resetMessages();
    setIsSubmitting(true);

    try {
      if (signInMethod === 'password') {
        const result = await signIn.create({
          identifier: identifier.trim(),
          password,
        });
        if (result.status === 'complete' && result.createdSessionId) {
          await setSignInActive({ session: result.createdSessionId });
          onClose();
          return;
        }
        setErrorMessage('Additional verification is required to complete sign-in.');
      } else if (!pendingEmailCodeSignIn) {
        const attempt = await signIn.create({
          identifier: identifier.trim(),
        });
        const emailFactor = attempt.supportedFirstFactors?.find(
          (factor) => factor.strategy === 'email_code',
        );
        if (!emailFactor || !('emailAddressId' in emailFactor)) {
          setErrorMessage('Email code sign-in is not available for this account.');
          return;
        }
        await signIn.prepareFirstFactor({
          strategy: 'email_code',
          emailAddressId: emailFactor.emailAddressId,
        });
        setPendingEmailCodeSignIn(true);
      } else {
        const result = await signIn.attemptFirstFactor({
          strategy: 'email_code',
          code: verificationCode.trim(),
        });
        if (result.status === 'complete' && result.createdSessionId) {
          await setSignInActive({ session: result.createdSessionId });
          onClose();
          return;
        }
        setErrorMessage('Verification incomplete. Please check the code and try again.');
      }
    } catch (error) {
      setErrorMessage(extractClerkErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignUpSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isSignUpLoaded || !signUp) {
      return;
    }
    resetMessages();
    setIsSubmitting(true);

    try {
      if (!pendingEmailVerification) {
        const result = await signUp.create({
          emailAddress: email.trim(),
          username: username.trim(),
          password: signUpPassword,
        });
        if (result.status === 'complete' && result.createdSessionId) {
          await setSignUpActive({ session: result.createdSessionId });
          onClose();
          return;
        }
        await signUp.prepareEmailAddressVerification({
          strategy: 'email_code',
        });
        setPendingEmailVerification(true);
      } else {
        const result = await signUp.attemptEmailAddressVerification({
          code: verificationCode.trim(),
        });
        if (result.status === 'complete' && result.createdSessionId) {
          await setSignUpActive({ session: result.createdSessionId });
          onClose();
          return;
        }
        setErrorMessage('Verification incomplete. Please check the code and try again.');
      }
    } catch (error) {
      setErrorMessage(extractClerkErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  const isBusy = isSubmitting || (tab === 'sign-in' ? !isSignInLoaded : !isSignUpLoaded);

  return (
    <div className="space-y-5">
      <div
        role="tablist"
        aria-label="Authentication mode"
        className="grid grid-cols-2 gap-2 p-1 rounded-sm border-[1.5px]"
        style={{
          borderColor: 'var(--border-ink)',
          backgroundColor: 'var(--bg-alt)',
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sign-in'}
          onClick={() => handleTabChange('sign-in')}
          className={`px-3 py-2 rounded-sm text-xs font-mono-meta uppercase tracking-wider transition-colors ${
            tab === 'sign-in' ? 'print-btn-accent' : ''
          }`}
        >
          Sign In
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sign-up'}
          onClick={() => handleTabChange('sign-up')}
          className={`px-3 py-2 rounded-sm text-xs font-mono-meta uppercase tracking-wider transition-colors ${
            tab === 'sign-up' ? 'print-btn-accent' : ''
          }`}
        >
          Create Account
        </button>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="p-3 rounded-sm border-[1.5px] flex items-start gap-2.5 text-xs"
          style={{
            borderColor: 'var(--accent)',
            backgroundColor: 'var(--bg-alt)',
          }}
        >
          <AlertCircle
            className="w-4 h-4 shrink-0 mt-0.5"
            style={{ color: 'var(--accent)' }}
            aria-hidden="true"
          />
          <span>{errorMessage}</span>
        </div>
      )}

      <button
        type="button"
        disabled={isBusy}
        onClick={() => void handleGoogleOAuth()}
        className="print-btn print-btn-surface w-full py-2.5 px-4 rounded-sm text-sm justify-center"
      >
        <span>Continue with Google</span>
      </button>

      <div className="flex items-center gap-3">
        <div
          className="h-px flex-1"
          style={{ backgroundColor: 'var(--border-ink)' }}
        />
        <span
          className="font-mono-meta text-[11px] uppercase tracking-wider"
          style={{ color: 'var(--ink-muted)' }}
        >
          or
        </span>
        <div
          className="h-px flex-1"
          style={{ backgroundColor: 'var(--border-ink)' }}
        />
      </div>

      {tab === 'sign-in' ? (
        <form onSubmit={(e) => void handleSignInSubmit(e)} className="space-y-4">
          {!pendingEmailCodeSignIn ? (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signin-identifier"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Email or Username
                </label>
                <input
                  id="auth-signin-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-sans bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>

              {signInMethod === 'password' && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="auth-signin-password"
                    className="block font-mono-meta text-xs uppercase tracking-wider"
                  >
                    Password
                  </label>
                  <input
                    id="auth-signin-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-sans bg-transparent"
                    style={{ borderColor: 'var(--border-ink)' }}
                  />
                </div>
              )}

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSignInMethod((prev) =>
                      prev === 'password' ? 'email-code' : 'password',
                    );
                    resetMessages();
                  }}
                  className="underline underline-offset-2 font-mono-meta"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {signInMethod === 'password'
                    ? 'Use Email Code instead'
                    : 'Use Password instead'}
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Enter the verification code sent to <strong>{identifier}</strong>.
              </p>
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signin-code"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Email Code
                </label>
                <input
                  id="auth-signin-code"
                  type="text"
                  inputMode="numeric"
                  required
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-mono-meta bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingEmailCodeSignIn(false);
                  setVerificationCode('');
                  resetMessages();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-mono-meta underline underline-offset-2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Back</span>
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={isBusy}
            className="print-btn print-btn-accent w-full py-2.5 px-4 rounded-sm text-sm justify-center"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : signInMethod === 'email-code' ? (
              <Mail className="w-4 h-4" aria-hidden="true" />
            ) : (
              <KeyRound className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {pendingEmailCodeSignIn
                ? 'Verify Code'
                : signInMethod === 'email-code'
                  ? 'Send Email Code'
                  : 'Sign In'}
            </span>
          </button>
        </form>
      ) : (
        <form onSubmit={(e) => void handleSignUpSubmit(e)} className="space-y-4">
          {!pendingEmailVerification ? (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signup-email"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Email
                </label>
                <input
                  id="auth-signup-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-sans bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signup-username"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Username
                </label>
                <input
                  id="auth-signup-username"
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="printshop_writer"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-sans bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signup-password"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Password
                </label>
                <input
                  id="auth-signup-password"
                  type="password"
                  required
                  autoComplete="new-password"
                  value={signUpPassword}
                  onChange={(e) => setSignUpPassword(e.target.value)}
                  placeholder="Create a password"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-sans bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Enter the verification code sent to <strong>{email}</strong>.
              </p>
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-signup-code"
                  className="block font-mono-meta text-xs uppercase tracking-wider"
                >
                  Email Verification Code
                </label>
                <input
                  id="auth-signup-code"
                  type="text"
                  inputMode="numeric"
                  required
                  value={verificationCode}
                  onChange={(e) => setVerificationCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2.5 rounded-sm border-[1.5px] text-sm font-mono-meta bg-transparent"
                  style={{ borderColor: 'var(--border-ink)' }}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingEmailVerification(false);
                  setVerificationCode('');
                  resetMessages();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-mono-meta underline underline-offset-2"
                style={{ color: 'var(--ink-muted)' }}
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Back</span>
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={isBusy}
            className="print-btn print-btn-accent w-full py-2.5 px-4 rounded-sm text-sm justify-center"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <UserPlus className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {pendingEmailVerification ? 'Verify Email' : 'Create Account'}
            </span>
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * Custom Terracotta Printshop authentication modal replacing Clerk's built-in modal.
 */
export function AuthModal() {
  const { isAuthModalOpen, closeAuthModal, isClerkAvailable } = useAppSession();

  useEffect(() => {
    if (!isAuthModalOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeAuthModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeAuthModal, isAuthModalOpen]);

  if (!isAuthModalOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          closeAuthModal();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        className="print-card w-full max-w-md rounded-sm p-6 sm:p-7 space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandLogo size={32} />
            <div>
              <h2 id="auth-modal-title" className="font-display text-2xl leading-tight">
                Cloud Sync Account
              </h2>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Sign in or create an account to sync across devices.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeAuthModal}
            aria-label="Close authentication modal"
            className="print-btn print-btn-surface p-2 rounded-sm"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {isClerkAvailable ? (
          <ClerkAuthForm onClose={closeAuthModal} />
        ) : (
          <div
            role="status"
            className="p-4 rounded-sm border-[1.5px] space-y-2 text-sm"
            style={{
              borderColor: 'var(--border-ink)',
              backgroundColor: 'var(--bg-alt)',
            }}
          >
            <p className="font-medium">Clerk configuration required</p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              Cloud Sync requires{' '}
              <code className="font-mono-meta">VITE_CLERK_PUBLISHABLE_KEY</code>{' '}
              to be configured in your environment. You can continue using
              Device-Only mode offline.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
