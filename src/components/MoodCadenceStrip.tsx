import { Calendar } from 'lucide-react';
import { useMemo } from 'react';
import { MOOD_MAP } from '../lib/moods';
import type { JournalEntry, MoodId } from '../types/journal';

export interface MoodCadenceStripProps {
  entries: JournalEntry[];
  className?: string;
}

interface DayCadenceSlot {
  key: string;
  weekday: string;
  dayNumber: number;
  count: number;
  dominantMood: MoodId | null;
}

function toLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function resolveDominantMood(dayEntries: JournalEntry[]): MoodId | null {
  if (dayEntries.length === 0) {
    return null;
  }
  const counts = new Map<MoodId, number>();
  for (const entry of dayEntries) {
    counts.set(entry.mood, (counts.get(entry.mood) ?? 0) + 1);
  }
  let bestMood = dayEntries[0].mood;
  let bestCount = 0;
  for (const [mood, count] of counts.entries()) {
    if (count > bestCount) {
      bestMood = mood;
      bestCount = count;
    }
  }
  return bestMood;
}

/**
 * Editorial 7-day mood cadence summary with total entry count and geometric ink indicators.
 */
export function MoodCadenceStrip({
  entries,
  className = '',
}: MoodCadenceStripProps) {
  const { slots, last7Count } = useMemo(() => {
    const grouped = new Map<string, JournalEntry[]>();
    for (const entry of entries) {
      const parsed = new Date(entry.createdAt);
      if (Number.isNaN(parsed.getTime())) {
        continue;
      }
      const key = toLocalDayKey(parsed);
      const bucket = grouped.get(key);
      if (bucket) {
        bucket.push(entry);
      } else {
        grouped.set(key, [entry]);
      }
    }

    const weekdayFormatter = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
    });

    const today = new Date();
    const builtSlots: DayCadenceSlot[] = [];
    let recentTotal = 0;

    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - offset,
      );
      const key = toLocalDayKey(date);
      const dayEntries = grouped.get(key) ?? [];
      recentTotal += dayEntries.length;

      builtSlots.push({
        key,
        weekday: weekdayFormatter.format(date),
        dayNumber: date.getDate(),
        count: dayEntries.length,
        dominantMood: resolveDominantMood(dayEntries),
      });
    }

    return { slots: builtSlots, last7Count: recentTotal };
  }, [entries]);

  const totalLabel =
    entries.length === 1 ? '1 entry' : `${entries.length} entries`;

  return (
    <section
      data-testid="mood-cadence-strip"
      aria-label="Recent mood cadence"
      className={`print-card rounded-sm p-4 sm:p-5 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 shrink-0" aria-hidden="true" />
          <h2 className="font-display text-xl sm:text-2xl leading-none">
            Recent Cadence
          </h2>
        </div>
        <div
          className="flex items-center gap-2 font-mono-meta text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span>{totalLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{last7Count} in last 7d</span>
        </div>
      </div>

      <div className="grid grid-cols-7 gap-2">
        {slots.map((slot) => {
          const moodOption = slot.dominantMood
            ? MOOD_MAP[slot.dominantMood]
            : null;
          const summaryLabel = moodOption
            ? `${slot.weekday} ${slot.dayNumber}: ${slot.count} ${slot.count === 1 ? 'entry' : 'entries'} (${moodOption.label})`
            : `${slot.weekday} ${slot.dayNumber}: No entries`;

          return (
            <div
              key={slot.key}
              title={summaryLabel}
              aria-label={summaryLabel}
              className="flex flex-col items-center gap-1.5"
            >
              <div
                className="w-full h-9 rounded-sm flex items-center justify-center font-mono-meta text-xs font-semibold transition-colors"
                style={{
                  border: moodOption
                    ? '1.5px solid var(--border-ink)'
                    : '1.5px dashed var(--border-ink)',
                  backgroundColor: moodOption
                    ? moodOption.tint
                    : 'var(--bg-alt)',
                  color: moodOption ? moodOption.onTint : 'var(--ink-muted)',
                  opacity: moodOption ? 1 : 0.65,
                }}
              >
                {slot.count > 0 ? slot.count : '—'}
              </div>
              <span
                className="font-mono-meta text-[11px] leading-none"
                style={{ color: 'var(--ink-muted)' }}
              >
                {slot.weekday}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
