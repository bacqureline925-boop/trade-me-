import { useState } from 'react';
import type { TradeRecord } from '../types/trading';

interface TradeLedgerViewProps {
  trades: TradeRecord[];
  currentPrices: Record<string, number>;
  onCloseTrade: (trade: TradeRecord, exitPrice: number) => Promise<void>;
  onFocusSymbol: (symbol: string) => void;
}

export function TradeLedgerView({
  trades,
  currentPrices,
  onCloseTrade,
  onFocusSymbol,
}: TradeLedgerViewProps) {
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'OPEN' | 'CLOSED'>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(trades[0]?.id ?? null);
  const [closingId, setClosingId] = useState<string | null>(null);

  const visibleTrades = trades.filter((t) =>
    filterStatus === 'ALL' ? true : t.status === filterStatus,
  );

  const openCount = trades.filter((t) => t.status === 'OPEN').length;
  const closedTrades = trades.filter((t) => t.status === 'CLOSED');
  const realizedPnl = closedTrades.reduce((s, t) => s + t.pnl, 0);

  const handleClose = async (t: TradeRecord) => {
    setClosingId(t.id);
    try {
      const exitPrice = currentPrices[t.symbol] ?? t.entryPrice;
      await onCloseTrade(t, exitPrice);
    } finally {
      setClosingId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-slate-200 dark:border-[#2A2E39] pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-white">
            Authorized Trade Ledger & Execution Rationales
          </h1>
          <p className="text-sm text-slate-600 dark:text-[#787B86] mt-1">
            Audit every trade authorized via chat, including prevailing trend, market conditions, and strategic entry reasoning.
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
          <span className="text-slate-600 dark:text-[#B2B5BE]">
            Open: <strong className="text-slate-900 dark:text-white">{openCount}</strong>
          </span>
          <span className="text-slate-600 dark:text-[#B2B5BE]">
            Realized PnL:{' '}
            <strong className={realizedPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
              {realizedPnl >= 0 ? `+$${realizedPnl.toFixed(2)}` : `-$${Math.abs(realizedPnl).toFixed(2)}`}
            </strong>
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#1E222D] border border-slate-200 dark:border-[#2A2E39] rounded-md w-fit">
        {(['ALL', 'OPEN', 'CLOSED'] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setFilterStatus(status)}
            className={`px-3 py-1 text-xs font-medium rounded whitespace-nowrap transition-colors ${
              filterStatus === status
                ? 'bg-[#2962FF] text-white'
                : 'text-slate-600 dark:text-[#B2B5BE] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {status}
          </button>
        ))}
      </div>

      {visibleTrades.length === 0 ? (
        <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-8 text-center text-sm text-slate-500 dark:text-[#787B86]">
          No trades recorded under this filter. Ask the AI Strategist in the Trading Workspace to analyze a setup and explicitly instruct it to execute when ready.
        </div>
      ) : (
        <div className="space-y-3">
          {visibleTrades.map((t) => {
            const livePrice = currentPrices[t.symbol] ?? t.entryPrice;
            const unrealized =
              t.status === 'OPEN'
                ? Number(
                    (
                      (t.side === 'LONG' ? livePrice - t.entryPrice : t.entryPrice - livePrice) *
                      t.quantity
                    ).toFixed(2),
                  )
                : t.pnl;
            const isExpanded = expandedId === t.id;

            return (
              <div
                key={t.id}
                className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md overflow-hidden"
              >
                <div
                  onClick={() => setExpandedId(isExpanded ? null : t.id)}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-[#242936] transition-colors"
                >
                  <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
                    <span
                      className={`font-semibold ${
                        t.side === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {t.side}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusSymbol(t.symbol);
                      }}
                      className="font-semibold text-slate-900 dark:text-white hover:text-[#2962FF]"
                    >
                      {t.symbol}
                    </button>
                    <span className="text-slate-500 dark:text-[#787B86] uppercase">
                      {t.status} · {t.session.replace('_', ' ')} · {t.tradeDate}
                    </span>
                    <span className="text-slate-600 dark:text-[#B2B5BE] font-sans">
                      {t.strategyName}
                    </span>
                  </div>

                  <div className="flex items-center gap-4 font-mono tabular-nums text-xs">
                    <span className="text-slate-600 dark:text-[#B2B5BE]">
                      Entry {t.entryPrice} · SL {t.stopLoss} · TP {t.takeProfit}
                    </span>
                    <span
                      className={`font-semibold ${
                        unrealized >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                      }`}
                    >
                      {unrealized >= 0 ? `+$${unrealized.toFixed(2)}` : `-$${Math.abs(unrealized).toFixed(2)}`}
                    </span>
                    {t.status === 'OPEN' && (
                      <button
                        type="button"
                        disabled={closingId === t.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleClose(t);
                        }}
                        className="px-2.5 py-1 text-xs font-sans font-medium bg-slate-200 dark:bg-[#2A2E39] hover:bg-[#F23645] hover:text-white text-slate-800 dark:text-white rounded whitespace-nowrap transition-colors"
                      >
                        {closingId === t.id ? 'Closing...' : 'Close Position'}
                      </button>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="px-4 py-3 border-t border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#181C27] grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="font-mono uppercase text-[10px] text-[#2962FF] mb-0.5">
                        Why Trade Was Considered
                      </div>
                      <p className="text-slate-700 dark:text-[#D1D4DC] leading-relaxed">
                        {t.rationale.whyConsidered}
                      </p>
                    </div>
                    <div>
                      <div className="font-mono uppercase text-[10px] text-[#2962FF] mb-0.5">
                        Market Conditions
                      </div>
                      <p className="text-slate-700 dark:text-[#D1D4DC] leading-relaxed">
                        {t.rationale.marketConditions}
                      </p>
                    </div>
                    <div>
                      <div className="font-mono uppercase text-[10px] text-[#2962FF] mb-0.5">
                        Prevailing Trend (2M Data)
                      </div>
                      <p className="text-slate-700 dark:text-[#D1D4DC] leading-relaxed">
                        {t.rationale.prevailingTrend}
                      </p>
                    </div>
                    <div>
                      <div className="font-mono uppercase text-[10px] text-[#2962FF] mb-0.5">
                        Strategic Entry Reasoning
                      </div>
                      <p className="text-slate-700 dark:text-[#D1D4DC] leading-relaxed">
                        {t.rationale.entryReasoning}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
