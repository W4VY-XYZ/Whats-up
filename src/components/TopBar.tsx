import {
  AlertCircle,
  Cloud,
  Lock,
  Menu,
  Moon,
  RefreshCw,
  Smartphone,
  Sun,
  WifiOff,
} from 'lucide-react';
import { useAppSession } from '../context/AppSessionContext';
import { BrandLogo } from './BrandLogo';

export interface TopBarProps {
  onOpenSettings: () => void;
  onTriggerSync?: () => void | Promise<unknown>;
}

/**
 * Top studio navigation bar with brand lockup, interactive sync/mode pill,
 * theme toggle, conditional PIN lock button, and settings drawer trigger.
 */
export function TopBar({ onOpenSettings, onTriggerSync }: TopBarProps) {
  const {
    mode,
    settings,
    syncStatusLabel,
    isSyncing,
    isOnline,
    requiresSignIn,
    triggerSync,
    triggerSignIn,
    toggleTheme,
    lockNow,
  } = useAppSession();

  const isCloud = mode === 'cloud';
  const isPinEnabled = Boolean(settings.pinConfig?.enabled);
  const canClickSyncPill =
    isCloud && (requiresSignIn || (isOnline && !isSyncing));

  const handleSyncPillClick = () => {
    if (!canClickSyncPill) {
      return;
    }
    if (requiresSignIn) {
      triggerSignIn();
      return;
    }
    if (onTriggerSync) {
      void onTriggerSync();
      return;
    }
    void triggerSync();
  };

  const renderSyncIcon = () => {
    if (!isCloud) {
      return <Smartphone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    }
    if (isSyncing) {
      return (
        <RefreshCw
          className="w-3.5 h-3.5 shrink-0 animate-spin"
          aria-hidden="true"
        />
      );
    }
    if (!isOnline) {
      return <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    }
    if (syncStatusLabel === 'Sync error') {
      return <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    }
    if (requiresSignIn) {
      return <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    }
    return <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  };

  const syncAriaLabel = !isCloud
    ? syncStatusLabel
    : requiresSignIn
      ? `${syncStatusLabel}: Sign in`
      : isSyncing
        ? syncStatusLabel
        : `${syncStatusLabel}: Sync now`;

  return (
    <header
      className="sticky top-0 z-30 border-b-2 backdrop-blur-sm"
      style={{
        borderColor: 'var(--border-ink)',
        backgroundColor: 'var(--bg-canvas)',
      }}
    >
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <BrandLogo size={30} />
          <h1 className="font-display text-2xl sm:text-3xl tracking-tight leading-none truncate">
            What&apos;s Up?
          </h1>

          <button
            type="button"
            onClick={handleSyncPillClick}
            disabled={!canClickSyncPill}
            aria-label={syncAriaLabel}
            className="print-pill px-2.5 py-1.5 rounded-sm font-medium shrink-0 transition-transform disabled:opacity-75 disabled:cursor-default enabled:cursor-pointer enabled:hover:-translate-y-0.5"
            style={{
              borderColor:
                syncStatusLabel === 'Sync error'
                  ? 'var(--danger)'
                  : syncStatusLabel === 'Synced'
                    ? 'var(--sage)'
                    : 'var(--border-ink)',
              color:
                syncStatusLabel === 'Sync error'
                  ? 'var(--danger)'
                  : syncStatusLabel === 'Synced'
                    ? 'var(--sage)'
                    : 'var(--ink)',
            }}
          >
            {renderSyncIcon()}
            <span>{syncStatusLabel}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void toggleTheme()}
            aria-label={
              settings.theme === 'dark'
                ? 'Switch to light theme'
                : 'Switch to dark theme'
            }
            className="print-btn print-btn-surface px-2.5 sm:px-3 py-2 rounded-sm text-xs sm:text-sm"
          >
            {settings.theme === 'dark' ? (
              <>
                <Sun className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Parchment</span>
              </>
            ) : (
              <>
                <Moon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Charcoal</span>
              </>
            )}
          </button>

          {isPinEnabled && (
            <button
              type="button"
              onClick={lockNow}
              aria-label="Lock journal"
              className="print-btn print-btn-surface px-2.5 sm:px-3 py-2 rounded-sm text-xs sm:text-sm"
            >
              <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open settings menu"
            className="print-btn print-btn-surface px-2.5 sm:px-3 py-2 rounded-sm text-xs sm:text-sm"
          >
            <Menu className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Menu</span>
          </button>
        </div>
      </div>
    </header>
  );
}
