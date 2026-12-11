import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Check,
  Cloud,
  Copy,
  Download,
  FileJson,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import {
  createEntry,
  listActiveEntries,
  type EntryAudioInput,
} from '../lib/entriesRepository';
import { exportEntriesToJson, parseImportedEntries } from '../lib/jsonTransfer';
import {
  disablePinLock,
  generateRecoveryCode,
  setupPinLock,
  validatePinFormat,
} from '../lib/pinCrypto';
import {
  DEFAULT_NOTIFICATIONS_CONFIG,
  pickCheckInMessage,
  registerPeriodicCheckIn,
  requestNotificationPermission,
  showCheckInNotification,
} from '../lib/notifications';
import { updateDeviceSettings } from '../lib/settingsRepository';
import type { NotificationSlot } from '../types/journal';

export interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

const PIN_TIMEOUT_OPTIONS = [
  { label: '5 min', value: 300_000 },
  { label: '15 min', value: 900_000 },
  { label: '30 min', value: 1_800_000 },
  { label: 'Off', value: 0 },
] as const;

const DEFAULT_PIN_TIMEOUT_MS = 900_000;

function formatLocalDateStamp(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function triggerTextDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function decodeAudioDataUrl(dataUrl: string): EntryAudioInput | null {
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex === -1) {
    return null;
  }
  const header = dataUrl.slice(0, commaIndex);
  const payload = dataUrl.slice(commaIndex + 1);
  const mimeMatch = /^data:(audio\/[a-z0-9.+-]+)/i.exec(header);
  if (!mimeMatch) {
    return null;
  }

  const mime = mimeMatch[1].toLowerCase();
  const isBase64 = /;base64/i.test(header);

  try {
    if (isBase64) {
      const binary = atob(payload.trim());
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      if (bytes.byteLength === 0) {
        return null;
      }
      return {
        blob: new Blob([bytes], { type: mime }),
        mime,
        durationSec: 0,
      };
    }

    const decoded = decodeURIComponent(payload);
    const bytes = new TextEncoder().encode(decoded);
    if (bytes.byteLength === 0) {
      return null;
    }
    return {
      blob: new Blob([bytes], { type: mime }),
      mime,
      durationSec: 0,
    };
  } catch {
    return null;
  }
}

/**
 * Slide-over settings drawer covering Account & Sync, Device PIN Lock, and Backup & Data.
 */
