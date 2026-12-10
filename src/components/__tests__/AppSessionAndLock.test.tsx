import type { SupabaseClient } from '@supabase/supabase-js';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppSessionProvider,
  useAppSession,
  type ClerkAdapter,
} from '../../context/AppSessionContext';
import { createDatabase, type WhatsUpDatabase } from '../../lib/db';
import { createEntry, listActiveEntries } from '../../lib/entriesRepository';
import { setupPinLock, verifyPin } from '../../lib/pinCrypto';
import { getDeviceSettings, updateDeviceSettings } from '../../lib/settingsRepository';
import { LockScreen } from '../LockScreen';
import { MigrationModal } from '../MigrationModal';
import { OnboardingScreen } from '../OnboardingScreen';

const noSupabase = () => null;

function makeAdapter(overrides: Partial<ClerkAdapter> = {}): ClerkAdapter {
  return {
    isLoaded: true,
    isSignedIn: false,
    userId: null,
    user: null,
    getToken: vi.fn(async () => 'test-jwt'),
    openSignIn: vi.fn(),
    signOut: vi.fn(async () => {}),
    reverify: vi.fn(async () => false),
    isConfigured: true,
    ...overrides,
  };
}

function SessionProbe() {
  const session = useAppSession();
  return (
    <div>
      <span data-testid="booting">{String(session.isBooting)}</span>
      <span data-testid="mode">{session.mode}</span>
      <span data-testid="user-id">{session.activeUserId ?? 'null'}</span>
      <span data-testid="online">{String(session.isOnline)}</span>
      <span data-testid="unlocked">{String(session.isUnlocked)}</span>
      <span data-testid="theme">{session.settings.theme}</span>
      <span data-testid="migration-count">{session.pendingMigrationCount}</span>
      <span data-testid="sync-label">{session.syncStatusLabel}</span>
      <span data-testid="requires-sign-in">{String(session.requiresSignIn)}</span>
      <button type="button" onClick={() => void session.toggleTheme()}>
        Toggle Theme
      </button>
      <button type="button" onClick={() => session.lockNow()}>
        Lock Now
      </button>
    </div>
  );
}

