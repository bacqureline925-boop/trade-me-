import { CheckCircle2, ChevronDown, ChevronRight, Loader2, Mic, Paperclip, Send, Square, TrendingUp, Volume2, VolumeX, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentStageNumber,
  ChatMessage,
  MarketAnalysisReport,
  SessionStatusSnapshot,
  Timeframe,
  TradingSettings,
  TradingStrategy,
  WorkflowIntentTier,
  WorkflowRun,
} from '../types/trading';

interface AiChatPanelProps {
  messages: ChatMessage[];
  activeSymbol: string;
  activeStrategy: TradingStrategy | null;
  marketAnalysis: MarketAnalysisReport | null;
  sessionStatus: SessionStatusSnapshot | null;
  settings: TradingSettings;
  tradesTodayCount: number;
  traderName?: string;
  onSendMessage: (text: string, onProgress?: (step: string) => void) => Promise<void>;
  onOpenKnowledgeBase: () => void;
  onQuickUploadFile: (file: File, onProgress?: (step: string) => void) => Promise<void>;
  onQuickUploadYouTube?: (url: string, extraNotes?: string, onProgress?: (step: string) => void) => Promise<void>;
  onViewBacktestOnChart?: (symbol: string, timeframe: Timeframe) => void;
  onWatchLiveReplay?: () => void;
  onResumeWorkflow?: (runId: string, fromStage?: AgentStageNumber) => Promise<void>;
  onCancelWorkflow?: (runId: string) => Promise<void>;
  autoTradeEnabled?: boolean;
  onToggleAutoTrade?: () => void;
  onClose?: () => void;
}

const INTENT_TIER_LABELS: Record<WorkflowIntentTier, string> = {
  SIMPLE_CONVERSATIONAL: 'Conversational',
  TRADER_METHODOLOGY_QA: 'Methodology Q&A',
  TARGETED_REVISION: 'Targeted Revision',
  FULL_STRATEGY_PIPELINE: '8-Agent Pipeline',
};

const YOUTUBE_URL_REGEX = /(https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/)|youtu\.be\/)[^\s]+)/i;

