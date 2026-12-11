import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppSessionProvider,
  useAppSession,
  type ClerkAdapter,
} from '../../context/AppSessionContext';
import { createDatabase, type WhatsUpDatabase } from '../../lib/db';
import {
  createEntry,
  filterEntries,
  listActiveEntries,
} from '../../lib/entriesRepository';
import { MOODS } from '../../lib/moods';
import { setupPinLock } from '../../lib/pinCrypto';
import { setAppMode, updateDeviceSettings } from '../../lib/settingsRepository';
import type { JournalEntry, MoodId } from '../../types/journal';
import { ComposerCard } from '../ComposerCard';
import { EntryCard } from '../EntryCard';
import { EntryModal } from '../EntryModal';
import { MoodCadenceStrip } from '../MoodCadenceStrip';
import { SearchFilterBar } from '../SearchFilterBar';
import { TopBar } from '../TopBar';

vi.mock('../../lib/audioEncoder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/audioEncoder')>();
  return {
    ...actual,
    pickSupportedRecorderMime: vi.fn(() => 'audio/webm'),
    normalizeRecordedAudio: vi.fn(async (rawBlob: Blob, fallbackDurationSec = 0) => ({
      blob: new Blob([rawBlob, 'mp3'], { type: 'audio/mpeg' }),
      mime: 'audio/mpeg',
      durationSec: fallbackDurationSec > 0 ? fallbackDurationSec : 5,
    })),
  };
});

const EMOJI_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const ALLOWED_MOOD_EMOJIS = new Set<string>(MOODS.map((m) => m.emoji));

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);

  public state: 'inactive' | 'recording' | 'paused' = 'inactive';
  public mimeType: string;
  public ondataavailable: ((event: { data: Blob }) => void) | null = null;
  public onstop: (() => void) | null = null;
  public onerror: ((event: Event) => void) | null = null;
  public stream: MediaStream;

  constructor(stream: MediaStream, options?: { mimeType?: string }) {
    this.stream = stream;
    this.mimeType = options?.mimeType ?? 'audio/webm';
  }

  start = vi.fn(() => {
    this.state = 'recording';
  });

  stop = vi.fn(() => {
    if (this.state === 'inactive') {
      return;
    }
    this.state = 'inactive';
    const chunk = new Blob(['mock-voice-chunk'], { type: this.mimeType });
    this.ondataavailable?.({ data: chunk });
    this.onstop?.();
  });
}

function installMockAudioEnvironment() {
  const trackStop = vi.fn();
  const mockStream = {
    getTracks: () => [{ stop: trackStop } as unknown as MediaStreamTrack],
    getAudioTracks: () => [{ stop: trackStop } as unknown as MediaStreamTrack],
  } as unknown as MediaStream;

  const analyserNode = {
    fftSize: 64,
    smoothingTimeConstant: 0.75,
    frequencyBinCount: 32,
    getByteFrequencyData: vi.fn((arr: Uint8Array) => {
      arr.fill(96);
    }),
    disconnect: vi.fn(),
  };

  class MockAudioContext {
    public state = 'running';
    public resume = vi.fn(async () => {});
    public close = vi.fn(async () => {});
    public createMediaStreamSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    public createAnalyser = vi.fn(() => analyserNode);
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => mockStream),
    },
  });
  Object.defineProperty(window, 'MediaRecorder', {
    configurable: true,
    writable: true,
    value: MockMediaRecorder,
  });
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    writable: true,
    value: MockMediaRecorder,
  });
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: MockAudioContext,
  });
}

function makeAdapter(overrides: Partial<ClerkAdapter> = {}): ClerkAdapter {
  return {
    isLoaded: true,
    isSignedIn: false,
    userId: null,
    user: null,
    getToken: vi.fn(async () => 'jwt-token'),
    openSignIn: vi.fn(),
    signOut: vi.fn(async () => {}),
    reverify: vi.fn(async () => false),
    isConfigured: true,
    ...overrides,
  };
}

