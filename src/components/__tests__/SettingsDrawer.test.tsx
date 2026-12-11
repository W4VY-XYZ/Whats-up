import type { SupabaseClient } from '@supabase/supabase-js';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppSessionProvider,
  type ClerkAdapter,
} from '../../context/AppSessionContext';
import { createDatabase, type WhatsUpDatabase } from '../../lib/db';
import { createEntry, listActiveEntries } from '../../lib/entriesRepository';
import { setupPinLock } from '../../lib/pinCrypto';
import { getDeviceSettings, updateDeviceSettings } from '../../lib/settingsRepository';
import { App } from '../../App';
import { SettingsDrawer } from '../SettingsDrawer';

const EMOJI_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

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

function createMockSupabase() {
  const storageRemove = vi.fn(async () => ({ error: null }));
  const storageList = vi.fn(async () => ({
    data: [{ name: 'entry-1.mp3' }],
    error: null,
  }));
  const rowsDeleteEq = vi.fn(async () => ({ error: null }));
  const rowsDelete = vi.fn(() => ({ eq: rowsDeleteEq }));

  const client = {
    storage: {
      from: vi.fn(() => ({
        list: storageList,
        remove: storageRemove,
        upload: vi.fn(async () => ({ error: null })),
        download: vi.fn(async () => ({ data: null, error: null })),
      })),
    },
    from: vi.fn(() => ({
      delete: rowsDelete,
      upsert: vi.fn(async () => ({ error: null })),
      update: vi.fn(() => ({
        eq: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
      })),
      select: vi.fn(() => {
        const builder = {
          eq: vi.fn(() => builder),
          gt: vi.fn(() => builder),
          order: vi.fn(() => builder),
          range: vi.fn(() => builder),
          then: <TResult1 = { data: unknown[]; error: null }>(
            onfulfilled?: (value: { data: unknown[]; error: null }) => TResult1 | PromiseLike<TResult1>,
          ) => Promise.resolve({ data: [], error: null }).then(onfulfilled),
        };
        return builder;
      }),
    })),
  } as unknown as SupabaseClient;

  return { client, storageList, storageRemove, rowsDelete, rowsDeleteEq };
}

