import { BrainCircuit, CheckCircle2, RotateCcw, TrendingDown, TrendingUp, X } from 'lucide-react';
import { useState } from 'react';
import type { ReplaySessionSummary } from '../types/trading';

interface ReplaySummaryModalProps {
  summary: ReplaySessionSummary | null;
  isOpen: boolean;
  onSaveToAiLearning: (summary: ReplaySessionSummary) => Promise<void>;
  onStartNewReplay: () => void;
  onClose: () => void;
}

export function ReplaySummaryModal({
  summary,
  isOpen,
  onSaveToAiLearning,
  onStartNewReplay,
  onClose,
}: ReplaySummaryModalProps) {
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!isOpen || !summary) return null;

  const isProfit = summary.netPnl >= 0;
  const shortSymbol = summary.symbol.includes(':') ? summary.symbol.split(':')[1] : summary.symbol;
  const formatDate = (ts: number | null) =>
    ts ? new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ') : '—';

  const handleSave = async () => {
    if (saved || saving) return;
    setSaving(true);
    try {
      await onSaveToAiLearning(summary);
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-xl border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-start justify-between gap-3 shrink-0">
          <div>
            <div className="flex items-center gap-2">
              {isProfit ? (
                <TrendingUp className="w-5 h-5 text-[#089981]" />
              ) : (
                <TrendingDown className="w-5 h-5 text-[#F23645]" />
              )}
              <h2 className="text-[16px] font-semibold text-[#131722] dark:text-white tracking-tight">
                Replay Session Results · {shortSymbol}
              </h2>
            </div>
            <p className="text-[11px] font-mono text-[#787B86] mt-1">
              {formatDate(summary.startTime)} → {formatDate(summary.endTime)} · Timeframes:{' '}
              {summary.timeframesUsed.map((tf) => tf.toUpperCase()).join(', ')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close session results"
            className="p-1.5 rounded-md text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary Metrics */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Headline Balance Strip */}
          <div
            className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 ${
              isProfit
                ? 'border-[#089981]/30 bg-[#089981]/5'
                : 'border-[#F23645]/30 bg-[#F23645]/5'
            }`}
          >
            <div>
              <div className="text-[11px] uppercase tracking-wider text-[#787B86] font-medium">
                Account Growth
              </div>
              <div className="text-xl sm:text-2xl font-mono font-semibold tabular-nums text-[#131722] dark:text-white mt-0.5">
                ${summary.startingCapital.toLocaleString(undefined, { maximumFractionDigits: 2 })} →{' '}
                ${summary.endingBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              </div>
            </div>
            <div className="text-right font-mono tabular-nums">
              <div
                className={`text-xl sm:text-2xl font-semibold ${
                  isProfit ? 'text-[#089981]' : 'text-[#F23645]'
                }`}
              >
                {isProfit ? '+' : ''}
                ${summary.netPnl.toFixed(2)}
              </div>
              <div
                className={`text-xs font-medium ${
                  isProfit ? 'text-[#089981]' : 'text-[#F23645]'
                }`}
              >
                {isProfit ? '+' : ''}
                {summary.netPnlPct.toFixed(2)}% ({isProfit ? 'Net Profit' : 'Net Loss'})
              </div>
            </div>
          </div>

          {/* Key Stats Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {[
              ['Total Trades', String(summary.totalTrades), 'text-[#131722] dark:text-white'],
              [
                'Win Rate',
                `${summary.winRate.toFixed(1)}% (${summary.wins}W / ${summary.losses}L)`,
                summary.winRate >= 50 ? 'text-[#089981]' : 'text-[#F23645]',
              ],
              [
                'Profit Factor',
                Number.isFinite(summary.profitFactor) ? summary.profitFactor.toFixed(2) : '∞',
                summary.profitFactor >= 1.2 ? 'text-[#089981]' : 'text-[#131722] dark:text-white',
              ],
              ['Max Drawdown', `-${summary.maxDrawdownPct.toFixed(2)}%`, 'text-[#F23645]'],
              ['Avg R:R', `${summary.avgRr.toFixed(2)}R`, 'text-[#2962FF]'],
              [
                'Best Trade',
                `${summary.bestTradePnl >= 0 ? '+' : ''}$${summary.bestTradePnl.toFixed(2)}`,
                'text-[#089981]',
              ],
              [
                'Worst Trade',
                `${summary.worstTradePnl >= 0 ? '+' : ''}$${summary.worstTradePnl.toFixed(2)}`,
                'text-[#F23645]',
              ],
              ['Breakeven', String(summary.breakeven), 'text-[#787B86]'],
            ].map(([label, value, color]) => (
              <div
                key={String(label)}
                className="rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] p-3"
              >
                <div className="text-[10px] uppercase tracking-wider text-[#787B86]">
                  {label}
                </div>
                <div className={`text-sm font-mono font-semibold tabular-nums mt-1 ${color}`}>
                  {value}
                </div>
              </div>
            ))}
          </div>

          {/* Trade-by-Trade Log */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#131722] dark:text-white uppercase tracking-wider">
              Session Trade Log ({summary.trades.length})
            </h3>
            {summary.trades.length === 0 ? (
              <div className="rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] p-4 text-center text-xs text-[#787B86]">
                No trades were placed during this replay session.
              </div>
            ) : (
              <div className="border border-[#E0E3EB] dark:border-[#2A2E39] rounded-lg overflow-x-auto">
                <table className="w-full text-[11px] font-mono tabular-nums">
                  <thead className="bg-[#F8FAFD] dark:bg-[#131722] text-[#787B86] text-left border-b border-[#E0E3EB] dark:border-[#2A2E39]">
                    <tr>
                      <th className="px-3 py-2 font-medium">Side</th>
                      <th className="px-3 py-2 font-medium">Entry</th>
                      <th className="px-3 py-2 font-medium">Exit</th>
                      <th className="px-3 py-2 font-medium">Reason</th>
                      <th className="px-3 py-2 font-medium text-right">P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E0E3EB] dark:divide-[#2A2E39]">
                    {summary.trades.map((t) => (
                      <tr key={t.id} className="hover:bg-[#F8FAFD] dark:hover:bg-[#181C27]">
                        <td
                          className={`px-3 py-2 font-semibold ${
                            t.side === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {t.side}
                        </td>
                        <td className="px-3 py-2 text-[#131722] dark:text-[#D1D4DC]">
                          {t.entryPrice}
                        </td>
                        <td className="px-3 py-2 text-[#131722] dark:text-[#D1D4DC]">
                          {t.exitPrice ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-[#787B86] font-sans">
                          {(t.exitReason || 'MANUAL').replace('_', ' ')}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-semibold ${
                            t.pnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#181C27] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={saved || saving || summary.trades.length === 0}
            onClick={handleSave}
            className="h-9 px-3.5 rounded-lg border border-[#E0E3EB] dark:border-[#363A45] bg-white dark:bg-[#1E222D] text-[#131722] dark:text-white hover:border-[#2962FF] disabled:opacity-50 text-xs font-medium flex items-center gap-1.5"
          >
            {saved ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-[#089981]" />
                Saved to AI Learning
              </>
            ) : (
              <>
                <BrainCircuit className="w-3.5 h-3.5 text-[#2962FF]" />
                {saving ? 'Saving...' : 'Save Session to AI Learning'}
              </>
            )}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onStartNewReplay}
              className="h-9 px-3.5 rounded-lg border border-[#E0E3EB] dark:border-[#363A45] text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39] text-xs font-medium flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              New Replay
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg bg-[#2962FF] hover:bg-[#1E53E5] text-white text-xs font-semibold"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