describe('Task 6: AppSessionContext, OnboardingScreen, LockScreen & MigrationModal', () => {
  const databases: WhatsUpDatabase[] = [];
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(
    window.navigator,
    'onLine',
  );

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-session-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    if (originalOnLineDescriptor) {
      Object.defineProperty(
        window.navigator,
        'onLine',
        originalOnLineDescriptor,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  it('resolves cached cloud user workspace offline without blocking on Clerk isLoaded and applies theme token', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      {
        mode: 'cloud',
        lastSignedInUserId: 'user_1',
        theme: 'dark',
      },
      testDb,
    );

    setNavigatorOnline(false);
    const adapter = makeAdapter({
      isLoaded: false,
      isSignedIn: false,
      userId: null,
    });

    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });

    expect(screen.getByTestId('mode').textContent).toBe('cloud');
    expect(screen.getByTestId('user-id').textContent).toBe('user_1');
    expect(screen.getByTestId('online').textContent).toBe('false');
    expect(screen.getByTestId('unlocked').textContent).toBe('true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('toggles theme between light and dark and updates data-theme attribute', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only', theme: 'light' }, testDb);
    const user = userEvent.setup();

    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={makeAdapter()}>
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await user.click(screen.getByRole('button', { name: 'Toggle Theme' }));

    await waitFor(() => {
      expect(screen.getByTestId('theme').textContent).toBe('dark');
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const saved = await getDeviceSettings(testDb);
    expect(saved.theme).toBe('dark');
  });

  it('OnboardingScreen displays explicit Device-Only notice, calls chooseDeviceOnly and triggerSignIn, and contains zero emojis', async () => {
    const testDb = makeTestDb();
    const adapter = makeAdapter();
    const user = userEvent.setup();

    const { container } = render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <OnboardingScreen />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });

    expect(
      screen.getByText(/Your entries and voice notes stay strictly on this device/i),
    ).toBeInTheDocument();

    // Zero emojis in UI chrome
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);

    await user.click(
      screen.getByRole('button', { name: /Sign In with Clerk/i }),
    );
    expect(adapter.openSignIn).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole('button', { name: /Continue Device-Only/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('device_only');
    });
    const stored = await getDeviceSettings(testDb);
    expect(stored.mode).toBe('device_only');
  });

  it('LockScreen shows wrong-PIN shake/error, recovers non-destructively with recovery secret, and supports Clerk step-up verification without wiping entries', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      {
        mode: 'cloud',
        lastSignedInUserId: 'user_lock_1',
      },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_lock_1',
        title: 'Keep Safe',
        mood: 'chill',
        text: 'Must survive PIN recovery',
      },
      testDb,
    );
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 60_000,
        recovery: {
          type: 'question',
          question: 'What was your first pet?',
          answer: 'Milo',
        },
      },
      testDb,
    );

    const reverify = vi.fn(async () => false);
    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_lock_1',
      reverify,
    });
    const user = userEvent.setup();

    const { container } = render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <LockScreen />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });
    expect(screen.getByTestId('unlocked').textContent).toBe('false');
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);

    // Wrong PIN via tactile keypad
    await user.click(screen.getByRole('button', { name: '9' }));
    await user.click(screen.getByRole('button', { name: '9' }));
    await user.click(screen.getByRole('button', { name: '9' }));
    await user.click(screen.getByRole('button', { name: '9' }));
    await user.click(screen.getByRole('button', { name: /Unlock/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Incorrect PIN/i);
    });
    expect(screen.getByTestId('lock-card')).toHaveAttribute(
      'data-shaking',
      'true',
    );
    expect(screen.getByTestId('unlocked').textContent).toBe('false');

    // Open Forgot PIN modal
    await user.click(screen.getByRole('button', { name: /Forgot PIN/i }));
    expect(screen.getByText('What was your first pet?')).toBeInTheDocument();

    // First try wrong recovery secret -> non-destructive error
    await user.type(screen.getByLabelText(/Recovery Answer/i), 'WrongPet');
    await user.type(screen.getByLabelText(/^New PIN$/i), '5678');
    await user.type(screen.getByLabelText(/Confirm New PIN/i), '5678');
    await user.click(
      screen.getByRole('button', { name: /Reset PIN with Answer/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/did not match/i)).toBeInTheDocument();
    });
    expect(await listActiveEntries('user_lock_1', testDb)).toHaveLength(1);

    // Try Clerk step-up verification when cancelled -> stays locked, entries intact
    await user.click(
      screen.getByRole('button', { name: /Verify via Clerk/i }),
    );
    await user.type(screen.getByLabelText(/New PIN \(Clerk\)/i), '4321');
    await user.click(
      screen.getByRole('button', { name: /Verify & Reset PIN/i }),
    );

    await waitFor(() => {
      expect(reverify).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/cancelled or failed/i)).toBeInTheDocument();
    });
    expect(screen.getByTestId('unlocked').textContent).toBe('false');
    expect(await listActiveEntries('user_lock_1', testDb)).toHaveLength(1);

    // Now Clerk step-up succeeds -> resets PIN non-destructively and unlocks
    reverify.mockResolvedValueOnce(true);
    await user.click(
      screen.getByRole('button', { name: /Verify & Reset PIN/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('unlocked').textContent).toBe('true');
    });
    expect(await listActiveEntries('user_lock_1', testDb)).toHaveLength(1);
    expect(await verifyPin('4321', testDb)).toEqual({
      ok: true,
      cooldownRemainingMs: 0,
    });
  });

  it('LockScreen recovers non-destructively using recovery secret and supports last-resort erase with double confirmation', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    await createEntry(
      {
        userId: null,
        title: 'Local Note',
        mood: 'happy',
        text: 'Local journal text',
      },
      testDb,
    );
    await setupPinLock(
      {
        pin: '1111',
        idleTimeoutMs: 60_000,
        recovery: {
          type: 'code',
          code: 'WXYZ-2345-ABCD',
        },
      },
      testDb,
    );

    const user = userEvent.setup();
    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={makeAdapter()}>
        <LockScreen />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });

    await user.click(screen.getByRole('button', { name: /Forgot PIN/i }));
    await user.type(
      screen.getByLabelText(/Recovery Code/i),
      'wxyz-2345-abcd',
    );
    await user.type(screen.getByLabelText(/^New PIN$/i), '2468');
    await user.type(screen.getByLabelText(/Confirm New PIN/i), '2468');
    await user.click(
      screen.getByRole('button', { name: /Reset PIN with Code/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('unlocked').textContent).toBe('true');
    });
    expect(await listActiveEntries(null, testDb)).toHaveLength(1);
    expect(await verifyPin('2468', testDb)).toEqual({
      ok: true,
      cooldownRemainingMs: 0,
    });

    // Lock again and test double-confirmed last-resort erase
    await user.click(screen.getByRole('button', { name: 'Lock Now' }));
    await waitFor(() => {
      expect(screen.getByTestId('unlocked').textContent).toBe('false');
    });

    await user.click(screen.getByRole('button', { name: /Forgot PIN/i }));
    await user.click(
      screen.getByRole('button', { name: /Erase Device Data & Reset PIN/i }),
    );
    // Double confirmation step
    await user.click(
      screen.getByRole('button', { name: /Confirm Permanent Erase/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('unset');
      expect(screen.getByTestId('unlocked').textContent).toBe('true');
    });
    expect(await listActiveEntries(null, testDb)).toHaveLength(0);
  });

  it('auto-locks after idleTimeoutMs of inactivity and resets timer on activity', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 250,
        recovery: { type: 'code', code: 'WXYZ-2345-ABCD' },
      },
      testDb,
    );

    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={makeAdapter()}>
        <LockScreen />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });
    expect(screen.getByTestId('unlocked').textContent).toBe('false');

    const user = userEvent.setup();
    await user.keyboard('1234{Enter}');

    await waitFor(() => {
      expect(screen.getByTestId('unlocked').textContent).toBe('true');
    });

    // Activity before timeout keeps session unlocked past initial 250ms
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 140));
      window.dispatchEvent(new Event('pointerdown'));
      await new Promise((resolve) => setTimeout(resolve, 140));
    });
    expect(screen.getByTestId('unlocked').textContent).toBe('true');

    // No further activity -> locks automatically
    await waitFor(
      () => {
        expect(screen.getByTestId('unlocked').textContent).toBe('false');
      },
      { timeout: 1000 },
    );
  });

  it('MigrationModal appears when signing into Clerk with existing userId: null entries and adopts them on confirm', async () => {
    const testDb = makeTestDb();
    await createEntry(
      {
        userId: null,
        title: 'Pre-Sign-In Entry',
        mood: 'happy',
        text: 'Created before signing in',
      },
      testDb,
    );

    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_migrated',
    });
    const user = userEvent.setup();

    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <MigrationModal />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('migration-count').textContent).toBe('1');
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      screen.getByText(/1 journal entry saved on this device/i),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: /Move to Cloud Account/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('migration-count').textContent).toBe('0');
    });
    const migrated = await listActiveEntries('user_migrated', testDb);
    expect(migrated).toHaveLength(1);
    expect(migrated[0].syncStatus).toBe('pending_upsert');
    expect(await listActiveEntries(null, testDb)).toHaveLength(0);
  });

  it('MigrationModal skipMigration leaves userId: null entries separate and closes modal', async () => {
    const testDb = makeTestDb();
    await createEntry(
      {
        userId: null,
        title: 'Stay Local',
        mood: 'chill',
        text: 'Remain device-only',
      },
      testDb,
    );

    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_skip',
    });
    const user = userEvent.setup();

    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <MigrationModal />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole('button', { name: /Keep Separate \(Skip\)/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(await listActiveEntries(null, testDb)).toHaveLength(1);
    expect(await listActiveEntries('user_skip', testDb)).toHaveLength(0);
  });

  it('LockScreen enforces persisted cooldown countdown after 5 wrong PIN attempts', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 60_000,
        recovery: { type: 'code', code: 'WXYZ-2345-ABCD' },
      },
      testDb,
    );
    // Pre-trigger 4 failed attempts so 5th triggers cooldown immediately
    for (let i = 0; i < 4; i += 1) {
      await verifyPin('9999', testDb);
    }

    const user = userEvent.setup();
    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={makeAdapter()}>
        <LockScreen />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '0' })).toBeEnabled();
    });

    await user.keyboard('9999{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Try again in \d+s/i);
    });
    expect(screen.getByRole('button', { name: '1' })).toBeDisabled();
  });

  it('signOutCleanly clears cloud user cache while leaving Device-Only entries intact', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_clean' },
      testDb,
    );
    await createEntry(
      {
        userId: null,
        title: 'Local Entry',
        mood: 'happy',
        text: 'Keep me',
      },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_clean',
        title: 'Cloud Entry',
        mood: 'sad',
        text: 'Clear me on sign-out',
      },
      testDb,
    );

    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_clean',
    });

    function SignOutButton() {
      const { signOutCleanly, mode } = useAppSession();
      return (
        <div>
          <span data-testid="signout-mode">{mode}</span>
          <button type="button" onClick={() => void signOutCleanly()}>
            Sign Out
          </button>
        </div>
      );
    }

    const user = userEvent.setup();
    render(
      <AppSessionProvider database={testDb} supabaseClientFactory={noSupabase} clerkAdapter={adapter}>
        <SignOutButton />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('signout-mode').textContent).toBe('cloud');
    });

    await user.click(screen.getByRole('button', { name: 'Sign Out' }));

    await waitFor(() => {
      expect(screen.getByTestId('signout-mode').textContent).toBe('unset');
    });
    expect(adapter.signOut).toHaveBeenCalledTimes(1);
    expect(await listActiveEntries('user_clean', testDb)).toHaveLength(0);
    expect(await listActiveEntries(null, testDb)).toHaveLength(1);
  });

  it('keeps activeUserId bound to lastSignedInUserId and reports Sign in required when online Cloud session is signed out', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      {
        mode: 'cloud',
        lastSignedInUserId: 'user_cloud_1',
      },
      testDb,
    );

    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: false,
      userId: null,
    });

    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={noSupabase}
        clerkAdapter={adapter}
      >
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });

    expect(screen.getByTestId('mode').textContent).toBe('cloud');
    expect(screen.getByTestId('user-id').textContent).toBe('user_cloud_1');
    expect(screen.getByTestId('requires-sign-in').textContent).toBe('true');
    expect(screen.getByTestId('sync-label').textContent).toBe('Sign in required');
  });

  it('does not regress isBooting or drop activeUserId when transitioning offline-to-online while Clerk isLoaded is false', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      {
        mode: 'cloud',
        lastSignedInUserId: 'user_1',
      },
      testDb,
    );

    setNavigatorOnline(false);
    const adapter = makeAdapter({
      isLoaded: false,
      isSignedIn: false,
      userId: null,
    });

    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={noSupabase}
        clerkAdapter={adapter}
      >
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });
    expect(screen.getByTestId('user-id').textContent).toBe('user_1');

    act(() => {
      setNavigatorOnline(true);
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('online').textContent).toBe('true');
    });
    expect(screen.getByTestId('booting').textContent).toBe('false');
    expect(screen.getByTestId('user-id').textContent).toBe('user_1');
  });

  it('eraseDeviceData completes local wipe even when clerkAdapter.signOut rejects', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_err' },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_err',
        title: 'Offline Locked',
        mood: 'tired',
        text: 'Must wipe cleanly even if Clerk signOut fails',
      },
      testDb,
    );
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 60_000,
        recovery: { type: 'code', code: 'WXYZ-2345-ABCD' },
      },
      testDb,
    );

    const signOut = vi.fn(async () => {
      throw new Error('Network unavailable');
    });
    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_err',
      signOut,
    });

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={noSupabase}
        clerkAdapter={adapter}
      >
        <LockScreen />
        <SessionProbe />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('booting').textContent).toBe('false');
    });

    await user.click(screen.getByRole('button', { name: /Forgot PIN/i }));
    await user.click(
      screen.getByRole('button', { name: /Erase Device Data & Reset PIN/i }),
    );
    await user.click(
      screen.getByRole('button', { name: /Confirm Permanent Erase/i }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('mode').textContent).toBe('unset');
      expect(screen.getByTestId('unlocked').textContent).toBe('true');
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(await listActiveEntries('user_err', testDb)).toHaveLength(0);
  });

  it('signOutCleanly does not allow timed-out pre-signout runSync to resurrect cleared entries', async () => {
    const testDb = makeTestDb();
    await updateDeviceSettings(
      { mode: 'cloud', lastSignedInUserId: 'user_slow' },
      testDb,
    );
    await createEntry(
      {
        userId: 'user_slow',
        title: 'Pending Before Signout',
        mood: 'happy',
        text: 'Pending entry',
      },
      testDb,
    );

    const slowSupabase = {
      storage: {
        from: () => ({
          upload: async () => ({ error: null }),
          remove: async () => ({ error: null }),
          download: async () => ({ data: null, error: null }),
          list: async () => ({ data: [], error: null }),
        }),
      },
      from: () => ({
        upsert: async () => {
          await new Promise((resolve) => setTimeout(resolve, 120));
          return { error: null };
        },
        update: () => ({
          eq: () => ({
            eq: async () => ({ error: null }),
          }),
        }),
        select: () => ({
          eq: () => ({
            order: async () => {
              await new Promise((resolve) => setTimeout(resolve, 120));
              return {
                data: [
                  {
                    id: 'remote-resurrect-1',
                    user_id: 'user_slow',
                    title: 'Should Not Resurrect',
                    mood: 'chill',
                    text: 'Remote row arriving after sign-out',
                    audio_path: null,
                    audio_mime: null,
                    audio_duration_sec: null,
                    created_at: '2026-12-10T12:00:00.000Z',
                    updated_at: '2026-12-10T12:00:00.000Z',
                    deleted_at: null,
                  },
                ],
                error: null,
              };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const adapter = makeAdapter({
      isLoaded: true,
      isSignedIn: true,
      userId: 'user_slow',
    });

    function SlowSignOutButton() {
      const { signOutCleanly, mode } = useAppSession();
      return (
        <div>
          <span data-testid="slow-signout-mode">{mode}</span>
          <button type="button" onClick={() => void signOutCleanly()}>
            Sign Out Slow
          </button>
        </div>
      );
    }

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        clerkAdapter={adapter}
        supabaseClientFactory={() => slowSupabase}
        signOutSyncTimeoutMs={25}
      >
        <SlowSignOutButton />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slow-signout-mode').textContent).toBe('cloud');
    });

    await user.click(screen.getByRole('button', { name: 'Sign Out Slow' }));

    await waitFor(() => {
      expect(screen.getByTestId('slow-signout-mode').textContent).toBe('unset');
    });

    // Wait past the 120ms+120ms slow remote pull so any late write would have happened
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    expect(await listActiveEntries('user_slow', testDb)).toHaveLength(0);
    const saved = await getDeviceSettings(testDb);
    expect(saved.lastSyncedAt.user_slow).toBeUndefined();
  });

  it('clears the cooldown alert banner when the 30s wrong-PIN cooldown expires', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date('2026-12-10T18:00:00.000Z'));

    const testDb = makeTestDb();
    await updateDeviceSettings({ mode: 'device_only' }, testDb);
    await setupPinLock(
      {
        pin: '1234',
        idleTimeoutMs: 60_000,
        recovery: { type: 'code', code: 'WXYZ-2345-ABCD' },
      },
      testDb,
    );
    for (let i = 0; i < 4; i += 1) {
      await verifyPin('9999', testDb);
    }

    const user = userEvent.setup();
    render(
      <AppSessionProvider
        database={testDb}
        supabaseClientFactory={noSupabase}
        clerkAdapter={makeAdapter()}
      >
        <LockScreen />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '0' })).toBeEnabled();
    });

    await user.keyboard('9999{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Try again in 30s/i);
    });
    expect(screen.getByRole('button', { name: '1' })).toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime(30_500);
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1' })).toBeEnabled();
  });
});
