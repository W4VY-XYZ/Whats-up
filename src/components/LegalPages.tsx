import { ArrowLeft, Lock, ShieldCheck } from 'lucide-react';

interface LegalPageProps {
  page: 'privacy' | 'terms';
}

export function LegalPage({ page }: LegalPageProps) {
  const isPrivacy = page === 'privacy';

  return (
    <div className="min-h-screen px-4 py-10 sm:px-8">
      <div className="mx-auto max-w-2xl">
        <a
          href="/"
          className="print-btn print-btn-surface inline-flex items-center gap-2 px-3.5 py-2 rounded-sm text-xs font-mono-meta mb-6"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to What&apos;s Up?</span>
        </a>

        <article className="print-card p-6 sm:p-8 rounded-sm space-y-6">
          <header
            className="pb-4 border-b-[1.5px] space-y-2"
            style={{ borderColor: 'var(--border-ink)' }}
          >
            <div className="flex items-center gap-2">
              {isPrivacy ? (
                <ShieldCheck
                  className="w-5 h-5"
                  style={{ color: 'var(--accent)' }}
                />
              ) : (
                <Lock
                  className="w-5 h-5"
                  style={{ color: 'var(--accent)' }}
                />
              )}
              <span
                className="font-mono-meta text-xs uppercase tracking-wider"
                style={{ color: 'var(--ink-muted)' }}
              >
                What&apos;s Up? · Last updated December 11, 2026
              </span>
            </div>
            <h1 className="font-display text-3xl sm:text-4xl">
              {isPrivacy ? 'Privacy Policy' : 'Terms & Conditions'}
            </h1>
          </header>

          {isPrivacy ? (
            <div className="space-y-5 text-sm leading-relaxed">
              <section className="space-y-2">
                <h2 className="font-display text-xl">1. Overview</h2>
                <p>
                  <strong>What&apos;s Up?</strong> is a personal mood and voice
                  journal built as an independent side project. Your thoughts
                  are private by design: we do not sell your data, run
                  advertising trackers, or read your journal entries.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">
                  2. Device-Only Mode vs. Cloud Sync
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Device-Only Mode:</strong> You can use What&apos;s
                    Up? without creating an account. All entries and voice
                    recordings stay strictly inside your browser&apos;s local
                    IndexedDB storage on your device.
                  </li>
                  <li>
                    <strong>Cloud Sync Mode (Optional):</strong> If you choose
                    to sign in (for example, with Google via Clerk), your
                    account identifier, name, and email address are used solely
                    to authenticate your session and sync your journal entries
                    and voice recordings to your private cloud storage.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">
                  3. Security &amp; Access
                </h2>
                <p>
                  All data synced to the cloud is encrypted in transit (HTTPS/TLS)
                  and at rest. Access to your cloud entries and voice files is
                  isolated per user using strict Row-Level Security (RLS)
                  policies tied to your authenticated session. The project
                  creator does not access, inspect, or share your personal
                  journal entries.
                </p>
                <p>
                  Optional on-device PIN locks are salted and hashed locally
                  using Web Crypto (PBKDF2-SHA256) and never leave your device.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">
                  4. Your Control, Export &amp; Deletion
                </h2>
                <p>
                  You can export your journal entries as JSON at any time from
                  Settings. If you use Cloud Sync, you can permanently delete
                  all of your cloud-stored entries and voice notes directly from
                  Settings (&ldquo;Delete All Cloud Data&rdquo;) or clear your
                  local device storage at any time.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">5. Contact</h2>
                <p>
                  For privacy questions or data requests, reach out via the
                  project repository at{' '}
                  <a
                    href="https://github.com/W4VY-XYZ/Whats-up"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    github.com/W4VY-XYZ/Whats-up
                  </a>
                  .
                </p>
              </section>
            </div>
          ) : (
            <div className="space-y-5 text-sm leading-relaxed">
              <section className="space-y-2">
                <h2 className="font-display text-xl">
                  1. Acceptance of Terms
                </h2>
                <p>
                  By using <strong>What&apos;s Up?</strong>, you agree to these
                  basic terms. What&apos;s Up? is provided as a free,
                  independent personal journaling side project.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">2. Your Content</h2>
                <p>
                  You retain full ownership of everything you write or record in
                  What&apos;s Up?. You are responsible for keeping backups of
                  important entries (especially when using Device-Only mode,
                  where clearing browser data removes local entries).
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">3. Acceptable Use</h2>
                <p>
                  Please use the app for personal journaling and do not attempt
                  to abuse, disrupt, or bypass authentication or storage
                  protections.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">
                  4. Availability &amp; Disclaimer
                </h2>
                <p>
                  What&apos;s Up? is provided &ldquo;as is&rdquo; without
                  warranties of any kind. While we take care to keep your data
                  safe and sync reliable, we cannot guarantee uninterrupted
                  uptime.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="font-display text-xl">5. Changes</h2>
                <p>
                  These terms may be updated occasionally as the app evolves.
                  Continued use of What&apos;s Up? constitutes acceptance of the
                  updated terms.
                </p>
              </section>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
