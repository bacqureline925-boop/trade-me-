import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Loader2,
  Play,
  ShieldCheck,
  Trash2,
  Upload,
  Youtube,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatFileSize } from '../lib/chunkedUpload';
import type {
  AgentStageNumber,
  ExternalTradingViewVerificationEntry,
  ExternalTradingViewVerificationReport,
  KnowledgeDocument,
  PineCodeAuditReport,
  StrategyLearningStage,
  StrategyParityReport,
  TradingStrategy,
  WorkflowRun,
} from '../types/trading';

interface KnowledgeBaseViewProps {
  documents: KnowledgeDocument[];
  strategies: TradingStrategy[];
  activeStrategyId: string;
  activeSymbol?: string;
  onAnalyzeSource: (
    payload: {
      sourceType: 'pdf' | 'book' | 'youtube' | 'notes';
      title: string;
      sourceRef: string;
      textContent?: string;
      pdfBase64?: string;
      fileBase64?: string;
      file?: File;
      fileMimeType?: string;
      fileName?: string;
      fileSizeBytes?: number;
    },
    onProgress?: (step: string) => void,
  ) => Promise<void>;
  onSelectStrategy: (strategyId: string) => void;
  onSendToBacktest: (strategyId: string) => void;
  onApproveStrategySpec?: (strategyId: string) => void;
  onAddSpecRevisionNote?: (strategyId: string, note: string) => void;
  onValidateStrategy?: (strategyId: string) => Promise<void>;
  onRunParityAudit?: (strategyId: string) => Promise<{
    audit: PineCodeAuditReport;
    parity: StrategyParityReport;
  }>;
  onVerifyTradingViewCsv?: (
    strategyId: string,
    csvText: string,
  ) => Promise<ExternalTradingViewVerificationReport>;
  workflowRuns?: WorkflowRun[];
  onReviseWorkflowStage?: (
    strategyId: string,
    fromStage: AgentStageNumber,
    note?: string,
  ) => Promise<void>;
  onResumeWorkflowRun?: (runId: string, fromStage?: AgentStageNumber) => Promise<void>;
  onCancelWorkflowRun?: (runId: string) => Promise<void>;
  onLoadStrategyHistory?: (strategyId: string) => Promise<{
    tvVerifications: ExternalTradingViewVerificationEntry[];
  } | null>;
  onDeleteDoc: (docId: string) => Promise<void>;
  onDeleteStrategy: (strategyId: string) => Promise<void>;
}

const LEARNING_STAGES: Array<{ id: StrategyLearningStage; num: string; label: string }> = [
  { id: '01_EXTRACTED', num: '01', label: 'Extracted' },
  { id: '02_SPEC_PENDING', num: '02', label: 'Spec Review' },
  { id: '03_IMPLEMENTED', num: '03', label: 'Implemented' },
  { id: '04_VALIDATED', num: '04', label: 'Validated' },
];

function getStageIndex(stage?: StrategyLearningStage): number {
  if (!stage) return 2;
  const idx = LEARNING_STAGES.findIndex((s) => s.id === stage);
  return idx >= 0 ? idx : 1;
}