function StudioDeskHarness({
  onOpenSettings = vi.fn(),
  onTriggerSync,
}: {
  onOpenSettings?: () => void;
  onTriggerSync?: () => void;
}) {
  const { activeUserId, database, entriesVersion, isBooting, isUnlocked } =
    useAppSession();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [search, setSearch] = useState('');
  const [selectedMood, setSelectedMood] = useState<MoodId | 'all'>('all');
  const [openEntry, setOpenEntry] = useState<JournalEntry | null>(null);

  const loadEntries = useCallback(async () => {
    const active = await listActiveEntries(activeUserId, database);
    setEntries(active);
    setOpenEntry((prev) =>
      prev ? (active.find((item) => item.id === prev.id) ?? null) : null,
    );
  }, [activeUserId, database]);

  useEffect(() => {
    if (isBooting || !isUnlocked) {
      return;
    }
    void loadEntries();
  }, [entriesVersion, isBooting, isUnlocked, loadEntries]);

  const visibleEntries = filterEntries(entries, {
    mood: selectedMood,
    search,
  });

  if (isBooting) {
    return <div>Booting...</div>;
  }

  return (
    <div>
      <TopBar onOpenSettings={onOpenSettings} onTriggerSync={onTriggerSync} />
      <main>
        <ComposerCard />
        <section aria-label="Archive feed">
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
            <div data-testid="empty-feed">
              {entries.length === 0
                ? 'No entries yet. Start writing your first note.'
                : 'No matching entries found.'}
            </div>
          ) : (
            <div>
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
      </main>
      <EntryModal entry={openEntry} onClose={() => setOpenEntry(null)} />
    </div>
  );
}

