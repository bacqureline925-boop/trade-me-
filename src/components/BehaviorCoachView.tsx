import {
  Bot,
  BrainCircuit,
  Check,
  EyeOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BehaviorProposal,
  TraderBehaviorProfile,
  TraderBehaviorReport,
} from '../types/trading';

interface BehaviorCoachViewProps {
  report: TraderBehaviorReport | null;
  profile: TraderBehaviorProfile;
  proposals: BehaviorProposal[];
  analyzing: boolean;
  onRefreshAnalysis: () => Promise<void>;
  onToggleRetention: (enabled: boolean) => Promise<void>;
  onDismissObservation: (key: string) => Promise<void>;
  onResetBehaviorMemory: () => Promise<void>;
  onApproveProposal: (proposal: BehaviorProposal) => Promise<void>;
  onDismissProposal: (proposal: BehaviorProposal) => Promise<void>;
}

const MULTI_AGENT_ROSTER = [
  {
    name: 'Central Orchestrator',
    role: 'Delegates queries across sub-agents, arbitrates conflicting views, enforces user consent.',
  },
  {
    name: 'Document Analyst',
    role: 'Extracts indicators, entries, exits, and methodology directly from PDFs, books & YouTube.',
  },
  {
    name: 'Market Researcher',
    role: 'Evaluates preceding 2-month OHLCV regime, volatility, and Asian/London/NY session flow.',
  },
  {
    name: 'Strategy Architect',
    role: 'Synthesizes actionable strategy templates & Pine Script v5 <-> Custom Study mappings.',
  },
  {
    name: 'Technical Analyst',
    role: 'Reads EMA/SMA structure, RSI(14), MACD, Bollinger Bands, and key swing S/R zones.',
  },
  {
    name: 'Risk Manager',
    role: 'Computes ATR stops, position size, daily trade caps, and active session boundaries.',
  },
  {
    name: 'Execution & Backtest Agents',
    role: 'Runs 2-month bar-by-bar backtests and executes trades ONLY upon explicit user authorization.',
  },
  {
    name: 'Performance & Behavior Coach',
    role: 'Monitors habits (early exits, counter-trend drift, session edge) and proposes optional refinements.',
  },
];