export function KnowledgeBaseView({
  documents,
  strategies,
  activeStrategyId,
  activeSymbol,
  onAnalyzeSource,
  onSelectStrategy,
  onSendToBacktest,
  onApproveStrategySpec,
  onAddSpecRevisionNote,
  onValidateStrategy,
  onRunParityAudit,
  onVerifyTradingViewCsv,
  workflowRuns = [],
  onReviseWorkflowStage,
  onResumeWorkflowRun,
  onCancelWorkflowRun,
  onLoadStrategyHistory,
  onDeleteDoc,
  onDeleteStrategy,
}: KnowledgeBaseViewProps) {
  const [sourceType, setSourceType] = useState<'pdf' | 'youtube' | 'book'>('pdf');
  const [title, setTitle] = useState('');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [bookText, setBookText] = useState('');
  const [docFile, setDocFile] = useState<{
    file: File;
    name: string;
    mimeType: string;
    sizeBytes: number;
  } | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [progressLog, setProgressLog] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedSpecIds, setExpandedSpecIds] = useState<Record<string, boolean>>({});
  const [expandedOpsIds, setExpandedOpsIds] = useState<Record<string, boolean>>({});
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [validationErrorById, setValidationErrorById] = useState<Record<string, string>>({});
  const [auditingId, setAuditingId] = useState<string | null>(null);
  const [tvVerifyingId, setTvVerifyingId] = useState<string | null>(null);
  const [revisingStageKey, setRevisingStageKey] = useState<string | null>(null);
  const [resumingRunId, setResumingRunId] = useState<string | null>(null);
  const [parityResultById, setParityResultById] = useState<
    Record<string, { audit: PineCodeAuditReport; parity: StrategyParityReport }>
  >({});
  const [tvReportById, setTvReportById] = useState<
    Record<string, ExternalTradingViewVerificationReport>
  >({});
  const [revisionDraftById, setRevisionDraftById] = useState<Record<string, string>>({});
  const loadedHistoryIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!onLoadStrategyHistory || !activeStrategyId) return;
    if (loadedHistoryIdsRef.current.has(activeStrategyId)) return;
    loadedHistoryIdsRef.current.add(activeStrategyId);
    onLoadStrategyHistory(activeStrategyId)
      .then((hist) => {
        const latestTv = hist?.tvVerifications?.[0]?.report;
        if (latestTv) {
          setTvReportById((prev) => (prev[activeStrategyId] ? prev : { ...prev, [activeStrategyId]: latestTv }));
        }
      })
      .catch(() => {});
  }, [activeStrategyId, onLoadStrategyHistory]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const file = e.target.files?.[0];
    if (!file) return;
    setDocFile({
      file,
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
    });
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setProgressLabel(null);
    setProgressLog([]);

    const pushProgress = (step: string) => {
      setProgressLabel(step);
      setProgressLog((prev) => (prev[prev.length - 1] === step ? prev : [...prev.slice(-11), step]));
    };

    try {
      setIsAnalyzing(true);
      if (sourceType === 'pdf') {
        if (!docFile) {
          setErrorMsg('Attach a document, video, audio, or image first.');
          return;
        }
        await onAnalyzeSource(
          {
            sourceType: 'pdf',
            title: title.trim() || docFile.name,
            sourceRef: docFile.name,
            file: docFile.file,
            fileMimeType: docFile.mimeType,
            fileName: docFile.name,
            fileSizeBytes: docFile.sizeBytes,
            textContent: bookText.trim() || undefined,
          },
          pushProgress,
        );
        setDocFile(null);
        setBookText('');
        setTitle('');
      } else if (sourceType === 'youtube') {
        if (!youtubeUrl.trim()) {
          setErrorMsg('Enter a valid YouTube video URL.');
          return;
        }
        await onAnalyzeSource(
          {
            sourceType: 'youtube',
            title: title.trim() || 'YouTube Trading Strategy',
            sourceRef: youtubeUrl.trim(),
            textContent: bookText.trim() || undefined,
          },
          pushProgress,
        );
        setYoutubeUrl('');
        setBookText('');
        setTitle('');
      } else {
        if (bookText.trim().length < 20) {
          setErrorMsg('Paste book chapters or strategy notes (at least 20 characters).');
          return;
        }
        await onAnalyzeSource(
          {
            sourceType: 'book',
            title: title.trim() || 'Trading Book Excerpt',
            sourceRef: title.trim() || 'Book Excerpt',
            textContent: bookText.trim(),
          },
          pushProgress,
        );
        setBookText('');
        setTitle('');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract strategy from material.');
    } finally {
      setIsAnalyzing(false);
      setProgressLabel(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-slate-200 dark:border-[#2A2E39] pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-white">
            Strategy Knowledge Base
          </h1>
          <p className="text-sm text-slate-600 dark:text-[#787B86] mt-1">
            Four-stage learning pipeline: extract operational rules, review and approve the 10-section Strategy Implementation Specification, build the indicator, and validate causally against historical data.
          </p>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#787B86] whitespace-nowrap">
          {documents.length} Sources · {strategies.length} Strategies
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Ingestion Form */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 space-y-4 self-start"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Analyze New Trading Material
            </h2>
          </div>

          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-[#131722] rounded-md border border-slate-200 dark:border-[#2A2E39]">
            <button
              type="button"
              onClick={() => setSourceType('pdf')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                sourceType === 'pdf'
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              File / Image
            </button>
            <button
              type="button"
              onClick={() => setSourceType('youtube')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                sourceType === 'youtube'
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Youtube className="w-3.5 h-3.5" />
              YouTube
            </button>
            <button
              type="button"
              onClick={() => setSourceType('book')}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                sourceType === 'book'
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              Book / Notes
            </button>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
              Document / Strategy Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                sourceType === 'pdf'
                  ? 'e.g., Price Action Breakout Playbook'
                  : sourceType === 'youtube'
                    ? 'e.g., ICT London Killzone Setup'
                    : 'e.g., Trading in the Zone Ch. 4'
              }
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
            />
          </div>

          {sourceType === 'pdf' && (
            <div className="space-y-3">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  Upload Any File, Document, Video, Audio, or Image (No Size Limit)
                </label>
                <label className="flex flex-col items-center justify-center gap-2 border border-dashed border-slate-300 dark:border-[#363A45] bg-slate-50 dark:bg-[#131722] rounded-md p-6 cursor-pointer hover:border-[#2962FF] transition-colors">
                  <Upload className="w-5 h-5 text-[#2962FF]" />
                  <span className="text-xs text-slate-700 dark:text-[#D1D4DC] font-medium text-center">
                    {docFile
                      ? `${docFile.name} (${formatFileSize(docFile.sizeBytes)})`
                      : 'PDF, Video, Audio, Word, Slides, Excel, EPUB, TXT, MD, CSV, Pine v6, PNG/JPG — any file size'}
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.txt,.md,.markdown,.csv,.json,.doc,.docx,.pptx,.xlsx,.odt,.epub,.rtf,.pine,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mkv,.avi,.mp3,.wav,.m4a,.ogg,*/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  Optional Strategy Notes
                </label>
                <textarea
                  rows={2}
                  value={bookText}
                  onChange={(e) => setBookText(e.target.value)}
                  placeholder="Add extra context or rules from the file..."
                  className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
            </div>
          )}

          {sourceType === 'youtube' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  YouTube Video URL
                </label>
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  Optional Transcript or Timestamp Notes
                </label>
                <textarea
                  rows={4}
                  value={bookText}
                  onChange={(e) => setBookText(e.target.value)}
                  placeholder="Paste key video rules or transcript snippets for deeper parameter extraction..."
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
            </div>
          )}

          {sourceType === 'book' && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                Book Chapter / Methodology Text
              </label>
              <textarea
                rows={7}
                value={bookText}
                onChange={(e) => setBookText(e.target.value)}
                placeholder="Paste chapters, indicator formulas, entry criteria, stop-loss mechanics, and risk management rules..."
                className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
              />
            </div>
          )}

          {errorMsg && (
            <div className="text-xs text-[#F23645] border border-[#F23645]/40 bg-[#F23645]/10 rounded-md px-3 py-2">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={isAnalyzing}
            className="w-full py-2.5 px-4 text-sm font-medium bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white rounded-md flex items-center justify-center gap-2 transition-colors"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span className="truncate">{progressLabel || 'Extracting Rules & Building Strategy...'}</span>
              </>
            ) : (
              'Analyze Material & Extract Strategy'
            )}
          </button>

          {isAnalyzing && progressLog.length > 0 && (
            <div className="p-2.5 rounded-md border border-[#2962FF]/30 bg-[#2962FF]/5 space-y-1 max-h-44 overflow-y-auto">
              <div className="text-[10px] font-mono uppercase font-semibold text-[#2962FF]">
                Live Multi-Agent Pipeline Progress
              </div>
              {progressLog.map((step, idx) => {
                const isLatest = idx === progressLog.length - 1;
                return (
                  <div
                    key={`${idx}-${step.slice(0, 24)}`}
                    className={`text-[10.5px] font-mono leading-snug ${
                      isLatest
                        ? 'text-slate-900 dark:text-white font-medium'
                        : 'text-slate-500 dark:text-[#787B86]'
                    }`}
                  >
                    {isLatest ? '› ' : '✓ '}
                    {step}
                  </div>
                );
              })}
            </div>
          )}
        </form>

        {/* Extracted Strategies & Source Documents */}
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Structured Trading Strategies ({strategies.length})
            </h2>

            {strategies.length === 0 ? (
              <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-6 text-sm text-slate-500 dark:text-[#787B86]">
                No strategies extracted yet. Upload a PDF or submit a YouTube/book source to generate a backtestable strategy.
              </div>
            ) : (
              <div className="space-y-3">
                {strategies.map((strat) => {
                  const isActive = strat.id === activeStrategyId;
                  return (
                    <div
                      key={strat.id}
                      className={`border rounded-md p-4 bg-white dark:bg-[#1E222D] transition-colors ${
                        isActive
                          ? 'border-[#2962FF]'
                          : 'border-slate-200 dark:border-[#2A2E39]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                              {strat.name}
                            </h3>
                            {isActive && (
                              <span className="text-[11px] font-mono uppercase text-[#2962FF]">
                                · ACTIVE ON CHART
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-[#787B86] font-mono">
                            {strat.sourceLabel} · {strat.methodology} · {strat.timeframe.toUpperCase()} ·{' '}
                            {strat.engineType}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onSelectStrategy(strat.id)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-[#363A45] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] whitespace-nowrap transition-colors"
                          >
                            {isActive ? 'Loaded' : 'Load on Chart'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onSendToBacktest(strat.id)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded bg-[#2962FF] text-white hover:bg-[#1E53E5] flex items-center gap-1 whitespace-nowrap transition-colors"
                          >
                            <Play className="w-3 h-3" />
                            Backtest
                          </button>
                          {!strat.id.startsWith('strat-ema-') &&
                            !strat.id.startsWith('strat-session-') && (
                              <button
                                type="button"
                                onClick={() => onDeleteStrategy(strat.id)}
                                title="Delete strategy"
                                className="p-1.5 text-slate-400 hover:text-[#F23645] transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 dark:text-[#B2B5BE] mt-2.5 leading-relaxed">
                        {strat.description}
                      </p>

                      <div className="mt-3 pt-3 border-t border-slate-200 dark:border-[#2A2E39] grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div>
                          <div className="font-mono uppercase text-[11px] text-[#089981] mb-1">
                            Entry Rules
                          </div>
                          <ul className="space-y-1 text-slate-600 dark:text-[#B2B5BE] list-disc pl-4">
                            {strat.entryRules.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <div className="font-mono uppercase text-[11px] text-[#F23645] mb-1">
                            Exit & Risk Rules
                          </div>
                          <ul className="space-y-1 text-slate-600 dark:text-[#B2B5BE] list-disc pl-4">
                            {strat.exitRules.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </div>
                      </div>

                      <div className="mt-3 pt-2 border-t border-slate-200 dark:border-[#2A2E39] flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#787B86]">
                        <span>
                          {strat.engineType === 'price_action'
                            ? 'Pure Price Action (No MAs)'
                            : strat.engineType === 'ema_crossover'
                              ? `EMA ${strat.params.fastPeriod}/${strat.params.slowPeriod}`
                              : `Lookback ${strat.params.fastPeriod}/${strat.params.slowPeriod}`}
                        </span>
                        {strat.engineType !== 'price_action' && (
                          <span>RSI({strat.params.rsiPeriod}) {strat.params.rsiOversold}/{strat.params.rsiOverbought}</span>
                        )}
                        <span>SL {strat.params.stopLossAtrMult}x ATR</span>
                        <span>TP {strat.params.takeProfitRr}R</span>
                        <span>Sessions: {strat.preferredSessions.join(', ').toUpperCase()}</span>
                      </div>

                      {strat.compilerSpec && (
                        <div className="mt-3 pt-3 border-t border-slate-200 dark:border-[#2A2E39] space-y-3 text-[11px]">
                          {/* Mandatory 4-Stage Learning & Implementation Stepper */}
                          {(() => {
                            const stageIdx = getStageIndex(strat.compilerSpec.learning_stage);
                            const spec = strat.compilerSpec.implementation_spec;
                            const opDefs = strat.compilerSpec.operational_definitions ?? [];
                            const validation = strat.compilerSpec.validation_report;
                            const isApproved = spec?.approval_status === 'APPROVED';
                            const isSpecOpen = expandedSpecIds[strat.id] ?? !isApproved;
                            const isOpsOpen = expandedOpsIds[strat.id] ?? opDefs.length > 0;
                            const execMode = strat.compilerSpec.executable_logic?.execution_mode;

                            return (
                              <>
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/70 dark:border-[#2A2E39]">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {LEARNING_STAGES.map((st, idx) => {
                                      const done = idx < stageIdx;
                                      const current = idx === stageIdx;
                                      return (
                                        <span
                                          key={st.id}
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10px] border ${
                                            done
                                              ? 'border-[#089981]/40 bg-[#089981]/10 text-[#089981]'
                                              : current
                                                ? 'border-[#2962FF]/50 bg-[#2962FF]/10 text-[#2962FF] font-semibold'
                                                : 'border-slate-200 dark:border-[#2A2E39] text-slate-400 dark:text-[#787B86]'
                                          }`}
                                        >
                                          <span>{st.num}</span>
                                          <span>{st.label}</span>
                                        </span>
                                      );
                                    })}
                                    {execMode === 'ordered_sequence' && (
                                      <span className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-indigo-500/10 border border-indigo-500/30 text-indigo-600 dark:text-indigo-300">
                                        Ordered Sequence
                                      </span>
                                    )}
                                    {strat.compilerSpec.evidence_profile && (() => {
                                      const ep = strat.compilerSpec!.evidence_profile!;
                                      const labels: Record<string, string> = {
                                        full_video_multimodal: 'Full Video Verified',
                                        transcript_and_frames: 'Transcript + Frames',
                                        transcript_only: 'Transcript Only',
                                        storyboard_partial: 'Partial Storyboard',
                                        thumbnail_only: 'Thumbnail Only',
                                        metadata_only: 'Metadata Only',
                                        document_full: 'Full Document',
                                        text_notes: 'Text Notes',
                                      };
                                      const severe =
                                        ep.access_level === 'thumbnail_only' ||
                                        ep.access_level === 'metadata_only';
                                      return (
                                        <span
                                          title={ep.verification_note}
                                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                                            ep.is_complete
                                              ? 'border-[#089981]/40 bg-[#089981]/10 text-[#089981]'
                                              : severe
                                                ? 'border-[#F23645]/40 bg-[#F23645]/10 text-[#F23645] font-semibold'
                                                : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#B45309] dark:text-[#FBBF24]'
                                          }`}
                                        >
                                          {labels[ep.access_level] || ep.access_level}
                                          {ep.timestamp_citations_found > 0 ? ` · ${ep.timestamp_citations_found}ts` : ''}
                                        </span>
                                      );
                                    })()}
                                    {strat.traderName && (
                                      <span
                                        title={`Isolated trader methodology ID: ${strat.traderId || 'unassigned'}`}
                                        className="px-1.5 py-0.5 rounded font-mono text-[10px] border border-slate-300/80 dark:border-[#363A45] bg-slate-100/80 dark:bg-[#1E222D] text-slate-600 dark:text-[#B2B5BE]"
                                      >
                                        {strat.traderName}
                                      </span>
                                    )}
                                    <span
                                      title={strat.sourceId ? `Source ID: ${strat.sourceId}` : undefined}
                                      className="px-1.5 py-0.5 rounded font-mono text-[10px] border border-slate-300/80 dark:border-[#363A45] bg-slate-50 dark:bg-[#131722] text-slate-600 dark:text-[#B2B5BE]"
                                    >
                                      v{strat.strategyVersion ?? 1}
                                    </span>
                                    {(strat.latestApprovedVersion ?? 0) > 0 && (
                                      <span className="px-1.5 py-0.5 rounded font-mono text-[10px] border border-[#089981]/40 bg-[#089981]/10 text-[#089981]">
                                        Approved v{strat.latestApprovedVersion}
                                      </span>
                                    )}
                                    {strat.executionRestricted && (
                                      <span
                                        title="Execution restricted until source evidence and required rules are complete and verified."
                                        className="px-1.5 py-0.5 rounded font-mono text-[10px] border border-[#F23645]/40 bg-[#F23645]/10 text-[#F23645] font-semibold"
                                      >
                                        Restricted
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    {spec && !isApproved && onApproveStrategySpec && (
                                      <button
                                        type="button"
                                        onClick={() => onApproveStrategySpec(strat.id)}
                                        className="px-2.5 py-1 rounded bg-[#089981] hover:bg-[#067a67] text-white font-medium text-[10.5px] flex items-center gap-1 transition-colors"
                                      >
                                        <CheckCircle2 className="w-3 h-3" />
                                        Approve Spec & Build
                                      </button>
                                    )}
                                    {onValidateStrategy && (
                                      <button
                                        type="button"
                                        disabled={validatingId === strat.id}
                                        onClick={async () => {
                                          setValidatingId(strat.id);
                                          setValidationErrorById((p) => {
                                            const next = { ...p };
                                            delete next[strat.id];
                                            return next;
                                          });
                                          try {
                                            await onValidateStrategy(strat.id);
                                          } catch (err) {
                                            setValidationErrorById((p) => ({
                                              ...p,
                                              [strat.id]: err instanceof Error ? err.message : 'Validation failed.',
                                            }));
                                          } finally {
                                            setValidatingId(null);
                                          }
                                        }}
                                        className="px-2.5 py-1 rounded border border-[#2962FF]/50 text-[#2962FF] hover:bg-[#2962FF] hover:text-white disabled:opacity-60 font-medium text-[10.5px] flex items-center gap-1 transition-colors"
                                      >
                                        {validatingId === strat.id ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <ShieldCheck className="w-3 h-3" />
                                        )}
                                        {activeSymbol ? `Validate (${activeSymbol.includes(':') ? activeSymbol.split(':')[1] : activeSymbol})` : 'Run Validation'}
                                      </button>
                                    )}
                                    {onRunParityAudit && (
                                      <button
                                        type="button"
                                        disabled={auditingId === strat.id}
                                        onClick={async () => {
                                          setAuditingId(strat.id);
                                          setValidationErrorById((p) => {
                                            const next = { ...p };
                                            delete next[strat.id];
                                            return next;
                                          });
                                          try {
                                            const res = await onRunParityAudit(strat.id);
                                            setParityResultById((p) => ({ ...p, [strat.id]: res }));
                                          } catch (err) {
                                            setValidationErrorById((p) => ({
                                              ...p,
                                              [strat.id]: err instanceof Error ? err.message : 'Audit & parity check failed.',
                                            }));
                                          } finally {
                                            setAuditingId(null);
                                          }
                                        }}
                                        className="px-2.5 py-1 rounded border border-[#089981]/50 text-[#089981] hover:bg-[#089981] hover:text-white disabled:opacity-60 font-medium text-[10.5px] flex items-center gap-1 transition-colors"
                                      >
                                        {auditingId === strat.id ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <ShieldCheck className="w-3 h-3" />
                                        )}
                                        Audit &amp; Parity
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {validationErrorById[strat.id] && (
                                  <div className="p-2 rounded border border-[#F23645]/40 bg-[#F23645]/10 text-[#F23645] text-[10.5px]">
                                    {validationErrorById[strat.id]}
                                  </div>
                                )}

                                {parityResultById[strat.id] && (() => {
                                  const { audit, parity } = parityResultById[strat.id];
                                  return (
                                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-1.5 text-[10.5px]">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="font-mono uppercase text-[10px] font-semibold text-slate-700 dark:text-[#D1D4DC]">
                                          Phase 2B Parity &amp; Audit · IR {parity.irVersion} · v{parity.strategyVersion}
                                        </span>
                                        <div className="flex items-center gap-1.5 font-mono text-[9.5px]">
                                          <span
                                            className={`px-1.5 py-0.5 rounded font-semibold ${
                                              audit.status === 'PASSED'
                                                ? 'bg-[#089981]/15 text-[#089981]'
                                                : 'bg-[#F23645]/15 text-[#F23645]'
                                            }`}
                                          >
                                            Audit: {audit.status}
                                          </span>
                                          <span
                                            className={`px-1.5 py-0.5 rounded font-semibold ${
                                              parity.status === 'PASSED'
                                                ? 'bg-[#089981]/15 text-[#089981]'
                                                : 'bg-[#F23645]/15 text-[#F23645]'
                                            }`}
                                          >
                                            Parity: {parity.status}
                                          </span>
                                        </div>
                                      </div>
                                      <div className="font-mono text-[9.5px] text-slate-500 dark:text-[#787B86] break-all">
                                        spec: {parity.specFingerprint.slice(0, 16)}… · code: {parity.codeFingerprint.slice(0, 16)}… · trades: {parity.canonicalMetrics.tradeCount} vs {parity.pineMetrics.tradeCount}
                                      </div>
                                      <div className="text-slate-700 dark:text-[#D1D4DC]">{parity.summary}</div>
                                      <div className="text-[9.5px] text-[#B45309] dark:text-[#FBBF24]">
                                        {parity.tradingViewDisclaimer}
                                      </div>
                                      {(audit.findings.length > 0 || parity.discrepancies.length > 0) && (
                                        <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-slate-600 dark:text-[#B2B5BE]">
                                          {audit.findings.slice(0, 5).map((f) => (
                                            <li key={f.id}>
                                              <span className="font-mono font-semibold">[{f.severity}]</span> {f.message}
                                            </li>
                                          ))}
                                            {parity.discrepancies.slice(0, 5).map((d, idx) => (
                                              <li key={`disc-${idx}`}>
                                                <span className="font-mono font-semibold">[{d.type}]</span> {d.detail}
                                              </li>
                                            ))}
                                          </ul>
                                        )}
                                        {onVerifyTradingViewCsv && (
                                          <div className="pt-1.5 mt-1.5 border-t border-slate-200/80 dark:border-[#2A2E39] space-y-1.5">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <span className="font-mono uppercase text-[9.5px] font-semibold text-slate-600 dark:text-[#B2B5BE]">
                                                External TradingView CSV Verification
                                              </span>
                                              <label className="px-2 py-0.5 rounded border border-[#2962FF]/50 text-[#2962FF] hover:bg-[#2962FF] hover:text-white cursor-pointer font-medium text-[10px] inline-flex items-center gap-1 transition-colors">
                                                {tvVerifyingId === strat.id ? (
                                                  <Loader2 className="w-3 h-3 animate-spin" />
                                                ) : (
                                                  <Upload className="w-3 h-3" />
                                                )}
                                                <span>{tvVerifyingId === strat.id ? 'Verifying…' : 'Upload TV CSV'}</span>
                                                <input
                                                  type="file"
                                                  accept=".csv,text/csv"
                                                  className="sr-only"
                                                  disabled={tvVerifyingId === strat.id}
                                                  onChange={async (e) => {
                                                    const file = e.target.files?.[0];
                                                    e.target.value = '';
                                                    if (!file) return;
                                                    if (file.size > 2_000_000) {
                                                      setValidationErrorById((p) => ({
                                                        ...p,
                                                        [strat.id]: 'TradingView CSV exceeds the 2 MB upload limit.',
                                                      }));
                                                      return;
                                                    }
                                                    setTvVerifyingId(strat.id);
                                                    setValidationErrorById((p) => {
                                                      const next = { ...p };
                                                      delete next[strat.id];
                                                      return next;
                                                    });
                                                    try {
                                                      const csvText = await file.text();
                                                      const report = await onVerifyTradingViewCsv(strat.id, csvText);
                                                      setTvReportById((p) => ({ ...p, [strat.id]: report }));
                                                    } catch (err) {
                                                      setValidationErrorById((p) => ({
                                                        ...p,
                                                        [strat.id]:
                                                          err instanceof Error
                                                            ? err.message
                                                            : 'TradingView CSV verification failed.',
                                                      }));
                                                    } finally {
                                                      setTvVerifyingId(null);
                                                    }
                                                  }}
                                                />
                                              </label>
                                            </div>
                                            {tvReportById[strat.id] && (() => {
                                              const tv = tvReportById[strat.id];
                                              return (
                                                <div className="p-2 rounded bg-white dark:bg-[#1E222D] border border-slate-200 dark:border-[#2A2E39] space-y-1 text-[10px]">
                                                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[9.5px]">
                                                    <span
                                                      className={`px-1.5 py-0.5 rounded font-semibold ${
                                                        tv.status === 'VERIFIED'
                                                          ? 'bg-[#089981]/15 text-[#089981]'
                                                          : tv.status === 'INCOMPLETE'
                                                            ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                                            : 'bg-[#F23645]/15 text-[#F23645]'
                                                      }`}
                                                    >
                                                      TV: {tv.status} (verified: {String(tv.tradingViewVerified)})
                                                    </span>
                                                    <span className="text-slate-500 dark:text-[#787B86]">
                                                      dataset: {tv.datasetHash.slice(0, 12)}… · matched: {tv.matchedTrades}/{tv.tvTradesPaired}
                                                    </span>
                                                  </div>
                                                  <div className="text-slate-700 dark:text-[#D1D4DC]">{tv.summary}</div>
                                                  {(tv.parseErrors.length > 0 || tv.discrepancies.length > 0) && (
                                                    <ul className="list-disc pl-4 space-y-0.5 text-[9.5px] text-slate-600 dark:text-[#B2B5BE]">
                                                      {tv.parseErrors.slice(0, 3).map((pe, idx) => (
                                                        <li key={`tv-pe-${idx}`}>
                                                          <span className="font-mono font-semibold">[parse]</span> {pe}
                                                        </li>
                                                      ))}
                                                      {tv.discrepancies.slice(0, 5).map((d, idx) => (
                                                        <li key={`tv-d-${idx}`}>
                                                          <span className="font-mono font-semibold">[{d.field}]</span> {d.detail}
                                                        </li>
                                                      ))}
                                                    </ul>
                                                  )}
                                                </div>
                                              );
                                            })()}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}

                                {(() => {
                                  const hydratedTv =
                                    tvReportById[strat.id] || strat.tvVerificationHistory?.[0]?.report;
                                  if (parityResultById[strat.id] || !hydratedTv) return null;
                                  return (
                                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-1 text-[10px]">
                                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[9.5px]">
                                        <span className="uppercase font-semibold text-slate-600 dark:text-[#B2B5BE]">
                                          Saved TradingView CSV Verification · v{hydratedTv.strategyVersion}
                                        </span>
                                        <span
                                          className={`px-1.5 py-0.5 rounded font-semibold ${
                                            hydratedTv.status === 'VERIFIED'
                                              ? 'bg-[#089981]/15 text-[#089981]'
                                              : hydratedTv.status === 'INCOMPLETE'
                                                ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                                : 'bg-[#F23645]/15 text-[#F23645]'
                                          }`}
                                        >
                                          TV: {hydratedTv.status} (verified: {String(hydratedTv.tradingViewVerified)})
                                        </span>
                                      </div>
                                      <div className="text-slate-700 dark:text-[#D1D4DC]">{hydratedTv.summary}</div>
                                    </div>
                                  );
                                })()}

                                {(() => {
                                  const matchingRun = workflowRuns.find(
                                    (r) =>
                                      (r.strategyId && r.strategyId === strat.id) ||
                                      (strat.sourceId && r.sourceId && r.sourceId === strat.sourceId),
                                  );
                                  if (!matchingRun && !onReviseWorkflowStage) return null;
                                  const isHalted =
                                    matchingRun &&
                                    (matchingRun.status === 'BLOCKED' ||
                                      matchingRun.status === 'FAILED' ||
                                      matchingRun.status === 'CANCELLED');
                                  return (
                                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50/80 dark:bg-[#131722] space-y-2 text-[10.5px]">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="font-mono uppercase text-[10px] font-semibold text-slate-700 dark:text-[#D1D4DC]">
                                          Multi-Agent Orchestration
                                          {matchingRun
                                            ? ` · ${matchingRun.completedStages.length}/8 stages · ${matchingRun.totalDurationMs}ms · ${matchingRun.totalTokens.totalTokens} tok`
                                            : ''}
                                        </div>
                                        {matchingRun && (
                                          <span
                                            className={`font-mono text-[9.5px] px-1.5 py-0.5 rounded font-semibold ${
                                              matchingRun.status === 'COMPLETED'
                                                ? 'bg-[#089981]/15 text-[#089981]'
                                                : matchingRun.status === 'RUNNING'
                                                  ? 'bg-[#2962FF]/15 text-[#2962FF]'
                                                  : 'bg-[#F23645]/15 text-[#F23645]'
                                            }`}
                                          >
                                            {matchingRun.status} (S{matchingRun.currentStage})
                                          </span>
                                        )}
                                      </div>

                                      {matchingRun?.failureReason && (
                                        <div className="text-[10px] text-[#F23645]">
                                          {matchingRun.failureReason}
                                        </div>
                                      )}

                                      {matchingRun && matchingRun.agentInvocations.length > 0 && (
                                        <div className="flex flex-wrap gap-1">
                                          {matchingRun.agentInvocations.map((inv) => (
                                            <span
                                              key={inv.invocationId}
                                              title={`${inv.agentLabel} · ${inv.model} · ${inv.durationMs}ms · ${inv.tokenUsage.totalTokens} tok · ${inv.decisionReason}`}
                                              className={`font-mono text-[9.5px] px-1.5 py-0.5 rounded border ${
                                                inv.status === 'completed'
                                                  ? 'border-[#089981]/35 bg-[#089981]/10 text-[#089981]'
                                                  : 'border-[#F23645]/35 bg-[#F23645]/10 text-[#F23645]'
                                              }`}
                                            >
                                              S{inv.stage} {inv.agentId.split('_')[0]} · {inv.durationMs}ms
                                            </span>
                                          ))}
                                        </div>
                                      )}

                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {matchingRun?.status === 'RUNNING' && onCancelWorkflowRun && (
                                          <button
                                            type="button"
                                            onClick={() => void onCancelWorkflowRun(matchingRun.id)}
                                            className="px-2 py-0.5 rounded border border-[#F23645]/50 text-[#F23645] hover:bg-[#F23645] hover:text-white text-[10px] font-medium transition-colors"
                                          >
                                            Cancel Run
                                          </button>
                                        )}
                                        {isHalted && matchingRun && onResumeWorkflowRun && (
                                          <button
                                            type="button"
                                            disabled={resumingRunId === matchingRun.id}
                                            onClick={async () => {
                                              setResumingRunId(matchingRun.id);
                                              setValidationErrorById((p) => {
                                                const next = { ...p };
                                                delete next[strat.id];
                                                return next;
                                              });
                                              try {
                                                await onResumeWorkflowRun(matchingRun.id, matchingRun.currentStage);
                                              } catch (err) {
                                                setValidationErrorById((p) => ({
                                                  ...p,
                                                  [strat.id]: err instanceof Error ? err.message : 'Resume failed.',
                                                }));
                                              } finally {
                                                setResumingRunId(null);
                                              }
                                            }}
                                            className="px-2 py-0.5 rounded bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white text-[10px] font-medium transition-colors"
                                          >
                                            {resumingRunId === matchingRun.id
                                              ? 'Resuming…'
                                              : `Resume Stage ${matchingRun.currentStage}`}
                                          </button>
                                        )}
                                        {onReviseWorkflowStage &&
                                          (['03', '05', '06'] as AgentStageNumber[]).map((st) => {
                                            const key = `${strat.id}:${st}`;
                                            const labels: Record<string, string> = {
                                              '03': 'Revise Stage 03 (Spec)',
                                              '05': 'Recompile Stage 05 (Pine)',
                                              '06': 'Re-audit Stage 06',
                                            };
                                            return (
                                              <button
                                                key={st}
                                                type="button"
                                                disabled={revisingStageKey === key}
                                                onClick={async () => {
                                                  setRevisingStageKey(key);
                                                  setValidationErrorById((p) => {
                                                    const next = { ...p };
                                                    delete next[strat.id];
                                                    return next;
                                                  });
                                                  try {
                                                    await onReviseWorkflowStage(
                                                      strat.id,
                                                      st,
                                                      revisionDraftById[strat.id]?.trim() || undefined,
                                                    );
                                                  } catch (err) {
                                                    setValidationErrorById((p) => ({
                                                      ...p,
                                                      [strat.id]:
                                                        err instanceof Error ? err.message : 'Stage revision failed.',
                                                    }));
                                                  } finally {
                                                    setRevisingStageKey(null);
                                                  }
                                                }}
                                                className="px-2 py-0.5 rounded border border-slate-300 dark:border-[#363A45] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] disabled:opacity-60 text-[10px] font-medium transition-colors"
                                              >
                                                {revisingStageKey === key ? 'Running…' : labels[st]}
                                              </button>
                                            );
                                          })}
                                      </div>
                                    </div>
                                  );
                                })()}

                                {/* Stage 01: Operational Concept Definitions */}
                                {opDefs.length > 0 && (
                                  <div className="rounded border border-slate-200 dark:border-[#2A2E39] overflow-hidden">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedOpsIds((p) => ({ ...p, [strat.id]: !isOpsOpen }))
                                      }
                                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#131722] flex items-center justify-between text-left font-mono uppercase text-[10px] text-slate-600 dark:text-[#B2B5BE]"
                                    >
                                      <span>Operational Definitions ({opDefs.length})</span>
                                      {isOpsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                    </button>
                                    {isOpsOpen && (
                                      <div className="divide-y divide-slate-200/70 dark:divide-[#2A2E39]">
                                        {opDefs.map((def, idx) => (
                                          <div key={idx} className="px-2.5 py-1.5 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5">
                                            <div className="space-y-0.5">
                                              <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                                                {def.required_sequence_step ? (
                                                  <span className="font-mono text-[9.5px] px-1 rounded bg-[#2962FF]/15 text-[#2962FF]">
                                                    S{def.required_sequence_step}
                                                  </span>
                                                ) : null}
                                                <span>{def.concept}</span>
                                              </div>
                                              <div className="text-slate-600 dark:text-[#B2B5BE] leading-relaxed">
                                                {def.operational_definition}
                                              </div>
                                            </div>
                                            <span
                                              className={`font-mono text-[9.5px] shrink-0 px-1.5 py-0.5 rounded self-start ${
                                                def.status === 'GAP_UNSPECIFIED'
                                                  ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                                  : 'bg-[#089981]/10 text-[#089981]'
                                              }`}
                                            >
                                              {def.status === 'GAP_UNSPECIFIED' ? 'GAP' : def.source_citation}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Stage 02: 10-Section Strategy Implementation Specification */}
                                {spec && (
                                  <div className="rounded border border-slate-200 dark:border-[#2A2E39] overflow-hidden">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedSpecIds((p) => ({ ...p, [strat.id]: !isSpecOpen }))
                                      }
                                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-[#131722] flex items-center justify-between text-left font-mono uppercase text-[10px] text-slate-600 dark:text-[#B2B5BE]"
                                    >
                                      <span>
                                        Strategy Implementation Specification · Rev {spec.revision_number} ·{' '}
                                        {isApproved ? 'APPROVED' : 'PENDING APPROVAL'}
                                      </span>
                                      {isSpecOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                    </button>
                                    {isSpecOpen && (
                                      <div className="p-2.5 space-y-2.5 bg-white dark:bg-[#1E222D]">
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                          {[
                                            ['1. Identification', spec.strategy_identification],
                                            ['2. Market Conditions', spec.market_conditions],
                                            ['3. Market Structure', spec.market_structure],
                                            ['4. Liquidity Rules', spec.liquidity],
                                            ['5. Confirmation Sequence', spec.confirmation],
                                            ['6. Entry Trigger', spec.entry_conditions],
                                            ['7. Risk Management', spec.risk_management],
                                            ['8. Trade Invalidation', spec.trade_invalidation],
                                            ['9. Chart Representation', spec.chart_representation],
                                            ['10. Backtesting Rules', spec.backtesting_conditions],
                                          ].map(([label, val]) => (
                                            <div key={label} className="p-2 rounded border border-slate-200/70 dark:border-[#2A2E39] bg-slate-50/70 dark:bg-[#131722]">
                                              <div className="font-mono uppercase text-[9.5px] text-slate-500 dark:text-[#787B86] mb-0.5">
                                                {label}
                                              </div>
                                              <div className="text-slate-700 dark:text-[#D1D4DC] leading-snug">
                                                {val || 'Not explicitly specified in source.'}
                                              </div>
                                            </div>
                                          ))}
                                        </div>

                                        {spec.unresolved_gaps.length > 0 && (
                                          <div className="p-2 rounded border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#92400E] dark:text-[#FBBF24]">
                                            <div className="font-mono uppercase text-[9.5px] font-semibold mb-1">
                                              Unresolved Gaps Flagged (Not Fabricated)
                                            </div>
                                            <ul className="list-disc pl-4 space-y-0.5">
                                              {spec.unresolved_gaps.map((g, i) => (
                                                <li key={i}>{g}</li>
                                              ))}
                                            </ul>
                                          </div>
                                        )}

                                        {spec.revision_notes.length > 0 && (
                                          <div className="space-y-1">
                                            <div className="font-mono uppercase text-[9.5px] text-slate-500 dark:text-[#787B86]">
                                              Refinement History
                                            </div>
                                            {spec.revision_notes.map((rn, idx) => (
                                              <div key={idx} className="text-[10.5px] text-slate-600 dark:text-[#B2B5BE] bg-slate-50 dark:bg-[#131722] rounded px-2 py-1 border border-slate-200/60 dark:border-[#2A2E39]">
                                                {rn.note}
                                              </div>
                                            ))}
                                          </div>
                                        )}

                                        {onAddSpecRevisionNote && (
                                          <div className="flex gap-1.5 pt-1">
                                            <input
                                              type="text"
                                              value={revisionDraftById[strat.id] || ''}
                                              onChange={(e) =>
                                                setRevisionDraftById((p) => ({ ...p, [strat.id]: e.target.value }))
                                              }
                                              placeholder="Add clarification or rule refinement to this specification..."
                                              className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-[11px] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const text = (revisionDraftById[strat.id] || '').trim();
                                                if (!text) return;
                                                onAddSpecRevisionNote(strat.id, text);
                                                setRevisionDraftById((p) => ({ ...p, [strat.id]: '' }));
                                              }}
                                              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#363A45] text-[10.5px] font-medium text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] whitespace-nowrap"
                                            >
                                              Save Revision
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Stage 04: 3-Comparison Validation & Repaint Audit */}
                                {validation && (
                                  <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="font-mono uppercase text-[10px] font-semibold text-slate-700 dark:text-[#D1D4DC]">
                                        Validation Audit · {validation.symbol} ({validation.timeframe.toUpperCase()}) · {validation.barsEvaluated} bars · {validation.signalsTriggered} signal(s)
                                      </div>
                                      <span
                                        className={`font-mono text-[9.5px] px-1.5 py-0.5 rounded font-semibold ${
                                          validation.overallStatus === 'VERIFIED'
                                            ? 'bg-[#089981]/15 text-[#089981]'
                                            : validation.overallStatus === 'NEEDS_REFINEMENT'
                                              ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                              : 'bg-[#F23645]/15 text-[#F23645]'
                                        }`}
                                      >
                                        {validation.overallStatus.replace(/_/g, ' ')}
                                      </span>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-3 gap-1.5">
                                      {[
                                        ['Source Comparison', validation.comparisons.source_comparison],
                                        ['Visual Comparison', validation.comparisons.visual_comparison],
                                        ['Execution Comparison', validation.comparisons.execution_comparison],
                                      ].map(([lbl, item]) => {
                                        const cItem = item as { status: 'PASS' | 'WARN' | 'FAIL'; summary: string };
                                        return (
                                          <div key={String(lbl)} className="p-2 rounded border border-slate-200/80 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] space-y-1">
                                            <div className="flex items-center justify-between gap-1">
                                              <span className="font-mono text-[9.5px] uppercase text-slate-500 dark:text-[#787B86]">{String(lbl)}</span>
                                              <span
                                                className={`font-mono text-[9px] font-semibold px-1 rounded ${
                                                  cItem.status === 'PASS'
                                                    ? 'bg-[#089981]/15 text-[#089981]'
                                                    : cItem.status === 'WARN'
                                                      ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                                      : 'bg-[#F23645]/15 text-[#F23645]'
                                                }`}
                                              >
                                                {cItem.status}
                                              </span>
                                            </div>
                                            <div className="text-[10.5px] text-slate-700 dark:text-[#D1D4DC] leading-snug">
                                              {cItem.summary}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>

                                    <div className="space-y-1 pt-1">
                                      {validation.checks.map((chk, idx) => (
                                        <div key={idx} className="flex items-start justify-between gap-2 text-[10.5px]">
                                          <span className="text-slate-600 dark:text-[#B2B5BE]">
                                            <span className={`font-mono font-semibold mr-1.5 ${chk.passed ? 'text-[#089981]' : 'text-[#F23645]'}`}>
                                              {chk.passed ? 'PASS' : 'FAIL'}
                                            </span>
                                            <span className="font-medium text-slate-800 dark:text-white mr-1">{chk.label}:</span>
                                            {chk.detail}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}

                          {strat.compilerSpec.explicit_entry_rules.length > 0 && (
                            <div>
                              <div className="font-mono uppercase text-[10.5px] text-slate-500 dark:text-[#787B86] mb-1">
                                Cited Entry Conditions
                              </div>
                              <div className="space-y-1">
                                {strat.compilerSpec.explicit_entry_rules.map((rule) => (
                                  <div
                                    key={rule.id}
                                    className="flex items-start justify-between gap-2 text-slate-700 dark:text-[#D1D4DC]"
                                  >
                                    <span>
                                      <span className="font-mono font-semibold mr-1">{rule.id}:</span>
                                      {rule.description}
                                    </span>
                                    <span
                                      className={`font-mono text-[10px] shrink-0 px-1.5 py-0.5 rounded ${
                                        rule.status === 'UNSPECIFIED_EXPLICIT_RULE'
                                          ? 'bg-[#F59E0B]/15 text-[#B45309] dark:text-[#FBBF24]'
                                          : 'bg-[#2962FF]/10 text-[#2962FF]'
                                      }`}
                                    >
                                      {rule.source_citation}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {strat.compilerSpec.unspecified_rules.length > 0 && (
                            <div className="p-2 rounded border border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#92400E] dark:text-[#FBBF24]">
                              <div className="font-mono uppercase text-[10px] font-semibold mb-1">
                                Unspecified Rules Needing User Input
                              </div>
                              <ul className="list-disc pl-4 space-y-0.5">
                                {strat.compilerSpec.unspecified_rules.map((item, idx) => (
                                  <li key={idx}>{item}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {strat.compilerSpec.golden_examples.length > 0 && (
                            <div>
                              <div className="font-mono uppercase text-[10.5px] text-slate-500 dark:text-[#787B86] mb-1">
                                Golden Examples
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                {strat.compilerSpec.golden_examples.map((ex, idx) => (
                                  <div
                                    key={idx}
                                    className="p-2 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-0.5 font-mono text-[10.5px]"
                                  >
                                    <div className="font-semibold text-slate-900 dark:text-white">
                                      {ex.pair} · {ex.timeframe} · {ex.date}
                                    </div>
                                    <div className="text-slate-600 dark:text-[#B2B5BE]">
                                      {ex.entry_price ? `Entry ${ex.entry_price} ` : ''}
                                      {ex.stop_loss ? `SL ${ex.stop_loss} ` : ''}
                                      {ex.take_profit ? `TP ${ex.take_profit}` : ''}
                                    </div>
                                    <div className="font-sans text-[10.5px] text-slate-500 dark:text-[#787B86]">
                                      {ex.notes} ({ex.source_citation})
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {strat.compilerSpec.visual_style.length > 0 && (
                            <div>
                              <div className="font-mono uppercase text-[10.5px] text-slate-500 dark:text-[#787B86] mb-1">
                                Extracted Visual Styling
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {strat.compilerSpec.visual_style.map((vs, idx) => (
                                  <span
                                    key={idx}
                                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] font-mono text-[10px]"
                                  >
                                    <span
                                      className="w-2.5 h-2.5 rounded-sm inline-block border border-black/15"
                                      style={{ backgroundColor: vs.color_hex }}
                                    />
                                    <span>{vs.label || vs.element}</span>
                                    <span className="text-slate-400">
                                      ({vs.line_style}, {vs.source_citation})
                                    </span>
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Analyzed Source Materials */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Analyzed Source Library ({documents.length})
            </h2>
            {documents.length === 0 ? (
              <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 text-xs text-slate-500 dark:text-[#787B86]">
                Uploaded PDFs, book chapters, and YouTube links you analyze will appear here with extracted concepts and indicators.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md">
                {documents.map((d) => (
                  <div key={d.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium text-slate-900 dark:text-white">
                          {d.title}
                        </div>
                        <div className="text-xs font-mono text-slate-500 dark:text-[#787B86]">
                          {d.sourceType.toUpperCase()} · {d.sourceRef}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteDoc(d.id)}
                        className="p-1 text-slate-400 hover:text-[#F23645] transition-colors"
                        title="Remove document"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#B2B5BE] leading-relaxed">
                      {d.summary}
                    </p>
                    {d.concepts.length > 0 && (
                      <div className="text-[11px] font-mono text-slate-500 dark:text-[#787B86]">
                        Concepts: {d.concepts.join(' · ')}
                      </div>
                    )}
                    {d.indicators.length > 0 && (
                      <div className="text-[11px] font-mono text-[#2962FF]">
                        Indicators: {d.indicators.join(' · ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
