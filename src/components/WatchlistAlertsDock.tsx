import {
  ArrowUpDown,
  Bell,
  Clock,
  Flag,
  FolderPlus,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  CustomWatchlist,
  MarketAnalysisReport,
  PriceAlert,
  ReplayTrade,
  SessionStatusSnapshot,
  TradingSettings,
  TradingViewSymbolMeta,
} from '../types/trading';

interface WatchlistAlertsDockProps {
  watchlists: CustomWatchlist[];
  activeWatchlistId: string;
  allSymbols: TradingViewSymbolMeta[];
  activeSymbol: string;
  currentPrices: Record<string, number>;
  quotes?: Record<string, { price: number; changePct: number }>;
  sessionStatus: SessionStatusSnapshot | null;
  alerts: PriceAlert[];
  marketAnalysis: MarketAnalysisReport | null;
  settings: TradingSettings;
  tradesTodayCount: number;
  onSelectWatchlist: (id: string) => void;
  onSelectSymbol: (symbol: string) => void;
  onCreateWatchlist: (name: string, category: string) => Promise<void>;
  onRenameWatchlist?: (id: string, name: string) => Promise<void>;
  onDeleteWatchlist: (id: string) => Promise<void>;
  onToggleFlagSymbol: (watchlistId: string, symbol: string) => Promise<void>;
  onRemoveSymbolFromWatchlist: (watchlistId: string, symbol: string) => Promise<void>;
  onOpenSymbolSearch: () => void;
  onCreateAlert: (alert: Omit<PriceAlert, 'id' | 'ownerId' | 'createdAt'>) => Promise<void>;
  onToggleAlertStatus: (id: string, nextStatus: PriceAlert['status']) => Promise<void>;
  onDeleteAlert: (id: string) => Promise<void>;
  onPlacePaperOrder: (order: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    stopLoss: number;
    takeProfit: number;
    riskPct: number;
  }) => Promise<void>;
  replayActive?: boolean;
  replayPrice?: number | null;
  replayEquity?: number;
  fictionalCapital?: number;
  openReplayTrade?: ReplayTrade | null;
  onPlaceReplayOrder?: (order: {
    side: 'LONG' | 'SHORT';
    stopLoss: number;
    takeProfit: number;
    riskPct: number;
  }) => void;
  onCloseReplayTrade?: () => void;
  aiOrderPreview?: {
    side: 'LONG' | 'SHORT';
    stopLoss: string;
    takeProfit: string;
    riskPct: number;
    actionLabel: string;
    focusedControl?: 'buy_btn' | 'sell_btn' | 'submit_order_btn' | null;
  } | null;
  initialTab?: 'watchlist' | 'alerts' | 'order';
  onClose?: () => void;
}