function cleanPlainText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/```[\w-]*\s*/g, '')
    .replace(/```/g, '')
    .replace(/`+/g, '')
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_]+)_{1,3}/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/\*/g, '')
    .replace(/^\s*[-•▪▸►◆◇★☆✓✔✕✖✗→⇒⟶]+\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '')
    .replace(/[→⇒←↑↓↔•◆◇★☆✓✔✕✖]/g, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function AiChatPanel({
  messages,
  activeSymbol,
  activeStrategy,
  marketAnalysis,
  traderName,
  onSendMessage,
  onOpenKnowledgeBase,
  onQuickUploadFile,
  onQuickUploadYouTube,
  onViewBacktestOnChart,
  onWatchLiveReplay,
  onResumeWorkflow,
  autoTradeEnabled = false,
  onToggleAutoTrade,
  onClose,
}: AiChatPanelProps) {
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [progressSteps, setProgressSteps] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [resumingRunId, setResumingRunId] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('stratview_ai_autospeak') === '1';
    } catch {
      return false;
    }
  });
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [loadingSpeechId, setLoadingSpeechId] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const lastAutoSpokenIdRef = useRef<string | null>(
    messages.length > 0 ? messages[messages.length - 1].id : null,
  );

  const stopAudioPlayback = useCallback(() => {
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
    }
    setSpeakingMsgId(null);
    setLoadingSpeechId(null);
  }, []);

  const readMessageAloud = useCallback(
    async (msgId: string, rawText: string) => {
      if (speakingMsgId === msgId || loadingSpeechId === msgId) {
        stopAudioPlayback();
        return;
      }
      stopAudioPlayback();
      const plain = cleanPlainText(rawText);
      if (!plain) return;

      const cachedUrl = audioCacheRef.current.get(msgId);
      if (cachedUrl) {
        const audio = new Audio(cachedUrl);
        activeAudioRef.current = audio;
        setSpeakingMsgId(msgId);
        audio.onended = () => {
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
            setSpeakingMsgId(null);
          }
        };
        audio.onerror = () => {
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
            setSpeakingMsgId(null);
          }
        };
        await audio.play().catch(() => {
          setSpeakingMsgId(null);
          setErrorMsg('Unable to play audio. Tap Read aloud to try again.');
        });
        return;
      }

      setLoadingSpeechId(msgId);
      setErrorMsg(null);
      try {
        const res = await fetch('/api/ai/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: plain, voice: 'Kore' }),
        });
        const data = (await res.json()) as { audioBase64?: string; mimeType?: string; error?: string };
        if (!res.ok || !data.audioBase64) {
          throw new Error(data.error || 'Could not generate speech audio.');
        }
        const byteChars = atob(data.audioBase64);
        const bytes = new Uint8Array(byteChars.length);
        for (let i = 0; i < byteChars.length; i++) {
          bytes[i] = byteChars.charCodeAt(i);
        }
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: data.mimeType || 'audio/wav' }));
        audioCacheRef.current.set(msgId, blobUrl);

        const audio = new Audio(blobUrl);
        activeAudioRef.current = audio;
        setLoadingSpeechId(null);
        setSpeakingMsgId(msgId);
        audio.onended = () => {
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
            setSpeakingMsgId(null);
          }
        };
        audio.onerror = () => {
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
            setSpeakingMsgId(null);
          }
        };
        await audio.play();
      } catch (err) {
        setLoadingSpeechId(null);
        setSpeakingMsgId(null);
        setErrorMsg(err instanceof Error ? err.message : 'Unable to read response aloud.');
      }
    },
    [speakingMsgId, loadingSpeechId, stopAudioPlayback],
  );

  const toggleAutoSpeak = () => {
    setAutoSpeak((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('stratview_ai_autospeak', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      if (!next) stopAudioPlayback();
      return next;
    });
  };

  useEffect(() => {
    if (!autoSpeak || messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (last.role === 'assistant' && last.id !== lastAutoSpokenIdRef.current) {
      lastAutoSpokenIdRef.current = last.id;
      void readMessageAloud(last.id, last.content);
    }
  }, [messages, autoSpeak, readMessageAloud]);

  useEffect(() => {
    return () => {
      stopAudioPlayback();
      if (recordTimerRef.current !== null) window.clearInterval(recordTimerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCacheRef.current.forEach((url) => URL.revokeObjectURL(url));
      audioCacheRef.current.clear();
    };
  }, [stopAudioPlayback]);

  const stopVoiceAndTranscribe = () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    setIsRecording(false);
  };

  const handleToggleVoiceInput = async () => {
    if (isTranscribing || sending || Boolean(uploadingLabel)) return;
    if (isRecording) {
      stopVoiceAndTranscribe();
      return;
    }
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg('Voice recording is not supported in this browser.');
      return;
    }
    try {
      stopAudioPlayback();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];

      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const chosenMime = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;

        const mime = recorder.mimeType || chosenMime || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: mime });
        audioChunksRef.current = [];
        if (blob.size < 256) {
          setRecordingSec(0);
          return;
        }
        setIsTranscribing(true);
        setRecordingSec(0);
        try {
          const buffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          const audioBase64 = btoa(binary);
          const hint = [activeSymbol.split(':')[1] || activeSymbol, activeStrategy?.name || '']
            .filter(Boolean)
            .join(', ');
          const res = await fetch('/api/ai/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64, mimeType: mime, hint }),
          });
          const data = (await res.json()) as { transcript?: string; error?: string };
          if (!res.ok) {
            throw new Error(data.error || 'Voice transcription failed.');
          }
          const text = (data.transcript || '').trim();
          if (!text) {
            setErrorMsg('No speech detected. Try speaking closer to your microphone.');
          } else {
            setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to transcribe audio.');
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start(250);
      setRecordingSec(0);
      setIsRecording(true);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSec((s) => s + 1);
      }, 1000);
    } catch {
      setErrorMsg('Microphone permission denied. Please allow microphone access to use voice input.');
    }
  };

  const pushProgress = (step: string) => {
    setProgressSteps((prev) => (prev[prev.length - 1] === step ? prev : [...prev, step]));
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending, uploadingLabel, progressSteps]);

  const shortSymbol = activeSymbol.includes(':') ? activeSymbol.split(':')[1] : activeSymbol;
  const firstName = traderName?.trim() ? traderName.trim().split(/\s+/)[0] : '';

  const submitPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || sending || uploadingLabel) return;
    setErrorMsg(null);
    setInput('');
    setProgressSteps([]);

    // Auto-detect pasted YouTube link so users can drop videos directly into chat
    const ytMatch = clean.match(YOUTUBE_URL_REGEX);
    if (ytMatch && onQuickUploadYouTube) {
      const ytUrl = ytMatch[1];
      const extraNotes = clean.replace(ytUrl, '').trim() || undefined;
      setUploadingLabel('Analyzing YouTube strategy…');
      pushProgress('Opening YouTube video link…');
      try {
        await onQuickUploadYouTube(ytUrl, extraNotes, pushProgress);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to analyze YouTube link.');
      } finally {
        setUploadingLabel(null);
        setProgressSteps([]);
      }
      return;
    }

    setSending(true);
    pushProgress('Understanding request…');
    try {
      await onSendMessage(clean, pushProgress);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach assistant.');
    } finally {
      setSending(false);
      setProgressSteps([]);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPrompt(input);
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setProgressSteps([]);
    setUploadingLabel(`Reading ${file.name}…`);
    pushProgress(`Opening ${file.name}…`);
    try {
      await onQuickUploadFile(file, pushProgress);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to analyze document.');
    } finally {
      setUploadingLabel(null);
      setProgressSteps([]);
    }
  };

  const suggestions = [
    activeStrategy
      ? `Run a backtest of "${activeStrategy.name}" on ${shortSymbol}`
      : `Run a backtest on ${shortSymbol} and check win rate`,
    `Where are key support & resistance levels on ${shortSymbol}?`,
    `Evaluate a ${marketAnalysis?.trend === 'Downtrend' ? 'short' : 'long'} setup with my risk rules`,
  ];

  return (
    <div className="h-full w-full min-w-0 overflow-hidden flex flex-col bg-white dark:bg-[#1E222D] border-l border-[#E0E3EB] dark:border-[#2A2E39]">
      {/* Minimal 1-Row Header */}
      <div className="h-11 px-4 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center justify-between shrink-0">
        <span className="text-[13px] font-semibold text-[#131722] dark:text-white tracking-tight">
          AI Assistant
        </span>
        <div className="flex items-center gap-2.5">
          {onToggleAutoTrade && (
            <button
              type="button"
              onClick={onToggleAutoTrade}
              title={
                autoTradeEnabled
                  ? 'Autonomous AI execution active — executes active strategy setups automatically'
                  : 'Enable autonomous AI execution for active strategy setups'
              }
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                autoTradeEnabled
                  ? 'bg-[#089981]/15 text-[#089981] border border-[#089981]/40'
                  : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white border border-transparent hover:border-[#E0E3EB] dark:hover:border-[#2A2E39]'
              }`}
            >
              {autoTradeEnabled ? 'Auto-Trade: ON' : 'Auto-Trade: OFF'}
            </button>
          )}
          <button
            type="button"
            onClick={toggleAutoSpeak}
            title={
              autoSpeak
                ? 'Auto-read ON — AI reads new responses aloud'
                : 'Enable auto-read so AI reads new responses aloud'
            }
            aria-label={autoSpeak ? 'Disable AI auto-read' : 'Enable AI auto-read'}
            className={`p-1 rounded transition-colors ${
              autoSpeak
                ? 'text-[#2962FF] bg-[#2962FF]/10'
                : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white'
            }`}
          >
            {autoSpeak ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onOpenKnowledgeBase}
            className="text-[11px] font-medium text-[#787B86] hover:text-[#2962FF] transition-colors"
          >
            Library
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Close AI Assistant"
              className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Quiet 1-line strategy indicator only when an uploaded strategy is active */}
      {activeStrategy && (
        <div className="px-4 py-1.5 border-b border-[#E0E3EB] dark:border-[#2A2E39] text-[11px] text-[#787B86] truncate shrink-0">
          Using <span className="text-[#131722] dark:text-[#D1D4DC] font-medium">{activeStrategy.name}</span>
        </div>
      )}

      {/* Calm, Open Chat Stream */}
      <div className="flex-1 overflow-y-auto px-4 py-5 space-y-4">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col justify-center max-w-[290px] mx-auto space-y-5">
            <div className="space-y-1.5 text-center">
              <h3 className="text-[15px] font-semibold text-[#131722] dark:text-white tracking-tight">
                {firstName
                  ? `How can I help with ${shortSymbol}, ${firstName}?`
                  : `How can I help with ${shortSymbol}?`}
              </h3>
              <p className="text-[12px] text-[#787B86] leading-relaxed">
                Ask about price action, attach any document or chart image with the paperclip, or paste a YouTube video link.
              </p>
            </div>

            <div className="divide-y divide-[#E0E3EB] dark:divide-[#2A2E39] border-y border-[#E0E3EB] dark:border-[#2A2E39]">
              {suggestions.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={sending || Boolean(uploadingLabel)}
                  onClick={() => submitPrompt(prompt)}
                  className="w-full py-2.5 text-left text-[12px] text-[#434651] dark:text-[#B2B5BE] hover:text-[#2962FF] dark:hover:text-white transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${
                msg.role === 'user' ? 'items-end' : 'items-start'
              } space-y-1.5`}
            >
              {msg.role === 'user' ? (
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-[#2962FF] px-3.5 py-2 text-[13px] leading-relaxed text-white whitespace-pre-wrap">
                  {msg.content}
                </div>
              ) : (
                <div className="max-w-[96%] space-y-1">
                  <div className="text-[13px] leading-relaxed text-[#131722] dark:text-[#D1D4DC] whitespace-pre-wrap">
                    {cleanPlainText(msg.content)}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void readMessageAloud(msg.id, msg.content)}
                      className={`inline-flex items-center gap-1 text-[11px] transition-colors ${
                        speakingMsgId === msg.id
                          ? 'text-[#2962FF] font-medium'
                          : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white'
                      }`}
                    >
                      {loadingSpeechId === msg.id ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          Preparing voice…
                        </>
                      ) : speakingMsgId === msg.id ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          Stop reading
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3 h-3" />
                          Read aloud
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {msg.agentTrace && msg.agentTrace.length > 0 && (() => {
                const wf: WorkflowRun | undefined = msg.workflowRun;
                const tierLabel = wf
                  ? INTENT_TIER_LABELS[wf.intentTier]
                  : msg.intentTier
                    ? INTENT_TIER_LABELS[msg.intentTier]
                    : null;
                const isHalted =
                  wf && (wf.status === 'BLOCKED' || wf.status === 'FAILED' || wf.status === 'CANCELLED');

                return (
                  <div className="w-full pt-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTraces((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-[#787B86] hover:text-[#131722] dark:hover:text-white transition-colors"
                      >
                        {expandedTraces[msg.id] ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                        View analysis steps
                      </button>
                      {tierLabel && (
                        <span className="text-[10px] font-mono text-[#787B86]">
                          · {tierLabel}
                        </span>
                      )}
                      {isHalted && wf && (
                        <span className="text-[10px] font-mono text-[#F23645]">
                          · {wf.status} at Stage {wf.currentStage}
                        </span>
                      )}
                    </div>
                    {expandedTraces[msg.id] && (
                      <div className="mt-1.5 pl-3 border-l border-[#E0E3EB] dark:border-[#2A2E39] space-y-2">
                        {wf && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#787B86] pb-1 border-b border-[#E0E3EB]/60 dark:border-[#2A2E39]">
                            <span>
                              {wf.completedStages.length}/8 stages · {wf.totalDurationMs}ms ·{' '}
                              {wf.totalTokens.totalTokens} tok
                              {wf.artifactFingerprints.specFingerprint
                                ? ` · spec ${wf.artifactFingerprints.specFingerprint.slice(0, 8)}`
                                : ''}
                            </span>
                            {isHalted && onResumeWorkflow && (
                              <button
                                type="button"
                                disabled={resumingRunId === wf.id}
                                onClick={async () => {
                                  setResumingRunId(wf.id);
                                  setErrorMsg(null);
                                  try {
                                    await onResumeWorkflow(wf.id, wf.currentStage);
                                  } catch (err) {
                                    setErrorMsg(
                                      err instanceof Error ? err.message : 'Unable to resume workflow.',
                                    );
                                  } finally {
                                    setResumingRunId(null);
                                  }
                                }}
                                className="text-[#2962FF] hover:underline disabled:opacity-50"
                              >
                                {resumingRunId === wf.id
                                  ? 'Resuming…'
                                  : `Resume Stage ${wf.currentStage}`}
                              </button>
                            )}
                          </div>
                        )}
                        {msg.agentTrace.map((step, idx) => (
                          <div key={`${step.agent}-${idx}`} className="text-[11px] leading-snug space-y-0.5">
                            <div>
                              {step.stage && (
                                <span className="font-mono text-[10px] text-[#787B86] mr-1">
                                  [S{step.stage}]
                                </span>
                              )}
                              <span className="font-medium text-[#131722] dark:text-white">
                                {step.agentLabel}:
                              </span>{' '}
                              <span
                                className={
                                  step.status === 'blocked'
                                    ? 'text-[#F23645]'
                                    : 'text-[#787B86] dark:text-[#B2B5BE]'
                                }
                              >
                                {cleanPlainText(step.finding)}
                              </span>
                            </div>
                            {(step.invocationId || step.durationMs !== undefined || step.model) && (
                              <div className="text-[9.5px] font-mono text-[#787B86]/80">
                                {[
                                  step.model,
                                  step.durationMs !== undefined ? `${step.durationMs}ms` : null,
                                  step.totalTokens !== undefined ? `${step.totalTokens} tok` : null,
                                  step.invocationId,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {msg.backtestSummary && (() => {
                const bs = msg.backtestSummary;
                const isNonExecuted =
                  bs.status === 'BLOCKED' || bs.status === 'FAILED' || bs.status === 'INSUFFICIENT_DATA';
                return (
                  <div
                    className={`w-full rounded-lg border p-3 space-y-2 text-[11.5px] ${
                      isNonExecuted
                        ? 'border-[#F23645]/40 bg-[#F23645]/5'
                        : 'border-[#2962FF]/35 bg-[#2962FF]/5'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-[#131722] dark:text-white truncate">
                        <TrendingUp
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isNonExecuted ? 'text-[#F23645]' : 'text-[#2962FF]'
                          }`}
                        />
                        <span className="truncate">
                          Backtest · {bs.symbol.split(':')[1] || bs.symbol} ({bs.timeframe.toUpperCase()})
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-mono font-semibold uppercase shrink-0 ${
                          isNonExecuted
                            ? 'text-[#F23645]'
                            : bs.verdict === 'RELIABLE'
                              ? 'text-[#089981]'
                              : bs.verdict === 'MODERATE'
                                ? 'text-[#D97706]'
                                : 'text-[#F23645]'
                        }`}
                      >
                        {bs.status === 'BLOCKED'
                          ? 'BLOCKED'
                          : bs.status === 'INSUFFICIENT_DATA'
                            ? 'NO DATA'
                            : bs.status === 'FAILED'
                              ? 'FAILED'
                              : bs.verdict.replace('_', ' ')}
                      </span>
                    </div>
                    {(bs.windowStart || bs.windowEnd || bs.initialCapital) && (
                      <div className="text-[10.5px] font-mono text-[#787B86] flex flex-wrap items-center gap-x-2">
                        {bs.windowStart && bs.windowEnd && (
                          <span>
                            {bs.windowStart} to {bs.windowEnd}
                          </span>
                        )}
                        {bs.initialCapital && (
                          <span>
                            · ${bs.initialCapital.toLocaleString()}
                            {bs.riskPerTradePct ? ` · ${bs.riskPerTradePct}% risk` : ''}
                          </span>
                        )}
                      </div>
                    )}
                    {isNonExecuted ? (
                      <div className="text-[11px] text-[#131722] dark:text-[#D1D4DC] leading-snug">
                        {bs.verdictReason}
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-4 gap-1.5 font-mono tabular-nums text-[11px] text-[#131722] dark:text-[#D1D4DC]">
                          <div>
                            <div className="text-[9.5px] text-[#787B86]">WIN</div>
                            <div className={bs.winRate >= 50 ? 'text-[#089981] font-semibold' : 'text-[#F23645] font-semibold'}>
                              {bs.winRate}%
                            </div>
                          </div>
                          <div>
                            <div className="text-[9.5px] text-[#787B86]">RET</div>
                            <div className={bs.totalReturnPct >= 0 ? 'text-[#089981] font-semibold' : 'text-[#F23645] font-semibold'}>
                              {bs.totalReturnPct >= 0 ? '+' : ''}
                              {bs.totalReturnPct}%
                            </div>
                          </div>
                          <div>
                            <div className="text-[9.5px] text-[#787B86]">PF</div>
                            <div className="font-semibold">{bs.profitFactor}</div>
                          </div>
                          <div>
                            <div className="text-[9.5px] text-[#787B86]">TRADES</div>
                            <div className="font-semibold">{bs.totalTrades}</div>
                          </div>
                        </div>
                        {bs.htfDataStatus && (
                          <div className="text-[10px] font-mono text-[#787B86]">
                            HTF: {bs.htfDataStatus.detail}
                          </div>
                        )}
                        {(onViewBacktestOnChart || onWatchLiveReplay) && (
                          <div className="flex items-center gap-1.5 mt-1">
                            {onWatchLiveReplay && (
                              <button
                                type="button"
                                onClick={onWatchLiveReplay}
                                className="flex-1 py-1.5 rounded bg-[#089981] hover:bg-[#07806c] text-white text-[11px] font-medium transition-colors"
                              >
                                Watch Live Replay
                              </button>
                            )}
                            {onViewBacktestOnChart && (
                              <button
                                type="button"
                                onClick={() =>
                                  onViewBacktestOnChart(bs.symbol, bs.timeframe)
                                }
                                className="flex-1 py-1.5 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white text-[11px] font-medium transition-colors"
                              >
                                Inspect Trades
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              {msg.tradeTicket && msg.tradeTicket.executed && msg.tradeTicket.trade && (
                <div className="w-full rounded-lg border border-[#089981]/35 bg-[#089981]/5 p-3 space-y-1.5 text-[12px]">
                  <div className="flex items-center justify-between font-medium">
                    <span className="text-[#089981]">
                      {msg.tradeTicket.trade.side} {msg.tradeTicket.trade.symbol.split(':')[1] || msg.tradeTicket.trade.symbol}
                    </span>
                    <span className="text-[11px] font-mono text-[#787B86]">Executed</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 font-mono tabular-nums text-[11px] text-[#131722] dark:text-[#D1D4DC]">
                    <div>Entry {msg.tradeTicket.trade.entryPrice}</div>
                    <div className="text-[#F23645]">SL {msg.tradeTicket.trade.stopLoss}</div>
                    <div className="text-[#089981]">TP {msg.tradeTicket.trade.takeProfit}</div>
                  </div>
                </div>
              )}

              {msg.tradeTicket && !msg.tradeTicket.executed && msg.tradeTicket.blockedReason && (
                <div className="w-full rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-[11px] text-[#92400E] dark:text-[#FCD34D]">
                  {msg.tradeTicket.blockedReason}
                </div>
              )}
            </div>
          ))
        )}

        {(sending || uploadingLabel) && (
          <div className="w-full rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] p-3 space-y-2">
            {progressSteps.length > 0 ? (
              progressSteps.map((step, idx) => {
                const isLast = idx === progressSteps.length - 1;
                return (
                  <div key={`${step}-${idx}`} className="flex items-start gap-2 text-[11.5px] leading-snug">
                    {isLast ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2962FF] shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#089981] shrink-0 mt-0.5" />
                    )}
                    <span className={isLast ? 'text-[#131722] dark:text-white font-medium' : 'text-[#787B86]'}>
                      {step}
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="flex items-center gap-2 text-[12px] text-[#787B86]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2962FF]" />
                {uploadingLabel || 'Thinking…'}
              </div>
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Clean Minimal Composer */}
      <form
        onSubmit={handleFormSubmit}
        className="px-3 py-3 border-t border-[#E0E3EB] dark:border-[#2A2E39] space-y-2 shrink-0"
      >
        {errorMsg && (
          <div className="text-[11px] text-[#F23645] px-1">
            {errorMsg}
          </div>
        )}

        {isRecording && (
          <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-[#F23645]/10 text-[#F23645] text-[11px] font-medium">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#F23645] animate-pulse" />
              Listening… {Math.floor(recordingSec / 60)}:{String(recordingSec % 60).padStart(2, '0')}
            </span>
            <button
              type="button"
              onClick={stopVoiceAndTranscribe}
              className="underline hover:opacity-80"
            >
              Stop & transcribe
            </button>
          </div>
        )}
        {isTranscribing && (
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#2962FF]/10 text-[#2962FF] text-[11px] font-medium">
            <Loader2 className="w-3 h-3 animate-spin" />
            Transcribing accurately…
          </div>
        )}

        <div className="flex items-end gap-1.5 rounded-xl border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] px-2 py-1.5 focus-within:border-[#2962FF] transition-colors">
          <label
            title="Attach any file of any size (PDF, Word, Video, Audio, Books, TXT, MD, CSV, JSON, Pine, PNG, JPG)"
            className="p-1.5 rounded-lg text-[#787B86] hover:text-[#131722] dark:hover:text-white cursor-pointer shrink-0 transition-colors"
          >
            <Paperclip className="w-4 h-4" />
            <input
              type="file"
              accept=".pdf,.txt,.md,.markdown,.csv,.json,.doc,.docx,.pptx,.xlsx,.odt,.epub,.rtf,.pine,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mkv,.avi,.mp3,.wav,.m4a,.ogg,*/*"
              onChange={handleFilePick}
              className="hidden"
            />
          </label>

          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitPrompt(input);
              }
            }}
            placeholder={`Ask about ${shortSymbol} or paste a YouTube link…`}
            className="flex-1 resize-none bg-transparent py-1.5 text-[13px] text-[#131722] dark:text-white placeholder:text-[#787B86] focus:outline-none max-h-28"
          />

          <button
            type="button"
            disabled={isTranscribing || sending || Boolean(uploadingLabel)}
            onClick={() => void handleToggleVoiceInput()}
            title={isRecording ? 'Stop recording and transcribe' : 'Voice to text (high-accuracy)'}
            aria-label={isRecording ? 'Stop voice recording' : 'Start voice input'}
            className={`p-1.5 rounded-lg shrink-0 transition-colors disabled:opacity-35 ${
              isRecording
                ? 'bg-[#F23645] text-white hover:bg-[#d92d3b]'
                : 'text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#E6EBF5] dark:hover:bg-[#2A2E39]'
            }`}
          >
            {isRecording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-4 h-4" />}
          </button>

          <button
            type="submit"
            disabled={sending || Boolean(uploadingLabel) || isRecording || isTranscribing || !input.trim()}
            aria-label="Send message"
            className="p-1.5 rounded-lg bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-35 text-white shrink-0 transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
}
