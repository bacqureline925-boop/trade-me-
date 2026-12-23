export type WorkspaceTab = 'workspace' | 'knowledge' | 'backtester' | 'coach' | 'ledger' | 'settings';
export type RightDrawerTab = 'none' | 'watchlist' | 'alerts' | 'order' | 'objects' | 'ai_chat';

interface RightIconRailProps {
  activeTab: WorkspaceTab;
  rightDrawer: RightDrawerTab;
  bottomDockOpen: boolean;
  bottomDockTab: 'pine' | 'screener' | 'tester' | 'trading';
  hasChatMessages: boolean;
  pendingProposalsCount: number;
  alertsActiveCount: number;
  onToggleRightDrawer: (drawer: Exclude<RightDrawerTab, 'none'>) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onToggleBottomDock: (tab: 'pine' | 'screener') => void;
  onOpenHelpProfile: () => void;
}

const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const WatchlistRailIcon = () => (
  <svg {...iconProps}>
    <rect x="4.5" y="4" width="15" height="16" rx="2.5" />
    <line x1="8" y1="9" x2="16" y2="9" />
    <line x1="8" y1="12.5" x2="16" y2="12.5" />
    <line x1="8" y1="16" x2="16" y2="16" />
  </svg>
);

const AlertsClockRailIcon = () => (
  <svg {...iconProps}>
    <circle cx="12" cy="13" r="7" />
    <path d="M5.5 6.5L7.5 4.8" />
    <path d="M18.5 6.5L16.5 4.8" />
    <polyline points="12 9.5 12 13 14.5 13" />
  </svg>
);

const ObjectTreeRailIcon = () => (
  <svg {...iconProps}>
    <polygon points="12 4.5 20 9 12 13.5 4 9 12 4.5" />
    <polyline points="4 13.5 12 18 20 13.5" />
  </svg>
);

const SparkleAiRailIcon = () => (
  <svg {...iconProps}>
    <path d="M12 3.5c.8 4.4 3.1 6.7 7.5 7.5-4.4.8-6.7 3.1-7.5 7.5-.8-4.4-3.1-6.7-7.5-7.5 4.4-.8 6.7-3.1 7.5-7.5z" />
  </svg>
);

const RadarScreenerRailIcon = () => (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="7.5" />
    <circle cx="12" cy="12" r="3.8" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <line x1="12" y1="12" x2="17.2" y2="6.8" />
  </svg>
);

const RadarBacktestRailIcon = () => (
  <svg {...iconProps}>
    <path d="M19.2 10.6A7.5 7.5 0 1 0 10.6 19.3" />
    <path d="M15.6 11.4A3.8 3.8 0 1 0 11.2 15.7" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <line x1="12" y1="12" x2="17.2" y2="6.8" />
    <path d="M13 19.5l3.3-5.2 2.2 2.7 1.3-1.2 1.7 3.7z" />
  </svg>
);

const MountainLedgerRailIcon = () => (
  <svg {...iconProps}>
    <path d="M4 18.5l8-13 8 13" />
    <path d="M7.5 14l3.5-2.5 3.5 3.2 2.8-2.2" />
    <line x1="4" y1="18.5" x2="20" y2="18.5" />
  </svg>
);

const CalendarSessionsRailIcon = () => (
  <svg {...iconProps}>
    <rect x="4.5" y="5.5" width="15" height="14" rx="2" />
    <line x1="8.5" y1="3.8" x2="8.5" y2="6.5" />
    <line x1="15.5" y1="3.8" x2="15.5" y2="6.5" />
    <line x1="4.5" y1="10" x2="19.5" y2="10" />
  </svg>
);

const SignalWavesRailIcon = () => (
  <svg {...iconProps}>
    <circle cx="6.5" cy="17.5" r="1.3" fill="currentColor" stroke="none" />
    <path d="M6.5 12.2a5.3 5.3 0 0 1 5.3 5.3" />
    <path d="M6.5 8a9.5 9.5 0 0 1 9.5 9.5" />
    <path d="M6.5 4.2a13.3 13.3 0 0 1 13.3 13.3" />
  </svg>
);

const BellRailIcon = () => (
  <svg {...iconProps}>
    <path d="M18 16.5H6c1.2-1.2 1.8-2.7 1.8-4.5V10a4.2 4.2 0 1 1 8.4 0v2c0 1.8.6 3.3 1.8 4.5z" />
    <path d="M10.2 18.2a1.8 1.8 0 0 0 3.6 0" />
  </svg>
);

const ChatsRailIcon = () => (
  <svg {...iconProps}>
    <path d="M4 6.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 16 6.5v5.5a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3H5.5A1.5 1.5 0 0 1 4 12V6.5z" />
    <path d="M18.5 8.5H19A1.5 1.5 0 0 1 20.5 10v5a1.5 1.5 0 0 1-1.5 1.5h-.8v2.5l-2.7-2.5H11a1.5 1.5 0 0 1-1.4-1" />
  </svg>
);

const AppsLibraryRailIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="12" r="10.5" className="fill-[#2E323A] dark:fill-[#E0E3EB]" />
    {[7.6, 12, 16.4].map((cy) =>
      [7.6, 12, 16.4].map((cx) => (
        <circle
          key={`${cx}-${cy}`}
          cx={cx}
          cy={cy}
          r="1.35"
          className="fill-white dark:fill-[#1E222D]"
        />
      )),
    )}
  </svg>
);

