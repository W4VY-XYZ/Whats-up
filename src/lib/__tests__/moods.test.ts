import { describe, expect, it } from 'vitest';
import { MOODS, MOOD_MAP } from '../moods';

describe('moods', () => {
  it('defines exactly the 6 canonical moods with emojis', () => {
    expect(MOODS.map((m) => m.id)).toEqual([
      'happy',
      'chill',
      'tired',
      'confused',
      'sad',
      'angry',
    ]);
    for (const mood of MOODS) {
      expect(mood.emoji.length).toBeGreaterThan(0);
      expect(MOOD_MAP[mood.id]).toEqual(mood);
    }
  });
});