export function WatchlistAlertsDock({
  watchlists,
  activeWatchlistId,
  allSymbols,
  activeSymbol,
  currentPrices,
  quotes = {},
  sessionStatus,
  alerts,
  marketAnalysis,
  settings,
  tradesTodayCount,
  onSelectWatchlist,
  onSelectSymbol,
  onCreateWatchlist,
  onRenameWatchlist,
  onDeleteWatchlist,
  onToggleFlagSymbol,
  onRemoveSymbolFromWatchlist,
  onOpenSymbolSearch,
  onCreateAlert,
  onToggleAlertStatus,
  onDeleteAlert,
  onPlacePaperOrder,
  replayActive = false,
  replayPrice = null,
  replayEquity = 200,
  fictionalCapital = 200,
  openReplayTrade = null,
  onPlaceReplayOrder,
  onCloseReplayTrade,
  aiOrderPreview = null,
  initialTab = 'watchlist',
  onClose,
}: WatchlistAlertsDockProps) {
  const [subTab, setSubTab] = useState<'watchlist' | 'alerts' | 'order'>(initialTab);
  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);
  const [sortBy, setSortBy] = useState<'default' | 'symbol' | 'flagged'>('default');
  const [creatingList, setCreatingList] = useState(false);
  const [renamingList, setRenamingList] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [newListName, setNewListName] = useState('');
  const [newListCategory, setNewListCategory] = useState('Custom');

  // Alert state
  const [alertCondition, setAlertCondition] = useState<PriceAlert['condition']>('crossing_up');
  const [alertValue, setAlertValue] = useState('');
  const [alertNote, setAlertNote] = useState('');

  // Order Ticket state
  const [orderSide, setOrderSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [orderRiskPct, setOrderRiskPct] = useState(settings.riskPerTradePct);
  const [customSl, setCustomSl] = useState('');
  const [customTp, setCustomTp] = useState('');
  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  useEffect(() => {
    if (!aiOrderPreview) return;
    setSubTab('order');
    setOrderSide(aiOrderPreview.side);
    setOrderRiskPct(aiOrderPreview.riskPct);
    setCustomSl(aiOrderPreview.stopLoss);
    setCustomTp(aiOrderPreview.takeProfit);
    setOrderError(null);
  }, [aiOrderPreview]);

  const activeWatchlist =
    watchlists.find((w) => w.id === activeWatchlistId) ?? watchlists[0] ?? null;

  const symbolMap = useMemo(
    () => new Map(allSymbols.map((s) => [s.symbol, s])),
    [allSymbols],
  );

  const displayedSymbols = useMemo(() => {
    if (!activeWatchlist) return [];
    const list = [...activeWatchlist.symbols];
    if (sortBy === 'symbol') list.sort();
    else if (sortBy === 'flagged') {
      list.sort((a, b) => {
        const fa = activeWatchlist.flaggedSymbols.includes(a) ? 0 : 1;
        const fb = activeWatchlist.flaggedSymbols.includes(b) ? 0 : 1;
        return fa - fb;
      });
    }
    return list;
  }, [activeWatchlist, sortBy]);

  const currentPrice =
    replayActive && replayPrice && replayPrice > 0
      ? replayPrice
      : (currentPrices[activeSymbol] ?? marketAnalysis?.currentPrice ?? 0);
  const activeEquity = replayActive ? replayEquity : fictionalCapital;
  const activeMeta = symbolMap.get(activeSymbol);
  const getDecimals = (symName: string, meta?: TradingViewSymbolMeta): number => {
    if (meta?.pricescale && meta.pricescale > 1) {
      return Math.max(0, Math.min(6, Math.round(Math.log10(meta.pricescale))));
    }
    if (symName.startsWith('FX_IDC:')) return symName.includes('JPY') ? 3 : 5;
    if (/XAG|XCU|NG1!/.test(symName)) return 3;
    if (/XRP|DOGE|ADA/.test(symName)) return 4;
    return 2;
  };
  const getSectionLabel = (symName: string, meta?: TradingViewSymbolMeta): string => {
    if (meta?.market === 'forex' || symName.startsWith('FX_IDC:')) return 'FOREX';
    if (meta?.market === 'metals' || symName.startsWith('METALS:') || symName === 'COMEX:GC1!' || symName === 'COMEX:SI1!') return 'METALS';
    if (meta?.market === 'crypto' || symName.startsWith('CRYPTO:')) return 'CRYPTO';
    if (meta?.type === 'index' || meta?.market === 'futures' || symName.startsWith('SP:') || symName.includes('1!')) return 'INDICES & FUTURES';
    return 'STOCKS';
  };
  const groupedSymbols = useMemo(() => {
    if (!activeWatchlist) return [] as Array<{ label: string; items: string[] }>;
    if (sortBy !== 'default') {
      return [{ label: sortBy === 'symbol' ? 'A–Z' : 'FLAGGED', items: displayedSymbols }];
    }
    const order = ['FOREX', 'METALS', 'CRYPTO', 'INDICES & FUTURES', 'STOCKS'];
    const map = new Map<string, string[]>();
    for (const s of displayedSymbols) {
      const lbl = getSectionLabel(s, symbolMap.get(s));
      if (!map.has(lbl)) map.set(lbl, []);
      map.get(lbl)!.push(s);
    }
    const groups = order
      .filter((k) => map.has(k))
      .map((k) => ({ label: k, items: map.get(k)! }));
    return groups.length > 0 ? groups : [{ label: 'SYMBOLS', items: displayedSymbols }];
  }, [activeWatchlist, displayedSymbols, sortBy, symbolMap]);
  const decimals = getDecimals(activeSymbol, activeMeta);
  const atr = Math.max(marketAnalysis?.atr14 || currentPrice * 0.008, currentPrice * 0.004);
  const suggestedSl = Number(
    (orderSide === 'LONG' ? currentPrice - atr * 1.5 : currentPrice + atr * 1.5).toFixed(decimals),
  );
  const suggestedTp = Number(
    (orderSide === 'LONG' ? currentPrice + atr * 3.0 : currentPrice - atr * 3.0).toFixed(decimals),
  );

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim()) return;
    await onCreateWatchlist(newListName.trim(), newListCategory.trim() || 'Custom');
    setNewListName('');
    setCreatingList(false);
    onOpenSymbolSearch();
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWatchlist || !renameValue.trim() || !onRenameWatchlist) return;
    await onRenameWatchlist(activeWatchlist.id, renameValue.trim());
    setRenamingList(false);
    setRenameValue('');
  };

  const handleAlertSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fallbackTarget =
      alertCondition === 'rsi_overbought'
        ? 70
        : alertCondition === 'rsi_oversold'
          ? 30
          : currentPrice;
    const val = Number(alertValue || fallbackTarget);
    if (!Number.isFinite(val)) return;
    await onCreateAlert({
      symbol: activeSymbol,
      condition: alertCondition,
      targetValue: val,
      note: alertNote.trim(),
      status: 'ACTIVE',
    });
    setAlertValue('');
    setAlertNote('');
  };

  const handleOrderSubmit = async () => {
    if (orderSubmitting || currentPrice <= 0) return;
    setOrderError(null);
    const sl = Number(customSl || suggestedSl);
    const tp = Number(customTp || suggestedTp);

    if (replayActive && onPlaceReplayOrder) {
      if (orderSide === 'LONG' && sl >= currentPrice) {
        setOrderError('Stop loss must be below entry price for a LONG order.');
        return;
      }
      if (orderSide === 'SHORT' && sl <= currentPrice) {
        setOrderError('Stop loss must be above entry price for a SHORT order.');
        return;
      }
      onPlaceReplayOrder({
        side: orderSide,
        stopLoss: sl,
        takeProfit: tp,
        riskPct: orderRiskPct,
      });
      setCustomSl('');
      setCustomTp('');
      return;
    }

    setOrderSubmitting(true);
    try {
      await onPlacePaperOrder({
        symbol: activeSymbol,
        side: orderSide,
        stopLoss: sl,
        takeProfit: tp,
        riskPct: orderRiskPct,
      });
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : 'Order blocked.');
    } finally {
      setOrderSubmitting(false);
    }
  };

  return (
    <aside className="flex w-full h-full min-w-0 overflow-hidden flex-col border-l border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D]">
      {/* TradingView Right Dock Tabs + Close */}
      <div className="px-2 py-2 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center gap-1">
        <div className="flex-1 grid grid-cols-3 gap-1">
          {(
            [
              ['watchlist', 'Watchlist'],
              ['alerts', `Alerts (${alerts.filter((a) => a.status === 'ACTIVE').length})`],
              ['order', 'Trade'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-2 py-1 text-[11px] font-medium rounded whitespace-nowrap transition-colors ${
                subTab === id
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:bg-slate-100 dark:hover:bg-[#2A2E39]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="Close Panel"
            className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Session Windows & Live Market Status Strip */}
      <div className="p-3 border-b border-slate-200 dark:border-[#2A2E39] space-y-2">
        <div className="flex items-center justify-between text-[11px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
          <span className="flex items-center gap-1">
            <Clock className="w-3 h-3 text-[#2962FF]" />
            Sessions
          </span>
          <span className="tabular-nums truncate max-w-[140px]" title={sessionStatus?.timezone}>
            {sessionStatus?.localTimeFormatted ||
              sessionStatus?.timezone.split('/')[1]?.replace('_', ' ') ||
              'NY'}
          </span>
        </div>

        {(() => {
          const activeMeta = symbolMap.get(activeSymbol);
          const marketKey = activeMeta?.market || 'forex';
          const mh = sessionStatus?.marketHours?.[marketKey];
          if (!mh) return null;
          const badgeCls =
            mh.state === 'OPEN'
              ? 'bg-[#089981]/12 text-[#089981] border-[#089981]/30'
              : mh.state === 'CLOSED'
                ? 'bg-[#F23645]/12 text-[#F23645] border-[#F23645]/30'
                : 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30';
          const stateLabel =
            mh.state === 'PRE_MARKET'
              ? 'PRE-MKT'
              : mh.state === 'AFTER_HOURS'
                ? 'AFTER-HRS'
                : mh.state;
          return (
            <div className="rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50/80 dark:bg-[#131722]/60 px-2 py-1.5 space-y-0.5">
              <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono">
                <span className="text-slate-700 dark:text-[#D1D4DC] font-medium truncate">
                  {mh.label}
                </span>
                <span className={`px-1.5 py-0.2 rounded border text-[9.5px] font-semibold shrink-0 ${badgeCls}`}>
                  {stateLabel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[9.5px] text-slate-500 dark:text-[#787B86] font-mono truncate">
                <span className="truncate">{mh.nextChangeLabel}</span>
              </div>
            </div>
          );
        })()}

        <div className="space-y-1 text-[11px] font-mono tabular-nums">
          {(sessionStatus?.windows ?? []).map((w) => (
            <div key={w.id} className="flex items-center justify-between">
              <span
                className={
                  w.isSelectedByUser
                    ? 'text-slate-900 dark:text-white font-medium'
                    : 'text-slate-400 dark:text-[#787B86]'
                }
              >
                {w.id === 'asian' ? 'Asian' : w.id === 'london' ? 'London' : 'New York'}{' '}
                <span className="text-[10px] text-slate-400 dark:text-[#787B86]">
                  {w.localRange}
                </span>
              </span>
              <span className={w.isActiveNow ? 'text-[#089981]' : 'text-slate-400 dark:text-[#787B86]'}>
                {w.isActiveNow ? 'OPEN' : 'OFF'}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* SubTab 1: Customizable Categorized Watchlists */}
      {subTab === 'watchlist' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="p-2.5 border-b border-slate-200 dark:border-[#2A2E39] space-y-2">
            <div className="flex items-center gap-1.5">
              <select
                value={activeWatchlist?.id || ''}
                onChange={(e) => onSelectWatchlist(e.target.value)}
                className="flex-1 min-w-0 px-2 py-1 text-xs font-medium rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white"
              >
                {watchlists.map((wl) => (
                  <option key={wl.id} value={wl.id}>
                    {wl.name} ({wl.symbols.length})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={onOpenSymbolSearch}
                title="Add symbol to watchlist"
                className="p-1.5 rounded border border-slate-300 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE] hover:border-[#2962FF] hover:text-[#2962FF]"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setCreatingList((v) => !v)}
                title="Create new watchlist"
                className="p-1.5 rounded border border-slate-300 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE] hover:border-[#2962FF] hover:text-[#2962FF]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            </div>

            {creatingList && (
              <form
                onSubmit={handleCreateList}
                className="p-2 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-1.5"
              >
                <input
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  placeholder="Watchlist name..."
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] text-slate-900 dark:text-white"
                />
                <input
                  value={newListCategory}
                  onChange={(e) => setNewListCategory(e.target.value)}
                  placeholder="Category (e.g. Momentum)"
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] text-slate-900 dark:text-white"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCreatingList(false)}
                    className="px-2 py-1 text-[11px] text-slate-500"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-1 text-[11px] rounded bg-[#2962FF] text-white"
                  >
                    Create
                  </button>
                </div>
              </form>
            )}

            {renamingList && activeWatchlist && (
              <form
                onSubmit={handleRenameSubmit}
                className="flex items-center gap-1.5"
              >
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  placeholder="Rename watchlist..."
                  className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-[#2962FF] bg-white dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-2 py-1 text-[11px] rounded bg-[#2962FF] text-white"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingList(false)}
                  className="px-1.5 py-1 text-[11px] text-slate-500"
                >
                  Cancel
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={onOpenSymbolSearch}
              className="w-full py-1.5 px-2.5 rounded border border-dashed border-[#CBD5E1] dark:border-[#363A45] text-[11px] font-medium text-[#2962FF] hover:bg-[#2962FF]/5 flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Symbol (EURUSD, XAUUSD, BTC...)
            </button>

            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-[#787B86]">
              <span>{activeWatchlist?.category || 'Primary'}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setSortBy((prev) =>
                      prev === 'default' ? 'symbol' : prev === 'symbol' ? 'flagged' : 'default',
                    )
                  }
                  className="flex items-center gap-1 hover:text-[#2962FF]"
                >
                  <ArrowUpDown className="w-3 h-3" />
                  {sortBy === 'default' ? 'Order' : sortBy === 'symbol' ? 'A-Z' : 'Flagged'}
                </button>
                {activeWatchlist && onRenameWatchlist && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameValue(activeWatchlist.name);
                      setRenamingList((v) => !v);
                    }}
                    title="Rename watchlist"
                    className="hover:text-[#2962FF]"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                )}
                {activeWatchlist && watchlists.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeleteWatchlist(activeWatchlist.id)}
                    title="Delete watchlist"
                    className="hover:text-[#F23645]"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Watchlist Symbols with Clean Category Headers */}
          <div className="flex-1 overflow-y-auto">
            {groupedSymbols.map((group) => (
              <div key={group.label}>
                {groupedSymbols.length > 1 && (
                  <div className="sticky top-0 z-10 px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase text-[#787B86] bg-[#F8FAFD] dark:bg-[#181C27] border-y border-[#E0E3EB]/70 dark:border-[#2A2E39]">
                    {group.label}
                  </div>
                )}
                <div className="divide-y divide-slate-100 dark:divide-[#2A2E39]">
                  {group.items.map((symName) => {
                    const meta = symbolMap.get(symName);
                    const selected = symName === activeSymbol;
                    const flagged = activeWatchlist?.flaggedSymbols.includes(symName) ?? false;
                    const q = quotes[symName];
                    const price = q?.price ?? currentPrices[symName];
                    const chg = q?.changePct;
                    const symDecimals = getDecimals(symName, meta);

                    return (
                      <div
                        key={symName}
                        className={`px-2.5 py-1.5 flex items-center justify-between gap-2 group transition-colors ${
                          selected
                            ? 'bg-[#2962FF]/10'
                            : 'hover:bg-slate-50 dark:hover:bg-[#262B38]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            activeWatchlist && onToggleFlagSymbol(activeWatchlist.id, symName)
                          }
                          title={flagged ? 'Unflag symbol' : 'Flag priority symbol'}
                          className={`shrink-0 ${
                            flagged
                              ? 'text-[#F59E0B]'
                              : 'text-slate-300 dark:text-[#363A45] group-hover:text-slate-400'
                          }`}
                        >
                          <Flag className="w-3 h-3" />
                        </button>

                        <button
                          type="button"
                          onClick={() => onSelectSymbol(symName)}
                          className="flex-1 min-w-0 text-left"
                        >
                          <div className="text-xs font-mono font-semibold text-slate-900 dark:text-white truncate">
                            {meta?.name || symName.split(':')[1] || symName}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-[#787B86] truncate">
                            {meta?.exchange || symName.split(':')[0] || ''}
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {price ? (
                            <div className="text-right font-mono tabular-nums">
                              <div className="text-xs text-slate-900 dark:text-[#D1D4DC]">
                                {price.toFixed(symDecimals)}
                              </div>
                              {typeof chg === 'number' && (
                                <div
                                  className={`text-[10px] ${
                                    chg >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                                  }`}
                                >
                                  {chg >= 0 ? '+' : ''}
                                  {chg.toFixed(2)}%
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] font-mono text-[#787B86]">—</span>
                          )}
                          {activeWatchlist && activeWatchlist.symbols.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                onRemoveSymbolFromWatchlist(activeWatchlist.id, symName)
                              }
                              title="Remove from watchlist"
                              className="opacity-70 md:opacity-0 group-hover:opacity-100 text-slate-400 hover:text-[#F23645] transition-opacity"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SubTab 2: Price & Technical Alerts */}
      {subTab === 'alerts' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <form
            onSubmit={handleAlertSubmit}
            className="p-3 border-b border-slate-200 dark:border-[#2A2E39] space-y-2 text-xs"
          >
            <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5 text-[#2962FF]" />
              New Alert · {activeSymbol}
            </div>
            <select
              value={alertCondition}
              onChange={(e) => setAlertCondition(e.target.value as PriceAlert['condition'])}
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white"
            >
              <option value="crossing_up">Price Crossing Up</option>
              <option value="crossing_down">Price Crossing Down</option>
              <option value="rsi_overbought">RSI(14) Overbought (&gt;=)</option>
              <option value="rsi_oversold">RSI(14) Oversold (&lt;=)</option>
            </select>
            <input
              type="number"
              step="any"
              value={alertValue}
              onChange={(e) => setAlertValue(e.target.value)}
              placeholder={
                alertCondition.startsWith('rsi')
                  ? alertCondition === 'rsi_overbought'
                    ? 'Target RSI (70)'
                    : 'Target RSI (30)'
                  : `Target price (${currentPrice || '145.00'})`
              }
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white font-mono tabular-nums"
            />
            <input
              value={alertNote}
              onChange={(e) => setAlertNote(e.target.value)}
              placeholder="Alert note (optional)..."
              className="w-full px-2 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              className="w-full py-1.5 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white font-medium"
            >
              Create Alert
            </button>
          </form>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-[#2A2E39]">
            {alerts.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500 dark:text-[#787B86]">
                No alerts configured. Alerts evaluate against live bars in your workspace.
              </div>
            ) : (
              alerts.map((a) => (
                <div key={a.id} className="p-2.5 space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {a.symbol}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                        a.status === 'TRIGGERED'
                          ? 'bg-[#089981]/15 text-[#089981]'
                          : a.status === 'ACTIVE'
                            ? 'bg-[#2962FF]/15 text-[#2962FF]'
                            : 'bg-slate-200 dark:bg-[#2A2E39] text-slate-500'
                      }`}
                    >
                      {a.status}
                    </span>
                  </div>
                  <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-[#B2B5BE]">
                    {a.condition.replace('_', ' ')} @ {a.targetValue}
                  </div>
                  {a.note && (
                    <div className="text-[11px] text-slate-500 dark:text-[#787B86] truncate">
                      {a.note}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-1.5 pt-1">
                    {a.status !== 'TRIGGERED' && (
                      <button
                        type="button"
                        onClick={() =>
                          onToggleAlertStatus(a.id, a.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE')
                        }
                        className="p-1 text-slate-500 hover:text-[#2962FF]"
                      >
                        {a.status === 'ACTIVE' ? (
                          <Pause className="w-3 h-3" />
                        ) : (
                          <Play className="w-3 h-3" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteAlert(a.id)}
                      className="p-1 text-slate-500 hover:text-[#F23645]"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* SubTab 3: TradingView Paper / Replay Order Ticket */}
      {subTab === 'order' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
          {replayActive && (
            <div className="px-2.5 py-2 rounded-md border border-[#2962FF]/35 bg-[#2962FF]/10 text-[11px] flex items-center justify-between gap-2">
              <span className="font-semibold text-[#2962FF]">Replay Simulation Active</span>
              <span className="font-mono tabular-nums text-[#131722] dark:text-white">
                Bal: ${activeEquity.toFixed(2)}
              </span>
            </div>
          )}

          {aiOrderPreview && (
            <div className="px-2.5 py-2 rounded-md border border-[#2962FF] bg-[#2962FF]/15 text-[11px] font-medium text-[#2962FF]">
              AI Replay Control: {aiOrderPreview.actionLabel}
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="font-mono font-semibold text-slate-900 dark:text-white">
              {activeSymbol}
            </span>
            <span className="font-mono tabular-nums text-slate-600 dark:text-[#B2B5BE]">
              {replayActive ? 'Replay' : 'Last'}: {currentPrice ? currentPrice.toFixed(decimals) : '—'}
            </span>
          </div>

          {replayActive && openReplayTrade && onCloseReplayTrade && (
            <div className="p-2.5 rounded-md border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className={openReplayTrade.side === 'LONG' ? 'text-[#089981] font-semibold' : 'text-[#F23645] font-semibold'}>
                  OPEN {openReplayTrade.side} @ {openReplayTrade.entryPrice}
                </span>
                <span className="text-[#787B86]">SL {openReplayTrade.stopLoss}</span>
              </div>
              <button
                type="button"
                onClick={onCloseReplayTrade}
                className="w-full py-1.5 rounded bg-[#131722] dark:bg-white text-white dark:text-[#131722] font-medium"
              >
                Close Open Replay Position
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setOrderSide('LONG')}
              className={`py-2 rounded font-semibold transition-all ${
                orderSide === 'LONG'
                  ? `bg-[#089981] text-white ${aiOrderPreview?.focusedControl === 'buy_btn' ? 'ring-2 ring-[#2962FF] ring-offset-1 shadow-md scale-[1.02]' : ''}`
                  : 'border border-slate-300 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE]'
              }`}
            >
              BUY / LONG
            </button>
            <button
              type="button"
              onClick={() => setOrderSide('SHORT')}
              className={`py-2 rounded font-semibold transition-all ${
                orderSide === 'SHORT'
                  ? `bg-[#F23645] text-white ${aiOrderPreview?.focusedControl === 'sell_btn' ? 'ring-2 ring-[#2962FF] ring-offset-1 shadow-md scale-[1.02]' : ''}`
                  : 'border border-slate-300 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE]'
              }`}
            >
              SELL / SHORT
            </button>
          </div>

          <div className="space-y-2">
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-[#787B86]">
                Risk per Trade (% of ${activeEquity.toLocaleString(undefined, { maximumFractionDigits: 2 })} {replayActive ? 'Replay' : 'Practice'} Equity)
              </span>
              <input
                type="number"
                step="0.25"
                min={0.1}
                max={20}
                value={orderRiskPct}
                onChange={(e) => setOrderRiskPct(Number(e.target.value) || 1)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] font-mono tabular-nums text-slate-900 dark:text-white"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-[#787B86]">
                Stop Loss (Suggested {suggestedSl})
              </span>
              <input
                type="number"
                step="any"
                value={customSl}
                onChange={(e) => setCustomSl(e.target.value)}
                placeholder={String(suggestedSl)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] font-mono tabular-nums text-[#F23645]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-500 dark:text-[#787B86]">
                Take Profit (Suggested {suggestedTp})
              </span>
              <input
                type="number"
                step="any"
                value={customTp}
                onChange={(e) => setCustomTp(e.target.value)}
                placeholder={String(suggestedTp)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] font-mono tabular-nums text-[#089981]"
              />
            </label>
          </div>

          {orderError && (
            <div className="p-2 rounded bg-[#F23645]/10 border border-[#F23645]/30 text-[11px] text-[#F23645]">
              {orderError}
            </div>
          )}

          <button
            type="button"
            disabled={orderSubmitting || currentPrice <= 0 || (replayActive && Boolean(openReplayTrade))}
            onClick={handleOrderSubmit}
            className={`w-full py-2 rounded font-semibold text-white transition-all disabled:opacity-50 ${
              orderSide === 'LONG'
                ? 'bg-[#089981] hover:bg-[#07806c]'
                : 'bg-[#F23645] hover:bg-[#dc2a39]'
            } ${aiOrderPreview?.focusedControl === 'submit_order_btn' ? 'ring-2 ring-[#2962FF] ring-offset-1 shadow-md scale-[1.01]' : ''}`}
          >
            {orderSubmitting
              ? 'Submitting...'
              : replayActive
                ? openReplayTrade
                  ? 'Close Current Trade First'
                  : `Place Replay ${orderSide} Order`
                : `Place ${orderSide} Market Order`}
          </button>

          <div className="p-2.5 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] space-y-1 text-[11px] text-slate-600 dark:text-[#B2B5BE]">
            <div className="flex items-center gap-1 font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="w-3.5 h-3.5 text-[#2962FF]" />
              Risk Guardrails Active
            </div>
            <div className="font-mono tabular-nums">
              Daily Cap: {tradesTodayCount}/{settings.maxTradesPerDay} · Session Gate:{' '}
              {settings.enforceSessionSchedule ? 'ON' : 'OFF'}
            </div>
            <p className="text-[10px] leading-relaxed text-slate-500 dark:text-[#787B86]">
              Simulated execution uses your chosen fictional balance (${activeEquity.toLocaleString(undefined, { maximumFractionDigits: 2 })}) so you can sharpen your strategy risk-free.
            </p>
          </div>
        </div>
      )}
    </aside>
  );
}
