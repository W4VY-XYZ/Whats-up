import { Search, X } from 'lucide-react';
import { MOODS } from '../lib/moods';
import type { MoodId } from '../types/journal';

export interface SearchFilterBarProps {
  search: string;
  onSearchChange: (value: string) => void;
  selectedMood: MoodId | 'all';
  onMoodChange: (mood: MoodId | 'all') => void;
  totalCount?: number;
  filteredCount?: number;
  className?: string;
}

/**
 * Search and mood-filter toolbar for the entry archive feed.
 */
export function SearchFilterBar({
  search,
  onSearchChange,
  selectedMood,
  onMoodChange,
  totalCount,
  filteredCount,
  className = '',
}: SearchFilterBarProps) {
  const showMatchSummary =
    typeof totalCount === 'number' &&
    typeof filteredCount === 'number' &&
    (search.trim().length > 0 || selectedMood !== 'all');

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="relative">
        <Search
          className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          style={{ color: 'var(--ink-muted)' }}
          aria-hidden="true"
        />
        <input
          type="search"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          aria-label="Search entries"
          placeholder="Search titles or thoughts..."
          className="print-input rounded-sm pl-10 pr-9 py-2.5 text-sm placeholder:opacity-55"
        />
        {search.length > 0 && (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-sm cursor-pointer hover:opacity-80"
            style={{ color: 'var(--ink-muted)' }}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Filter by mood"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={selectedMood === 'all'}
            onClick={() => onMoodChange('all')}
            className="px-2.5 py-1.5 rounded-sm border-[1.5px] font-mono-meta text-xs cursor-pointer transition-colors"
            style={{
              borderColor: 'var(--border-ink)',
              backgroundColor:
                selectedMood === 'all' ? 'var(--accent)' : 'var(--bg-surface)',
              color:
                selectedMood === 'all' ? 'var(--accent-ink)' : 'var(--ink)',
              boxShadow:
                selectedMood === 'all' ? '2px 2px 0 0 var(--shadow-color)' : 'none',
            }}
          >
            All
          </button>

          {MOODS.map((mood) => {
            const isSelected = selectedMood === mood.id;
            return (
              <button
                key={mood.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onMoodChange(mood.id)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm border-[1.5px] font-mono-meta text-xs cursor-pointer transition-colors"
                style={{
                  borderColor: 'var(--border-ink)',
                  backgroundColor: isSelected
                    ? 'var(--accent)'
                    : 'var(--bg-surface)',
                  color: isSelected ? 'var(--accent-ink)' : 'var(--ink)',
                  boxShadow: isSelected
                    ? '2px 2px 0 0 var(--shadow-color)'
                    : 'none',
                }}
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full shrink-0 border"
                  style={{
                    backgroundColor: mood.tint,
                    borderColor: isSelected
                      ? 'var(--accent-ink)'
                      : 'var(--border-ink)',
                  }}
                />
                <span>{mood.label}</span>
              </button>
            );
          })}
        </div>

        {showMatchSummary && (
          <span
            className="font-mono-meta text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {filteredCount} of {totalCount}
          </span>
        )}
      </div>
    </div>
  );
}