const HelpQuestionRailIcon = () => (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="8" />
    <path d="M9.6 9.5a2.4 2.4 0 1 1 3.7 2c-.9.6-1.3 1-1.3 2" />
    <circle cx="12" cy="16.4" r="0.9" fill="currentColor" stroke="none" />
  </svg>
);

export function RightIconRail({
  activeTab,
  rightDrawer,
  bottomDockOpen,
  bottomDockTab,
  hasChatMessages,
  pendingProposalsCount,
  alertsActiveCount,
  onToggleRightDrawer,
  onSelectTab,
  onToggleBottomDock,
  onOpenHelpProfile,
}: RightIconRailProps) {
  const railBtn = (active: boolean) =>
    `relative w-9 h-9 rounded-lg flex items-center justify-center transition-colors shrink-0 ${
      active
        ? 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#131722] dark:text-white'
        : 'text-[#131722] dark:text-[#B2B5BE] hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
    }`;

  return (
    <aside
      aria-label="Workspace Tools"
      className="w-11 shrink-0 border-l border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] flex flex-col items-center py-1.5 select-none overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {/* Top Core Group: Watchlist, Alerts, Object Tree */}
      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => onToggleRightDrawer('watchlist')}
          title="Watchlist"
          aria-label="Watchlist"
          className={railBtn(activeTab === 'workspace' && rightDrawer === 'watchlist')}
        >
          <WatchlistRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onToggleRightDrawer('alerts')}
          title={`Alerts (${alertsActiveCount} active)`}
          aria-label="Alerts"
          className={railBtn(activeTab === 'workspace' && rightDrawer === 'alerts')}
        >
          <AlertsClockRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onToggleRightDrawer('objects')}
          title="Object Tree & Active Strategy"
          aria-label="Object Tree"
          className={railBtn(activeTab === 'workspace' && rightDrawer === 'objects')}
        >
          <ObjectTreeRailIcon />
        </button>
      </div>

      {/* Main Middle Group matching reference TradingView rail */}
      <div className="flex flex-col items-center gap-1 mt-4 flex-1">
        <button
          type="button"
          onClick={() => onSelectTab('coach')}
          title="Multi-Agent AI Coach"
          aria-label="AI Coach"
          className={railBtn(activeTab === 'coach')}
        >
          <SparkleAiRailIcon />
          {pendingProposalsCount > 0 && (
            <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onToggleBottomDock('screener')}
          title="Market Screener"
          aria-label="Market Screener"
          className={railBtn(
            activeTab === 'workspace' && bottomDockOpen && bottomDockTab === 'screener',
          )}
        >
          <RadarScreenerRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('backtester')}
          title="2-Month Strategy Backtester"
          aria-label="Strategy Backtester"
          className={railBtn(activeTab === 'backtester')}
        >
          <RadarBacktestRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('ledger')}
          title="Trade Ledger & Analytics"
          aria-label="Trade Ledger"
          className={railBtn(activeTab === 'ledger')}
        >
          <MountainLedgerRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('settings')}
          title="Sessions & Trading Schedule"
          aria-label="Sessions Calendar"
          className={railBtn(activeTab === 'settings')}
        >
          <CalendarSessionsRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onToggleBottomDock('pine')}
          title="Pine Script & Strategy Signals"
          aria-label="Pine Script Editor"
          className={railBtn(
            activeTab === 'workspace' && bottomDockOpen && bottomDockTab === 'pine',
          )}
        >
          <SignalWavesRailIcon />
        </button>

        <button
          type="button"
          onClick={() => onToggleRightDrawer('alerts')}
          title="Notifications & Price Alerts"
          aria-label="Notifications"
          className={railBtn(false)}
        >
          <BellRailIcon />
          {alertsActiveCount > 0 && (
            <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#2962FF]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onToggleRightDrawer('ai_chat')}
          title="AI Strategy Dialogue"
          aria-label="AI Strategy Dialogue"
          className={railBtn(activeTab === 'workspace' && rightDrawer === 'ai_chat')}
        >
          <ChatsRailIcon />
          {hasChatMessages && rightDrawer !== 'ai_chat' && (
            <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#2962FF]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onSelectTab('knowledge')}
          title="Knowledge Library (PDF / Book / YouTube)"
          aria-label="Knowledge Library"
          className={`relative w-9 h-9 rounded-lg flex items-center justify-center transition-transform hover:scale-105 shrink-0 ${
            activeTab === 'knowledge' ? 'ring-2 ring-[#2962FF] ring-offset-1' : ''
          }`}
        >
          <AppsLibraryRailIcon />
        </button>
      </div>

      {/* Bottom Help / Trader Profile */}
      <div className="w-6 border-t border-[#E0E3EB] dark:border-[#2A2E39] my-1.5 shrink-0" />
      <button
        type="button"
        onClick={onOpenHelpProfile}
        title="Trader Profile & Onboarding"
        aria-label="Help and Trader Profile"
        className={railBtn(false)}
      >
        <HelpQuestionRailIcon />
      </button>
    </aside>
  );
}
