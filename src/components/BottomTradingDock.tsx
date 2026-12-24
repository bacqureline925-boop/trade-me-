import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Table2,
  Wallet,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  BacktestResult,
  MarketCategory,
  StrategyVisualSpec,
  Timeframe,
  TradeRecord,
  TradingStrategy,
} from '../types/trading';

interface ScreenerRow {
  symbol: string;
  name: string;
  description: string;
  exchange: string;
  market: MarketCategory;
  price: number;
  change2M: number;
  trend: 'Uptrend' | 'Downtrend' | 'Consolidation';
  rsi14: number;
  atrPct: number;
  macdHistogram: number;
  volume: number;
  signalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

interface BottomTradingDockProps {
  isOpen: boolean;
  activeTab: 'pine' | 'screener' | 'tester' | 'trading';
  activeSymbol: string;
  timeframe: Timeframe;
  activeStrategy: TradingStrategy | null;
  latestBacktest: BacktestResult | null;
  trades: TradeRecord[];
  currentPrices: Record<string, number>;
  allowedMarkets?: MarketCategory[];
  onToggleOpen: () => void;
  onChangeTab: (tab: 'pine' | 'screener' | 'tester' | 'trading') => void;
  onSelectSymbol: (symbol: string) => void;
  onCompilePineStrategy: (pineCode: string) => Promise<{ comprehensionSummary?: string } | void>;
  onUpdateStrategyPineMeta?: (
    strategyId: string,
    patch: { pineScript: string; visualSpec?: StrategyVisualSpec; engineType?: TradingStrategy['engineType'] },
  ) => void;
  onOpenFullBacktester: () => void;
  onCloseTrade: (trade: TradeRecord, exitPrice: number) => Promise<void>;
}

const DEFAULT_PINE = `//@version=6
strategy("Pure Price Action Structure & Liquidity", overlay=true, initial_capital=100000, max_boxes_count=20)

swingLen  = input.int(6, "Swing Pivot Length", minval=3, maxval=25)
atrMultSL = input.float(1.5, "Stop Loss (ATR Mult)")
tpRR      = input.float(2.0, "Take Profit (R:R)")

ph = ta.pivothigh(high, swingLen, swingLen)
pl = ta.pivotlow(low, swingLen, swingLen)
var float lastHigh = na
var float lastLow  = na
if not na(ph)
    lastHigh := ph
if not na(pl)
    lastLow := pl

bullSweep = not na(lastLow) and low < lastLow and close > lastLow
bearSweep = not na(lastHigh) and high > lastHigh and close < lastHigh
bullBos   = not na(lastHigh) and ta.crossover(close, lastHigh)
bearBos   = not na(lastLow) and ta.crossunder(close, lastLow)

longCond  = bullSweep or bullBos
shortCond = bearSweep or bearBos
`;

export function BottomTradingDock({
  isOpen,
  activeTab,
  activeSymbol,
  timeframe,
  activeStrategy,
  latestBacktest,
  trades,
  currentPrices,
  allowedMarkets,
  onToggleOpen,
  onChangeTab,
  onSelectSymbol,
  onCompilePineStrategy,
  onUpdateStrategyPineMeta,
  onOpenFullBacktester,
  onCloseTrade,
}: BottomTradingDockProps) {
  const [pineCode, setPineCode] = useState(DEFAULT_PINE);
  const [pineCopied, setPineCopied] = useState(false);
  const [pineStatus, setPineStatus] = useState<string | null>(null);
  const [pineError, setPineError] = useState<string | null>(null);
  const [rectifyNotes, setRectifyNotes] = useState('');
  const [pineBusy, setPineBusy] = useState(false);

  const [screenerRows, setScreenerRows] = useState<ScreenerRow[]>([]);
  const [screenerLoading, setScreenerLoading] = useState(false);
  const [screenerMarketFilter, setScreenerMarketFilter] = useState<'all' | MarketCategory>('all');

  // Auto-sync Pine Editor with activeStrategy's saved Pine Script
  useEffect(() => {
    if (activeStrategy?.pineScript) {
      setPineCode(activeStrategy.pineScript);
      if (activeStrategy.visualSpec?.comprehensionNote) {
        setPineStatus(activeStrategy.visualSpec.comprehensionNote);
      }
    }
  }, [activeStrategy?.id, activeStrategy?.pineScript, activeStrategy?.visualSpec?.comprehensionNote]);

  const openTrades = trades.filter((t) => t.status === 'OPEN');
  const closedPnl = trades
    .filter((t) => t.status === 'CLOSED')
    .reduce((sum, t) => sum + t.pnl, 0);
  const unrealizedPnl = openTrades.reduce((sum, t) => {
    const live = currentPrices[t.symbol] ?? t.entryPrice;
    const diff = t.side === 'LONG' ? live - t.entryPrice : t.entryPrice - live;
    return sum + diff * t.quantity;
  }, 0);

  const loadScreener = async () => {
    setScreenerLoading(true);
    try {
      const res = await fetch(`/api/screener?timeframe=${timeframe}`);
      const json = await res.json();
      if (Array.isArray(json.rows)) setScreenerRows(json.rows);
    } finally {
      setScreenerLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && activeTab === 'screener' && screenerRows.length === 0) {
      loadScreener();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeTab]);

  const handleLoadOrRectifyWithAi = async (useAi: boolean) => {
    if (!activeStrategy) return;
    setPineBusy(true);
    setPineStatus(null);
    setPineError(null);
    try {
      const res = await fetch('/api/pine/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          strategy: { ...activeStrategy, pineScript: pineCode },
          rectificationNotes: rectifyNotes.trim() || undefined,
          symbol: activeSymbol,
          timeframe,
          useAi,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Pine script generation failed.');
      if (json.code) {
        setPineCode(json.code);
        setPineStatus(
          json.comprehensionSummary ||
            `Loaded faithful Pine Script v6 for "${activeStrategy.name}".`,
        );
        if (onUpdateStrategyPineMeta) {
          onUpdateStrategyPineMeta(activeStrategy.id, {
            pineScript: json.code,
            visualSpec: json.visualSpec,
            engineType: json.detectedEngineType,
          });
        }
        setRectifyNotes('');
      }
    } catch (err) {
      setPineError(err instanceof Error ? err.message : 'Pine AI study failed.');
    } finally {
      setPineBusy(false);
    }
  };

  const handleCompile = async () => {
    setPineBusy(true);
    setPineStatus(null);
    setPineError(null);
    try {
      const result = await onCompilePineStrategy(pineCode);
      setPineStatus(
        result && result.comprehensionSummary
          ? `AI Comprehended & Applied: ${result.comprehensionSummary}`
          : 'Compiled Pine Script v6 into active chart indicator & backtest engine.',
      );
    } catch (err) {
      setPineError(err instanceof Error ? err.message : 'Compile failed.');
    } finally {
      setPineBusy(false);
    }
  };

  const filteredScreener = screenerRows.filter((r) => {
    const marketOk = !allowedMarkets || allowedMarkets.length === 0 || allowedMarkets.includes(r.market);
    return marketOk && (screenerMarketFilter === 'all' || r.market === screenerMarketFilter);
  });

  return (
    <div className="border-t border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] shrink-0">
      {/* Dock Tab Strip */}
      <div className="h-9 px-3 flex items-center justify-between border-b border-slate-200 dark:border-[#2A2E39]">
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              ['pine', 'Pine Editor', Code2],
              ['screener', 'Screener', Table2],
              ['tester', 'Strategy Tester', FlaskConical],
              ['trading', `Trading Panel (${openTrades.length})`, Wallet],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = isOpen && activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onChangeTab(id);
                  if (!isOpen) onToggleOpen();
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#2962FF]/15 text-[#2962FF]'
                    : 'text-slate-600 dark:text-[#B2B5BE] hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden md:inline text-[11px] font-mono tabular-nums text-slate-500 dark:text-[#787B86]">
            Paper Equity:{' '}
            <span className="text-slate-900 dark:text-white">
              ${(100000 + closedPnl + unrealizedPnl).toLocaleString(undefined, { maximumFractionDigits: 0 })}
            </span>
          </span>
          <button
            type="button"
            onClick={onToggleOpen}
            className="p-1 rounded text-slate-500 dark:text-[#787B86] hover:text-slate-900 dark:hover:text-white"
            title={isOpen ? 'Collapse bottom panel' : 'Expand bottom panel'}
          >
            {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Expanded Panel Body */}
      {isOpen && (
        <div className="h-52 sm:h-60 max-h-[42vh] overflow-hidden flex flex-col bg-slate-50 dark:bg-[#131722]">
          {activeTab === 'pine' && (
            <div className="h-full flex flex-col p-3 gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-slate-600 dark:text-[#B2B5BE] flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-slate-900 dark:text-white shrink-0">
                    Pine Script v6 Architect
                  </span>
                  {activeStrategy && (
                    <span className="truncate font-mono text-[10.5px] text-[#2962FF]">
                      · {activeStrategy.name} ({activeStrategy.engineType})
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <input
                    type="text"
                    value={rectifyNotes}
                    onChange={(e) => setRectifyNotes(e.target.value)}
                    placeholder="Rectify rules (e.g. pure price action, FVG + sweep)..."
                    className="h-7 w-48 sm:w-64 px-2 text-[11px] rounded border border-slate-300 dark:border-[#363A45] bg-white dark:bg-[#1E222D] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                  />
                  <button
                    type="button"
                    disabled={!activeStrategy || pineBusy}
                    onClick={() => handleLoadOrRectifyWithAi(true)}
                    className="px-2.5 py-1 text-xs rounded border border-[#2962FF]/40 bg-[#2962FF]/10 text-[#2962FF] hover:bg-[#2962FF]/15 flex items-center gap-1 whitespace-nowrap disabled:opacity-45"
                  >
                    {pineBusy ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    AI Study & Rectify Pine
                  </button>
                  <button
                    type="button"
                    disabled={!activeStrategy || pineBusy}
                    onClick={() => handleLoadOrRectifyWithAi(false)}
                    className="px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#363A45] bg-white dark:bg-[#1E222D] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] whitespace-nowrap disabled:opacity-45"
                  >
                    Template
                  </button>
                  <button
                    type="button"
                    disabled={!pineCode.trim()}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(pineCode);
                        setPineCopied(true);
                        setTimeout(() => setPineCopied(false), 1800);
                      } catch {
                        // ignore clipboard permission fallback
                      }
                    }}
                    className="px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#363A45] bg-white dark:bg-[#1E222D] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] flex items-center gap-1 whitespace-nowrap disabled:opacity-45"
                  >
                    {pineCopied ? (
                      <Check className="w-3 h-3 text-[#089981]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {pineCopied ? 'Copied' : 'Copy Pine'}
                  </button>
                  <button
                    type="button"
                    disabled={pineBusy}
                    onClick={handleCompile}
                    className="px-3 py-1 text-xs font-medium rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    {pineBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    Compile & Apply
                  </button>
                </div>
              </div>

              {pineStatus && (
                <div className="text-[11px] px-2.5 py-1 rounded bg-[#089981]/10 border border-[#089981]/30 text-[#089981]">
                  {pineStatus}
                </div>
              )}
              {pineError && (
                <div className="text-[11px] px-2.5 py-1 rounded bg-[#F23645]/10 border border-[#F23645]/30 text-[#F23645]">
                  {pineError}
                </div>
              )}

              <textarea
                value={pineCode}
                onChange={(e) => setPineCode(e.target.value)}
                spellCheck={false}
                className="flex-1 w-full p-2.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] font-mono text-xs text-slate-900 dark:text-[#D1D4DC] focus:outline-none focus:border-[#2962FF] resize-none"
              />
            </div>
          )}

          {activeTab === 'screener' && (
            <div className="h-full flex flex-col">
              <div className="px-3 py-1.5 border-b border-slate-200 dark:border-[#2A2E39] flex items-center justify-between gap-2 bg-white dark:bg-[#1E222D]">
                <div className="flex items-center gap-1.5">
                  {(['all', 'forex', 'metals', 'crypto', 'stocks', 'futures'] as const)
                    .filter((m) => m === 'all' || !allowedMarkets || allowedMarkets.length === 0 || allowedMarkets.includes(m))
                    .map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setScreenerMarketFilter(m)}
                      className={`px-2 py-0.5 text-[11px] rounded capitalize ${
                        screenerMarketFilter === m
                          ? 'bg-[#2962FF] text-white'
                          : 'text-slate-600 dark:text-[#B2B5BE] hover:bg-slate-100 dark:hover:bg-[#2A2E39]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={loadScreener}
                  className="px-2.5 py-1 text-[11px] rounded border border-slate-300 dark:border-[#363A45] text-slate-700 dark:text-[#D1D4DC] flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${screenerLoading ? 'animate-spin' : ''}`} />
                  Scan 2M Data ({timeframe.toUpperCase()})
                </button>
              </div>

              <div className="flex-1 overflow-auto">
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-[#181C27] text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
                    <tr>
                      <th className="px-3 py-1.5">Ticker</th>
                      <th className="px-3 py-1.5">Last</th>
                      <th className="px-3 py-1.5">2M Chg</th>
                      <th className="px-3 py-1.5">Trend</th>
                      <th className="px-3 py-1.5">RSI(14)</th>
                      <th className="px-3 py-1.5">ATR%</th>
                      <th className="px-3 py-1.5">MACD</th>
                      <th className="px-3 py-1.5">Signal Bias</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#2A2E39] font-mono tabular-nums">
                    {filteredScreener.map((r) => (
                      <tr
                        key={r.symbol}
                        onClick={() => onSelectSymbol(r.symbol)}
                        className={`cursor-pointer hover:bg-slate-100 dark:hover:bg-[#262B38] ${
                          r.symbol === activeSymbol ? 'bg-[#2962FF]/10' : ''
                        }`}
                      >
                        <td className="px-3 py-1.5 font-sans">
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">
                            {r.name}
                          </span>{' '}
                          <span className="text-[11px] text-slate-500 dark:text-[#787B86]">
                            {r.exchange}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 text-slate-900 dark:text-white">{r.price}</td>
                        <td
                          className={`px-3 py-1.5 ${
                            r.change2M >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {r.change2M >= 0 ? '+' : ''}
                          {r.change2M}%
                        </td>
                        <td className="px-3 py-1.5 text-slate-700 dark:text-[#D1D4DC]">
                          {r.trend}
                        </td>
                        <td className="px-3 py-1.5 text-slate-700 dark:text-[#D1D4DC]">
                          {r.rsi14}
                        </td>
                        <td className="px-3 py-1.5 text-slate-700 dark:text-[#D1D4DC]">
                          {r.atrPct}%
                        </td>
                        <td
                          className={`px-3 py-1.5 ${
                            r.macdHistogram >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                          }`}
                        >
                          {r.macdHistogram}
                        </td>
                        <td className="px-3 py-1.5">
                          <span
                            className={`px-1.5 py-0.5 text-[10px] rounded ${
                              r.signalBias === 'BULLISH'
                                ? 'bg-[#089981]/15 text-[#089981]'
                                : r.signalBias === 'BEARISH'
                                  ? 'bg-[#F23645]/15 text-[#F23645]'
                                  : 'bg-slate-200 dark:bg-[#2A2E39] text-slate-500'
                            }`}
                          >
                            {r.signalBias}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'tester' && (
            <div className="h-full p-4 flex flex-col justify-between">
              {latestBacktest ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-xs">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {latestBacktest.strategyName}
                      </span>{' '}
                      <span className="font-mono text-slate-500 dark:text-[#787B86]">
                        · {latestBacktest.symbol} ({latestBacktest.timeframe.toUpperCase()})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenFullBacktester}
                      className="px-3 py-1 text-xs rounded bg-[#2962FF] text-white"
                    >
                      Open Full Backtester
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 sm:gap-3 font-mono tabular-nums text-xs">
                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="text-[10px] text-slate-500">NET RETURN</div>
                      <div
                        className={`text-sm font-semibold ${
                          latestBacktest.totalReturnPct >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                        }`}
                      >
                        {latestBacktest.totalReturnPct >= 0 ? '+' : ''}
                        {latestBacktest.totalReturnPct}%
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="text-[10px] text-slate-500">WIN RATE</div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {latestBacktest.winRate}%
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="text-[10px] text-slate-500">PROFIT FACTOR</div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {latestBacktest.profitFactor}
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="text-[10px] text-slate-500">MAX DD</div>
                      <div className="text-sm font-semibold text-[#F23645]">
                        -{latestBacktest.maxDrawdownPct}%
                      </div>
                    </div>
                    <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
                      <div className="text-[10px] text-slate-500">VERDICT</div>
                      <div className="text-sm font-semibold text-[#2962FF]">
                        {latestBacktest.verdict}
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-[#B2B5BE]">
                    {latestBacktest.verdictReason}
                  </p>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-[#787B86]">
                  <Activity className="w-5 h-5 text-[#2962FF]" />
                  <span>No backtest run yet in this session.</span>
                  <button
                    type="button"
                    onClick={onOpenFullBacktester}
                    className="px-3 py-1.5 rounded bg-[#2962FF] text-white"
                  >
                    Run 2-Month Strategy Test
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'trading' && (
            <div className="h-full overflow-auto">
              {openTrades.length === 0 ? (
                <div className="h-full flex items-center justify-center px-4 text-center text-xs text-slate-500 dark:text-[#787B86]">
                  No open paper positions. Use the Order Ticket or ask AI Copilot to execute an authorized trade.
                </div>
              ) : (
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-[#181C27] text-[10px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
                    <tr>
                      <th className="px-3 py-1.5">Symbol</th>
                      <th className="px-3 py-1.5">Side</th>
                      <th className="px-3 py-1.5">Qty</th>
                      <th className="px-3 py-1.5">Entry</th>
                      <th className="px-3 py-1.5">Mark</th>
                      <th className="px-3 py-1.5">SL / TP</th>
                      <th className="px-3 py-1.5">Unrealized</th>
                      <th className="px-3 py-1.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#2A2E39] font-mono tabular-nums">
                    {openTrades.map((t) => {
                      const mark = currentPrices[t.symbol] ?? t.entryPrice;
                      const uPnl = Number(
                        ((t.side === 'LONG' ? mark - t.entryPrice : t.entryPrice - mark) * t.quantity).toFixed(2),
                      );
                      return (
                        <tr key={t.id}>
                          <td className="px-3 py-1.5 font-semibold text-slate-900 dark:text-white">
                            {t.symbol}
                          </td>
                          <td
                            className={`px-3 py-1.5 font-semibold ${
                              t.side === 'LONG' ? 'text-[#089981]' : 'text-[#F23645]'
                            }`}
                          >
                            {t.side}
                          </td>
                          <td className="px-3 py-1.5">{t.quantity}</td>
                          <td className="px-3 py-1.5">{t.entryPrice}</td>
                          <td className="px-3 py-1.5">{mark}</td>
                          <td className="px-3 py-1.5 text-[11px]">
                            <span className="text-[#F23645]">{t.stopLoss}</span> /{' '}
                            <span className="text-[#089981]">{t.takeProfit}</span>
                          </td>
                          <td
                            className={`px-3 py-1.5 font-semibold ${
                              uPnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                            }`}
                          >
                            {uPnl >= 0 ? '+' : ''}${uPnl}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            <button
                              type="button"
                              onClick={() => onCloseTrade(t, mark)}
                              className="px-2 py-0.5 text-[11px] rounded border border-[#F23645]/40 text-[#F23645] hover:bg-[#F23645] hover:text-white"
                            >
                              Close
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
