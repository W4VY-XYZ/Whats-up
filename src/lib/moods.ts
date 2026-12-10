import type { MoodId } from '../types/journal';

export interface MoodOption {
  id: MoodId;
  label: string;
  emoji: string;
  tint: string;
}

export const MOODS: readonly MoodOption[] = [
  { id: 'happy', label: 'Happy', emoji: '😄', tint: '#E8A838' },
  { id: 'chill', label: 'Chill', emoji: '😎', tint: '#4D6B53' },
  { id: 'tired', label: 'Tired', emoji: '😩', tint: '#7A6F66' },
  { id: 'confused', label: 'Confused', emoji: '😕', tint: '#B87A4B' },
  { id: 'sad', label: 'Sad', emoji: '😞', tint: '#546E7A' },
  { id: 'angry', label: 'Angry', emoji: '😡', tint: '#C85A32' },
] as const;

export const MOOD_MAP: Record<MoodId, MoodOption> = MOODS.reduce(
  (acc, mood) => {
    acc[mood.id] = mood;
    return acc;
  },
  {} as Record<MoodId, MoodOption>,
);
