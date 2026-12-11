import {
  useAuth,
  useClerk,
  useReverification,
  useUser,
} from '@clerk/react';
import { isReverificationCancelledError } from '@clerk/react/errors';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { db, type WhatsUpDatabase } from '../lib/db';
import {
  checkAndFireDueNotifications,
  registerPeriodicCheckIn,
} from '../lib/notifications';
import {
  adoptDeviceEntriesForUser,
  clearAllDeviceData,
  clearUserCloudCache,
  listActiveEntries,
} from '../lib/entriesRepository';
import {
  resetPinAfterClerkReverification,
  resetPinWithRecovery,
  verifyPin,
  type VerifyPinResult,
} from '../lib/pinCrypto';
import {
  DEFAULT_DEVICE_SETTINGS,
  getDeviceSettings,
  setAppMode,
  setTheme,
  updateDeviceSettings,
} from '../lib/settingsRepository';
import { createClerkSupabaseClient } from '../lib/supabaseClient';
import {
  deleteAllCloudData,
  runSync,
  type SyncResult,
} from '../lib/syncEngine';
import type { AppMode, DeviceSettings } from '../types/journal';

const SIGN_IN_UPGRADE_STORAGE_KEY = 'whats-up-pending-cloud-upgrade';
const DEFAULT_SYNC_DEBOUNCE_MS = 1500;
const DEFAULT_SIGNOUT_SYNC_TIMEOUT_MS = 3000;
const VISIBILITY_SYNC_THROTTLE_MS = 2000;

interface ActiveSyncRecord {
  userId: string;
  gen: number;
  controller: AbortController;
  promise: Promise<SyncResult | null>;
}

async function clearUsersCloudCachesAndSyncCursor(
  userIds: string[],
  database: WhatsUpDatabase,
): Promise<void> {
  for (const userId of userIds) {
    await clearUserCloudCache(userId, database);
  }
  const latestSettings = await getDeviceSettings(database);
  let changed = false;
  const nextLastSyncedAt = { ...latestSettings.lastSyncedAt };
  for (const userId of userIds) {
    if (Object.prototype.hasOwnProperty.call(nextLastSyncedAt, userId)) {
      delete nextLastSyncedAt[userId];
      changed = true;
    }
  }
  if (changed) {
    await updateDeviceSettings({ lastSyncedAt: nextLastSyncedAt }, database);
  }
}

