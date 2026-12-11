import { AuthenticateWithRedirectCallback } from '@clerk/react';
import { AlertCircle, BookOpen, LogIn } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { ComposerCard } from './components/ComposerCard';
import { EntryCard } from './components/EntryCard';
import { EntryModal } from './components/EntryModal';
import { LegalPage } from './components/LegalPages';
import { LockScreen } from './components/LockScreen';
import { MigrationModal } from './components/MigrationModal';
import { MoodCadenceStrip } from './components/MoodCadenceStrip';
import { OnboardingScreen } from './components/OnboardingScreen';
import { SearchFilterBar } from './components/SearchFilterBar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { TopBar } from './components/TopBar';
import { useAppSession } from './context/AppSessionContext';
import { filterEntries, listActiveEntries } from './lib/entriesRepository';
import type { JournalEntry, MoodId } from './types/journal';

/**
 * Root application shell orchestrating boot state, onboarding, PIN lock,
 * and the unlocked Terracotta Printshop studio desk workspace.
 */
export function App() {
  const {
    database,
    mode,
    activeUserId,
    isBooting,
    isUnlocked,
    requiresSignIn,
    isClerkAvailable,
    pendingMigrationCount,
    entriesVersion,
    triggerSignIn,
  } = useAppSession();

  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [search, setSearch] = useState('');
  const [selectedMood, setSelectedMood] = useState<MoodId | 'all'>('all');
  const [openEntry, setOpenEntry] = useState<JournalEntry | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  useEffect(() => {
    if (mode === 'unset' || !isUnlocked) {
      setEntries([]);
      setOpenEntry(null);
      setIsSettingsOpen(false);
      return;
    }
    if (isBooting) {
      return;
    }

    let cancelled = false;
    void listActiveEntries(activeUserId, database).then((active) => {
      if (cancelled) {
        return;
      }
      setEntries(active);
      setOpenEntry((prev) =>
        prev ? (active.find((item) => item.id === prev.id) ?? null) : null,
      );
    });

    return () => {
      cancelled = true;
    };
  }, [activeUserId, database, entriesVersion, isBooting, isUnlocked, mode]);

  const visibleEntries = useMemo(
    () =>
      filterEntries(entries, {
        mood: selectedMood,
        search,
      }),
    [entries, search, selectedMood],
  );

  if (isBooting) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div
          role="status"
          className="print-card rounded-sm px-6 py-5 text-center space-y-1.5"
        >
          <h1 className="font-display text-3xl leading-none">What&apos;s Up?</h1>
          <p
            className="font-mono-meta text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            Opening your journal...
          </p>
        </div>
      </div>
    );
  }

  const pathname =
    typeof window !== 'undefined' ? window.location.pathname : '/';

  if (pathname === '/privacy') {
    return <LegalPage page="privacy" />;
  }

  if (pathname === '/terms') {
    return <LegalPage page="terms" />;
  }

  const isSsoCallback =
    typeof window !== 'undefined' &&
    window.location.pathname === '/sso-callback' &&
    isClerkAvailable;

  if (isSsoCallback) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="print-card px-8 py-6 rounded-sm text-center">
          <h1 className="font-display text-3xl mb-2">What&apos;s Up?</h1>
          <p
            className="font-mono-meta text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            Completing sign-in...
          </p>
          <AuthenticateWithRedirectCallback />
        </div>
      </div>
    );
  }

  if (mode === 'unset') {
    return (
      <>
        <OnboardingScreen />
        <AuthModal />
      </>
    );
  }

  if (!isUnlocked) {
    return (
      <>
        <LockScreen />
        <AuthModal />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar onOpenSettings={() => setIsSettingsOpen(true)} />

      {requiresSignIn && (
        <div
          role="status"
          className="border-b-[1.5px]"
          style={{
            borderColor: 'var(--border-ink)',
            backgroundColor: 'var(--bg-alt)',
          }}
        >
          <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-xs sm:text-sm">
              <AlertCircle
                className="w-4 h-4 shrink-0"
                style={{ color: 'var(--accent)' }}
                aria-hidden="true"
              />
              <span>
                Cloud session expired. You can still write offline; sign in to
                sync changes across devices.
              </span>
            </p>
            <button
              type="button"
              disabled={!isClerkAvailable}
              onClick={triggerSignIn}
              className="print-btn print-btn-accent px-3 py-1.5 rounded-sm text-xs"
            >
              <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sign in to resume sync</span>
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 sm:py-8 flex-1">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          <div className="lg:col-span-5 lg:sticky lg:top-24">
            <ComposerCard />
          </div>

          <section
            aria-label="Journal archive"
            className="lg:col-span-7 space-y-5"
          >
            <MoodCadenceStrip entries={entries} />

            <SearchFilterBar
              search={search}
              onSearchChange={setSearch}
              selectedMood={selectedMood}
              onMoodChange={setSelectedMood}
              totalCount={entries.length}
              filteredCount={visibleEntries.length}
            />

            {visibleEntries.length === 0 ? (
              <div className="print-card rounded-sm p-8 text-center space-y-3">
                <span
                  className="inline-flex items-center justify-center w-10 h-10 rounded-sm border-[1.5px]"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--bg-alt)',
                  }}
                >
                  <BookOpen className="w-5 h-5" aria-hidden="true" />
                </span>
                <div className="space-y-1">
                  <h2 className="font-display text-2xl">
                    {entries.length === 0
                      ? 'Your journal page is fresh'
                      : 'No matching entries found'}
                  </h2>
                  <p
                    className="text-sm"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {entries.length === 0
                      ? 'Select a mood on the desk and write a thought or record a voice memo.'
                      : 'Try clearing your search or switching the mood filter.'}
                  </p>
                </div>
                {entries.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setSelectedMood('all');
                    }}
                    className="print-btn print-btn-surface px-4 py-2 rounded-sm text-xs"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4">
                {visibleEntries.map((entry, index) => (
                  <EntryCard
                    key={entry.id}
                    entry={entry}
                    index={index}
                    onOpen={setOpenEntry}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      <footer
        className="mx-auto w-full max-w-5xl px-4 sm:px-6 pb-8 pt-2 text-xs font-mono-meta flex flex-wrap items-center justify-between gap-2"
        style={{ color: 'var(--ink-muted)' }}
      >
        <span>What&apos;s Up? · Studio Journal</span>
        <div className="flex items-center gap-3">
          <a href="/privacy" className="underline hover:opacity-80">
            Privacy Policy
          </a>
          <span>·</span>
          <a href="/terms" className="underline hover:opacity-80">
            Terms &amp; Conditions
          </a>
        </div>
      </footer>

      <EntryModal entry={openEntry} onClose={() => setOpenEntry(null)} />

      <SettingsDrawer
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />

      {pendingMigrationCount > 0 && <MigrationModal />}
      <AuthModal />
    </div>
  );
}

export default App;
