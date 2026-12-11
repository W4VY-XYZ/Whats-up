import type { SupabaseClient } from '@supabase/supabase-js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordedAudio } from '../../hooks/useVoiceRecorder';
import { AppSessionProvider, type ClerkAdapter } from '../../context/AppSessionContext';
import { createDatabase, type WhatsUpDatabase } from '../../lib/db';
import { createEntry } from '../../lib/entriesRepository';
import { setAppMode } from '../../lib/settingsRepository';
import type { JournalEntry } from '../../types/journal';
import { AudioWaveformPlayer } from '../AudioWaveformPlayer';
import { VoiceRecorderStrip } from '../VoiceRecorderStrip';

vi.mock('../../lib/audioEncoder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/audioEncoder')>();
  return {
    ...actual,
    pickSupportedRecorderMime: vi.fn(() => 'audio/webm'),
    normalizeRecordedAudio: vi.fn(async (rawBlob: Blob, fallbackDurationSec = 0) => ({
      blob: new Blob([rawBlob, 'mp3'], { type: 'audio/mpeg' }),
      mime: 'audio/mpeg',
      durationSec: fallbackDurationSec > 0 ? fallbackDurationSec : 4,
    })),
  };
});

function makeCloudAdapter(userId = 'user_1'): ClerkAdapter {
  return {
    isLoaded: true,
    isSignedIn: true,
    userId,
    user: { id: userId, fullName: 'Test User' },
    getToken: vi.fn(async () => 'jwt-token'),
    openSignIn: vi.fn(),
    signOut: vi.fn(async () => {}),
    reverify: vi.fn(async () => true),
    isConfigured: true,
  };
}

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);

  public state: 'inactive' | 'recording' | 'paused' = 'inactive';
  public mimeType: string;
  public ondataavailable: ((event: { data: Blob }) => void) | null = null;
  public onstop: (() => void) | null = null;
  public onerror: ((event: Event) => void) | null = null;
  public stream: MediaStream;

  constructor(stream: MediaStream, options?: { mimeType?: string }) {
    this.stream = stream;
    this.mimeType = options?.mimeType ?? 'audio/webm';
    mockRecorders.push(this);
  }

  start = vi.fn(() => {
    this.state = 'recording';
  });

  stop = vi.fn(() => {
    if (this.state === 'inactive') {
      return;
    }
    this.state = 'inactive';
    const chunk = new Blob(['audio-chunk'], { type: this.mimeType });
    this.ondataavailable?.({ data: chunk });
    this.onstop?.();
  });
}

let mockRecorders: MockMediaRecorder[] = [];

function createMockAudioEnvironment() {
  const trackStop = vi.fn();
  const mockStream = {
    getTracks: () => [{ stop: trackStop } as unknown as MediaStreamTrack],
    getAudioTracks: () => [{ stop: trackStop } as unknown as MediaStreamTrack],
  } as unknown as MediaStream;

  const analyserDisconnect = vi.fn();
  const sourceDisconnect = vi.fn();
  const audioCtxClose = vi.fn(async () => {});
  const audioCtxResume = vi.fn(async () => {});

  const analyserNode = {
    fftSize: 64,
    smoothingTimeConstant: 0.75,
    frequencyBinCount: 32,
    getByteFrequencyData: vi.fn((arr: Uint8Array) => {
      for (let i = 0; i < arr.length; i += 1) {
        arr[i] = 128;
      }
    }),
    disconnect: analyserDisconnect,
  };

  class MockAudioContext {
    public state = 'running';
    public resume = audioCtxResume;
    public close = audioCtxClose;
    public createMediaStreamSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: sourceDisconnect,
    }));
    public createAnalyser = vi.fn(() => analyserNode);
  }

  const getUserMedia = vi.fn(async () => mockStream);

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  Object.defineProperty(window, 'MediaRecorder', {
    configurable: true,
    writable: true,
    value: MockMediaRecorder,
  });
  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    writable: true,
    value: MockMediaRecorder,
  });
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: MockAudioContext,
  });

  return {
    getUserMedia,
    trackStop,
    audioCtxClose,
    analyserNode,
  };
}

