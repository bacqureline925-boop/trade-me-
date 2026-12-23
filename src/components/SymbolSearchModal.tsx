import { Check, Loader2, Plus, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { MarketCategory, TradingViewSymbolMeta } from '../types/trading';

interface SymbolSearchModalProps {
  isOpen: boolean;
  symbols: TradingViewSymbolMeta[];
  allowedMarkets?: MarketCategory[];
  activeSymbol: string;
  activeWatchlistName?: string;
  watchlistSymbols: string[];
  onClose: () => void;
  onSelectSymbol: (symbol: string) => void;
  onAddToWatchlist: (symbol: string) => void;
  onRemoveFromWatchlist?: (symbol: string) => void;
  onRegisterDiscoveredSymbols?: (discovered: TradingViewSymbolMeta[]) => void;
}

type SearchFilter = 'all' | 'stock' | 'crypto' | 'forex' | 'metals' | 'futures' | 'index';

export function SymbolSearchModal({
  isOpen,
  symbols,
  allowedMarkets,
  activeSymbol,
  activeWatchlistName,
  watchlistSymbols,
  onClose,
  onSelectSymbol,
  onAddToWatchlist,
  onRemoveFromWatchlist,
  onRegisterDiscoveredSymbols,
}: SymbolSearchModalProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<SearchFilter>('all');
  const [remoteResults, setRemoteResults] = useState<TradingViewSymbolMeta[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const q = query.trim();
    if (q.length < 2) {
      setRemoteResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      const typeParam = typeFilter === 'all' ? '' : `&type=${encodeURIComponent(typeFilter)}`;
      fetch(`/api/datafeed/search?query=${encodeURIComponent(q)}${typeParam}&limit=35`)
        .then((r) => r.json())
        .then((rows) => {
          if (cancelled || !Array.isArray(rows)) return;
          const mapped: TradingViewSymbolMeta[] = rows.map((row: {
            symbol: string;
            ticker?: string;
            description?: string;
            exchange?: string;
            market?: MarketCategory;
            type?: TradingViewSymbolMeta['type'];
            pricescale?: number;
            minmov?: number;
          }) => ({
            symbol: row.symbol,
            ticker: row.ticker || row.symbol,
            name: row.symbol.split(':')[1] || row.symbol,
            description: row.description || row.symbol,
            exchange: row.exchange || 'MARKET',
            market: row.market || 'stocks',
            type: row.type || 'stock',
            session: row.market === 'crypto' ? '24x7' : '0930-1600',
            timezone: row.market === 'crypto' ? 'Etc/UTC' : 'America/New_York',
            pricescale:
              typeof row.pricescale === 'number' && row.pricescale > 0
                ? row.pricescale
                : row.market === 'forex'
                  ? /JPY/i.test(row.symbol)
                    ? 1000
                    : 100000
                  : 100,
            minmov: typeof row.minmov === 'number' && row.minmov > 0 ? row.minmov : 1,
            supported_resolutions: ['15', '60', '240', '1D'],
            has_intraday: true,
            data_status: 'streaming',
            basePrice: 0,
          }));
          setRemoteResults(mapped);
          if (onRegisterDiscoveredSymbols && mapped.length > 0) {
            onRegisterDiscoveredSymbols(mapped);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, query, typeFilter, onRegisterDiscoveredSymbols]);

  const filtered = useMemo(() => {
    const q = query.trim().toUpperCase();
    const marketAllowed = (m: MarketCategory) =>
      !allowedMarkets || allowedMarkets.length === 0 || allowedMarkets.includes(m);
    const local = symbols.filter((s) => {
      if (!marketAllowed(s.market)) return false;
      if (typeFilter !== 'all' && s.type !== typeFilter) return false;
      if (!q) return true;
      return (
        s.symbol.toUpperCase().includes(q) ||
        s.description.toUpperCase().includes(q) ||
        s.exchange.toUpperCase().includes(q)
      );
    });

    if (q.length < 2 || remoteResults.length === 0) return local;
    const merged = [...local];
    const seen = new Set(merged.map((m) => m.symbol));
    for (const r of remoteResults) {
      if (!marketAllowed(r.market)) continue;
      if (!seen.has(r.symbol)) {
        seen.add(r.symbol);
        merged.push(r);
      }
    }
    return merged;
  }, [symbols, remoteResults, query, typeFilter, allowedMarkets]);

  if (!isOpen) return null;

  const hasMarket = (m: MarketCategory) =>
    !allowedMarkets || allowedMarkets.length === 0 || allowedMarkets.includes(m);
  const tabs: Array<{ id: SearchFilter; label: string }> = [
    { id: 'all', label: 'All' },
    ...(hasMarket('forex') ? [{ id: 'forex' as const, label: 'Forex' }] : []),
    ...(hasMarket('metals') ? [{ id: 'metals' as const, label: 'Metals' }] : []),
    ...(hasMarket('crypto') ? [{ id: 'crypto' as const, label: 'Crypto' }] : []),
    ...(hasMarket('stocks') ? [{ id: 'stock' as const, label: 'Stocks' }] : []),
    ...(hasMarket('futures') ? [{ id: 'futures' as const, label: 'Futures' }] : []),
    ...(hasMarket('stocks') ? [{ id: 'index' as const, label: 'Indices' }] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center pt-12 sm:pt-16 px-3 sm:px-4">
      <div className="w-full max-w-2xl bg-white dark:bg-[#1E222D] border border-[#E0E3EB] dark:border-[#2A2E39] rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-[#131722] dark:text-white shrink-0">
              Symbol Search
            </span>
            {activeWatchlistName && (
              <span className="text-[11px] font-medium text-[#787B86] truncate">
                · List: <span className="text-[#2962FF]">{activeWatchlistName}</span>
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#787B86] hover:text-[#131722] dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search Bar */}
        <div className="px-4 py-2.5 border-b border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] flex items-center gap-2.5">
          {searching ? (
            <Loader2 className="w-4 h-4 text-[#2962FF] animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-[#787B86] shrink-0" />
          )}
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Forex, Metals, Crypto, Stocks (e.g. XAUUSD, EURUSD, BTCUSD, NVDA)..."
            className="w-full bg-transparent text-xs text-[#131722] dark:text-white placeholder:text-[#787B86] focus:outline-none"
          />
        </div>

        {/* Category Filter Tabs */}
        <div className="px-4 py-2 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTypeFilter(t.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                typeFilter === t.id
                  ? 'bg-[#2962FF] text-white'
                  : 'text-[#434651] dark:text-[#B2B5BE] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#F0F3FA] dark:divide-[#2A2E39]">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#787B86]">
              {searching
                ? `Searching live exchanges for "${query}"...`
                : `No matching instruments found for "${query}".`}
            </div>
          ) : (
            filtered.map((s) => {
              const isSelected = s.symbol === activeSymbol;
              const inList = watchlistSymbols.includes(s.symbol);
              return (
                <div
                  key={s.symbol}
                  className={`px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3 transition-colors ${
                    isSelected
                      ? 'bg-[#2962FF]/10'
                      : 'hover:bg-[#F8FAFD] dark:hover:bg-[#262B38]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSymbol(s.symbol);
                      onClose();
                    }}
                    className="flex-1 min-w-0 text-left flex items-center gap-2 sm:gap-4"
                  >
                    <span className="w-20 sm:w-28 font-mono text-xs font-semibold text-[#131722] dark:text-white truncate shrink-0">
                      {s.name}
                    </span>
                    <span className="flex-1 text-xs text-[#434651] dark:text-[#B2B5BE] truncate">
                      {s.description}
                    </span>
                    <span className="hidden sm:inline text-[11px] font-mono uppercase text-[#787B86] shrink-0">
                      {s.type} · {s.exchange}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (inList && onRemoveFromWatchlist) onRemoveFromWatchlist(s.symbol);
                      else if (!inList) onAddToWatchlist(s.symbol);
                    }}
                    title={
                      inList
                        ? `Remove from ${activeWatchlistName || 'watchlist'}`
                        : `Add to ${activeWatchlistName || 'watchlist'}`
                    }
                    className={`px-2 py-1 text-[11px] rounded border whitespace-nowrap shrink-0 flex items-center gap-1 transition-colors ${
                      inList
                        ? 'border-[#089981]/40 bg-[#089981]/10 text-[#089981] hover:border-[#F23645]/40 hover:bg-[#F23645]/10 hover:text-[#F23645]'
                        : 'border-[#E0E3EB] dark:border-[#363A45] text-[#131722] dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF]'
                    }`}
                  >
                    {inList ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                    <span className="hidden sm:inline">{inList ? 'In list' : 'Add'}</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