async function abortAndAwaitActiveSyncs(
  records: ActiveSyncRecord[],
  timeoutMs: number,
): Promise<Promise<unknown>[]> {
  if (records.length === 0) {
    return [];
  }
  for (const record of records) {
    record.controller.abort();
  }
  const tracked = records.map((record) => {
    let settled = false;
    const promise = record.promise.finally(() => {
      settled = true;
    });
    return { promise, isSettled: () => settled };
  });

  let timeoutId: number | null = null;
  try {
    await Promise.race([
      Promise.allSettled(tracked.map((item) => item.promise)),
      new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(resolve, Math.max(0, timeoutMs));
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }

  return tracked
    .filter((item) => !item.isSettled())
    .map((item) => item.promise);
}

function scheduleDelayedCacheCleanup(params: {
  unsettledPromises: Promise<unknown>[];
  userIds: string[];
  expectedGeneration: number;
  sessionGenerationRef: { current: number };
  database: WhatsUpDatabase;
}): void {
  const {
    unsettledPromises,
    userIds,
    expectedGeneration,
    sessionGenerationRef,
    database,
  } = params;
  if (unsettledPromises.length === 0 || userIds.length === 0) {
    return;
  }
  void Promise.allSettled(unsettledPromises).finally(async () => {
    if (
      sessionGenerationRef.current !== expectedGeneration ||
      !database.isOpen()
    ) {
      return;
    }
    try {
      await clearUsersCloudCachesAndSyncCursor(userIds, database);
    } catch {
      // Ignore cleanup errors if database was closed or deleted.
    }
  });
}

const REVERIFICATION_HINT = {
  clerk_error: {
    type: 'forbidden',
    reason: 'reverification-error',
    metadata: {
      reverification: {
        level: 'first_factor',
        afterMinutes: 1,
      },
    },
  },
} as const;

export interface ClerkUserSummary {
  id: string;
  fullName?: string | null;
  primaryEmailAddress?: string | null;
  imageUrl?: string | null;
}

export interface ClerkAdapter {
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null;
  user: ClerkUserSummary | null;
  getToken: () => Promise<string | null>;
  openSignIn: () => void;
  signOut: () => Promise<void>;
  reverify: () => Promise<boolean>;
  isConfigured?: boolean;
}

export const NOOP_CLERK_ADAPTER: ClerkAdapter = {
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  user: null,
  getToken: async () => null,
  openSignIn: () => {},
  signOut: async () => {},
  reverify: async () => false,
  isConfigured: false,
};

export interface AppSessionContextValue {
  database: WhatsUpDatabase;
  settings: DeviceSettings;
  mode: AppMode;
  activeUserId: string | null;
  userProfile: ClerkUserSummary | null;
  isBooting: boolean;
  isOnline: boolean;
  isUnlocked: boolean;
  isSyncing: boolean;
  isClerkAvailable: boolean;
  isClerkSignedIn: boolean;
  isAuthModalOpen: boolean;
  requiresSignIn: boolean;
  syncStatusLabel: string;
  pendingCount: number;
  pendingMigrationCount: number;
  entriesVersion: number;
  toggleTheme: () => Promise<void>;
  chooseDeviceOnly: () => Promise<void>;
  triggerSignIn: () => void;
  closeAuthModal: () => void;
  signOutCleanly: (options?: { forceWithPending?: boolean }) => Promise<void>;
  confirmMigration: () => Promise<void>;
  skipMigration: () => void;
  lockNow: () => void;
  unlockWithPin: (pin: string) => Promise<VerifyPinResult>;
  recoverPinWithSecret: (secret: string, newPin: string) => Promise<boolean>;
  resetPinWithClerk: (newPin: string | null) => Promise<boolean>;
  eraseDeviceData: () => Promise<void>;
  triggerSync: () => Promise<SyncResult | null>;
  refreshSettings: () => Promise<void>;
  notifyEntriesChanged: () => Promise<void>;
  getSupabaseClient: () => SupabaseClient | null;
  deleteCloudData: () => Promise<void>;
}

const AppSessionContext = createContext<AppSessionContextValue | null>(null);

function readPendingUpgradeFlag(): boolean {
  try {
    return window.sessionStorage.getItem(SIGN_IN_UPGRADE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writePendingUpgradeFlag(active: boolean): void {
  try {
    if (active) {
      window.sessionStorage.setItem(SIGN_IN_UPGRADE_STORAGE_KEY, '1');
    } else {
      window.sessionStorage.removeItem(SIGN_IN_UPGRADE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

export interface AppSessionProviderProps {
  children: ReactNode;
  database?: WhatsUpDatabase;
  clerkAdapter?: ClerkAdapter;
  supabaseClientFactory?: (
    getToken: () => Promise<string | null>,
  ) => SupabaseClient | null;
  syncDebounceMs?: number;
  signOutSyncTimeoutMs?: number;
}

export function AppSessionProvider({
  children,
  database = db,
  clerkAdapter = NOOP_CLERK_ADAPTER,
  supabaseClientFactory = createClerkSupabaseClient,
  syncDebounceMs = DEFAULT_SYNC_DEBOUNCE_MS,
  signOutSyncTimeoutMs = DEFAULT_SIGNOUT_SYNC_TIMEOUT_MS,
}: AppSessionProviderProps) {
  const [settings, setSettings] = useState<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [errorCount, setErrorCount] = useState(0);
  const [pendingMigrationCount, setPendingMigrationCount] = useState(0);
  const [entriesVersion, setEntriesVersion] = useState(0);
  const [hasBootedOfflineCloud, setHasBootedOfflineCloud] = useState(false);

  const clerkAdapterRef = useRef(clerkAdapter);
  clerkAdapterRef.current = clerkAdapter;

  const supabaseClientRef = useRef<SupabaseClient | null>(null);
  const supabaseUserIdRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const migrationDismissedForUserRef = useRef<string | null>(null);
  const pendingUpgradeRef = useRef<boolean>(readPendingUpgradeFlag());
  const prevPinEnabledRef = useRef<boolean | null>(null);
  const lastInitialSyncKeyRef = useRef<string | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const isMountedRef = useRef<boolean>(true);
  const suppressedAutoCloudUserRef = useRef<string | null>(null);
  const sessionGenerationRef = useRef<number>(0);
  const activeSyncsRef = useRef<Set<ActiveSyncRecord>>(new Set());
  const lastSyncCompletedAtRef = useRef<number>(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      for (const record of activeSyncsRef.current) {
        record.controller.abort();
      }
    };
  }, []);

  const applySettingsUpdate = useCallback((next: DeviceSettings) => {
    setSettings(next);
    document.documentElement.setAttribute('data-theme', next.theme);

    const nextPinEnabled = Boolean(next.pinConfig?.enabled);
    if (prevPinEnabledRef.current === null) {
      setPinUnlocked(!nextPinEnabled);
    } else if (!nextPinEnabled) {
      setPinUnlocked(true);
    }
    prevPinEnabledRef.current = nextPinEnabled;
  }, []);

  const refreshSettings = useCallback(async () => {
    if (!isMountedRef.current || !database.isOpen()) {
      return;
    }
    const loaded = await getDeviceSettings(database);
    if (!isMountedRef.current || !database.isOpen()) {
      return;
    }
    applySettingsUpdate(loaded);
    setSettingsLoaded(true);
  }, [applySettingsUpdate, database]);

  // Initial load of device settings
  useEffect(() => {
    let cancelled = false;
    prevPinEnabledRef.current = null;
    setSettingsLoaded(false);

    void getDeviceSettings(database).then((loaded) => {
      if (cancelled) {
        return;
      }
      applySettingsUpdate(loaded);
      setSettingsLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [applySettingsUpdate, database]);

  // Keep online/offline status reactive
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Sync Clerk sign-in transitions into persisted DeviceSettings mode
  useEffect(() => {
    if (!settingsLoaded || !clerkAdapter.isLoaded) {
      return;
    }

    if (!clerkAdapter.isSignedIn || !clerkAdapter.userId) {
      suppressedAutoCloudUserRef.current = null;
      return;
    }

    if (clerkAdapter.isSignedIn && clerkAdapter.userId) {
      const signedInUserId = clerkAdapter.userId;
      if (suppressedAutoCloudUserRef.current === signedInUserId) {
        return;
      }
      const shouldActivateCloud =
        settings.mode === 'unset' ||
        (settings.mode === 'device_only' && pendingUpgradeRef.current) ||
        (settings.mode === 'cloud' &&
          settings.lastSignedInUserId !== signedInUserId);

      if (shouldActivateCloud) {
        sessionGenerationRef.current += 1;
        lastSyncCompletedAtRef.current = 0;
        pendingUpgradeRef.current = false;
        writePendingUpgradeFlag(false);
        void setAppMode('cloud', signedInUserId, database).then((updated) => {
          applySettingsUpdate(updated);
        });
      }
    }
  }, [
    applySettingsUpdate,
    clerkAdapter.isLoaded,
    clerkAdapter.isSignedIn,
    clerkAdapter.userId,
    database,
    settings.lastSignedInUserId,
    settings.mode,
    settingsLoaded,
  ]);

  // Latch offline cached cloud boot so online transitions don't regress isBooting or activeUserId
  useEffect(() => {
    if (settings.mode !== 'cloud' || !settings.lastSignedInUserId) {
      setHasBootedOfflineCloud(false);
      return;
    }
    if (settingsLoaded && !isOnline) {
      setHasBootedOfflineCloud(true);
    }
  }, [isOnline, settings.lastSignedInUserId, settings.mode, settingsLoaded]);

  // Compute effective workspace & boot readiness
  const [clerkBootTimedOut, setClerkBootTimedOut] = useState(false);

  const isOfflineCachedCloud =
    settings.mode === 'cloud' &&
    Boolean(settings.lastSignedInUserId) &&
    (!isOnline || hasBootedOfflineCloud || clerkBootTimedOut);

  useEffect(() => {
    if (!settingsLoaded || settings.mode !== 'cloud' || clerkAdapter.isLoaded || isOfflineCachedCloud) {
      setClerkBootTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setClerkBootTimedOut(true);
    }, 3000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [clerkAdapter.isLoaded, isOfflineCachedCloud, settings.mode, settingsLoaded]);

  const isBooting = !settingsLoaded
    ? true
    : settings.mode === 'cloud' &&
      !isOfflineCachedCloud &&
      !clerkAdapter.isLoaded;

  const activeUserId: string | null = useMemo(() => {
    if (!settingsLoaded) {
      return null;
    }
    if (settings.mode !== 'cloud') {
      return null;
    }
    if (clerkAdapter.isLoaded && clerkAdapter.isSignedIn && clerkAdapter.userId) {
      return clerkAdapter.userId;
    }
    if (settings.lastSignedInUserId) {
      return settings.lastSignedInUserId;
    }
    return null;
  }, [
    clerkAdapter.isLoaded,
    clerkAdapter.isSignedIn,
    clerkAdapter.userId,
    settings.lastSignedInUserId,
    settings.mode,
    settingsLoaded,
  ]);

  const requiresSignIn =
    settingsLoaded &&
    settings.mode === 'cloud' &&
    isOnline &&
    clerkAdapter.isLoaded &&
    !clerkAdapter.isSignedIn;

  const isUnlocked = settingsLoaded
    ? !settings.pinConfig?.enabled || pinUnlocked
    : false;

  const getSupabaseClient = useCallback((): SupabaseClient | null => {
    if (settings.mode !== 'cloud' || !activeUserId) {
      return null;
    }
    if (
      supabaseClientRef.current &&
      supabaseUserIdRef.current === activeUserId
    ) {
      return supabaseClientRef.current;
    }
    try {
      const client = supabaseClientFactory(() =>
        clerkAdapterRef.current.getToken(),
      );
      supabaseClientRef.current = client;
      supabaseUserIdRef.current = client ? activeUserId : null;
      return client;
    } catch {
      return null;
    }
  }, [activeUserId, settings.mode, supabaseClientFactory]);

  const recomputeCounts = useCallback(async () => {
    if (!settingsLoaded || !isMountedRef.current || !database.isOpen()) {
      return;
    }
    try {
      const all = await database.entries.toArray();
      if (!isMountedRef.current || !database.isOpen()) {
        return;
      }
      if (settings.mode === 'cloud' && activeUserId) {
        let pending = 0;
        let errors = 0;
        for (const entry of all) {
          if (entry.userId !== activeUserId) {
            continue;
          }
          if (
            entry.syncStatus === 'pending_upsert' ||
            entry.syncStatus === 'pending_delete' ||
            entry.syncStatus === 'error'
          ) {
            pending += 1;
          }
          if (entry.syncStatus === 'error') {
            errors += 1;
          }
        }
        setPendingCount(pending);
        setErrorCount(errors);
      } else {
        setPendingCount(0);
        setErrorCount(0);
      }

      if (
        settings.mode === 'cloud' &&
        activeUserId &&
        migrationDismissedForUserRef.current !== activeUserId
      ) {
        const localEntries = await listActiveEntries(null, database);
        if (!isMountedRef.current) {
          return;
        }
        setPendingMigrationCount(localEntries.length);
      } else {
        setPendingMigrationCount(0);
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        !database.isOpen() ||
        (err instanceof Error && err.name === 'DatabaseClosedError')
      ) {
        return;
      }
      throw err;
    }
  }, [activeUserId, database, settings.mode, settingsLoaded]);

  useEffect(() => {
    void recomputeCounts();
  }, [entriesVersion, recomputeCounts]);

  const triggerSync = useCallback(async (): Promise<SyncResult | null> => {
    if (
      settings.mode !== 'cloud' ||
      !activeUserId ||
      !isOnline ||
      !clerkAdapterRef.current.isSignedIn
    ) {
      return null;
    }
    const supabase = getSupabaseClient();
    if (!supabase) {
      return null;
    }

    const syncGen = sessionGenerationRef.current;
    const controller = new AbortController();
    const syncRecord: ActiveSyncRecord = {
      userId: activeUserId,
      gen: syncGen,
      controller,
      promise: Promise.resolve(null),
    };
    activeSyncsRef.current.add(syncRecord);

    setIsSyncing(true);
    setLastSyncError(null);

    const syncPromise = (async (): Promise<SyncResult | null> => {
      try {
        const result = await runSync({
          userId: activeUserId,
          supabase,
          database,
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          sessionGenerationRef.current !== syncGen ||
          !isMountedRef.current
        ) {
          return result;
        }
        lastSyncCompletedAtRef.current = Date.now();
        if (result.errors.length > 0) {
          setLastSyncError(result.errors[0]);
        }
        await refreshSettings();
        if (sessionGenerationRef.current !== syncGen || !isMountedRef.current) {
          return result;
        }
        setEntriesVersion((prev) => prev + 1);
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (
          !controller.signal.aborted &&
          sessionGenerationRef.current === syncGen &&
          isMountedRef.current
        ) {
          lastSyncCompletedAtRef.current = Date.now();
          setLastSyncError(message);
        }
        return { pushed: 0, pulled: 0, errors: [message] };
      } finally {
        activeSyncsRef.current.delete(syncRecord);
        if (isMountedRef.current && sessionGenerationRef.current === syncGen) {
          const stillSyncingThisGen = Array.from(activeSyncsRef.current).some(
            (item) => item.gen === syncGen,
          );
          setIsSyncing(stillSyncingThisGen);
        }
      }
    })();

    syncRecord.promise = syncPromise;
    return syncPromise;
  }, [
    activeUserId,
    database,
    getSupabaseClient,
    isOnline,
    refreshSettings,
    settings.mode,
  ]);

  // Trigger sync automatically on online cloud session boot or reconnect
  useEffect(() => {
    if (
      isBooting ||
      !isUnlocked ||
      settings.mode !== 'cloud' ||
      !activeUserId ||
      !isOnline ||
      !clerkAdapter.isLoaded ||
      !clerkAdapter.isSignedIn
    ) {
      if (!isOnline || !activeUserId) {
        lastInitialSyncKeyRef.current = null;
      }
      return;
    }

    const syncKey = `${activeUserId}:online`;
    if (lastInitialSyncKeyRef.current === syncKey) {
      return;
    }
    lastInitialSyncKeyRef.current = syncKey;
    void triggerSync();
  }, [
    activeUserId,
    clerkAdapter.isLoaded,
    clerkAdapter.isSignedIn,
    isBooting,
    isOnline,
    isUnlocked,
    settings.mode,
    triggerSync,
  ]);

  // Trigger cloud sync when tab regains focus (visibilitychange), lightly throttled
  useEffect(() => {
    if (
      !settingsLoaded ||
      settings.mode !== 'cloud' ||
      !activeUserId ||
      !isOnline ||
      !isUnlocked ||
      !clerkAdapter.isSignedIn
    ) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      const pinConfig = settings.pinConfig;
      if (
        pinConfig?.enabled &&
        pinConfig.idleTimeoutMs > 0 &&
        Date.now() - lastActivityAtRef.current >= pinConfig.idleTimeoutMs
      ) {
        return;
      }
      if (activeSyncsRef.current.size > 0) {
        return;
      }
      if (
        Date.now() - lastSyncCompletedAtRef.current <
        VISIBILITY_SYNC_THROTTLE_MS
      ) {
        return;
      }
      void triggerSync();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    activeUserId,
    clerkAdapter.isSignedIn,
    isOnline,
    isUnlocked,
    settings.mode,
    settings.pinConfig,
    settingsLoaded,
    triggerSync,
  ]);

  const notifyEntriesChanged = useCallback(async () => {
    setEntriesVersion((prev) => prev + 1);
    await recomputeCounts();

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (
      settings.mode === 'cloud' &&
      activeUserId &&
      isOnline &&
      clerkAdapterRef.current.isSignedIn
    ) {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void triggerSync();
      }, syncDebounceMs);
    }
  }, [
    activeUserId,
    isOnline,
    recomputeCounts,
    settings.mode,
    syncDebounceMs,
    triggerSync,
  ]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  // Idle auto-lock timer
  useEffect(() => {
    const pinConfig = settings.pinConfig;
    if (
      !settingsLoaded ||
      !pinConfig?.enabled ||
      pinConfig.idleTimeoutMs <= 0 ||
      !isUnlocked
    ) {
      return;
    }

    const timeoutMs = pinConfig.idleTimeoutMs;
    let timerId: number | null = null;
    lastActivityAtRef.current = Date.now();

    const scheduleLock = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      timerId = window.setTimeout(() => {
        setPinUnlocked(false);
      }, timeoutMs);
    };

    const handleActivity = () => {
      lastActivityAtRef.current = Date.now();
      scheduleLock();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastActivityAtRef.current >= timeoutMs) {
          setPinUnlocked(false);
          return;
        }
        scheduleLock();
      }
    };

    scheduleLock();

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    for (const eventName of events) {
      window.addEventListener(eventName, handleActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      for (const eventName of events) {
        window.removeEventListener(eventName, handleActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    isUnlocked,
    settings.pinConfig?.enabled,
    settings.pinConfig?.idleTimeoutMs,
    settingsLoaded,
  ]);

  useEffect(() => {
    if (!settingsLoaded || !isUnlocked) {
      return;
    }

    let cancelled = false;

    const runCheck = () => {
      if (cancelled) return;
      void checkAndFireDueNotifications(database);
    };

    runCheck();
    if (settings.notificationsConfig?.enabled) {
      void registerPeriodicCheckIn();
    }

    const intervalId = window.setInterval(runCheck, 60_000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        runCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    database,
    isUnlocked,
    settings.notificationsConfig?.enabled,
    settingsLoaded,
  ]);

  const toggleTheme = useCallback(async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    const updated = await setTheme(nextTheme, database);
    applySettingsUpdate(updated);
  }, [applySettingsUpdate, database, settings.theme]);

  const chooseDeviceOnly = useCallback(async () => {
    pendingUpgradeRef.current = false;
    writePendingUpgradeFlag(false);
    const updated = await setAppMode('device_only', null, database);
    applySettingsUpdate(updated);
  }, [applySettingsUpdate, database]);

  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const triggerSignIn = useCallback(() => {
    sessionGenerationRef.current += 1;
    suppressedAutoCloudUserRef.current = null;
    pendingUpgradeRef.current = true;
    writePendingUpgradeFlag(true);
    setIsAuthModalOpen(true);
  }, []);

  const signOutCleanly = useCallback(
    async (options?: { forceWithPending?: boolean }) => {
      const userIdToClear = activeUserId ?? settings.lastSignedInUserId;
      if (userIdToClear && !isOnline && !options?.forceWithPending) {
        const hasPendingOffline = (await database.entries.toArray()).some(
          (entry) =>
            entry.userId === userIdToClear &&
            (entry.syncStatus === 'pending_upsert' ||
              entry.syncStatus === 'pending_delete' ||
              entry.syncStatus === 'error'),
        );
        if (hasPendingOffline) {
          throw new Error(
            'You are offline with unsynced entries. Confirm sign-out to discard unsynced local changes.',
          );
        }
      }

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const signOutGen = ++sessionGenerationRef.current;
      lastSyncCompletedAtRef.current = 0;
      setIsSyncing(false);
      if (userIdToClear) {
        suppressedAutoCloudUserRef.current = userIdToClear;
      }

      const deadline = Date.now() + signOutSyncTimeoutMs;
      const activeRecords = Array.from(activeSyncsRef.current);
      const usersToClearSet = new Set<string>();
      if (userIdToClear) {
        usersToClearSet.add(userIdToClear);
      }
      for (const record of activeRecords) {
        usersToClearSet.add(record.userId);
      }
      const usersToClear = Array.from(usersToClearSet);

      const unsettledPromises = await abortAndAwaitActiveSyncs(
        activeRecords,
        Math.max(0, deadline - Date.now()),
      );

      if (
        unsettledPromises.length === 0 &&
        userIdToClear &&
        isOnline &&
        clerkAdapterRef.current.isSignedIn
      ) {
        const hasPending = (await database.entries.toArray()).some(
          (entry) =>
            entry.userId === userIdToClear &&
            (entry.syncStatus === 'pending_upsert' ||
              entry.syncStatus === 'pending_delete' ||
              entry.syncStatus === 'error'),
        );
        if (hasPending) {
          const supabase = getSupabaseClient();
          if (supabase) {
            const preSignOutController = new AbortController();
            let preSignOutSettled = false;
            const preSignOutRecord: ActiveSyncRecord = {
              userId: userIdToClear,
              gen: signOutGen,
              controller: preSignOutController,
              promise: Promise.resolve(null),
            };
            activeSyncsRef.current.add(preSignOutRecord);
            const preSignOutPromise = runSync({
              userId: userIdToClear,
              supabase,
              database,
              signal: preSignOutController.signal,
            }).finally(() => {
              preSignOutSettled = true;
              activeSyncsRef.current.delete(preSignOutRecord);
            });
            preSignOutRecord.promise = preSignOutPromise;

            const remainingMs = Math.max(0, deadline - Date.now());
            let timeoutId: number | null = null;
            try {
              await Promise.race([
                preSignOutPromise,
                new Promise<void>((resolve) => {
                  timeoutId = window.setTimeout(resolve, remainingMs);
                }),
              ]);
            } catch {
              // Proceed with local sign-out cleanup even if final pre-signout sync fails.
            } finally {
              if (timeoutId !== null) {
                window.clearTimeout(timeoutId);
              }
            }

            if (!preSignOutSettled) {
              preSignOutController.abort();
              unsettledPromises.push(preSignOutPromise);
            }
          }
        }
      }

      try {
        await clerkAdapterRef.current.signOut();
      } catch {
        // Offline or Clerk failure must never block local sign-out cleanup.
      }

      if (usersToClear.length > 0) {
        await clearUsersCloudCachesAndSyncCursor(usersToClear, database);
        scheduleDelayedCacheCleanup({
          unsettledPromises,
          userIds: usersToClear,
          expectedGeneration: signOutGen,
          sessionGenerationRef,
          database,
        });
      }

    supabaseClientRef.current = null;
    supabaseUserIdRef.current = null;
    migrationDismissedForUserRef.current = null;
    lastInitialSyncKeyRef.current = null;
    pendingUpgradeRef.current = false;
    writePendingUpgradeFlag(false);
    setHasBootedOfflineCloud(false);
    setPendingMigrationCount(0);
    setPendingCount(0);
    setErrorCount(0);
    setLastSyncError(null);

    const updated = await setAppMode('unset', null, database);
    applySettingsUpdate(updated);
    setEntriesVersion((prev) => prev + 1);
  }, [
    activeUserId,
    applySettingsUpdate,
    database,
    getSupabaseClient,
    isOnline,
    settings.lastSignedInUserId,
    signOutSyncTimeoutMs,
  ]);

  const confirmMigration = useCallback(async () => {
    if (!activeUserId) {
      return;
    }
    await adoptDeviceEntriesForUser(activeUserId, database);
    migrationDismissedForUserRef.current = activeUserId;
    setPendingMigrationCount(0);
    setEntriesVersion((prev) => prev + 1);
    await recomputeCounts();
    if (isOnline) {
      await triggerSync();
    }
  }, [activeUserId, database, isOnline, recomputeCounts, triggerSync]);

  const skipMigration = useCallback(() => {
    if (activeUserId) {
      migrationDismissedForUserRef.current = activeUserId;
    }
    setPendingMigrationCount(0);
  }, [activeUserId]);

  const lockNow = useCallback(() => {
    if (settings.pinConfig?.enabled) {
      setPinUnlocked(false);
    }
  }, [settings.pinConfig?.enabled]);

  const unlockWithPin = useCallback(
    async (pin: string): Promise<VerifyPinResult> => {
      const result = await verifyPin(pin, database);
      await refreshSettings();
      if (result.ok) {
        setPinUnlocked(true);
      }
      return result;
    },
    [database, refreshSettings],
  );

  const recoverPinWithSecret = useCallback(
    async (secret: string, newPin: string): Promise<boolean> => {
      const ok = await resetPinWithRecovery(secret, newPin, database);
      if (ok) {
        await refreshSettings();
        setPinUnlocked(true);
      }
      return ok;
    },
    [database, refreshSettings],
  );

  const resetPinWithClerk = useCallback(
    async (newPin: string | null): Promise<boolean> => {
      const verified = await clerkAdapterRef.current.reverify();
      if (!verified) {
        return false;
      }
      await resetPinAfterClerkReverification(newPin, database);
      await refreshSettings();
      setPinUnlocked(true);
      return true;
    },
    [database, refreshSettings],
  );

  const eraseDeviceData = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const eraseGen = ++sessionGenerationRef.current;
    lastSyncCompletedAtRef.current = 0;
    setIsSyncing(false);

    const activeRecords = Array.from(activeSyncsRef.current);
    const usersToClearSet = new Set<string>();
    const candidateUserId =
      activeUserId ?? settings.lastSignedInUserId ?? clerkAdapterRef.current.userId;
    if (candidateUserId) {
      usersToClearSet.add(candidateUserId);
    }
    for (const record of activeRecords) {
      usersToClearSet.add(record.userId);
    }
    const usersToClear = Array.from(usersToClearSet);

    const unsettledPromises = await abortAndAwaitActiveSyncs(
      activeRecords,
      signOutSyncTimeoutMs,
    );

    if (clerkAdapterRef.current.isSignedIn) {
      suppressedAutoCloudUserRef.current = clerkAdapterRef.current.userId;
      try {
        await clerkAdapterRef.current.signOut();
      } catch {
        // Offline or Clerk failure must never block last-resort local wipe.
      }
    }
    await clearAllDeviceData(database);
    scheduleDelayedCacheCleanup({
      unsettledPromises,
      userIds: usersToClear,
      expectedGeneration: eraseGen,
      sessionGenerationRef,
      database,
    });
    supabaseClientRef.current = null;
    supabaseUserIdRef.current = null;
    migrationDismissedForUserRef.current = null;
    lastInitialSyncKeyRef.current = null;
    pendingUpgradeRef.current = false;
    writePendingUpgradeFlag(false);
    setHasBootedOfflineCloud(false);
    prevPinEnabledRef.current = false;
    setPinUnlocked(true);
    setPendingMigrationCount(0);
    setPendingCount(0);
    setErrorCount(0);
    setLastSyncError(null);
    await refreshSettings();
    setEntriesVersion((prev) => prev + 1);
  }, [
    activeUserId,
    database,
    refreshSettings,
    settings.lastSignedInUserId,
    signOutSyncTimeoutMs,
  ]);

  const deleteCloudData = useCallback(async () => {
    if (!activeUserId) {
      throw new Error('You must be signed in to delete cloud data.');
    }
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase client is unavailable.');
    }
    await deleteAllCloudData({
      userId: activeUserId,
      supabase,
      database,
    });
    await refreshSettings();
    setEntriesVersion((prev) => prev + 1);
    await recomputeCounts();
  }, [activeUserId, database, getSupabaseClient, recomputeCounts, refreshSettings]);

  const syncStatusLabel = useMemo(() => {
    if (settings.mode !== 'cloud') {
      return 'Device-only';
    }
    if (isSyncing) {
      return 'Syncing...';
    }
    if (!isOnline) {
      return pendingCount > 0 ? `Offline (${pendingCount} pending)` : 'Offline';
    }
    if (clerkAdapter.isLoaded && !clerkAdapter.isSignedIn) {
      return 'Sign in required';
    }
    if (lastSyncError || errorCount > 0) {
      return 'Sync error';
    }
    if (pendingCount > 0) {
      return `${pendingCount} pending`;
    }
    if (activeUserId && settings.lastSyncedAt[activeUserId]) {
      return 'Synced';
    }
    return 'Cloud ready';
  }, [
    activeUserId,
    clerkAdapter.isLoaded,
    clerkAdapter.isSignedIn,
    errorCount,
    isOnline,
    isSyncing,
    lastSyncError,
    pendingCount,
    settings.lastSyncedAt,
    settings.mode,
  ]);

  const value = useMemo<AppSessionContextValue>(
    () => ({
      database,
      settings,
      mode: settings.mode,
      activeUserId,
      userProfile: clerkAdapter.user,
      isBooting,
      isOnline,
      isUnlocked,
      isSyncing,
      isClerkAvailable: clerkAdapter.isConfigured !== false,
      isClerkSignedIn: Boolean(clerkAdapter.isSignedIn && clerkAdapter.userId),
      isAuthModalOpen,
      requiresSignIn,
      syncStatusLabel,
      pendingCount,
      pendingMigrationCount,
      entriesVersion,
      toggleTheme,
      chooseDeviceOnly,
      triggerSignIn,
      closeAuthModal,
      signOutCleanly,
      confirmMigration,
      skipMigration,
      lockNow,
      unlockWithPin,
      recoverPinWithSecret,
      resetPinWithClerk,
      eraseDeviceData,
      triggerSync,
      refreshSettings,
      notifyEntriesChanged,
      getSupabaseClient,
      deleteCloudData,
    }),
    [
      activeUserId,
      chooseDeviceOnly,
      clerkAdapter.isConfigured,
      clerkAdapter.isSignedIn,
      clerkAdapter.user,
      clerkAdapter.userId,
      closeAuthModal,
      confirmMigration,
      database,
      deleteCloudData,
      entriesVersion,
      eraseDeviceData,
      getSupabaseClient,
      isAuthModalOpen,
      isBooting,
      isOnline,
      isSyncing,
      isUnlocked,
      lockNow,
      notifyEntriesChanged,
      pendingCount,
      pendingMigrationCount,
      recoverPinWithSecret,
      refreshSettings,
      requiresSignIn,
      resetPinWithClerk,
      settings,
      signOutCleanly,
      skipMigration,
      syncStatusLabel,
      toggleTheme,
      triggerSignIn,
      triggerSync,
      unlockWithPin,
    ],
  );

  return (
    <AppSessionContext.Provider value={value}>
      {children}
    </AppSessionContext.Provider>
  );
}

/**
 * Bridge component that connects @clerk/react hooks into AppSessionProvider.
 * Must be rendered inside <ClerkProvider>.
 */
export function ClerkSessionBridge({
  children,
  database,
}: {
  children: ReactNode;
  database?: WhatsUpDatabase;
}) {
  const { isLoaded, isSignedIn, userId, getToken, signOut } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const reverificationAttemptRef = useRef(false);

  const runInteractiveReverification = useReverification(async () => {
    if (!reverificationAttemptRef.current) {
      reverificationAttemptRef.current = true;
      return REVERIFICATION_HINT;
    }
    return { verified: true };
  });

  const reverify = useCallback(async (): Promise<boolean> => {
    if (!isSignedIn || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      return false;
    }
    reverificationAttemptRef.current = false;
    try {
      const result = await runInteractiveReverification();
      return Boolean(
        result &&
          typeof result === 'object' &&
          'verified' in result &&
          result.verified === true,
      );
    } catch (err) {
      if (isReverificationCancelledError(err)) {
        return false;
      }
      return false;
    } finally {
      reverificationAttemptRef.current = false;
    }
  }, [isSignedIn, runInteractiveReverification]);

  const adapter = useMemo<ClerkAdapter>(
    () => ({
      isLoaded,
      isSignedIn: Boolean(isSignedIn),
      userId: userId ?? null,
      user: user
        ? {
            id: user.id,
            fullName: user.fullName,
            primaryEmailAddress: user.primaryEmailAddress?.emailAddress ?? null,
            imageUrl: user.imageUrl,
          }
        : null,
      getToken: async () => (await getToken()) ?? null,
      openSignIn: () => {
        clerk.openSignIn({});
      },
      signOut: async () => {
        await signOut();
      },
      reverify,
      isConfigured: true,
    }),
    [clerk, getToken, isLoaded, isSignedIn, reverify, signOut, user, userId],
  );

  return (
    <AppSessionProvider database={database} clerkAdapter={adapter}>
      {children}
    </AppSessionProvider>
  );
}

/**
 * Consume the application session state and actions.
 */
export function useAppSession(): AppSessionContextValue {
  const context = useContext(AppSessionContext);
  if (!context) {
    throw new Error('useAppSession must be used within an AppSessionProvider.');
  }
  return context;
}
