'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Sprout,
  Send,
  Keyboard,
} from 'lucide-react';
import {
  VOICE_PROFILES,
  PCMStreamPlayer,
  consumeSSEStream,
} from '@/lib/audio-pipeline';

type CallPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

// Web Speech API TypeScript definitions
interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

export default function VerdiStudio() {
  const [inCall, setInCall] = useState<boolean>(false);
  const [callPhase, setCallPhase] = useState<CallPhase>('idle');
  const [selectedVoice, setSelectedVoice] = useState<string>('visionary');
  const [recognitionLang, setRecognitionLang] = useState<'sn-ZW' | 'en-ZW'>('sn-ZW');

  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState<boolean>(false);
  const [callSeconds, setCallSeconds] = useState<number>(0);

  const [userLiveTranscript, setUserLiveTranscript] = useState<string>('');
  const [lastUserSpeech, setLastUserSpeech] = useState<string>('');
  const [agentLiveReply, setAgentLiveReply] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [showTextFallback, setShowTextFallback] = useState<boolean>(false);
  const [manualInput, setManualInput] = useState<string>('');
  const [freqBars, setFreqBars] = useState<number[]>(new Array(32).fill(8));

  // Strict Turn-Taking & Anti-Echo Guards
  const inCallRef = useRef<boolean>(false);
  const isMicMutedRef = useRef<boolean>(false);
  const isSpeakerMutedRef = useRef<boolean>(false);
  // True whenever Verdi is thinking, streaming SSE, or playing any audio
  const isAgentTurnRef = useRef<boolean>(false);
  // True only after the server SSE stream has emitted 'done'
  const isSSECompleteRef = useRef<boolean>(false);
  // Timestamp until which any residual mic events are ignored (room echo cooldown)
  const ignoreMicUntilRef = useRef<number>(0);
  const resumeCooldownTimerRef = useRef<number | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const silenceDebounceRef = useRef<number | null>(null);
  const pendingTranscriptRef = useRef<string>('');
  const pcmPlayerRef = useRef<PCMStreamPlayer | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    inCallRef.current = inCall;
  }, [inCall]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  useEffect(() => {
    isSpeakerMutedRef.current = isSpeakerMuted;
  }, [isSpeakerMuted]);

  // Hard-stop the microphone immediately (abort discards buffered audio in the browser)
  const hardMuteMicForAgent = useCallback(() => {
    if (silenceDebounceRef.current) {
      window.clearTimeout(silenceDebounceRef.current);
      silenceDebounceRef.current = null;
    }
    if (resumeCooldownTimerRef.current) {
      window.clearTimeout(resumeCooldownTimerRef.current);
      resumeCooldownTimerRef.current = null;
    }
    pendingTranscriptRef.current = '';
    setUserLiveTranscript('');
    try {
      recognitionRef.current?.abort();
    } catch {
      // ignore
    }
  }, []);

  // Safely open the microphone ONLY when it is strictly the user's turn
  const startListening = useCallback(() => {
    if (
      !inCallRef.current ||
      isMicMutedRef.current ||
      isAgentTurnRef.current ||
      pcmPlayerRef.current?.isCurrentlyPlaying()
    ) {
      return;
    }

    pendingTranscriptRef.current = '';
    setUserLiveTranscript('');
    // Set a 450ms acoustic guard window so the tail of speaker sound isn't transcribed
    ignoreMicUntilRef.current = Date.now() + 450;

    const rec = recognitionRef.current;
    if (!rec) return;
    try {
      rec.lang = recognitionLang;
      rec.start();
      setCallPhase('listening');
    } catch {
      // Recognition may already be active
      setCallPhase('listening');
    }
  }, [recognitionLang]);

  // Checks if BOTH the server SSE stream AND all Web Audio playback buffers are 100% finished
  const checkIfAgentFinishedAllSpeech = useCallback(() => {
    if (!isSSECompleteRef.current) return;
    if (pcmPlayerRef.current?.isCurrentlyPlaying()) return;

    if (resumeCooldownTimerRef.current) {
      window.clearTimeout(resumeCooldownTimerRef.current);
    }

    // Wait 650ms after the last speaker audio frame finishes so room acoustics settle
    resumeCooldownTimerRef.current = window.setTimeout(() => {
      if (pcmPlayerRef.current?.isCurrentlyPlaying()) return;
      isAgentTurnRef.current = false;
      pendingTranscriptRef.current = '';
      setUserLiveTranscript('');

      if (inCallRef.current && !isMicMutedRef.current) {
        startListening();
      } else if (inCallRef.current) {
        setCallPhase('listening');
      } else {
        setCallPhase('idle');
      }
    }, 650);
  }, [startListening]);

  // Stream text from Web Speech API to /api/agent/respond-stream and play PCM audio back
  const sendSpeechToAgent = useCallback(
    async (spokenText: string) => {
      const cleaned = spokenText.trim();
      if (!cleaned) return;

      // Lock turn to Agent and hard-abort mic recognition immediately
      isAgentTurnRef.current = true;
      isSSECompleteRef.current = false;
      hardMuteMicForAgent();

      setLastUserSpeech(cleaned);
      setAgentLiveReply('');
      setErrorMessage(null);
      setCallPhase('thinking');

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      pcmPlayerRef.current?.startNewSession();

      let receivedAnyAudio = false;

      try {
        const response = await fetch('/api/agent/respond-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: cleaned,
            voice: selectedVoice,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(errText || `Pipeline status ${response.status}`);
        }

        await consumeSSEStream(
          response,
          (event) => {
            const type = String(event.type || '');
            if (type === 'agent_text') {
              const sentence = String(event.text || '').trim();
              if (sentence) {
                setAgentLiveReply((prev) => (prev ? `${prev} ${sentence}` : sentence));
              }
            } else if (type === 'audio_chunk') {
              const b64 = String(event.data || '');
              const sr = Number(event.sample_rate || 24000);
              if (b64) {
                receivedAnyAudio = true;
                // Ensure mic stays aborted while audio is playing
                hardMuteMicForAgent();
                setCallPhase('speaking');
                if (!isSpeakerMutedRef.current) {
                  pcmPlayerRef.current?.enqueueBase64PCM(b64, sr);
                }
              }
            } else if (type === 'error') {
              setErrorMessage(String(event.message || 'Voice synthesis stream error'));
            } else if (type === 'done') {
              isSSECompleteRef.current = true;
            }
          },
          controller.signal
        );

        isSSECompleteRef.current = true;

        // If speaker is muted or no audio chunks were generated, check completion immediately
        if (!receivedAnyAudio || isSpeakerMutedRef.current) {
          checkIfAgentFinishedAllSpeech();
        } else {
          // Otherwise check if playback already drained or wait for PCMStreamPlayer callback
          checkIfAgentFinishedAllSpeech();
        }
      } catch (err: unknown) {
        if ((err as Error)?.name === 'AbortError') return;
        setErrorMessage(
          err instanceof Error ? err.message : 'Connection to Verdi voice pipeline interrupted.'
        );
        isSSECompleteRef.current = true;
        checkIfAgentFinishedAllSpeech();
      }
    },
    [selectedVoice, hardMuteMicForAgent, checkIfAgentFinishedAllSpeech]
  );

  // Initialize PCMStreamPlayer & automatic turn-taking resumption ONLY when all speech is done
  useEffect(() => {
    const player = new PCMStreamPlayer((playing) => {
      if (playing) {
        isAgentTurnRef.current = true;
        hardMuteMicForAgent();
        setCallPhase('speaking');
      } else {
        // Audio buffer queue just emptied -> only resume mic if SSE stream is ALSO complete
        checkIfAgentFinishedAllSpeech();
      }
    });
    pcmPlayerRef.current = player;
    return () => {
      player.stop();
    };
  }, [hardMuteMicForAgent, checkIfAgentFinishedAllSpeech]);

  // Sync default voices on mount via our Next.js API route
  useEffect(() => {
    fetch('/api/voices')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.default) {
          setSelectedVoice(data.default);
        }
      })
      .catch(() => {});
  }, []);

  // Initialize Web Speech API SpeechRecognition instance
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstance })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstance })
        .webkitSpeechRecognition;

    if (!SpeechRec) {
      return;
    }

    const recognition = new SpeechRec();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = recognitionLang;

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      // STRICT ANTI-ECHO GATE: Ignore any speech recognition results while Verdi is thinking/speaking
      // or during the 450ms post-speech room echo decay window.
      if (
        isAgentTurnRef.current ||
        isMicMutedRef.current ||
        pcmPlayerRef.current?.isCurrentlyPlaying() ||
        Date.now() < ignoreMicUntilRef.current
      ) {
        pendingTranscriptRef.current = '';
        try {
          recognition.abort();
        } catch {
          // ignore
        }
        return;
      }

      let interim = '';
      let finalChunk = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || '';
        if (res.isFinal) {
          finalChunk += transcript + ' ';
        } else {
          interim += transcript;
        }
      }

      if (finalChunk.trim()) {
        pendingTranscriptRef.current = (
          pendingTranscriptRef.current +
          ' ' +
          finalChunk
        ).trim();
      }

      const combinedDisplay = (pendingTranscriptRef.current + ' ' + interim).trim();
      setUserLiveTranscript(combinedDisplay);
      setErrorMessage(null);

      if (silenceDebounceRef.current) {
        window.clearTimeout(silenceDebounceRef.current);
      }

      // When Web Speech marks a result final, dispatch after 150ms; for interim speech, wait 450ms
      if (combinedDisplay.length > 1) {
        const waitMs = finalChunk.trim().length > 0 ? 150 : 450;
        silenceDebounceRef.current = window.setTimeout(() => {
          if (
            isAgentTurnRef.current ||
            isMicMutedRef.current ||
            pcmPlayerRef.current?.isCurrentlyPlaying()
          ) {
            pendingTranscriptRef.current = '';
            return;
          }
          const textToSend = (pendingTranscriptRef.current || combinedDisplay).trim();
          pendingTranscriptRef.current = '';
          if (textToSend && inCallRef.current) {
            sendSpeechToAgent(textToSend);
          }
        }, waitMs);
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (isAgentTurnRef.current) return;

      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setErrorMessage('Microphone permission denied. Enable mic access or type below.');
        setShowTextFallback(true);
      } else if (event.error === 'network') {
        const captured = pendingTranscriptRef.current.trim();
        if (captured && inCallRef.current && !isAgentTurnRef.current) {
          pendingTranscriptRef.current = '';
          sendSpeechToAgent(captured);
        }
      }
    };

    recognition.onend = () => {
      // ONLY restart recognition if it is strictly the user's turn (never while Verdi is speaking)
      if (
        inCallRef.current &&
        !isMicMutedRef.current &&
        !isAgentTurnRef.current &&
        !pcmPlayerRef.current?.isCurrentlyPlaying()
      ) {
        window.setTimeout(() => {
          if (
            inCallRef.current &&
            !isMicMutedRef.current &&
            !isAgentTurnRef.current &&
            !pcmPlayerRef.current?.isCurrentlyPlaying()
          ) {
            try {
              recognition.start();
            } catch {
              // ignore
            }
          }
        }, 200);
      }
    };

    recognitionRef.current = recognition;

    return () => {
      try {
        recognition.abort();
      } catch {
        // ignore
      }
    };
  }, [recognitionLang, sendSpeechToAgent]);

  // Call duration timer
  useEffect(() => {
    if (!inCall) return;
    const timer = window.setInterval(() => {
      setCallSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [inCall]);

  // Visualizer animation loop for speaking / listening states
  useEffect(() => {
    if (!inCall) return;
    const interval = window.setInterval(() => {
      if (callPhase === 'speaking' && pcmPlayerRef.current) {
        setFreqBars(pcmPlayerRef.current.getFrequencyBars(32));
      } else if (callPhase === 'listening' && !isMicMuted) {
        const activeBoost = userLiveTranscript ? 38 : 14;
        setFreqBars(
          Array.from({ length: 32 }, (_, i) => {
            const wave = Math.sin(Date.now() / 150 + i * 0.4) * activeBoost + (activeBoost + 10);
            return Math.min(92, Math.max(8, Math.round(wave)));
          })
        );
      } else if (callPhase === 'thinking') {
        setFreqBars(
          Array.from({ length: 32 }, (_, i) => {
            const pulse = Math.sin(Date.now() / 110 + i * 0.3) * 18 + 26;
            return Math.round(pulse);
          })
        );
      } else {
        setFreqBars(new Array(32).fill(8));
      }
    }, 60);

    return () => window.clearInterval(interval);
  }, [inCall, callPhase, isMicMuted, userLiveTranscript]);

  // Start or End Call
  const handleStartCall = () => {
    pcmPlayerRef.current?.startNewSession();

    setErrorMessage(null);
    setInCall(true);
    inCallRef.current = true;
    setCallSeconds(0);
    setLastUserSpeech('');
    setUserLiveTranscript('');
    setAgentLiveReply('');
    pendingTranscriptRef.current = '';
    isAgentTurnRef.current = false;
    isSSECompleteRef.current = true;

    if (!recognitionRef.current) {
      setErrorMessage(
        'Web Speech API is not supported in this browser. Use the quick input bar below to talk with Verdi.'
      );
      setShowTextFallback(true);
      setCallPhase('listening');
      return;
    }

    startListening();
  };

  const handleEndCall = () => {
    setInCall(false);
    inCallRef.current = false;
    isAgentTurnRef.current = false;
    isSSECompleteRef.current = true;
    hardMuteMicForAgent();
    abortControllerRef.current?.abort();
    pcmPlayerRef.current?.stop();
    setCallPhase('idle');
    setUserLiveTranscript('');
    setErrorMessage(null);
  };

  // Manual interrupt: user taps the center orb while Verdi is speaking to cut in
  const handleInterruptAgent = () => {
    abortControllerRef.current?.abort();
    pcmPlayerRef.current?.stop();
    if (resumeCooldownTimerRef.current) {
      window.clearTimeout(resumeCooldownTimerRef.current);
      resumeCooldownTimerRef.current = null;
    }
    isAgentTurnRef.current = false;
    isSSECompleteRef.current = true;
    pendingTranscriptRef.current = '';
    setUserLiveTranscript('');
    startListening();
  };

  const toggleMicMute = () => {
    setIsMicMuted((prev) => {
      const next = !prev;
      isMicMutedRef.current = next;
      if (next) {
        hardMuteMicForAgent();
      } else if (inCallRef.current && !isAgentTurnRef.current) {
        startListening();
      }
      return next;
    });
  };

  const toggleSpeakerMute = () => {
    setIsSpeakerMuted((prev) => {
      const next = !prev;
      isSpeakerMutedRef.current = next;
      if (next) {
        pcmPlayerRef.current?.stop();
      }
      return next;
    });
  };

  const handleManualSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) return;
    pcmPlayerRef.current?.startNewSession();
    if (!inCall) {
      setInCall(true);
      inCallRef.current = true;
      setCallSeconds(0);
    }
    const text = manualInput.trim();
    setManualInput('');
    sendSpeechToAgent(text);
  };

  const formatCallTime = (secs: number) => {
    const mins = Math.floor(secs / 60)
      .toString()
      .padStart(2, '0');
    const rem = (secs % 60).toString().padStart(2, '0');
    return `${mins}:${rem}`;
  };

  const activeVoice =
    VOICE_PROFILES.find((v) => v.id === selectedVoice) || VOICE_PROFILES[0];

  return (
    <div className="min-h-screen bg-[#070D09] text-[#ECF3EE] flex flex-col justify-between select-none">
      {/* Minimal Header */}
      <header className="w-full max-w-5xl mx-auto px-6 py-5 flex items-center justify-between border-b border-[#142218]">
        <div className="flex items-center gap-2.5">
          <Sprout className="w-5 h-5 text-[#22C55E]" />
          <span className="font-display text-lg font-bold tracking-tight text-[#ECF3EE]">
            Verdi Voice
          </span>
          <span className="text-xs text-[#8EA696]" aria-hidden="true">
            ·
          </span>
          <span className="text-xs text-[#8EA696]">Powered by Dhuku</span>
        </div>

        {/* Voice & Language Selector */}
        <div className="flex items-center gap-3">
          <select
            aria-label="Speech Recognition Language"
            value={recognitionLang}
            onChange={(e) => setRecognitionLang(e.target.value as 'sn-ZW' | 'en-ZW')}
            className="bg-[#0E1711] border border-[#1A2B20] rounded-lg px-3 py-1.5 text-xs text-[#ECF3EE] focus:outline-none focus:border-[#22C55E] cursor-pointer"
          >
            <option value="sn-ZW">Mic: Shona (sn-ZW)</option>
            <option value="en-ZW">Mic: English (en-ZW)</option>
          </select>

          <select
            aria-label="Verdi Speaker Voice"
            value={selectedVoice}
            onChange={(e) => setSelectedVoice(e.target.value)}
            className="bg-[#0E1711] border border-[#1A2B20] rounded-lg px-3 py-1.5 text-xs text-[#ECF3EE] focus:outline-none focus:border-[#22C55E] cursor-pointer"
          >
            {VOICE_PROFILES.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label} — {v.role}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* Central Call Stage */}
      <main className="flex-1 flex flex-col items-center justify-center px-6 py-8 max-w-2xl w-full mx-auto">
        <div className="w-full bg-[#0C140F] border border-[#1A2B20] rounded-2xl p-8 sm:p-10 flex flex-col items-center text-center space-y-8 shadow-2xl">
          {/* Call Status & Timer */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-center gap-2 text-xs text-[#8EA696] font-mono tabular-nums">
              <span>{activeVoice.label}</span>
              <span aria-hidden="true">·</span>
              <span>{activeVoice.role}</span>
              {inCall && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#22C55E]">{formatCallTime(callSeconds)}</span>
                </>
              )}
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#ECF3EE]">
              {!inCall && 'Ready for Field Call'}
              {inCall &&
                callPhase === 'listening' &&
                (isMicMuted ? 'Microphone Muted' : 'Listening to you...')}
              {inCall && callPhase === 'thinking' && 'Verdi is thinking (Mic paused)...'}
              {inCall && callPhase === 'speaking' && 'Verdi is speaking (Mic paused)...'}
              {inCall && callPhase === 'idle' && 'Connected'}
            </h1>
          </div>

          {/* Acoustic Orb & Live Frequency Ring */}
          <div className="relative flex items-center justify-center py-4">
            <button
              type="button"
              onClick={() => {
                if (!inCall) {
                  handleStartCall();
                } else if (callPhase === 'speaking') {
                  handleInterruptAgent();
                } else if (
                  callPhase === 'listening' &&
                  (userLiveTranscript.trim() || pendingTranscriptRef.current.trim())
                ) {
                  const textToSend = (
                    pendingTranscriptRef.current || userLiveTranscript
                  ).trim();
                  pendingTranscriptRef.current = '';
                  if (textToSend) {
                    sendSpeechToAgent(textToSend);
                  }
                }
              }}
              title={
                !inCall
                  ? 'Start Voice Call'
                  : callPhase === 'speaking'
                  ? 'Tap to interrupt Verdi and speak'
                  : 'Voice Call Active'
              }
              className={`relative w-36 h-36 rounded-full flex flex-col items-center justify-center transition-all duration-200 cursor-pointer border ${
                !inCall
                  ? 'bg-[#111D15] border-[#223829] hover:border-[#22C55E]'
                  : callPhase === 'speaking'
                  ? 'bg-[#132A1B] border-[#22C55E] shadow-[0_0_50px_rgba(34,197,94,0.22)]'
                  : callPhase === 'thinking'
                  ? 'bg-[#18221A] border-amber-500/70'
                  : 'bg-[#101F15] border-[#22C55E]/70 shadow-[0_0_35px_rgba(34,197,94,0.12)]'
              }`}
            >
              <Sprout
                className={`w-11 h-11 transition-transform duration-200 ${
                  callPhase === 'speaking'
                    ? 'text-[#22C55E] scale-110'
                    : callPhase === 'listening'
                    ? 'text-[#22C55E]'
                    : 'text-[#8EA696]'
                }`}
              />
              <span className="mt-2 text-[11px] font-medium text-[#8EA696]">
                {!inCall
                  ? 'Tap to Call'
                  : callPhase === 'speaking'
                  ? 'Mic Off · Tap to Interrupt'
                  : callPhase === 'thinking'
                  ? 'Mic Off · Synthesizing'
                  : 'Your Turn · Speak Now'}
              </span>
            </button>
          </div>

          {/* 32-Bar Symmetrical Audio Waveform */}
          <div className="w-full h-14 px-4 flex items-center justify-center gap-1">
            {freqBars.map((val, idx) => {
              const active =
                inCall &&
                (callPhase === 'speaking' ||
                  callPhase === 'listening' ||
                  callPhase === 'thinking');
              const heightPct = active ? val : 8;
              return (
                <div
                  key={idx}
                  className="w-1.5 rounded-full transition-all duration-75"
                  style={{
                    height: `${heightPct}%`,
                    backgroundColor:
                      callPhase === 'speaking'
                        ? '#22C55E'
                        : callPhase === 'thinking'
                        ? '#D97706'
                        : callPhase === 'listening' && !isMicMuted
                        ? '#4ADE80'
                        : '#1A2B20',
                    opacity: active ? 0.9 : 0.4,
                  }}
                />
              );
            })}
          </div>

          {/* Live Subtitles Box (What you say & What Verdi says back) */}
          <div className="w-full min-h-[112px] bg-[#070D09] border border-[#17261C] rounded-xl p-5 flex flex-col justify-center space-y-3 text-left">
            {!inCall && !lastUserSpeech && !agentLiveReply ? (
              <p className="text-sm text-[#8EA696] text-center">
                Start the call and speak naturally. The microphone automatically turns off while
                Verdi speaks so it never echoes or loops its own voice.
              </p>
            ) : (
              <>
                {(userLiveTranscript || lastUserSpeech) && (
                  <div className="space-y-0.5">
                    <span className="text-[11px] font-mono text-[#8EA696]">You</span>
                    <p className="text-sm text-[#ECF3EE] font-medium">
                      {userLiveTranscript || lastUserSpeech}
                    </p>
                  </div>
                )}

                {agentLiveReply && (
                  <div className="space-y-0.5 pt-2 border-t border-[#121F16]">
                    <span className="text-[11px] font-mono text-[#22C55E]">
                      Verdi ({activeVoice.label})
                    </span>
                    <p className="text-sm text-[#ECF3EE] leading-relaxed">
                      {agentLiveReply}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>

          {errorMessage && (
            <p className="text-xs text-amber-400 text-center">{errorMessage}</p>
          )}

          {/* Call Control Bar */}
          <div className="flex items-center justify-center gap-4 pt-2">
            {!inCall ? (
              <button
                type="button"
                onClick={handleStartCall}
                className="inline-flex items-center gap-2.5 px-8 py-3.5 rounded-xl bg-[#22C55E] hover:bg-[#16A34A] text-[#051409] font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Phone className="w-4 h-4 fill-current" />
                <span>Start Voice Call</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={toggleMicMute}
                  className={`p-3.5 rounded-xl border transition-colors cursor-pointer ${
                    isMicMuted || callPhase === 'speaking' || callPhase === 'thinking'
                      ? 'bg-amber-950/50 border-amber-700/60 text-amber-300'
                      : 'bg-[#111D15] border-[#1E3325] text-[#ECF3EE] hover:border-[#22C55E]'
                  }`}
                  title={
                    callPhase === 'speaking'
                      ? 'Mic auto-paused while Verdi speaks'
                      : isMicMuted
                      ? 'Unmute Microphone'
                      : 'Mute Microphone'
                  }
                >
                  {isMicMuted || callPhase === 'speaking' || callPhase === 'thinking' ? (
                    <MicOff className="w-5 h-5" />
                  ) : (
                    <Mic className="w-5 h-5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleEndCall}
                  className="inline-flex items-center gap-2 px-7 py-3.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="w-4 h-4" />
                  <span>End Call</span>
                </button>

                <button
                  type="button"
                  onClick={toggleSpeakerMute}
                  className={`p-3.5 rounded-xl border transition-colors cursor-pointer ${
                    isSpeakerMuted
                      ? 'bg-amber-950/50 border-amber-700/60 text-amber-300'
                      : 'bg-[#111D15] border-[#1E3325] text-[#ECF3EE] hover:border-[#22C55E]'
                  }`}
                  title={isSpeakerMuted ? 'Unmute Speaker' : 'Mute Speaker'}
                >
                  {isSpeakerMuted ? (
                    <VolumeX className="w-5 h-5" />
                  ) : (
                    <Volume2 className="w-5 h-5" />
                  )}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowTextFallback((v) => !v)}
              className={`p-3.5 rounded-xl border transition-colors cursor-pointer ${
                showTextFallback
                  ? 'bg-[#16291D] border-[#22C55E] text-[#22C55E]'
                  : 'bg-[#111D15] border-[#1E3325] text-[#8EA696] hover:text-[#ECF3EE]'
              }`}
              title="Toggle Quick Text Input"
            >
              <Keyboard className="w-5 h-5" />
            </button>
          </div>

          {/* Optional Collapsible Text Bar */}
          {showTextFallback && (
            <form
              onSubmit={handleManualSend}
              className="w-full flex items-center gap-2 pt-2"
            >
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Say or type something to Verdi (e.g. wati chiiko shamwari)..."
                className="flex-1 bg-[#070D09] border border-[#1A2B20] rounded-lg px-3.5 py-2.5 text-xs text-[#ECF3EE] placeholder-[#52695A] focus:outline-none focus:border-[#22C55E]"
              />
              <button
                type="submit"
                disabled={!manualInput.trim()}
                className="px-4 py-2.5 rounded-lg bg-[#22C55E] hover:bg-[#16A34A] disabled:opacity-40 text-[#051409] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Say</span>
              </button>
            </form>
          )}
        </div>
      </main>

      {/* Quiet Footer */}
      <footer className="w-full max-w-5xl mx-auto px-6 py-4 text-center text-xs text-[#52695A]">
        Verdi Agricultural Voice Agent · Web Speech API + Dhuku Real-Time PCM Stream
      </footer>
    </div>
  );
}
