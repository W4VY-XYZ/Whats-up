import { describe, expect, it } from 'vitest';
import { MOODS, MOOD_MAP } from '../moods';

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => {
    const srgb = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('moods', () => {
  it('defines exactly the 6 canonical moods with emojis and WCAG AA onTint contrast', () => {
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
      expect(mood.onTint).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(contrastRatio(mood.tint, mood.onTint)).toBeGreaterThanOrEqual(4.5);
      expect(MOOD_MAP[mood.id]).toEqual(mood);
    }
  });
});
