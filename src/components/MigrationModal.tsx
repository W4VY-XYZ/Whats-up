import { ArrowRight, Cloud, Smartphone, X } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useAppSession } from '../context/AppSessionContext';

/**
 * Prompts a newly signed-in cloud user to adopt existing Device-Only entries or keep them separate.
 */
export function MigrationModal() {
  const {
    pendingMigrationCount,
    isUnlocked,
    confirmMigration,
    skipMigration,
  } = useAppSession();
  const [isMigrating, setIsMigrating] = useState(false);

  if (!isUnlocked || pendingMigrationCount <= 0) {
    return null;
  }

  const entryWord = pendingMigrationCount === 1 ? 'entry' : 'entries';

  const handleConfirm = async () => {
    setIsMigrating(true);
    try {
      await confirmMigration();
    } finally {
      setIsMigrating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--backdrop-color)' }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="migration-modal-title"
        initial={{ opacity: 0, y: 12, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.2 }}
        className="print-card w-full max-w-md p-6 rounded-sm"
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex items-center justify-center w-10 h-10 rounded-sm border-[1.5px]"
              style={{
                borderColor: 'var(--border-ink)',
                backgroundColor: 'var(--sage-soft)',
                color: 'var(--sage)',
              }}
            >
              <Cloud className="w-5 h-5" />
            </span>
            <div>
              <h2 id="migration-modal-title" className="font-display text-2xl">
                Move Local Entries?
              </h2>
              <p className="text-xs font-mono-meta" style={{ color: 'var(--ink-muted)' }}>
                {pendingMigrationCount} device-only {entryWord} found
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isMigrating}
            onClick={skipMigration}
            aria-label="Keep entries separate"
            className="print-btn print-btn-surface p-1.5 rounded-sm"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p
          className="text-sm leading-relaxed mb-4"
          style={{ color: 'var(--ink-muted)' }}
        >
          You have{' '}
          <strong style={{ color: 'var(--ink)' }}>
            {pendingMigrationCount} journal {entryWord} saved on this device
          </strong>
          . Would you like to move them into your cloud account so they sync
          across devices, or keep them separate on this device only?
        </p>

        <div
          className="flex items-center justify-center gap-3 py-3 px-4 rounded-sm border-[1.5px] mb-5 text-xs font-mono-meta"
          style={{
            borderColor: 'var(--border-ink)',
            backgroundColor: 'var(--bg-alt)',
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <Smartphone className="w-4 h-4" />
            Device-Only ({pendingMigrationCount})
          </span>
          <ArrowRight className="w-4 h-4" />
          <span className="inline-flex items-center gap-1.5">
            <Cloud className="w-4 h-4" />
            Cloud Library
          </span>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            disabled={isMigrating}
            onClick={skipMigration}
            className="print-btn print-btn-surface flex-1 py-2.5 px-4 rounded-sm text-sm"
          >
            Keep Separate (Skip)
          </button>
          <button
            type="button"
            disabled={isMigrating}
            onClick={() => void handleConfirm()}
            className="print-btn print-btn-accent flex-1 py-2.5 px-4 rounded-sm text-sm"
          >
            {isMigrating ? 'Moving...' : 'Move to Cloud Account'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
