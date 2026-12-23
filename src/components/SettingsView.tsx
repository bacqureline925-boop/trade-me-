import { CheckCircle2, Globe, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  MarketCategory,
  SessionStatusSnapshot,
  TradingSessionId,
  TradingSettings,
  TradingViewSymbolMeta,
} from '../types/trading';

interface RegionPreset {
  region: string;
  timezone: string;
  defaultSessions: TradingSessionId[];
}

interface SettingsViewProps {
  settings: TradingSettings;
  sessionStatus: SessionStatusSnapshot | null;
  regionPresets: RegionPreset[];
  allSymbols: TradingViewSymbolMeta[];
  activeSymbol: string;
  onSaveSettings: (next: TradingSettings) => Promise<void>;
}

interface ComplianceReport {
  symbol: string;
  allPassed: boolean;
  checks: Array<{ rule: string; passed: boolean; detail: string }>;
}

export function SettingsView({
  settings,
  sessionStatus,
  regionPresets,
  allSymbols,
  activeSymbol,
  onSaveSettings,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<TradingSettings>(settings);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [compliance, setCompliance] = useState<ComplianceReport | null>(null);
  const [checkingDatafeed, setCheckingDatafeed] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const toggleMarket = (market: MarketCategory) => {
    const exists = draft.allowedMarkets.includes(market);
    if (exists && draft.allowedMarkets.length === 1) return;
    setDraft({
      ...draft,
      allowedMarkets: exists
        ? draft.allowedMarkets.filter((m) => m !== market)
        : [...draft.allowedMarkets, market],
    });
  };

  const toggleSession = (sid: TradingSessionId) => {
    const exists = draft.activeSessions.includes(sid);
    if (exists && draft.activeSessions.length === 1) return;
    setDraft({
      ...draft,
      activeSessions: exists
        ? draft.activeSessions.filter((s) => s !== sid)
        : [...draft.activeSessions, sid],
    });
  };

  const toggleAllowedSymbol = (sym: string) => {
    const exists = draft.allowedSymbols.includes(sym);
    setDraft({
      ...draft,
      allowedSymbols: exists
        ? draft.allowedSymbols.filter((s) => s !== sym)
        : [...draft.allowedSymbols, sym],
    });
  };

  const handleRegionChange = (timezone: string) => {
    const found = regionPresets.find((r) => r.timezone === timezone);
    if (!found) return;
    setDraft({
      ...draft,
      region: found.region,
      timezone: found.timezone,
      activeSessions: found.defaultSessions,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSavedNotice(null);
    try {
      await onSaveSettings(draft);
      setSavedNotice('Trading preferences and session schedule updated.');
    } finally {
      setIsSaving(false);
    }
  };

  const runCompliance = async () => {
    setCheckingDatafeed(true);
    try {
      const res = await fetch(
        `/api/datafeed/compliance?symbol=${encodeURIComponent(activeSymbol)}`,
      );
      const data = (await res.json()) as ComplianceReport;
      setCompliance(data);
    } finally {
      setCheckingDatafeed(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-6 max-w-5xl mx-auto space-y-6">
      <div className="border-b border-slate-200 dark:border-[#2A2E39] pb-4">
        <h1 className="text-xl font-semibold text-slate-900 dark:text-white">
          Trading Preferences & Session Schedule
        </h1>
        <p className="text-sm text-slate-600 dark:text-[#787B86] mt-1">
          Configure daily trade limits, allowed markets and instruments, geographical time zone, and Asian/London/New York session enforcement.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Risk & Frequency */}
          <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Execution Limits & Frequency
            </h2>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                Preferred Trading Frequency
              </label>
              <select
                value={draft.tradingFrequency}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    tradingFrequency: e.target.value as TradingSettings['tradingFrequency'],
                  })
                }
                className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
              >
                <option value="scalping">Scalping (High-Frequency Intraday)</option>
                <option value="intraday">Intraday (Session-Based)</option>
                <option value="swing">Swing (Multi-Day Structure)</option>
                <option value="conservative">Conservative (Selective A+ Setups)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  Max Trades Per Day
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={draft.maxTradesPerDay}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      maxTradesPerDay: Math.min(50, Math.max(1, Number(e.target.value))),
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                  Risk Per Trade (%)
                </label>
                <input
                  type="number"
                  min={0.25}
                  max={10}
                  step={0.25}
                  value={draft.riskPerTradePct}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      riskPerTradePct: Math.min(10, Math.max(0.1, Number(e.target.value))),
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                Allowed Asset Markets
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['stocks', 'crypto', 'forex', 'metals', 'futures'] as MarketCategory[]).map((m) => {
                  const active = draft.allowedMarkets.includes(m);
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => toggleMarket(m)}
                      className={`px-3 py-2 text-xs font-medium rounded-md border text-left capitalize transition-colors ${
                        active
                          ? 'border-[#2962FF] bg-[#2962FF]/10 text-[#2962FF]'
                          : 'border-slate-300 dark:border-[#2A2E39] text-slate-600 dark:text-[#787B86]'
                      }`}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Region, Time Zone & Market Sessions */}
          <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#2962FF]" />
                Region, Time Zone & Sessions
              </h2>
              {sessionStatus && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#787B86]">
                  {sessionStatus.localTimeFormatted}
                </span>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                Geographical Region & Time Zone
              </label>
              <select
                value={draft.timezone}
                onChange={(e) => handleRegionChange(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] text-slate-900 dark:text-white focus:outline-none focus:border-[#2962FF]"
              >
                {regionPresets.map((preset) => (
                  <option key={preset.timezone} value={preset.timezone}>
                    {preset.region} ({preset.timezone})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-600 dark:text-[#B2B5BE]">
                Active Session Windows (Converted to {draft.timezone})
              </div>
              <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] rounded-md">
                {(sessionStatus?.windows ?? []).map((w) => {
                  const selected = draft.activeSessions.includes(w.id);
                  return (
                    <label
                      key={w.id}
                      className="flex items-center justify-between px-3 py-2.5 text-xs cursor-pointer hover:bg-slate-50 dark:hover:bg-[#181C27]"
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleSession(w.id)}
                          className="accent-[#2962FF]"
                        />
                        <div>
                          <div className="font-medium text-slate-900 dark:text-white">
                            {w.label}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-[#787B86] tabular-nums">
                            Local: {w.localRange} · {w.utcRange}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-mono uppercase ${
                          w.isActiveNow ? 'text-[#089981]' : 'text-slate-400 dark:text-[#787B86]'
                        }`}
                      >
                        {w.isActiveNow ? 'OPEN NOW' : 'CLOSED'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-[#D1D4DC] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={draft.enforceSessionSchedule}
                onChange={(e) =>
                  setDraft({ ...draft, enforceSessionSchedule: e.target.checked })
                }
                className="accent-[#2962FF]"
              />
              Restrict AI trade executions strictly to selected active market sessions
            </label>
          </div>
        </div>

        {/* Instrument Whitelist */}
        <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Instrument Filter (Optional)
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#787B86]">
                Leave all unselected to trade any instrument within your allowed markets, or pin specific symbols.
              </p>
            </div>
            {draft.allowedSymbols.length > 0 && (
              <button
                type="button"
                onClick={() => setDraft({ ...draft, allowedSymbols: [] })}
                className="text-xs text-[#2962FF] hover:underline"
              >
                Clear Filter ({draft.allowedSymbols.length})
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
            {allSymbols
              .filter((s) => draft.allowedMarkets.includes(s.market))
              .map((s) => {
                const picked = draft.allowedSymbols.includes(s.symbol);
                return (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => toggleAllowedSymbol(s.symbol)}
                    className={`px-2.5 py-1.5 text-xs font-mono rounded border text-left transition-colors ${
                      picked
                        ? 'border-[#2962FF] bg-[#2962FF]/10 text-[#2962FF]'
                        : 'border-slate-200 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE]'
                    }`}
                  >
                    <div className="font-semibold truncate">{s.name}</div>
                    <div className="text-[10px] text-slate-500 dark:text-[#787B86] truncate">
                      {s.exchange}
                    </div>
                  </button>
                );
              })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {savedNotice ? (
            <span className="text-xs text-[#089981] font-medium">{savedNotice}</span>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={isSaving}
            className="px-5 py-2.5 text-sm font-medium bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white rounded-md flex items-center gap-2 transition-colors"
          >
            {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
            Save Trading Settings
          </button>
        </div>
      </form>

      {/* TradingView Datafeed API Compliance Validator */}
      <div className="border border-slate-200 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] rounded-md p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#089981]" />
              TradingView Datafeed API Compliance Check
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#787B86] mt-0.5">
              Verifies UDF / Datafeed contract rules (resolveSymbol sessions, strictly ascending getBars, UTC midnight DWM bars, and no_data guards) for {activeSymbol}.
            </p>
          </div>
          <button
            type="button"
            onClick={runCompliance}
            disabled={checkingDatafeed}
            className="px-3.5 py-2 text-xs font-medium border border-slate-300 dark:border-[#363A45] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] rounded-md whitespace-nowrap shrink-0 flex items-center gap-2 transition-colors"
          >
            {checkingDatafeed && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Run Datafeed Validator
          </button>
        </div>

        {compliance && (
          <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] rounded-md">
            {compliance.checks.map((c) => (
              <div key={c.rule} className="px-3.5 py-2.5 flex items-start gap-2.5 text-xs">
                {c.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#089981] shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-[#F23645] shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-medium text-slate-900 dark:text-white">{c.rule}</div>
                  <div className="text-slate-500 dark:text-[#787B86] font-mono text-[11px]">
                    {c.detail}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