describe('Task 7: VoiceRecorderStrip & AudioWaveformPlayer', () => {
  const databases: WhatsUpDatabase[] = [];
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const originalMediaRecorder = Object.getOwnPropertyDescriptor(window, 'MediaRecorder');
  const originalAudioContext = Object.getOwnPropertyDescriptor(window, 'AudioContext');
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-voice-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  beforeEach(() => {
    mockRecorders = [];
    let urlCounter = 0;
    URL.createObjectURL = vi.fn(() => `blob:mock-audio-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(async () => {});
    HTMLMediaElement.prototype.pause = vi.fn();
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    HTMLMediaElement.prototype.play = originalPlay;
    HTMLMediaElement.prototype.pause = originalPause;

    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    }
    if (originalMediaRecorder) {
      Object.defineProperty(window, 'MediaRecorder', originalMediaRecorder);
      Object.defineProperty(globalThis, 'MediaRecorder', originalMediaRecorder);
    }
    if (originalAudioContext) {
      Object.defineProperty(window, 'AudioContext', originalAudioContext);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  it('renders Start Recording control with Lucide Mic icon (no emojis) and live timer 00:00', () => {
    render(<VoiceRecorderStrip />);

    const startBtn = screen.getByRole('button', { name: /start recording/i });
    expect(startBtn).toBeInTheDocument();
    expect(startBtn.querySelector('svg')).toBeInTheDocument();
    expect(screen.getByText('00:00')).toBeInTheDocument();
    expect(screen.getByText('00:00')).toHaveClass('font-mono-meta');

    // Ensure zero emoji characters in rendered UI chrome
    const textContent = document.body.textContent ?? '';
    expect(textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });

  it('shows a friendly error message if getUserMedia rejects', async () => {
    const user = userEvent.setup();
    const deniedError = new DOMException('Permission denied', 'NotAllowedError');
    const getUserMedia = vi.fn().mockRejectedValue(deniedError);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(window, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    });
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    });

    render(<VoiceRecorderStrip />);

    await user.click(screen.getByRole('button', { name: /start recording/i }));

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/microphone/i);
    expect(alert).toHaveTextContent(/permission/i);
    expect(screen.getByRole('button', { name: /try again|start recording/i })).toBeInTheDocument();
  });

  it('loads initialAudio without firing spurious onChange and updates on clear', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const initial = {
      blob: new Blob(['existing'], { type: 'audio/mpeg' }),
      mime: 'audio/mpeg',
      durationSec: 15,
    };

    render(<VoiceRecorderStrip initialAudio={initial} onChange={onChange} />);

    expect(await screen.findByText('00:00 / 00:15')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /clear recording/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /start recording/i })).toBeInTheDocument();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('invokes onChange(null) on clear when used with controlled initialAudio={audio} and onChange={setAudio}', async () => {
    const user = userEvent.setup();
    createMockAudioEnvironment();
    const onChangeSpy = vi.fn();

    function ControlledWrapper() {
      const [audio, setAudio] = useState<RecordedAudio | null>(null);
      return (
        <div>
          <VoiceRecorderStrip
            initialAudio={audio}
            onChange={(next) => {
              onChangeSpy(next);
              setAudio(next);
            }}
          />
          <span data-testid="controlled-state">{audio ? audio.mime : 'none'}</span>
        </div>
      );
    }

    render(<ControlledWrapper />);

    expect(screen.getByTestId('controlled-state')).toHaveTextContent('none');

    await user.click(screen.getByRole('button', { name: /start recording/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop recording/i }));

    await waitFor(() => {
      expect(screen.getByTestId('controlled-state')).toHaveTextContent('audio/mpeg');
      expect(screen.getByRole('button', { name: /clear recording/i })).toBeInTheDocument();
    });

    expect(onChangeSpy).toHaveBeenCalledTimes(1);
    expect(onChangeSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ mime: 'audio/mpeg' }),
    );

    await user.click(screen.getByRole('button', { name: /clear recording/i }));

    await waitFor(() => {
      expect(screen.getByTestId('controlled-state')).toHaveTextContent('none');
      expect(screen.getByRole('button', { name: /start recording/i })).toBeInTheDocument();
    });

    expect(onChangeSpy).toHaveBeenCalledTimes(2);
    expect(onChangeSpy).toHaveBeenLastCalledWith(null);
  });

  it('drives 20 live waveform bars while recording, cleans up resources on stop, and renders inline preview + clear button', async () => {
    const user = userEvent.setup();
    const env = createMockAudioEnvironment();
    const rafCancelSpy = vi.spyOn(window, 'cancelAnimationFrame');
    const onChange = vi.fn();

    render(<VoiceRecorderStrip onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: /start recording/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument();
    });

    const waveform = screen.getByTestId('live-waveform');
    expect(waveform.querySelectorAll('[data-testid="waveform-bar"]')).toHaveLength(20);

    await user.click(screen.getByRole('button', { name: /stop recording/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /play voice memo/i })).toBeInTheDocument();
    });

    expect(env.trackStop).toHaveBeenCalledTimes(1);
    expect(env.audioCtxClose).toHaveBeenCalled();
    expect(rafCancelSpy).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        mime: 'audio/mpeg',
      }),
    );

    const clearBtn = screen.getByRole('button', { name: /clear recording/i });
    expect(clearBtn).toBeInTheDocument();

    await user.click(clearBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /start recording/i })).toBeInTheDocument();
    });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('cleans up active MediaStream, AudioContext, and rAF when unmounted mid-recording', async () => {
    const user = userEvent.setup();
    const env = createMockAudioEnvironment();
    const rafCancelSpy = vi.spyOn(window, 'cancelAnimationFrame');

    const { unmount } = render(<VoiceRecorderStrip />);

    await user.click(screen.getByRole('button', { name: /start recording/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument();
    });

    unmount();

    expect(env.trackStop).toHaveBeenCalledTimes(1);
    expect(env.audioCtxClose).toHaveBeenCalled();
    expect(rafCancelSpy).toHaveBeenCalled();
    expect(mockRecorders[0].stop).toHaveBeenCalled();
  });

  it('AudioWaveformPlayer revokes Object URLs on audio replacement and unmount', async () => {
    const blob1 = new Blob(['one'], { type: 'audio/mpeg' });
    const blob2 = new Blob(['two'], { type: 'audio/mpeg' });

    const { rerender, unmount } = render(
      <AudioWaveformPlayer
        previewAudio={{ blob: blob1, mime: 'audio/mpeg', durationSec: 12 }}
      />,
    );

    await waitFor(() => {
      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    });
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob1);
    expect(screen.getByText('00:00 / 00:12')).toHaveClass('font-mono-meta');

    rerender(
      <AudioWaveformPlayer
        previewAudio={{ blob: blob2, mime: 'audio/mpeg', durationSec: 25 }}
      />,
    );

    await waitFor(() => {
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-1');
      expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    });

    unmount();

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-audio-2');
  });

  it('AudioWaveformPlayer loads local cached blob via getAudioBlob and downloads remote audio on demand via downloadRemoteAudio', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('cloud', 'user_1', testDb);

    // 1. Local cached entry
    const localEntry = await createEntry(
      {
        userId: 'user_1',
        title: 'Local Memo',
        mood: 'happy',
        text: 'Cached locally',
        audio: {
          blob: new Blob(['local-mp3'], { type: 'audio/mpeg' }),
          mime: 'audio/mpeg',
          durationSec: 18,
        },
      },
      testDb,
    );

    // 2. Remote-only entry (no audioLocalKey yet)
    const remoteEntry: JournalEntry = {
      id: 'remote-entry-1',
      userId: 'user_1',
      title: 'Remote Memo',
      mood: 'chill',
      text: 'Needs download',
      hasAudio: true,
      audioLocalKey: null,
      uploadedAudioKey: null,
      audioStoragePath: 'user_1/remote-entry-1.mp3',
      audioMime: 'audio/mpeg',
      audioDurationSec: 34,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      deletedAt: null,
      syncStatus: 'synced',
      syncError: null,
    };
    await testDb.entries.put(remoteEntry);

    const downloadMock = vi.fn(async () => ({
      data: new Blob(['remote-mp3'], { type: 'audio/mpeg' }),
      error: null,
    }));
    const mockSupabase = {
      storage: {
        from: vi.fn(() => ({
          download: downloadMock,
        })),
      },
    } as unknown as SupabaseClient;

    const { rerender, unmount } = render(
      <AppSessionProvider
        database={testDb}
        clerkAdapter={makeCloudAdapter('user_1')}
        supabaseClientFactory={() => mockSupabase}
      >
        <AudioWaveformPlayer entry={localEntry} />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    });
    expect(downloadMock).not.toHaveBeenCalled();

    // Switch to remote-only entry; download must happen on demand when Play is clicked
    rerender(
      <AppSessionProvider
        database={testDb}
        clerkAdapter={makeCloudAdapter('user_1')}
        supabaseClientFactory={() => mockSupabase}
      >
        <AudioWaveformPlayer entry={remoteEntry} />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('00:00 / 00:34')).toBeInTheDocument();
    });
    expect(downloadMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /play voice memo/i }));

    await waitFor(() => {
      expect(downloadMock).toHaveBeenCalledWith('user_1/remote-entry-1.mp3');
      expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    });

    // Cached entry in IndexedDB should now have audioLocalKey linked
    const updatedRemote = await testDb.entries.get('remote-entry-1');
    expect(updatedRemote?.audioLocalKey).toBeTruthy();

    // Scrubbing updates slider position
    const slider = screen.getByRole('slider', { name: /audio playback position/i });
    await act(async () => {
      fireEvent.keyDown(slider, { key: 'ArrowRight' });
    });
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThan(0);

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('AudioWaveformPlayer keeps aria-valuenow clamped at 0 when effectiveDuration is 0 and cancels pendingAutoPlay when seedKey changes', async () => {
    const user = userEvent.setup();
    const testDb = makeTestDb();
    await setAppMode('cloud', 'user_1', testDb);

    // 1. Duration 0 slider check
    const zeroDurationAudio = {
      blob: new Blob(['empty'], { type: 'audio/mpeg' }),
      mime: 'audio/mpeg',
      durationSec: 0,
    };
    const { unmount: unmountZero } = render(
      <AudioWaveformPlayer previewAudio={zeroDurationAudio} />,
    );
    const zeroSlider = screen.getByRole('slider', {
      name: /audio playback position/i,
    });
    expect(zeroSlider).toHaveAttribute('aria-valuemax', '0');
    expect(zeroSlider).toHaveAttribute('aria-valuenow', '0');

    await act(async () => {
      fireEvent.keyDown(zeroSlider, { key: 'ArrowRight' });
      fireEvent.keyDown(zeroSlider, { key: 'End' });
    });
    expect(zeroSlider).toHaveAttribute('aria-valuenow', '0');
    expect(zeroSlider).toHaveAttribute('aria-valuemax', '0');
    unmountZero();

    // 2. Switching seedKey (entry) while remote download is in flight must not auto-play the new entry
    let resolveDownload!: (value: { data: Blob; error: null }) => void;
    const downloadPromise = new Promise<{ data: Blob; error: null }>((resolve) => {
      resolveDownload = resolve;
    });

    const entryA: JournalEntry = {
      id: 'entry-a',
      userId: 'user_1',
      title: 'Entry A',
      mood: 'happy',
      text: 'Slow remote',
      hasAudio: true,
      audioLocalKey: null,
      uploadedAudioKey: null,
      audioStoragePath: 'user_1/entry-a.mp3',
      audioMime: 'audio/mpeg',
      audioDurationSec: 10,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      deletedAt: null,
      syncStatus: 'synced',
      syncError: null,
    };
    const entryB = await createEntry(
      {
        userId: 'user_1',
        title: 'Entry B',
        mood: 'chill',
        text: 'Local cached',
        audio: {
          blob: new Blob(['entry-b'], { type: 'audio/mpeg' }),
          mime: 'audio/mpeg',
          durationSec: 15,
        },
      },
      testDb,
    );
    await testDb.entries.put(entryA);

    const mockSupabase = {
      storage: {
        from: vi.fn(() => ({
          download: vi.fn(() => downloadPromise),
        })),
      },
    } as unknown as SupabaseClient;

    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);

    const { rerender } = render(
      <AppSessionProvider
        database={testDb}
        clerkAdapter={makeCloudAdapter('user_1')}
        supabaseClientFactory={() => mockSupabase}
      >
        <AudioWaveformPlayer entry={entryA} />
      </AppSessionProvider>,
    );

    await user.click(screen.getByRole('button', { name: /play voice memo/i }));

    rerender(
      <AppSessionProvider
        database={testDb}
        clerkAdapter={makeCloudAdapter('user_1')}
        supabaseClientFactory={() => mockSupabase}
      >
        <AudioWaveformPlayer entry={entryB} />
      </AppSessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('00:00 / 00:15')).toBeInTheDocument();
    });

    expect(playSpy).not.toHaveBeenCalled();

    await act(async () => {
      resolveDownload({
        data: new Blob(['entry-a'], { type: 'audio/mpeg' }),
        error: null,
      });
      await Promise.resolve();
    });
    expect(playSpy).not.toHaveBeenCalled();
  });
});
