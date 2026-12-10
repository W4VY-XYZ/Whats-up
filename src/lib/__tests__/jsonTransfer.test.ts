import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '../../types/journal';
import { exportEntriesToJson, parseImportedEntries } from '../jsonTransfer';

describe('jsonTransfer', () => {
  it('exports active entries as formatted JSON without raw binary blobs and round-trips through parseImportedEntries', () => {
    const entries: JournalEntry[] = [
      {
        id: 'entry-1',
        userId: 'user_1',
        title: 'Sunset Sketch',
        mood: 'happy',
        text: 'Warm terracotta light across the desk.',
        hasAudio: true,
        audioLocalKey: 'blob-key-1',
        audioStoragePath: 'user_1/entry-1.mp3',
        audioMime: 'audio/mpeg',
        audioDurationSec: 18,
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:05:00.000Z',
        deletedAt: null,
        syncStatus: 'synced',
        syncError: null,
      },
      {
        id: 'entry-deleted',
        userId: 'user_1',
        title: 'Deleted',
        mood: 'sad',
        text: 'Should not be exported',
        hasAudio: false,
        audioLocalKey: null,
        audioStoragePath: null,
        audioMime: null,
        audioDurationSec: null,
        createdAt: '2026-12-09T10:00:00.000Z',
        updatedAt: '2026-12-09T10:00:00.000Z',
        deletedAt: '2026-12-10T09:00:00.000Z',
        syncStatus: 'pending_delete',
        syncError: null,
      },
    ];

    const json = exportEntriesToJson(entries);
    expect(json).toContain('\n');
    expect(json).not.toContain('blob-key-1');
    expect(json).not.toContain('Should not be exported');

    const parsed = parseImportedEntries(json);
    expect(parsed.skippedCount).toBe(0);
    expect(parsed.entries).toEqual([
      {
        title: 'Sunset Sketch',
        mood: 'happy',
        text: 'Warm terracotta light across the desk.',
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:05:00.000Z',
      },
    ]);
  });

  it('rejects malformed JSON and non-array payloads with descriptive errors', () => {
    expect(() => parseImportedEntries('{broken json')).toThrow(/invalid json/i);
    expect(() => parseImportedEntries('{"entries":[]}')).toThrow(/array/i);
    expect(() => parseImportedEntries('"hello"')).toThrow(/array/i);
    expect(() => parseImportedEntries('null')).toThrow(/array/i);
  });

  it('imports legacy wetin_dey_sup_gist.json text and voice entries and safely handles invalid audioData', () => {
    const legacyPayload = JSON.stringify([
      {
        type: 'text',
        title: '  Legacy Text  ',
        mood: 'HAPPY',
        text: '  Remembering the old prototype.  ',
        date: '2025-08-14T15:30:00.000Z',
        version: '1.0',
      },
      {
        type: 'voice',
        title: 'Legacy Voice',
        mood: 'chill',
        audioData: 'data:audio/webm;codecs=opus;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibQ==',
        audioMime: 'audio/webm',
        date: '2025-08-15T09:00:00.000Z',
      },
      {
        type: 'voice',
        title: 'Voice With Bad URL But Text',
        mood: 'tired',
        text: 'Backup transcript',
        audioData: 'javascript:alert(1)',
        date: '2025-08-16T09:00:00.000Z',
      },
      {
        type: 'voice',
        title: '',
        mood: 'sad',
        audioData: 'https://evil.example/audio.mp3',
        date: '2025-08-16T10:00:00.000Z',
      },
    ]);

    const result = parseImportedEntries(legacyPayload);

    expect(result.skippedCount).toBe(1);
    expect(result.entries).toHaveLength(3);

    expect(result.entries[0]).toEqual({
      title: 'Legacy Text',
      mood: 'happy',
      text: 'Remembering the old prototype.',
      createdAt: '2025-08-14T15:30:00.000Z',
      updatedAt: '2025-08-14T15:30:00.000Z',
    });

    expect(result.entries[1]).toEqual({
      title: 'Legacy Voice',
      mood: 'chill',
      text: '',
      createdAt: '2025-08-15T09:00:00.000Z',
      updatedAt: '2025-08-15T09:00:00.000Z',
      legacyAudioDataUrl:
        'data:audio/webm;codecs=opus;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibQ==',
    });

    expect(result.entries[2]).toEqual({
      title: 'Voice With Bad URL But Text',
      mood: 'tired',
      text: 'Backup transcript',
      createdAt: '2025-08-16T09:00:00.000Z',
      updatedAt: '2025-08-16T09:00:00.000Z',
    });
    expect(result.entries[2].legacyAudioDataUrl).toBeUndefined();
  });

  it('skips corrupted entry objects without throwing and reports skippedCount', () => {
    const payload = JSON.stringify([
      null,
      42,
      { title: 'Missing mood', text: 'hello' },
      { title: 'Unknown mood', mood: 'ecstatic', text: 'hello' },
      { title: 'Non-string text', mood: 'happy', text: { nested: true } },
      { title: '', mood: 'angry', text: '   ' },
      { title: 'Valid One', mood: 'confused', text: 'Still works', createdAt: 'not-a-date' },
    ]);

    const result = parseImportedEntries(payload);
    expect(result.skippedCount).toBe(6);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].title).toBe('Valid One');
    expect(result.entries[0].mood).toBe('confused');
    expect(result.entries[0].text).toBe('Still works');
    expect(Number.isNaN(Date.parse(result.entries[0].createdAt))).toBe(false);
  });

  it('returns empty entries and zero skippedCount for an empty JSON array', () => {
    expect(parseImportedEntries('[]')).toEqual({
      entries: [],
      skippedCount: 0,
    });
  });
});
