import { Check, Loader2, LogIn, MapPin, RefreshCw, User as UserIcon, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import type {
  IpLocationInfo,
  MarketCategory,
  TraderProfile,
  TradingFrequency,
  TradingSessionId,
} from '../types/trading';

interface OnboardingModalProps {
  isOpen: boolean;
  user: User | null;
  profile: TraderProfile;
  detectingLocation: boolean;
  onDetectLocation: () => Promise<IpLocationInfo | null>;
  onSignInGoogle: () => Promise<void>;
  onSaveProfile: (next: TraderProfile) => Promise<void>;
  onClose: () => void;
}

const CAPITAL_PRESETS = [50, 100, 200, 500, 1000, 5000, 10000];
const RR_PRESETS = [1.5, 2, 2.5, 3, 4];

const TRADER_TYPES: Array<{ id: TradingFrequency; label: string; hint: string }> = [
  { id: 'scalping', label: 'Scalper', hint: 'Quick entries on 15m / lower structure' },
  { id: 'intraday', label: 'Intraday', hint: 'Closes positions within the same day' },
  { id: 'swing', label: 'Swing', hint: 'Holds multi-day across 4H / Daily swings' },
  { id: 'conservative', label: 'Conservative', hint: 'Select A+ setups, lower frequency' },
];

const MARKET_OPTIONS: Array<{ id: MarketCategory; label: string }> = [
  { id: 'forex', label: 'Forex' },
  { id: 'metals', label: 'Metals' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'futures', label: 'Futures' },
];

const SESSION_OPTIONS: Array<{ id: TradingSessionId; label: string }> = [
  { id: 'asian', label: 'Asian' },
  { id: 'london', label: 'London' },
  { id: 'new_york', label: 'New York' },
];

export function OnboardingModal({
  isOpen,
  user,
  profile,
  detectingLocation,
  onDetectLocation,
  onSignInGoogle,
  onSaveProfile,
  onClose,
}: OnboardingModalProps) {
  const [name, setName] = useState(profile.preferredName || user?.displayName || '');
  const [traderType, setTraderType] = useState<TradingFrequency>(profile.traderType);
  const [tradesPerDay, setTradesPerDay] = useState<number>(profile.tradesPerDay);
  const [targetRr, setTargetRr] = useState<number>(profile.targetRr);
  const [riskPct, setRiskPct] = useState<number>(profile.riskPerTradePct);
  const [capital, setCapital] = useState<number>(profile.fictionalCapital);
  const [markets, setMarkets] = useState<MarketCategory[]>(profile.allowedMarkets);
  const [sessions, setSessions] = useState<TradingSessionId[]>(profile.activeSessions);
  const [location, setLocation] = useState<IpLocationInfo | null>(profile.detectedLocation);
  const [saving, setSaving] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(profile.preferredName || user?.displayName || '');
    setTraderType(profile.traderType);
    setTradesPerDay(profile.tradesPerDay);
    setTargetRr(profile.targetRr);
    setRiskPct(profile.riskPerTradePct);
    setCapital(profile.fictionalCapital);
    setMarkets(profile.allowedMarkets.length ? profile.allowedMarkets : ['forex', 'metals', 'crypto', 'stocks', 'futures']);
    setSessions(profile.activeSessions.length ? profile.activeSessions : ['london', 'new_york']);
    setLocation(profile.detectedLocation);
  }, [isOpen, profile, user?.displayName]);

  if (!isOpen) return null;

  const toggleMarket = (m: MarketCategory) => {
    setMarkets((prev) =>
      prev.includes(m)
        ? prev.length > 1
          ? prev.filter((item) => item !== m)
          : prev
        : [...prev, m],
    );
  };

  const toggleSession = (s: TradingSessionId) => {
    setSessions((prev) =>
      prev.includes(s)
        ? prev.length > 1
          ? prev.filter((item) => item !== s)
          : prev
        : [...prev, s],
    );
  };

  const handleGoogleLogin = async () => {
    setSigningIn(true);
    try {
      await onSignInGoogle();
    } finally {
      setSigningIn(false);
    }
  };

  const handleDetect = async () => {
    const loc = await onDetectLocation();
    if (loc) setLocation(loc);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveProfile({
        preferredName: name.trim() || user?.displayName || '',
        traderType,
        tradesPerDay: Math.max(1, Math.min(30, Number(tradesPerDay) || 3)),
        targetRr: Math.max(0.5, Math.min(15, Number(targetRr) || 2)),
        riskPerTradePct: Math.max(0.1, Math.min(20, Number(riskPct) || 1)),
        fictionalCapital: Math.max(10, Number(capital) || 200),
        allowedMarkets: markets,
        activeSessions: sessions,
        detectedLocation: location,
        onboardingCompleted: true,
        updatedAt: new Date().toISOString(),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const locLabel = location
    ? [location.city, location.region, location.country].filter(Boolean).join(', ')
    : 'Not detected yet';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-xl border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E0E3EB] dark:border-[#2A2E39] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-[16px] font-semibold text-[#131722] dark:text-white tracking-tight">
              Set Up Your Trading Profile
            </h2>
            <p className="text-[12px] text-[#787B86] mt-0.5">
              Personalize your AI assistant, session timezone, risk targets, and practice balance.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close onboarding"
            className="p-1.5 rounded-md text-[#787B86] hover:text-[#131722] dark:hover:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {/* Google Account & Identity */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Your Name (AI uses this to address you)
              </label>
              <div className="relative">
                <UserIcon className="w-3.5 h-3.5 text-[#787B86] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Enter your name..."
                  className="w-full h-9 pl-8 pr-3 rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
            </div>

            <div>
              {user ? (
                <div className="h-9 px-3 rounded-lg border border-[#089981]/35 bg-[#089981]/10 flex items-center justify-between gap-2 text-[12px]">
                  <span className="truncate font-medium text-[#089981]">
                    {user.email || user.displayName}
                  </span>
                  <Check className="w-4 h-4 text-[#089981] shrink-0" />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={signingIn}
                  className="w-full h-9 px-3 rounded-lg border border-[#E0E3EB] dark:border-[#363A45] bg-white dark:bg-[#131722] hover:border-[#2962FF] text-[#131722] dark:text-white font-medium flex items-center justify-center gap-2 transition-colors"
                >
                  {signingIn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5 text-[#2962FF]" />
                  )}
                  Continue with Google / Gmail
                </button>
              )}
            </div>
          </div>

          {/* Detected IP Location */}
          <div className="rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <MapPin className="w-4 h-4 text-[#2962FF] mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium text-[#131722] dark:text-white truncate">
                  {locLabel}
                </div>
                <div className="text-[11px] font-mono text-[#787B86] truncate">
                  {location
                    ? `IP ${location.ip} · ${location.timezone}`
                    : 'Detect your actual city, country, and timezone via IP'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDetect}
              disabled={detectingLocation}
              className="h-8 px-3 rounded-md border border-[#E0E3EB] dark:border-[#363A45] bg-white dark:bg-[#1E222D] text-[#131722] dark:text-white hover:border-[#2962FF] font-medium flex items-center gap-1.5 shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${detectingLocation ? 'animate-spin text-[#2962FF]' : ''}`} />
              {detectingLocation ? 'Detecting...' : 'Detect IP Location'}
            </button>
          </div>

          {/* Type of Trader */}
          <div className="space-y-2">
            <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
              What type of trader are you?
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TRADER_TYPES.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTraderType(opt.id)}
                  className={`p-2.5 rounded-lg border text-left transition-colors ${
                    traderType === opt.id
                      ? 'border-[#2962FF] bg-[#2962FF]/10 text-[#131722] dark:text-white'
                      : 'border-[#E0E3EB] dark:border-[#2A2E39] hover:border-[#787B86] text-[#434651] dark:text-[#B2B5BE]'
                  }`}
                >
                  <div className="font-semibold text-[12px]">{opt.label}</div>
                  <div className="text-[10px] text-[#787B86] leading-snug mt-0.5">{opt.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Trades per day, R:R, Risk % */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Trades per day
              </label>
              <input
                type="number"
                min={1}
                max={30}
                value={tradesPerDay}
                onChange={(e) => setTradesPerDay(Number(e.target.value))}
                className="w-full h-9 px-3 rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] font-mono tabular-nums text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Preferred Risk : Reward
              </label>
              <div className="flex items-center gap-1">
                <span className="text-[#787B86] font-mono">1:</span>
                <input
                  type="number"
                  step="0.25"
                  min={0.5}
                  max={15}
                  value={targetRr}
                  onChange={(e) => setTargetRr(Number(e.target.value))}
                  className="w-full h-9 px-2.5 rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] font-mono tabular-nums text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
                />
              </div>
              <div className="flex flex-wrap gap-1 pt-0.5">
                {RR_PRESETS.map((rr) => (
                  <button
                    key={rr}
                    type="button"
                    onClick={() => setTargetRr(rr)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                      targetRr === rr
                        ? 'bg-[#2962FF] text-white'
                        : 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#787B86] hover:text-[#131722] dark:hover:text-white'
                    }`}
                  >
                    1:{rr}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Risk per trade (%)
              </label>
              <input
                type="number"
                step="0.25"
                min={0.1}
                max={20}
                value={riskPct}
                onChange={(e) => setRiskPct(Number(e.target.value))}
                className="w-full h-9 px-3 rounded-lg border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] font-mono tabular-nums text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
              />
            </div>
          </div>

          {/* Fictional Starting Balance */}
          <div className="space-y-2">
            <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
              Practice / Backtesting Starting Balance (USD)
            </label>
            <div className="flex flex-wrap gap-1.5">
              {CAPITAL_PRESETS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setCapital(amt)}
                  className={`px-2.5 py-1.5 rounded-md font-mono text-[11px] font-medium border transition-colors ${
                    capital === amt
                      ? 'border-[#2962FF] bg-[#2962FF] text-white'
                      : 'border-[#E0E3EB] dark:border-[#2A2E39] text-[#131722] dark:text-[#D1D4DC] hover:border-[#2962FF]'
                  }`}
                >
                  ${amt.toLocaleString()}
                </button>
              ))}
              <input
                type="number"
                min={10}
                step="10"
                value={capital}
                onChange={(e) => setCapital(Number(e.target.value))}
                placeholder="Custom $"
                className="w-28 h-8 px-2.5 rounded-md border border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#131722] font-mono tabular-nums text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
              />
            </div>
          </div>

          {/* Markets & Sessions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Markets you trade
              </label>
              <div className="flex flex-wrap gap-1.5">
                {MARKET_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => toggleMarket(m.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                      markets.includes(m.id)
                        ? 'border-[#2962FF] bg-[#2962FF]/10 text-[#2962FF]'
                        : 'border-[#E0E3EB] dark:border-[#2A2E39] text-[#787B86]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-[#131722] dark:text-[#D1D4DC]">
                Preferred sessions
              </label>
              <div className="flex flex-wrap gap-1.5">
                {SESSION_OPTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSession(s.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                      sessions.includes(s.id)
                        ? 'border-[#089981] bg-[#089981]/10 text-[#089981]'
                        : 'border-[#E0E3EB] dark:border-[#2A2E39] text-[#787B86]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E0E3EB] dark:border-[#2A2E39] bg-[#F8FAFD] dark:bg-[#181C27] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-medium text-[#787B86] hover:text-[#131722] dark:hover:text-white"
          >
            Skip for now
          </button>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-5 rounded-lg bg-[#2962FF] hover:bg-[#1E53E5] text-white text-xs font-semibold flex items-center gap-2 disabled:opacity-60 transition-colors"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Save Profile & Start
          </button>
        </div>
      </form>
    </div>
  );
}