export function SettingsDrawer({ isOpen, onClose }: SettingsDrawerProps) {
  const {
    database,
    settings,
    mode,
    activeUserId,
    userProfile,
    isOnline,
    isSyncing,
    isClerkAvailable,
    isClerkSignedIn,
    requiresSignIn,
    syncStatusLabel,
    pendingCount,
    triggerSignIn,
    signOutCleanly,
    eraseDeviceData,
    triggerSync,
    refreshSettings,
    notifyEntriesChanged,
    deleteCloudData,
  } = useAppSession();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  // Account & sync UI state
  const [confirmOfflineSignOut, setConfirmOfflineSignOut] = useState(false);
  const [confirmDeleteCloud, setConfirmDeleteCloud] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);

  // PIN lock setup/change state
  const [isPinFormOpen, setIsPinFormOpen] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [pinTimeoutMs, setPinTimeoutMs] = useState<number>(DEFAULT_PIN_TIMEOUT_MS);
  const [recoveryMethod, setRecoveryMethod] = useState<'question' | 'code'>(
    'question',
  );
  const [recoveryQuestion, setRecoveryQuestion] = useState('');
  const [recoveryAnswer, setRecoveryAnswer] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);

  const [notifBusy, setNotifBusy] = useState(false);
  const [notifNotice, setNotifNotice] = useState<string | null>(null);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinNotice, setPinNotice] = useState<string | null>(null);

  // Backup & device reset state
  const [confirmClearDevice, setConfirmClearDevice] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const isAnyBusy = accountBusy || pinBusy || backupBusy;

  const clearCopiedTimer = () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopiedCode(false);
  };

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      clearCopiedTimer();
      setConfirmOfflineSignOut(false);
      setConfirmDeleteCloud(false);
      setConfirmClearDevice(false);
      setIsPinFormOpen(false);
      setAccountError(null);
      setAccountNotice(null);
      setPinError(null);
      setPinNotice(null);
      setBackupError(null);
      setBackupNotice(null);
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isAnyBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAnyBusy, isOpen, onClose]);

  const pinConfig = settings.pinConfig;
  const isPinEnabled = Boolean(pinConfig?.enabled);

  const openPinSetupForm = () => {
    setNewPin('');
    setConfirmPin('');
    setPinTimeoutMs(pinConfig?.idleTimeoutMs ?? DEFAULT_PIN_TIMEOUT_MS);
    setRecoveryMethod('question');
    setRecoveryQuestion('');
    setRecoveryAnswer('');
    setGeneratedCode('');
    clearCopiedTimer();
    setPinError(null);
    setPinNotice(null);
    setIsPinFormOpen(true);
  };

  const handleSyncNow = async () => {
    setAccountError(null);
    setAccountNotice(null);
    setAccountBusy(true);
    try {
      const result = await triggerSync();
      if (!result) {
        setAccountError('Unable to sync right now. Check your connection.');
      } else if (result.errors.length > 0) {
        setAccountError(result.errors[0]);
      } else {
        setAccountNotice(
          `Synced (${result.pushed} pushed, ${result.pulled} pulled).`,
        );
      }
    } finally {
      setAccountBusy(false);
    }
  };

  const handleSignOutClick = async () => {
    setAccountError(null);
    setAccountNotice(null);

    if (!isOnline && pendingCount > 0 && !confirmOfflineSignOut) {
      setConfirmOfflineSignOut(true);
      return;
    }

    setAccountBusy(true);
    try {
      await signOutCleanly({ forceWithPending: confirmOfflineSignOut });
      setConfirmOfflineSignOut(false);
      onClose();
    } catch (err) {
      setAccountError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not sign out cleanly.',
      );
    } finally {
      setAccountBusy(false);
    }
  };

  const handleConfirmDeleteCloudData = async () => {
    setAccountError(null);
    setAccountNotice(null);
    setAccountBusy(true);
    try {
      await deleteCloudData();
      setConfirmDeleteCloud(false);
      setAccountNotice('All cloud entries and voice notes have been deleted.');
    } catch (err) {
      setAccountError(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to delete cloud data.',
      );
    } finally {
      setAccountBusy(false);
    }
  };

  const handleCopyRecoveryCode = async () => {
    if (!generatedCode) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(generatedCode);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      setCopiedCode(true);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedCode(false);
      }, 2000);
    } catch {
      setPinError('Clipboard access unavailable. Use Download .txt instead.');
    }
  };

  const handleDownloadRecoveryCode = () => {
    if (!generatedCode) {
      return;
    }
    const content = [
      "What's Up? — Device PIN Recovery Code",
      '',
      `Recovery Code: ${generatedCode}`,
      `Generated: ${new Date().toISOString()}`,
      '',
      'Keep this code somewhere safe. You can use it on the lock screen to reset a forgotten PIN without deleting your journal entries.',
      '',
    ].join('\n');
    triggerTextDownload(
      'whats-up-recovery-code.txt',
      content,
      'text/plain;charset=utf-8',
    );
  };

  const handleSavePin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPinError(null);
    setPinNotice(null);

    if (!validatePinFormat(newPin)) {
      setPinError('PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('PIN confirmation does not match.');
      return;
    }

    if (recoveryMethod === 'question') {
      if (!recoveryQuestion.trim() || !recoveryAnswer.trim()) {
        setPinError(
          'Enter both a security question and answer before saving your PIN.',
        );
        return;
      }
    } else if (!generatedCode) {
      setPinError(
        'Generate and save a recovery code before saving your PIN.',
      );
      return;
    }

    setPinBusy(true);
    try {
      await setupPinLock(
        {
          pin: newPin,
          idleTimeoutMs: pinTimeoutMs,
          recovery:
            recoveryMethod === 'question'
              ? {
                  type: 'question',
                  question: recoveryQuestion,
                  answer: recoveryAnswer,
                }
              : {
                  type: 'code',
                  code: generatedCode,
                },
        },
        database,
      );
      await refreshSettings();
      setIsPinFormOpen(false);
      setPinNotice('Device PIN lock saved.');
    } catch (err) {
      setPinError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not configure PIN lock.',
      );
    } finally {
      setPinBusy(false);
    }
  };

  const handleActiveTimeoutChange = async (nextTimeoutMs: number) => {
    if (!pinConfig) {
      return;
    }
    setPinError(null);
    setPinBusy(true);
    try {
      await updateDeviceSettings(
        {
          pinConfig: {
            ...pinConfig,
            idleTimeoutMs: nextTimeoutMs,
          },
        },
        database,
      );
      await refreshSettings();
      setPinNotice('Auto-lock timeout updated.');
    } catch {
      setPinError('Could not update auto-lock timeout.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisablePin = async () => {
    setPinError(null);
    setPinNotice(null);
    setPinBusy(true);
    try {
      await disablePinLock(database);
      await refreshSettings();
      setIsPinFormOpen(false);
      setPinNotice('Device PIN lock disabled.');
    } catch {
      setPinError('Could not disable PIN lock.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleExportJson = async () => {
    setBackupError(null);
    setBackupNotice(null);
    setBackupBusy(true);
    try {
      const entries = await listActiveEntries(activeUserId, database);
      const json = exportEntriesToJson(entries);
      const filename = `whats-up-journal-${formatLocalDateStamp()}.json`;
      triggerTextDownload(filename, json, 'application/json;charset=utf-8');
      setBackupNotice(
        `Exported ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.`,
      );
    } catch {
      setBackupError('Could not export journal entries.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportFileChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setBackupError(null);
    setBackupNotice(null);
    setBackupBusy(true);

    try {
      const rawText = await file.text();
      const parsed = parseImportedEntries(rawText);

      let importedCount = 0;
      let skippedCount = parsed.skippedCount;

      for (const draft of parsed.entries) {
        const decodedAudio = draft.legacyAudioDataUrl
          ? decodeAudioDataUrl(draft.legacyAudioDataUrl)
          : null;

        if (
          draft.title.length === 0 &&
          draft.text.length === 0 &&
          !decodedAudio
        ) {
          skippedCount += 1;
          continue;
        }

        await createEntry(
          {
            userId: activeUserId,
            title: draft.title,
            mood: draft.mood,
            text: draft.text,
            audio: decodedAudio,
            createdAt: draft.createdAt,
            updatedAt: draft.updatedAt,
          },
          database,
        );
        importedCount += 1;
      }

      if (importedCount > 0) {
        await notifyEntriesChanged();
      }

      const skippedSuffix =
        skippedCount > 0 ? ` (${skippedCount} skipped)` : '';
      setBackupNotice(
        `Imported ${importedCount} ${importedCount === 1 ? 'entry' : 'entries'}${skippedSuffix}.`,
      );
    } catch (err) {
      setBackupError(
        err instanceof Error && err.message
          ? err.message
          : 'Invalid JSON: unable to import backup file.',
      );
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmClearDevice = async () => {
    setBackupError(null);
    setBackupBusy(true);
    try {
      await eraseDeviceData();
      setConfirmClearDevice(false);
      onClose();
    } catch {
      setBackupError('Could not clear device data.');
    } finally {
      setBackupBusy(false);
    }
  };

  const pendingWord = pendingCount === 1 ? 'entry' : 'entries';

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="settings-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={() => {
            if (!isAnyBusy) {
              onClose();
            }
          }}
          className="fixed inset-0 z-50 flex justify-end"
          style={{ backgroundColor: 'var(--backdrop-color)' }}
        >
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-drawer-title"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md h-full border-l-2 overflow-y-auto p-5 sm:p-6 flex flex-col gap-6"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-ink)',
              color: 'var(--ink)',
            }}
          >
            <div
              className="flex items-center justify-between gap-3 pb-4 border-b-2"
              style={{ borderColor: 'var(--border-ink)' }}
            >
              <div>
                <h2
                  id="settings-drawer-title"
                  className="font-display text-3xl leading-none"
                >
                  Settings
                </h2>
                <p
                  className="font-mono-meta text-xs mt-1"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Account, security, and local backups
                </p>
              </div>
              <button
                type="button"
                disabled={isAnyBusy}
                onClick={onClose}
                aria-label="Close settings"
                className="print-btn print-btn-surface p-2 rounded-sm shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* Section 1: Account & Sync */}
            <section aria-labelledby="settings-account-heading" className="space-y-3">
              <div className="flex items-center gap-2">
                {mode === 'cloud' ? (
                  <Cloud className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <h3
                  id="settings-account-heading"
                  className="font-mono-meta text-xs uppercase tracking-wider font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Account &amp; Sync
                </h3>
              </div>

              {mode === 'cloud' ? (
                <div
                  className="p-4 rounded-sm border-[1.5px] space-y-3"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--bg-alt)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <User
                        className="w-4 h-4 mt-0.5 shrink-0"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">
                          {userProfile?.fullName || 'Cloud Account'}
                        </p>
                        <p
                          className="font-mono-meta text-xs truncate"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {userProfile?.primaryEmailAddress ||
                            activeUserId ||
                            'Signed-in workspace'}
                        </p>
                      </div>
                    </div>

                    <span className="print-pill px-2 py-1 rounded-sm shrink-0">
                      {syncStatusLabel}
                    </span>
                  </div>

                  {requiresSignIn && (
                    <div
                      className="p-3 rounded-sm border-[1.5px] space-y-2"
                      style={{
                        borderColor: 'var(--border-ink)',
                        backgroundColor: 'var(--bg-surface)',
                      }}
                    >
                      <p className="text-xs leading-relaxed">
                        Your Clerk session expired. Sign in again to resume cloud
                        syncing.
                      </p>
                      <button
                        type="button"
                        disabled={!isClerkAvailable || accountBusy}
                        onClick={triggerSignIn}
                        className="print-btn print-btn-accent w-full py-2 px-3 rounded-sm text-xs"
                      >
                        <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Sign in to resume sync</span>
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {!requiresSignIn && (
                      <button
                        type="button"
                        disabled={
                          !isOnline || isSyncing || !isClerkSignedIn || accountBusy
                        }
                        onClick={() => void handleSyncNow()}
                        className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={accountBusy || confirmOfflineSignOut}
                      onClick={() => void handleSignOutClick()}
                      className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Sign Out</span>
                    </button>
                  </div>

                  {confirmOfflineSignOut && (
                    <div
                      role="alert"
                      className="p-3 rounded-sm border-[1.5px] space-y-2.5 text-xs"
                      style={{
                        borderColor: 'var(--danger)',
                        backgroundColor: 'var(--danger-soft)',
                      }}
                    >
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className="w-4 h-4 shrink-0 mt-0.5"
                          style={{ color: 'var(--danger)' }}
                          aria-hidden="true"
                        />
                        <p>
                          You are offline with {pendingCount} unsynced{' '}
                          {pendingWord}. Signing out now will wipe local cache
                          and discard unsynced changes on this device.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={accountBusy}
                          onClick={() => setConfirmOfflineSignOut(false)}
                          className="print-btn print-btn-surface flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={accountBusy}
                          onClick={() => void handleSignOutClick()}
                          className="print-btn flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                          style={{
                            backgroundColor: 'var(--danger)',
                            color: '#FFFDF8',
                          }}
                        >
                          Sign Out Anyway
                        </button>
                      </div>
                    </div>
                  )}

                  {!confirmDeleteCloud ? (
                    <button
                      type="button"
                      disabled={
                        !isOnline || !isClerkSignedIn || !activeUserId || accountBusy
                      }
                      onClick={() => setConfirmDeleteCloud(true)}
                      className="print-btn print-btn-surface w-full py-2 px-3 rounded-sm text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Delete All Cloud Data</span>
                    </button>
                  ) : (
                    <div
                      role="alert"
                      className="p-3 rounded-sm border-[1.5px] space-y-2.5 text-xs"
                      style={{
                        borderColor: 'var(--danger)',
                        backgroundColor: 'var(--danger-soft)',
                      }}
                    >
                      <p>
                        Permanently delete all journal entries and voice notes
                        from your cloud account and local cache? This cannot be
                        undone.
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={accountBusy}
                          onClick={() => setConfirmDeleteCloud(false)}
                          className="print-btn print-btn-surface flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={accountBusy}
                          onClick={() => void handleConfirmDeleteCloudData()}
                          className="print-btn flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                          style={{
                            backgroundColor: 'var(--danger)',
                            color: '#FFFDF8',
                          }}
                        >
                          {accountBusy
                            ? 'Deleting...'
                            : 'Confirm Delete Cloud Data'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className="p-4 rounded-sm border-[1.5px] space-y-3"
                  style={{
                    borderColor: 'var(--border-ink)',
                    backgroundColor: 'var(--bg-alt)',
                  }}
                >
                  <p className="text-xs sm:text-sm leading-relaxed">
                    Device-Only mode: your entries and voice notes stay strictly
                    on this device until you sign in.
                  </p>
                  <button
                    type="button"
                    disabled={!isClerkAvailable || accountBusy}
                    onClick={triggerSignIn}
                    className="print-btn print-btn-accent w-full py-2.5 px-3 rounded-sm text-xs sm:text-sm"
                  >
                    <Cloud className="w-4 h-4" aria-hidden="true" />
                    <span>Sign in &amp; Sync to Cloud</span>
                  </button>
                  {!isClerkAvailable && (
                    <p
                      className="font-mono-meta text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Cloud sign-in requires VITE_CLERK_PUBLISHABLE_KEY.
                    </p>
                  )}
                </div>
              )}

              {accountError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-sm border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                  }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{accountError}</span>
                </p>
              )}

              {accountNotice && (
                <p
                  className="font-mono-meta text-xs px-3 py-2 rounded-sm border"
                  style={{
                    borderColor: 'var(--sage)',
                    backgroundColor: 'var(--sage-soft)',
                    color: 'var(--sage)',
                  }}
                >
                  {accountNotice}
                </p>
              )}
            </section>

            {/* Section 2: Device PIN Lock */}
            <section aria-labelledby="settings-pin-heading" className="space-y-3">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                <h3
                  id="settings-pin-heading"
                  className="font-mono-meta text-xs uppercase tracking-wider font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Device PIN Lock
                </h3>
              </div>

              <div
                className="p-4 rounded-sm border-[1.5px] space-y-3"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: 'var(--bg-alt)',
                }}
              >
                {!isPinFormOpen ? (
                  isPinEnabled && pinConfig ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <ShieldCheck
                            className="w-4 h-4 shrink-0"
                            style={{ color: 'var(--sage)' }}
                            aria-hidden="true"
                          />
                          <span className="text-sm font-semibold">
                            PIN lock active
                          </span>
                        </div>
                        <span className="print-pill px-2 py-1 rounded-sm">
                          {pinConfig.recoveryType === 'question'
                            ? 'Security Question'
                            : 'Recovery Code'}
                        </span>
                      </div>

                      <div>
                        <label
                          htmlFor="active-pin-timeout"
                          className="block font-mono-meta text-[11px] uppercase mb-1"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Auto-lock timeout
                        </label>
                        <select
                          id="active-pin-timeout"
                          aria-label="Auto-lock timeout"
                          disabled={pinBusy}
                          value={String(pinConfig.idleTimeoutMs)}
                          onChange={(e) =>
                            void handleActiveTimeoutChange(Number(e.target.value))
                          }
                          className="print-input px-3 py-2 rounded-sm text-xs sm:text-sm"
                        >
                          {PIN_TIMEOUT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={String(opt.value)}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={pinBusy}
                          onClick={openPinSetupForm}
                          className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                        >
                          <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Change PIN</span>
                        </button>
                        <button
                          type="button"
                          disabled={pinBusy}
                          onClick={() => void handleDisablePin()}
                          className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                          style={{ color: 'var(--danger)' }}
                        >
                          <span>Disable PIN</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-xs sm:text-sm leading-relaxed">
                        PIN lock is off. Add an optional 4-6 digit passcode with
                        non-destructive recovery to lock this device.
                      </p>
                      <button
                        type="button"
                        disabled={pinBusy}
                        onClick={openPinSetupForm}
                        className="print-btn print-btn-surface w-full py-2 px-3 rounded-sm text-xs sm:text-sm"
                      >
                        <Lock className="w-4 h-4" aria-hidden="true" />
                        <span>Set Up PIN Lock</span>
                      </button>
                    </>
                  )
                ) : (
                  <form
                    onSubmit={(e) => void handleSavePin(e)}
                    className="space-y-3"
                  >
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="settings-new-pin"
                          className="block font-mono-meta text-[11px] uppercase mb-1"
                        >
                          New PIN
                        </label>
                        <input
                          id="settings-new-pin"
                          type="password"
                          inputMode="numeric"
                          maxLength={6}
                          value={newPin}
                          onChange={(e) =>
                            setNewPin(e.target.value.replace(/\D/g, ''))
                          }
                          placeholder="4-6 digits"
                          className="print-input px-2.5 py-2 rounded-sm text-sm"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="settings-confirm-pin"
                          className="block font-mono-meta text-[11px] uppercase mb-1"
                        >
                          Confirm PIN
                        </label>
                        <input
                          id="settings-confirm-pin"
                          type="password"
                          inputMode="numeric"
                          maxLength={6}
                          value={confirmPin}
                          onChange={(e) =>
                            setConfirmPin(e.target.value.replace(/\D/g, ''))
                          }
                          placeholder="Repeat PIN"
                          className="print-input px-2.5 py-2 rounded-sm text-sm"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="settings-pin-timeout"
                        className="block font-mono-meta text-[11px] uppercase mb-1"
                      >
                        Idle Timeout
                      </label>
                      <select
                        id="settings-pin-timeout"
                        value={String(pinTimeoutMs)}
                        onChange={(e) => setPinTimeoutMs(Number(e.target.value))}
                        className="print-input px-3 py-2 rounded-sm text-xs sm:text-sm"
                      >
                        {PIN_TIMEOUT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={String(opt.value)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-2">
                      <span
                        className="block font-mono-meta text-[11px] uppercase"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        Mandatory Recovery Setup
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRecoveryMethod('question');
                            setPinError(null);
                          }}
                          className={`print-btn py-1.5 px-2.5 rounded-sm text-xs ${
                            recoveryMethod === 'question'
                              ? 'print-btn-accent'
                              : 'print-btn-surface'
                          }`}
                        >
                          Security Question
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRecoveryMethod('code');
                            setPinError(null);
                          }}
                          className={`print-btn py-1.5 px-2.5 rounded-sm text-xs ${
                            recoveryMethod === 'code'
                              ? 'print-btn-accent'
                              : 'print-btn-surface'
                          }`}
                        >
                          Recovery Code
                        </button>
                      </div>

                      {recoveryMethod === 'question' ? (
                        <div className="space-y-2 pt-1">
                          <div>
                            <label
                              htmlFor="settings-recovery-question"
                              className="block font-mono-meta text-[11px] uppercase mb-1"
                            >
                              Security Question
                            </label>
                            <input
                              id="settings-recovery-question"
                              type="text"
                              value={recoveryQuestion}
                              onChange={(e) =>
                                setRecoveryQuestion(e.target.value)
                              }
                              placeholder="e.g. Name of your first pet?"
                              className="print-input px-2.5 py-2 rounded-sm text-xs sm:text-sm"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="settings-recovery-answer"
                              className="block font-mono-meta text-[11px] uppercase mb-1"
                            >
                              Recovery Answer
                            </label>
                            <input
                              id="settings-recovery-answer"
                              type="text"
                              value={recoveryAnswer}
                              onChange={(e) => setRecoveryAnswer(e.target.value)}
                              placeholder="Your answer"
                              autoComplete="off"
                              className="print-input px-2.5 py-2 rounded-sm text-xs sm:text-sm"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2 pt-1">
                          {!generatedCode ? (
                            <button
                              type="button"
                              onClick={() => {
                                setGeneratedCode(generateRecoveryCode());
                                setPinError(null);
                              }}
                              className="print-btn print-btn-surface w-full py-2 px-3 rounded-sm text-xs"
                            >
                              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Generate Recovery Code</span>
                            </button>
                          ) : (
                            <div
                              className="p-3 rounded-sm border-[1.5px] space-y-2"
                              style={{
                                borderColor: 'var(--border-ink)',
                                backgroundColor: 'var(--bg-surface)',
                              }}
                            >
                              <p
                                data-testid="generated-recovery-code"
                                className="font-mono-meta text-sm font-semibold tracking-wider text-center select-all"
                              >
                                {generatedCode}
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleCopyRecoveryCode()}
                                  className="print-btn print-btn-surface flex-1 py-1.5 px-2 rounded-sm text-xs"
                                >
                                  {copiedCode ? (
                                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                  )}
                                  <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={handleDownloadRecoveryCode}
                                  className="print-btn print-btn-surface flex-1 py-1.5 px-2 rounded-sm text-xs"
                                >
                                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Download .txt</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    clearCopiedTimer();
                                    setGeneratedCode(generateRecoveryCode());
                                  }}
                                  className="print-btn print-btn-surface py-1.5 px-2 rounded-sm text-xs"
                                >
                                  Regenerate
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={pinBusy}
                        onClick={() => {
                          setIsPinFormOpen(false);
                          setPinError(null);
                        }}
                        className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={pinBusy}
                        className="print-btn print-btn-accent flex-1 py-2 px-3 rounded-sm text-xs"
                      >
                        {pinBusy ? 'Saving...' : 'Save PIN'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {pinError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-sm border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                  }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{pinError}</span>
                </p>
              )}

              {pinNotice && (
                <p
                  className="font-mono-meta text-xs px-3 py-2 rounded-sm border"
                  style={{
                    borderColor: 'var(--sage)',
                    backgroundColor: 'var(--sage-soft)',
                    color: 'var(--sage)',
                  }}
                >
                  {pinNotice}
                </p>
              )}
            </section>

            {/* Section 3: Backup & Data */}
            <section aria-labelledby="settings-backup-heading" className="space-y-3">
              <div className="flex items-center gap-2">
                <FileJson className="w-4 h-4 shrink-0" aria-hidden="true" />
                <h3
                  id="settings-backup-heading"
                  className="font-mono-meta text-xs uppercase tracking-wider font-medium"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Backup &amp; Data
                </h3>
              </div>

              <div
                className="p-4 rounded-sm border-[1.5px] space-y-3"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: 'var(--bg-alt)',
                }}
              >
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  JSON exports include titles, moods, text, and timestamps. Raw
                  audio recordings stay on this device and in your cloud
                  library.
                </p>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  data-testid="import-json-input"
                  aria-label="Import JSON file"
                  onChange={(e) => void handleImportFileChange(e)}
                  className="hidden"
                />

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => void handleExportJson()}
                    className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export JSON</span>
                  </button>

                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => fileInputRef.current?.click()}
                    className="print-btn print-btn-surface flex-1 py-2 px-3 rounded-sm text-xs"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Import JSON</span>
                  </button>
                </div>

                {!confirmClearDevice ? (
                  <button
                    type="button"
                    disabled={backupBusy}
                    onClick={() => setConfirmClearDevice(true)}
                    className="print-btn print-btn-surface w-full py-2 px-3 rounded-sm text-xs"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Clear Device Data</span>
                  </button>
                ) : (
                  <div
                    role="alert"
                    className="p-3 rounded-sm border-[1.5px] space-y-2.5 text-xs"
                    style={{
                      borderColor: 'var(--danger)',
                      backgroundColor: 'var(--danger-soft)',
                    }}
                  >
                    <p>
                      Permanently erase all local entries, voice notes, and PIN
                      settings from this device?
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={backupBusy}
                        onClick={() => setConfirmClearDevice(false)}
                        className="print-btn print-btn-surface flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={backupBusy}
                        onClick={() => void handleConfirmClearDevice()}
                        className="print-btn flex-1 py-1.5 px-2.5 rounded-sm text-xs"
                        style={{
                          backgroundColor: 'var(--danger)',
                          color: '#FFFDF8',
                        }}
                      >
                        Confirm Clear Device Data
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {backupError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-sm border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                  }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{backupError}</span>
                </p>
              )}

              {backupNotice && (
                <p
                  className="font-mono-meta text-xs px-3 py-2 rounded-sm border"
                  style={{
                    borderColor: 'var(--sage)',
                    backgroundColor: 'var(--sage-soft)',
                    color: 'var(--sage)',
                  }}
                >
                  {backupNotice}
                </p>
              )}
            </section>

            {/* Daily Check-In Reminders */}
            <section
              className="rounded-sm border p-4 space-y-3"
              style={{
                borderColor: 'var(--rule)',
                backgroundColor: 'var(--surface)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--terracotta)' }}
                    aria-hidden="true"
                  />
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                    Daily Check-In Reminders
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={notifBusy}
                  onClick={async () => {
                    setNotifError(null);
                    setNotifNotice(null);
                    setNotifBusy(true);
                    try {
                      const current =
                        settings.notificationsConfig ?? DEFAULT_NOTIFICATIONS_CONFIG;
                      const nextEnabled = !current.enabled;
                      if (nextEnabled) {
                        const permission = await requestNotificationPermission();
                        if (permission !== 'granted') {
                          setNotifError(
                            'Notification permission was not granted. Enable notifications in your browser settings.',
                          );
                          return;
                        }
                        await registerPeriodicCheckIn();
                      }
                      await updateDeviceSettings(
                        {
                          notificationsConfig: {
                            ...current,
                            enabled: nextEnabled,
                          },
                        },
                        database,
                      );
                      await refreshSettings();
                      setNotifNotice(
                        nextEnabled
                          ? 'Daily check-in reminders enabled.'
                          : 'Daily check-in reminders paused.',
                      );
                    } catch {
                      setNotifError('Could not update notification settings.');
                    } finally {
                      setNotifBusy(false);
                    }
                  }}
                  className="font-mono-meta text-xs px-2.5 py-1 rounded-sm border cursor-pointer disabled:opacity-50"
                  style={{
                    borderColor: settings.notificationsConfig?.enabled
                      ? 'var(--sage)'
                      : 'var(--rule)',
                    backgroundColor: settings.notificationsConfig?.enabled
                      ? 'var(--sage-soft)'
                      : 'transparent',
                    color: settings.notificationsConfig?.enabled
                      ? 'var(--sage)'
                      : 'var(--ink)',
                  }}
                >
                  {settings.notificationsConfig?.enabled ? 'Enabled' : 'Enable'}
                </button>
              </div>

              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                Warm, friend-style check-ins at your chosen times so you never miss a quick note.
              </p>

              <div className="space-y-2">
                {(
                  settings.notificationsConfig?.slots ??
                  DEFAULT_NOTIFICATIONS_CONFIG.slots
                ).map((slot: NotificationSlot) => (
                  <div
                    key={slot.id}
                    className="flex items-center justify-between gap-3 rounded-sm border px-3 py-2"
                    style={{ borderColor: 'var(--rule)' }}
                  >
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={slot.enabled}
                        disabled={notifBusy}
                        onChange={async () => {
                          setNotifError(null);
                          setNotifNotice(null);
                          const current =
                            settings.notificationsConfig ?? DEFAULT_NOTIFICATIONS_CONFIG;
                          const nextSlots = current.slots.map((item) =>
                            item.id === slot.id
                              ? { ...item, enabled: !item.enabled }
                              : item,
                          );
                          await updateDeviceSettings(
                            {
                              notificationsConfig: {
                                ...current,
                                slots: nextSlots,
                              },
                            },
                            database,
                          );
                          await refreshSettings();
                        }}
                      />
                      <span style={{ color: 'var(--ink)' }}>{slot.label}</span>
                    </label>
                    <input
                      type="time"
                      value={slot.time}
                      disabled={notifBusy || !slot.enabled}
                      aria-label={`${slot.label} check-in time`}
                      onChange={async (event) => {
                        const nextTime = event.target.value;
                        if (!nextTime) return;
                        setNotifError(null);
                        setNotifNotice(null);
                        const current =
                          settings.notificationsConfig ?? DEFAULT_NOTIFICATIONS_CONFIG;
                        const nextSlots = current.slots.map((item) =>
                          item.id === slot.id ? { ...item, time: nextTime } : item,
                        );
                        await updateDeviceSettings(
                          {
                            notificationsConfig: {
                              ...current,
                              slots: nextSlots,
                            },
                          },
                          database,
                        );
                        await refreshSettings();
                      }}
                      className="font-mono-meta text-xs rounded-sm border px-2 py-1 bg-transparent disabled:opacity-50"
                      style={{
                        borderColor: 'var(--rule)',
                        color: 'var(--ink)',
                      }}
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={notifBusy}
                onClick={async () => {
                  setNotifError(null);
                  setNotifNotice(null);
                  setNotifBusy(true);
                  try {
                    const permission = await requestNotificationPermission();
                    if (permission !== 'granted') {
                      setNotifError(
                        'Notification permission is required to send a test check-in.',
                      );
                      return;
                    }
                    const shown = await showCheckInNotification(
                      "What's Up",
                      pickCheckInMessage('afternoon'),
                    );
                    if (shown) {
                      setNotifNotice('Test check-in sent.');
                    } else {
                      setNotifError('Could not display notification in this browser.');
                    }
                  } finally {
                    setNotifBusy(false);
                  }
                }}
                className="w-full font-mono-meta text-xs px-3 py-2 rounded-sm border cursor-pointer disabled:opacity-50"
                style={{
                  borderColor: 'var(--rule)',
                  color: 'var(--ink)',
                }}
              >
                Send Test Check-In
              </button>

              {notifError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-sm border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'var(--danger)',
                    backgroundColor: 'var(--danger-soft)',
                    color: 'var(--danger)',
                  }}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{notifError}</span>
                </p>
              )}

              {notifNotice && (
                <p
                  className="font-mono-meta text-xs px-3 py-2 rounded-sm border"
                  style={{
                    borderColor: 'var(--sage)',
                    backgroundColor: 'var(--sage-soft)',
                    color: 'var(--sage)',
                  }}
                >
                  {notifNotice}
                </p>
              )}
            </section>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