describe('Task 9: SettingsDrawer', () => {
  const databases: WhatsUpDatabase[] = [];
  const originalOnLine = Object.getOwnPropertyDescriptor(
    window.navigator,
    'onLine',
  );
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-settings-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  function setNavigatorOnline(value: boolean) {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => value,
    });
  }

  beforeEach(() => {
    setNavigatorOnline(true);
    let urlCounter = 0;
    URL.createObjectURL = vi.fn(() => `blob:download-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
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

  it('requires recovery question or generated recovery code before saving a new PIN, supports copy/download, timeout change, and disable', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={makeAdapter()}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent ?? '').not.toMatch(EMOJI_REGEX);

    await user.click(
      within(dialog).getByRole('button', { name: /Set Up PIN Lock/i }),
    );

    await user.type(within(dialog).getByLabelText(/^New PIN$/i), '1234');
    await user.type(within(dialog).getByLabelText(/^Confirm PIN$/i), '1234');

    // Attempt to save without filling security question & answer -> rejected
    await user.click(within(dialog).getByRole('button', { name: /Save PIN/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /security question|recovery/i,
    );
    expect((await getDeviceSettings(testDb)).pinConfig).toBeNull();

    // Switch to Recovery Code -> attempt save before generating code -> rejected
    await user.click(
      within(dialog).getByRole('button', { name: /Recovery Code/i }),
    );
    await user.click(within(dialog).getByRole('button', { name: /Save PIN/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /recovery code/i,
    );
    expect((await getDeviceSettings(testDb)).pinConfig).toBeNull();

    // Generate 12-char recovery code, copy & download .txt, set 5 min timeout, and save
    await user.click(
      within(dialog).getByRole('button', { name: /Generate Recovery Code/i }),
    );
    const codeText = within(dialog).getByTestId('generated-recovery-code')
      .textContent ?? '';
    expect(codeText).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    await user.click(within(dialog).getByRole('button', { name: /Copy Code/i }));
    expect(writeText).toHaveBeenCalledWith(codeText);

    await user.click(
      within(dialog).getByRole('button', { name: /Download \.txt/i }),
    );
    expect(anchorClickSpy).toHaveBeenCalled();

    await user.selectOptions(
      within(dialog).getByLabelText(/Idle Timeout/i),
      '300000',
    );
    await user.click(within(dialog).getByRole('button', { name: /Save PIN/i }));

    await waitFor(async () => {
      const saved = await getDeviceSettings(testDb);
      expect(saved.pinConfig?.enabled).toBe(true);
      expect(saved.pinConfig?.recoveryType).toBe('code');
      expect(saved.pinConfig?.idleTimeoutMs).toBe(300_000);
    });

    // Update timeout while active
    const timeoutSelect = await within(dialog).findByLabelText(
      /Auto-lock timeout/i,
    );
    await user.selectOptions(timeoutSelect, '1800000');
    await waitFor(async () => {
      expect((await getDeviceSettings(testDb)).pinConfig?.idleTimeoutMs).toBe(
        1_800_000,
      );
    });

    // Disable PIN lock
    await user.click(
      within(dialog).getByRole('button', { name: /Disable PIN/i }),
    );
    await waitFor(async () => {
      expect((await getDeviceSettings(testDb)).pinConfig).toBeNull();
    });
  });

  it('exports JSON and imports v2 + legacy JSON entries cleanly while rejecting invalid JSON without corrupting existing entries', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    const existing = await createEntry(
      {
        userId: null,
        title: 'Existing Note',
        mood: 'happy',
        text: 'Must stay untouched if import fails.',
      },
      testDb,
    );

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={makeAdapter()}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/audio recordings stay on this device/i),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole('button', { name: /Export JSON/i }),
    );
    await waitFor(() => {
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    });

    const fileInput = within(dialog).getByTestId(
      'import-json-input',
    ) as HTMLInputElement;

    // 1. Invalid JSON shows inline error and leaves existing entries untouched
    const brokenFile = new File(['{not-valid-json'], 'broken.json', {
      type: 'application/json',
    });
    await user.upload(fileInput, brokenFile);

    await waitFor(() => {
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        /invalid json/i,
      );
    });
    const afterBroken = await listActiveEntries(null, testDb);
    expect(afterBroken).toHaveLength(1);
    expect(afterBroken[0].id).toBe(existing.id);

    // 2. Valid v2 + legacy wetin_dey_sup_gist.json entries (including base64 legacy audio)
    const legacyVoiceBase64 = btoa('legacy-mp3-bytes');
    const mixedImport = JSON.stringify([
      {
        title: 'Imported V2',
        mood: 'chill',
        text: 'From v2 backup',
        createdAt: '2026-10-01T12:00:00.000Z',
        updatedAt: '2026-10-01T12:05:00.000Z',
      },
      {
        type: 'voice',
        title: 'Legacy Voice Backup',
        mood: 'tired',
        text: '',
        audioData: `data:audio/mpeg;base64,${legacyVoiceBase64}`,
        date: '2025-08-15T09:00:00.000Z',
      },
    ]);
    const validFile = new File([mixedImport], 'wetin_dey_sup_gist.json', {
      type: 'application/json',
    });
    await user.upload(fileInput, validFile);

    await waitFor(async () => {
      const entries = await listActiveEntries(null, testDb);
      expect(entries).toHaveLength(3);
    });

    const allEntries = await listActiveEntries(null, testDb);
    const legacyEntry = allEntries.find(
      (entry) => entry.title === 'Legacy Voice Backup',
    );
    expect(legacyEntry).toBeDefined();
    expect(legacyEntry?.hasAudio).toBe(true);
    expect(legacyEntry?.audioLocalKey).toBeTruthy();
    const blobRecord = await testDb.audioBlobs.get(legacyEntry!.audioLocalKey!);
    expect(blobRecord).toBeDefined();
    expect(blobRecord?.mime).toBe('audio/mpeg');
  });

  it('prompts confirmation before signing out offline with pending_upsert entries and wipes local cache on confirm', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_offline_pending' },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_offline_pending',
        title: 'Unsynced Offline Note',
        mood: 'confused',
        text: 'Created offline before signout',
      },
      testDb,
    );

    setNavigatorOnline(false);
    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_offline_pending',
      user: {
        id: 'user_offline_pending',
        fullName: 'Ada Lovelace',
        primaryEmailAddress: 'ada@example.com',
      },
    });

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={adapter}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('ada@example.com')).toBeInTheDocument();
    });

    // First click on Sign Out while offline with pending entries must prompt warning
    const signOutBtn = within(dialog).getByRole('button', { name: /^Sign Out$/i });
    await user.click(signOutBtn);

    expect(signOutBtn).toBeDisabled();
    expect(adapter.signOut).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/unsynced/i);
    expect(
      await listActiveEntries('user_offline_pending', testDb),
    ).toHaveLength(1);

    // Confirming proceeds with clean sign-out and local cache wipe
    await user.click(
      within(dialog).getByRole('button', { name: /Sign Out Anyway/i }),
    );

    await waitFor(async () => {
      expect(adapter.signOut).toHaveBeenCalledTimes(1);
      expect(
        await listActiveEntries('user_offline_pending', testDb),
      ).toHaveLength(0);
      expect((await getDeviceSettings(testDb)).mode).toBe('unset');
    });
  });

  it('requires explicit confirmation for Delete All Cloud Data before invoking deleteAllCloudData', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_cloud_del' },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_cloud_del',
        title: 'Cloud Entry',
        mood: 'sad',
        text: 'Will be deleted from cloud and cache',
      },
      testDb,
    );

    const mockSupabase = createMockSupabase();
    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_cloud_del',
      user: {
        id: 'user_cloud_del',
        fullName: 'Cloud User',
        primaryEmailAddress: 'cloud@example.com',
      },
    });

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => mockSupabase.client}
        clerkAdapter={adapter}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');

    // Wait for cloud session settings to finish loading, then click Delete All Cloud Data
    const deleteCloudBtn = await within(dialog).findByRole('button', {
      name: /Delete All Cloud Data/i,
    });
    await user.click(deleteCloudBtn);
    expect(mockSupabase.rowsDelete).not.toHaveBeenCalled();
    expect(mockSupabase.storageRemove).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole('button', {
        name: /Confirm Delete Cloud Data/i,
      }),
    );

    await waitFor(() => {
      expect(mockSupabase.storageRemove).toHaveBeenCalledWith([
        'user_cloud_del/entry-1.mp3',
      ]);
      expect(mockSupabase.rowsDeleteEq).toHaveBeenCalledWith(
        'user_id',
        'user_cloud_del',
      );
    });
    expect(await listActiveEntries('user_cloud_del', testDb)).toHaveLength(0);
  });

  it('supports setupPinLock via Security Question and Clear Device Data two-step confirmation', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    await setupPinLock(
      {
        pin: '4321',
        idleTimeoutMs: 900_000,
        recovery: {
          type: 'question',
          question: 'First pet?',
          answer: 'Biscuit',
        },
      },
      testDb,
    );
    await createEntry(
      {
        userId: null,
        title: 'Local Entry To Wipe',
        mood: 'angry',
        text: 'Erase me',
      },
      testDb,
    );

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={makeAdapter()}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(/PIN lock active/i);

    // Change PIN with Security Question recovery
    await user.click(
      within(dialog).getByRole('button', { name: /Change PIN/i }),
    );
    await user.type(within(dialog).getByLabelText(/^New PIN$/i), '5678');
    await user.type(within(dialog).getByLabelText(/^Confirm PIN$/i), '5678');
    await user.type(
      within(dialog).getByLabelText(/Security Question/i),
      'City of birth?',
    );
    await user.type(
      within(dialog).getByLabelText(/Recovery Answer/i),
      'Lagos',
    );
    await user.click(within(dialog).getByRole('button', { name: /Save PIN/i }));

    await waitFor(async () => {
      const updated = await getDeviceSettings(testDb);
      expect(updated.pinConfig?.recoveryType).toBe('question');
      expect(updated.pinConfig?.recoveryQuestion).toBe('City of birth?');
    });

    // First click opens Clear Device Data confirmation without wiping yet
    await user.click(
      within(dialog).getByRole('button', { name: /Clear Device Data/i }),
    );
    expect(await listActiveEntries(null, testDb)).toHaveLength(1);

    await user.click(
      within(dialog).getByRole('button', {
        name: /Confirm Clear Device Data/i,
      }),
    );

    await waitFor(async () => {
      expect(await listActiveEntries(null, testDb)).toHaveLength(0);
      expect((await getDeviceSettings(testDb)).mode).toBe('unset');
      expect((await getDeviceSettings(testDb)).pinConfig).toBeNull();
    });
  });

  it('shows Sign in to resume sync when requiresSignIn is true and triggers sign-in', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_expired' },
      testDb,
    );

    const openSignIn = vi.fn();
    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: false,
      userId: null,
      openSignIn,
    });

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={adapter}
      >
        <SettingsDrawer isOpen={true} onClose={vi.fn()} />
      </AppSessionProvider>,
    );

    const dialog = await screen.findByRole('dialog');
    const resumeBtn = await within(dialog).findByRole('button', {
      name: /Sign in to resume sync/i,
    });
    await user.click(resumeBtn);
    expect(openSignIn).toHaveBeenCalledTimes(1);
  });

  it('App orchestrates onboarding, PIN lock screen, unlocked Studio Desk, SettingsDrawer, and requiresSignIn banner', async () => {
    const testDb = makeTestDb();
    const user = userEvent.setup();

    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={() => null}
        clerkAdapter={makeAdapter({ isConfigured: false })}
      >
        <App />
      </AppSessionProvider>,
    );

    // 1. Starts in OnboardingScreen when mode is unset
    const continueBtn = await screen.findByRole('button', {
      name: /Continue Device-Only/i,
    });
    await user.click(continueBtn);

    // 2. Transitions to unlocked Studio Desk
    await screen.findByRole('heading', { name: /New Entry/i });
    expect(
      screen.getByText(/Your journal page is fresh/i),
    ).toBeInTheDocument();

    // 3. Opens SettingsDrawer from TopBar Menu button and configures PIN lock
    await user.click(
      screen.getByRole('button', { name: /Open settings menu/i }),
    );
    const settingsDialog = await screen.findByRole('dialog');
    await user.click(
      within(settingsDialog).getByRole('button', { name: /Set Up PIN Lock/i }),
    );
    await user.type(within(settingsDialog).getByLabelText(/^New PIN$/i), '2468');
    await user.type(
      within(settingsDialog).getByLabelText(/^Confirm PIN$/i),
      '2468',
    );
    await user.type(
      within(settingsDialog).getByLabelText(/Security Question/i),
      'Favorite color?',
    );
    await user.type(
      within(settingsDialog).getByLabelText(/Recovery Answer/i),
      'Terracotta',
    );
    await user.click(
      within(settingsDialog).getByRole('button', { name: /Save PIN/i }),
    );

    await waitFor(async () => {
      expect((await getDeviceSettings(testDb)).pinConfig?.enabled).toBe(true);
    });

    await user.click(
      within(settingsDialog).getByRole('button', { name: /Close settings/i }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // 4. Locking via TopBar shows LockScreen and unlocking restores Studio Desk
    await user.click(screen.getByRole('button', { name: /Lock journal/i }));
    await screen.findByRole('heading', { name: /Journal Locked/i });
    await user.keyboard('2468{Enter}');
    await screen.findByRole('heading', { name: /New Entry/i });
  });
});