export function BehaviorCoachView({
  report,
  profile,
  proposals,
  analyzing,
  onRefreshAnalysis,
  onToggleRetention,
  onDismissObservation,
  onResetBehaviorMemory,
  onApproveProposal,
  onDismissProposal,
}: BehaviorCoachViewProps) {
  const pendingProposals = proposals.filter((p) => p.status === 'PENDING');
  const resolvedProposals = proposals.filter((p) => p.status !== 'PENDING');

  return (
    <div className="h-full overflow-y-auto p-6 max-w-6xl mx-auto space-y-6">
      {/* Header & Privacy / Adaptive Retention Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-[#2A2E39] pb-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <BrainCircuit className="w-5 h-5 text-[#2962FF]" />
            Multi-Agent Intelligence & Adaptive Trader Behavior Coach
          </h1>
          <p className="text-xs text-slate-500 dark:text-[#787B86] mt-1">
            Distinguishes short-term fluctuations from confirmed habits. No strategy or trade is ever modified or executed without your explicit approval.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onToggleRetention(!profile.retentionEnabled)}
            className={`px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap flex items-center gap-1.5 ${
              profile.retentionEnabled
                ? 'border-[#089981]/50 bg-[#089981]/10 text-[#089981]'
                : 'border-slate-300 dark:border-[#363A45] text-slate-600 dark:text-[#B2B5BE]'
            }`}
          >
            {profile.retentionEnabled ? 'Adaptive Retention: ON' : 'Adaptive Retention: PAUSED'}
          </button>

          <button
            type="button"
            disabled={analyzing}
            onClick={onRefreshAnalysis}
            className="px-3 py-1.5 text-xs font-medium rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
            Analyze Behavior Now
          </button>

          <button
            type="button"
            onClick={onResetBehaviorMemory}
            className="px-3 py-1.5 text-xs font-medium rounded border border-[#F23645]/40 text-[#F23645] hover:bg-[#F23645] hover:text-white flex items-center gap-1.5 whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Memory
          </button>
        </div>
      </div>

      {/* Telemetry Summary Strip */}
      {report && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
            <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
              Detected Profile
            </div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white mt-1">
              {report.detectedStyle}
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-[#787B86] mt-0.5">
              {report.totalAnalyzedTrades} trades analyzed
            </div>
          </div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
            <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
              Trend Alignment
            </div>
            <div className="text-lg font-mono tabular-nums font-semibold text-[#089981] mt-1">
              {report.trendAlignmentRatePct}%
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#787B86]">
              Entries with 2M trend
            </div>
          </div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
            <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
              Avg Planned R:R
            </div>
            <div className="text-lg font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-1">
              {report.avgPlannedRr}:1
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#787B86]">
              Target vs Stop distance
            </div>
          </div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
            <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
              Early Winner Exits
            </div>
            <div
              className={`text-lg font-mono tabular-nums font-semibold mt-1 ${
                report.prematureExitRatePct >= 40 ? 'text-[#F59E0B]' : 'text-slate-900 dark:text-white'
              }`}
            >
              {report.prematureExitRatePct}%
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#787B86]">
              Closed &lt;45% of TP
            </div>
          </div>

          <div className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
            <div className="text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
              Overtrading Days
            </div>
            <div
              className={`text-lg font-mono tabular-nums font-semibold mt-1 ${
                report.overtradingDaysCount > 0 ? 'text-[#F23645]' : 'text-[#089981]'
              }`}
            >
              {report.overtradingDaysCount}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#787B86]">
              Days exceeding daily cap
            </div>
          </div>
        </div>
      )}

      {/* Pending Agent Proposals (Explicit Authorization Gate) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2962FF]" />
            Agent-Proposed Adjustments ({pendingProposals.length} Pending Approval)
          </h2>
          <span className="text-[11px] font-mono text-slate-500 dark:text-[#787B86]">
            Explicit user approval required before modifying parameters
          </span>
        </div>

        {pendingProposals.length === 0 ? (
          <div className="p-5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] text-xs text-slate-500 dark:text-[#787B86]">
            No pending proposals right now. As you execute and close trades, agents will surface parameter or session refinements here when confirmed patterns emerge.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pendingProposals.map((prop) => (
              <div
                key={prop.id}
                className="p-4 rounded-lg border border-[#2962FF]/40 bg-white dark:bg-[#1E222D] space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-mono uppercase text-[#2962FF]">
                      Proposed by {prop.agentRole.replace('_', ' ')} · {prop.targetScope.replace('_', ' ')}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                      {prop.title}
                    </h3>
                  </div>
                  <span className="px-2 py-0.5 text-[10px] font-mono rounded bg-[#F59E0B]/15 text-[#F59E0B]">
                    PENDING
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-[#B2B5BE] leading-relaxed">
                  {prop.rationale}
                </p>

                <div className="p-2.5 rounded bg-slate-50 dark:bg-[#131722] border border-slate-200 dark:border-[#2A2E39] font-mono text-[11px] text-slate-700 dark:text-[#D1D4DC]">
                  Patch: {JSON.stringify(prop.patch)}
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onDismissProposal(prop)}
                    className="px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-[#363A45] text-slate-600 dark:text-[#B2B5BE] hover:text-[#F23645] flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={() => onApproveProposal(prop)}
                    className="px-3 py-1.5 text-xs font-medium rounded bg-[#089981] hover:bg-[#07806c] text-white flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Approve & Apply
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Behavioral Observations + Session Performance */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#2962FF]" />
              Observed Trading Habits ({report.observations.length})
            </h2>

            <div className="space-y-2.5">
              {report.observations.map((obs) => (
                <div
                  key={obs.key}
                  className="p-4 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] flex items-start justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 text-[10px] font-mono uppercase rounded ${
                          obs.category === 'strength'
                            ? 'bg-[#089981]/15 text-[#089981]'
                            : obs.category === 'weakness'
                              ? 'bg-[#F23645]/15 text-[#F23645]'
                              : 'bg-[#2962FF]/15 text-[#2962FF]'
                        }`}
                      >
                        {obs.category}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                          obs.maturity === 'confirmed_pattern'
                            ? 'bg-slate-200 dark:bg-[#2A2E39] text-slate-900 dark:text-white'
                            : 'bg-slate-100 dark:bg-[#131722] text-slate-500 dark:text-[#787B86]'
                        }`}
                      >
                        {obs.maturity === 'confirmed_pattern'
                          ? `Confirmed Pattern (n=${obs.sampleSize})`
                          : `Short-Term Observation (n=${obs.sampleSize})`}
                      </span>
                      <span className="text-xs font-mono font-semibold text-slate-700 dark:text-[#D1D4DC]">
                        {obs.metricValue}
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">
                      {obs.title}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#B2B5BE]">{obs.detail}</p>
                  </div>

                  {obs.key !== 'baseline_calibration' && (
                    <button
                      type="button"
                      onClick={() => onDismissObservation(obs.key)}
                      title="Dismiss this insight from behavioral memory"
                      className="p-1.5 rounded text-slate-400 hover:text-[#F23645] shrink-0"
                    >
                      <EyeOff className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Session Edge Breakdown */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Session Performance Edge
            </h2>
            <div className="rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] divide-y divide-slate-200 dark:divide-[#2A2E39]">
              {(
                [
                  ['asian', 'Asian Session'],
                  ['london', 'London Session'],
                  ['new_york', 'New York Session'],
                  ['off_hours', 'Off-Hours'],
                ] as const
              ).map(([sid, label]) => {
                const stat = report.sessionWinRates[sid];
                return (
                  <div key={sid} className="p-3.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-medium text-slate-900 dark:text-white">{label}</div>
                      <div className="text-[11px] font-mono text-slate-500 dark:text-[#787B86]">
                        {stat.trades} trade(s) · {stat.winRate}% WR
                      </div>
                    </div>
                    <div
                      className={`font-mono tabular-nums font-semibold ${
                        stat.pnl > 0
                          ? 'text-[#089981]'
                          : stat.pnl < 0
                            ? 'text-[#F23645]'
                            : 'text-slate-500 dark:text-[#787B86]'
                      }`}
                    >
                      {stat.pnl >= 0 ? '+' : ''}${stat.pnl}
                    </div>
                  </div>
                );
              })}
            </div>

            {resolvedProposals.length > 0 && (
              <div className="pt-2 space-y-2">
                <div className="text-[11px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
                  Proposal Audit Trail
                </div>
                <div className="space-y-1.5">
                  {resolvedProposals.slice(0, 5).map((p) => (
                    <div
                      key={p.id}
                      className="px-3 py-2 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] flex items-center justify-between text-[11px]"
                    >
                      <span className="text-slate-700 dark:text-[#D1D4DC] truncate">{p.title}</span>
                      <span
                        className={`font-mono shrink-0 ml-2 ${
                          p.status === 'APPROVED' ? 'text-[#089981]' : 'text-slate-400'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Multi-Agent Roster Reference */}
      <section className="space-y-3 pt-2">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
          <Bot className="w-4 h-4 text-[#2962FF]" />
          Orchestrated Multi-Agent Roster
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {MULTI_AGENT_ROSTER.map((a) => (
            <div
              key={a.name}
              className="p-3.5 rounded-lg border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] space-y-1"
            >
              <div className="text-xs font-semibold text-slate-900 dark:text-white">{a.name}</div>
              <p className="text-[11px] text-slate-500 dark:text-[#787B86] leading-relaxed">
                {a.role}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