describe('Task 8: Studio Desk, Composer, Cadence, Filter, EntryCard & EntryModal', () => {
  const databases: WhatsUpDatabase[] = [];
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalMediaDevices = Object.getOwnPropertyDescriptor(
    navigator,
    'mediaDevices',
  );
  const originalMediaRecorder = Object.getOwnPropertyDescriptor(
    window,
    'MediaRecorder',
  );
  const originalAudioContext = Object.getOwnPropertyDescriptor(
    window,
    'AudioContext',
  );
  const originalOnLine = Object.getOwnPropertyDescriptor(
    window.navigator,
    'onLine',
  );

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-studio-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  beforeEach(() => {
    let urlCounter = 0;
    URL.createObjectURL = vi.fn(() => `blob:studio-audio-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    installMockAudioEnvironment();
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;

    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    }
    if (originalMediaRecorder) {
      Object.defineProperty(window, 'MediaRecorder', originalMediaRecorder);
      Object.defineProperty(globalThis, 'MediaRecorder', originalMediaRecorder);
    }
    if (originalAudioContext) {
      Object.defineProperty(window, 'AudioContext', originalAudioContext);
    }
    if (originalOnLine) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLine);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  it('TopBar renders brand, sync/mode pill, theme toggle, conditional lock button, and menu trigger with zero emojis', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    const onOpenSettings = vi.fn();
    const onTriggerSync = vi.fn();

    function TopBarProbe() {
      const { isUnlocked, settings } = useAppSession();
      return (
        <div>
          <span data-testid="theme-state">{settings.theme}</span>
          <span data-testid="unlocked-state">{String(isUnlocked)}</span>
          <TopBar onOpenSettings={onOpenSettings} onTriggerSync={onTriggerSync} />
        </div>
      );
    }

    const { unmount } = render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <TopBarProbe />
      </AppSessionProvider>,
    );

    const banner = await screen.findByRole('banner');
    expect(within(banner).getByText("What's Up?")).toHaveClass('font-display');
    expect(within(banner).getByText('Device-only')).toBeInTheDocument();

    const syncPill = within(banner).getByRole('button', { name: /device-only/i });
    expect(syncPill).toBeDisabled();
    expect(onTriggerSync).not.toHaveBeenCalled();

    // No lock button when PIN is not configured
    expect(
      within(banner).queryByRole('button', { name: /lock/i }),
    ).not.toBeInTheDocument();

    // Theme toggle switches theme
    await user.click(
      within(banner).getByRole('button', { name: /switch to dark theme/i }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('theme-state')).toHaveTextContent('dark');
    });

    // Menu opens settings
    await user.click(
      within(banner).getByRole('button', { name: /open settings|menu/i }),
    );
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Zero emojis in TopBar
    expect(banner.textContent ?? '').not.toMatch(EMOJI_REGEX);

    unmount();

    // Now test cloud mode + PIN lock enabled + requiresSignIn
    const cloudDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_1' },
      cloudDb,
    );
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 300_000,
        recovery: { type: 'code', code: 'ABCD-EFGH-IJKL' },
      },
      cloudDb,
    );

    const openSignIn = vi.fn();
    render(
      <AppSessionProvider
        database={cloudDb}
        clerkAdapter={makeAdapter({
          isLoaded: true,
          isSignedIn: false,
          userId: null,
          openSignIn,
        })}
      >
        <TopBarProbe />
      </AppSessionProvider>,
    );

    const cloudBanner = await screen.findByRole('banner');
    const lockBtn = await within(cloudBanner).findByRole('button', {
      name: /lock/i,
    });
    await user.click(lockBtn);
    await waitFor(() => {
      expect(screen.getByTestId('unlocked-state')).toHaveTextContent('false');
    });

    const signInPill = within(cloudBanner).getByRole('button', {
      name: /sign in required/i,
    });
    expect(signInPill).toBeEnabled();
    await user.click(signInPill);
    expect(openSignIn).toHaveBeenCalledTimes(1);
  });

  it('selecting mood + typing title/thoughts saves to IndexedDB, renders EntryCard immediately, and enforces zero UI emojis outside mood pills', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    await screen.findByTestId('empty-feed');
    expect(screen.getByTestId('empty-feed').textContent ?? '').not.toMatch(
      EMOJI_REGEX,
    );

    const saveBtn = screen.getByRole('button', { name: /save entry/i });
    expect(saveBtn).toBeDisabled();

    // Typing text without mood still keeps Save disabled
    const titleInput = screen.getByLabelText('Entry title');
    const bodyInput = screen.getByLabelText('Entry thoughts');
    await user.type(titleInput, 'Terracotta Morning');
    await user.type(bodyInput, 'Fresh coffee and warm ink on parchment.');
    expect(saveBtn).toBeDisabled();

    // Selecting mood enables Save Entry
    await user.click(screen.getByRole('radio', { name: /happy/i }));
    expect(saveBtn).toBeEnabled();

    await user.click(saveBtn);

    // Card renders immediately
    const cardTitle = await screen.findByRole('heading', {
      name: 'Terracotta Morning',
    });
    expect(cardTitle).toHaveClass('font-display');
    expect(
      screen.getByText('Fresh coffee and warm ink on parchment.'),
    ).toBeInTheDocument();

    // Composer resets
    expect(titleInput).toHaveValue('');
    expect(bodyInput).toHaveValue('');
    expect(saveBtn).toBeDisabled();

    // Persisted in IndexedDB
    const stored = await listActiveEntries(null, testDb);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      title: 'Terracotta Morning',
      mood: 'happy',
      text: 'Fresh coffee and warm ink on parchment.',
      hasAudio: false,
    });

    // Strict emoji check: emojis appear ONLY inside mood pills/badges, never in buttons/headings/empty states/chrome
    const allEmojisInDom = Array.from(
      (document.body.textContent ?? '').matchAll(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu),
    ).map((m) => m[0]);
    expect(allEmojisInDom.length).toBeGreaterThan(0);
    for (const ch of allEmojisInDom) {
      expect(ALLOWED_MOOD_EMOJIS.has(ch)).toBe(true);
    }

    // Verify no emojis in headings, non-mood buttons, or cadence/search chrome
    for (const heading of screen.getAllByRole('heading')) {
      expect(heading.textContent ?? '').not.toMatch(EMOJI_REGEX);
    }
    for (const btn of screen.getAllByRole('button')) {
      expect(btn.textContent ?? '').not.toMatch(EMOJI_REGEX);
    }
  });

  it('supports saving a voice-only entry via ComposerCard and resets the recorder afterwards', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    await screen.findByTestId('empty-feed');

    await user.click(screen.getByRole('radio', { name: /chill/i }));
    await user.click(screen.getByRole('button', { name: /start recording/i }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /stop recording/i }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop recording/i }));
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /clear recording/i }),
      ).toBeInTheDocument();
    });

    const saveBtn = screen.getByRole('button', { name: /save entry/i });
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    await waitFor(async () => {
      const stored = await listActiveEntries(null, testDb);
      expect(stored).toHaveLength(1);
      expect(stored[0].hasAudio).toBe(true);
      expect(stored[0].audioLocalKey).toBeTruthy();
    });

    // Recorder inside composer resets back to Start Recording
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /start recording/i }),
      ).toBeInTheDocument();
    });

    // EntryCard renders inline AudioWaveformPlayer
    expect(
      screen.getByRole('button', { name: /play voice memo/i }),
    ).toBeInTheDocument();
  });

  it('filters visible entries by search query and mood chip', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    await createEntry(
      {
        userId: null,
        title: 'Morning Walk',
        mood: 'happy',
        text: 'Sunlit park path.',
      },
      testDb,
    );
    await createEntry(
      {
        userId: null,
        title: 'Late Deadline',
        mood: 'tired',
        text: 'Needs rest after shipping.',
      },
      testDb,
    );
    await createEntry(
      {
        userId: null,
        title: 'Rainy Jazz',
        mood: 'chill',
        text: 'Reading by the window.',
      },
      testDb,
    );

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Morning Walk' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Late Deadline' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Rainy Jazz' }),
    ).toBeInTheDocument();

    // Cadence strip shows total count without emojis
    const cadence = screen.getByTestId('mood-cadence-strip');
    expect(cadence).toHaveTextContent('3');
    expect(cadence.textContent ?? '').not.toMatch(EMOJI_REGEX);

    // Search by body text
    const searchInput = screen.getByRole('searchbox', {
      name: /search entries/i,
    });
    await user.type(searchInput, 'window');

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Rainy Jazz' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Morning Walk' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Late Deadline' }),
      ).not.toBeInTheDocument();
    });

    await user.clear(searchInput);

    // Filter by mood button
    const filterGroup = screen.getByRole('group', { name: /filter by mood/i });
    await user.click(within(filterGroup).getByRole('button', { name: 'Tired' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Late Deadline' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Morning Walk' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Rainy Jazz' }),
      ).not.toBeInTheDocument();
    });

    // Empty state when search + mood match nothing
    await user.type(searchInput, 'nonexistent-keyword');
    expect(await screen.findByTestId('empty-feed')).toHaveTextContent(
      /no matching entries/i,
    );
    expect(screen.getByTestId('empty-feed').textContent ?? '').not.toMatch(
      EMOJI_REGEX,
    );
  });

  it('EntryModal keeps untouched audio on metadata edit and replaces voice audio while cleaning up old audioBlobs', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    const created = await createEntry(
      {
        userId: null,
        title: 'Voice Draft',
        mood: 'confused',
        text: 'Initial reflection before editing.',
        audio: {
          blob: new Blob(['original-audio'], { type: 'audio/mpeg' }),
          mime: 'audio/mpeg',
          durationSec: 12,
        },
      },
      testDb,
    );
    const originalBlobKey = created.audioLocalKey!;
    expect(await testDb.audioBlobs.get(originalBlobKey)).toBeDefined();

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    const cardHeading = await screen.findByRole('heading', {
      name: 'Voice Draft',
    });
    await user.click(cardHeading);

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('Initial reflection before editing.'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: /play voice memo/i }),
    ).toBeInTheDocument();

    // 1. Edit metadata while leaving existing audio untouched -> audio: 'keep' preserves originalBlobKey
    await user.click(within(dialog).getByRole('button', { name: /edit/i }));
    const initialEditTitle = within(dialog).getByDisplayValue('Voice Draft');
    await user.clear(initialEditTitle);
    await user.type(initialEditTitle, 'Voice Draft Kept');
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(async () => {
      const kept = await testDb.entries.get(created.id);
      expect(kept?.title).toBe('Voice Draft Kept');
      expect(kept?.hasAudio).toBe(true);
      expect(kept?.audioLocalKey).toBe(originalBlobKey);
    });
    expect(await testDb.audioBlobs.get(originalBlobKey)).toBeDefined();

    // 2. Edit metadata + REPLACE voice audio -> old blob must be deleted
    await user.click(within(dialog).getByRole('button', { name: /edit/i }));

    const editTitleInput = within(dialog).getByDisplayValue('Voice Draft Kept');
    const editTextInput = within(dialog).getByDisplayValue(
      'Initial reflection before editing.',
    );

    await user.clear(editTitleInput);
    await user.type(editTitleInput, 'Revised Reflection');
    await user.clear(editTextInput);
    await user.type(editTextInput, 'Clarity after a walk.');
    await user.click(within(dialog).getByRole('radio', { name: /happy/i }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: /clear recording/i }),
      ).toBeInTheDocument();
    });
    await user.click(
      within(dialog).getByRole('button', { name: /clear recording/i }),
    );
    await user.click(
      within(dialog).getByRole('button', { name: /start recording/i }),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: /stop recording/i }),
      ).toBeInTheDocument();
    });
    await user.click(
      within(dialog).getByRole('button', { name: /stop recording/i }),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: /clear recording/i }),
      ).toBeInTheDocument();
    });

    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(async () => {
      const updated = await testDb.entries.get(created.id);
      expect(updated?.title).toBe('Revised Reflection');
      expect(updated?.mood).toBe('happy');
      expect(updated?.text).toBe('Clarity after a walk.');
      expect(updated?.hasAudio).toBe(true);
      expect(updated?.audioLocalKey).toBeTruthy();
      expect(updated?.audioLocalKey).not.toBe(originalBlobKey);
    });

    expect(await testDb.audioBlobs.get(originalBlobKey)).toBeUndefined();
    const afterReplace = await testDb.entries.get(created.id);
    expect(await testDb.audioBlobs.get(afterReplace!.audioLocalKey!)).toBeDefined();
  }, 15_000);

  it('EntryModal removes voice audio while cleaning up old audioBlobs and deletes entry from active feed', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    const created = await createEntry(
      {
        userId: null,
        title: 'Audio To Remove',
        mood: 'sad',
        text: 'Keep text after removing memo.',
        audio: {
          blob: new Blob(['removable-audio'], { type: 'audio/mpeg' }),
          mime: 'audio/mpeg',
          durationSec: 9,
        },
      },
      testDb,
    );
    const originalBlobKey = created.audioLocalKey!;
    expect(await testDb.audioBlobs.get(originalBlobKey)).toBeDefined();

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    await user.click(
      await screen.findByRole('heading', { name: 'Audio To Remove' }),
    );

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /edit/i }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole('button', { name: /clear recording/i }),
      ).toBeInTheDocument();
    });
    await user.click(
      within(dialog).getByRole('button', { name: /clear recording/i }),
    );
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(async () => {
      const removedAudioEntry = await testDb.entries.get(created.id);
      expect(removedAudioEntry?.hasAudio).toBe(false);
      expect(removedAudioEntry?.audioLocalKey).toBeNull();
    });
    expect(await testDb.audioBlobs.get(originalBlobKey)).toBeUndefined();

    // Delete entry from EntryModal removes it from active feed and DB
    await user.click(within(dialog).getByRole('button', { name: /delete/i }));
    await user.click(
      within(dialog).getByRole('button', { name: /confirm delete/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Audio To Remove' }),
      ).not.toBeInTheDocument();
    });

    const activeAfterDelete = await listActiveEntries(null, testDb);
    expect(activeAfterDelete).toHaveLength(0);
  });

  it('EntryModal resets submitting state after deleting an entry so subsequent entries can be edited and closed', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    await createEntry(
      {
        userId: null,
        title: 'First Entry To Delete',
        mood: 'tired',
        text: 'Will be deleted first.',
      },
      testDb,
    );
    const second = await createEntry(
      {
        userId: null,
        title: 'Second Entry Remains',
        mood: 'happy',
        text: 'Should stay editable and closable.',
      },
      testDb,
    );

    render(
      <AppSessionProvider database={testDb} clerkAdapter={makeAdapter()}>
        <StudioDeskHarness />
      </AppSessionProvider>,
    );

    // Open and delete the first entry
    await user.click(
      await screen.findByRole('heading', { name: 'First Entry To Delete' }),
    );
    const firstDialog = await screen.findByRole('dialog');
    await user.click(within(firstDialog).getByRole('button', { name: /delete/i }));
    await user.click(
      within(firstDialog).getByRole('button', { name: /confirm delete/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Open the second entry and verify buttons are enabled, edit works, and Close works
    await user.click(
      await screen.findByRole('heading', { name: 'Second Entry Remains' }),
    );
    const secondDialog = await screen.findByRole('dialog');
    const closeBtn = within(secondDialog).getByRole('button', {
      name: /close entry/i,
    });
    const editBtn = within(secondDialog).getByRole('button', { name: /edit/i });
    const deleteBtn = within(secondDialog).getByRole('button', {
      name: /delete/i,
    });

    expect(closeBtn).toBeEnabled();
    expect(editBtn).toBeEnabled();
    expect(deleteBtn).toBeEnabled();

    await user.click(editBtn);
    const titleInput = within(secondDialog).getByDisplayValue(
      'Second Entry Remains',
    );
    await user.clear(titleInput);
    await user.type(titleInput, 'Second Entry Updated');
    await user.click(
      within(secondDialog).getByRole('button', { name: /save changes/i }),
    );

    await waitFor(async () => {
      const updated = await testDb.entries.get(second.id);
      expect(updated?.title).toBe('Second Entry Updated');
    });

    await user.click(
      within(secondDialog).getByRole('button', { name: /close entry/i }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('MoodCadenceStrip applies dark espresso onTint ink on happy/confused tiles and light ink on darker tints', async () => {
    const testDb = makeTestDb();
    await setAppMode('device_only', null, testDb);

    const today = new Date();
    const yesterday = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 1,
    );
    const twoDaysAgo = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 2,
    );

    const happyEntry = await createEntry(
      {
        userId: null,
        title: 'Happy Day',
        mood: 'happy',
        text: 'Bright tile',
        createdAt: today.toISOString(),
        updatedAt: today.toISOString(),
      },
      testDb,
    );
    const confusedEntry = await createEntry(
      {
        userId: null,
        title: 'Confused Day',
        mood: 'confused',
        text: 'Warm tile',
        createdAt: yesterday.toISOString(),
        updatedAt: yesterday.toISOString(),
      },
      testDb,
    );
    const chillEntry = await createEntry(
      {
        userId: null,
        title: 'Chill Day',
        mood: 'chill',
        text: 'Darker sage tile',
        createdAt: twoDaysAgo.toISOString(),
        updatedAt: twoDaysAgo.toISOString(),
      },
      testDb,
    );

    render(<MoodCadenceStrip entries={[happyEntry, confusedEntry, chillEntry]} />);

    const happySlot = screen.getByLabelText(/Happy/i);
    const confusedSlot = screen.getByLabelText(/Confused/i);
    const chillSlot = screen.getByLabelText(/Chill/i);

    const happyTile = happySlot.firstElementChild as HTMLElement;
    const confusedTile = confusedSlot.firstElementChild as HTMLElement;
    const chillTile = chillSlot.firstElementChild as HTMLElement;

    expect(happyTile.style.color).toBe('rgb(31, 26, 23)');
    expect(confusedTile.style.color).toBe('rgb(31, 26, 23)');
    expect(chillTile.style.color).toBe('rgb(255, 253, 248)');
  });
});
