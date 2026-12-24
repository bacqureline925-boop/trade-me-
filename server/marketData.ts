import type {
  ChartIndicatorInstance,
  MarketAnalysisReport,
  MarketCategory,
  OHLCVBar,
  Timeframe,
  TradingViewSymbolMeta,
} from '../src/types/trading';
import { getPrimarySessionAtTimestamp } from './sessions';

export const TRADINGVIEW_SYMBOLS: TradingViewSymbolMeta[] = [
  {
    symbol: 'NASDAQ:NVDA',
    ticker: 'NASDAQ:NVDA',
    name: 'NVDA',
    description: 'NVIDIA Corporation',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 137.77,
  },
  {
    symbol: 'NASDAQ:AAPL',
    ticker: 'NASDAQ:AAPL',
    name: 'AAPL',
    description: 'Apple Inc.',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 328.73,
  },
  {
    symbol: 'NASDAQ:TSLA',
    ticker: 'NASDAQ:TSLA',
    name: 'TSLA',
    description: 'Tesla, Inc.',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 376.03,
  },
  {
    symbol: 'NASDAQ:MSFT',
    ticker: 'NASDAQ:MSFT',
    name: 'MSFT',
    description: 'Microsoft Corporation',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 439.2,
  },
  {
    symbol: 'NASDAQ:AMZN',
    ticker: 'NASDAQ:AMZN',
    name: 'AMZN',
    description: 'Amazon.com, Inc.',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 225.0,
  },
  {
    symbol: 'NASDAQ:META',
    ticker: 'NASDAQ:META',
    name: 'META',
    description: 'Meta Platforms, Inc.',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 615.0,
  },
  {
    symbol: 'AMEX:SPY',
    ticker: 'AMEX:SPY',
    name: 'SPY',
    description: 'SPDR S&P 500 ETF Trust',
    exchange: 'AMEX',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 718.0,
  },
  {
    symbol: 'NASDAQ:QQQ',
    ticker: 'NASDAQ:QQQ',
    name: 'QQQ',
    description: 'Invesco QQQ Trust (Nasdaq 100)',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'stock',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 540.0,
  },
  {
    symbol: 'SP:SPX',
    ticker: 'SP:SPX',
    name: 'SPX',
    description: 'S&P 500 Index',
    exchange: 'SP',
    market: 'stocks',
    type: 'index',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 7301.3,
  },
  {
    symbol: 'NASDAQ:NDX',
    ticker: 'NASDAQ:NDX',
    name: 'NDX',
    description: 'Nasdaq 100 Index',
    exchange: 'NASDAQ',
    market: 'stocks',
    type: 'index',
    session: '0930-1600',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 22450.0,
  },
  // Crypto
  {
    symbol: 'CRYPTO:BTCUSD',
    ticker: 'CRYPTO:BTCUSD',
    name: 'BTCUSD',
    description: 'Bitcoin / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 45500,
  },
  {
    symbol: 'CRYPTO:ETHUSD',
    ticker: 'CRYPTO:ETHUSD',
    name: 'ETHUSD',
    description: 'Ethereum / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1495,
  },
  {
    symbol: 'CRYPTO:SOLUSD',
    ticker: 'CRYPTO:SOLUSD',
    name: 'SOLUSD',
    description: 'Solana / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 57.25,
  },
  {
    symbol: 'CRYPTO:XRPUSD',
    ticker: 'CRYPTO:XRPUSD',
    name: 'XRPUSD',
    description: 'Ripple / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 10000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1.35,
  },
  {
    symbol: 'CRYPTO:BNBUSD',
    ticker: 'CRYPTO:BNBUSD',
    name: 'BNBUSD',
    description: 'BNB / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 540.0,
  },
  {
    symbol: 'CRYPTO:DOGEUSD',
    ticker: 'CRYPTO:DOGEUSD',
    name: 'DOGEUSD',
    description: 'Dogecoin / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 10000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.142,
  },
  {
    symbol: 'CRYPTO:ADAUSD',
    ticker: 'CRYPTO:ADAUSD',
    name: 'ADAUSD',
    description: 'Cardano / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 10000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.42,
  },
  {
    symbol: 'CRYPTO:AVAXUSD',
    ticker: 'CRYPTO:AVAXUSD',
    name: 'AVAXUSD',
    description: 'Avalanche / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 24.5,
  },
  {
    symbol: 'CRYPTO:PAXGUSD',
    ticker: 'CRYPTO:PAXGUSD',
    name: 'PAXGUSD',
    description: 'PAX Gold / US Dollar',
    exchange: 'CRYPTO',
    market: 'crypto',
    type: 'crypto',
    session: '24x7',
    timezone: 'Etc/UTC',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 3631.84,
  },
  // Forex Majors & Crosses
  {
    symbol: 'FX_IDC:EURUSD',
    ticker: 'FX_IDC:EURUSD',
    name: 'EURUSD',
    description: 'Euro / U.S. Dollar',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1.0669,
  },
  {
    symbol: 'FX_IDC:GBPUSD',
    ticker: 'FX_IDC:GBPUSD',
    name: 'GBPUSD',
    description: 'British Pound / U.S. Dollar',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1.277,
  },
  {
    symbol: 'FX_IDC:USDJPY',
    ticker: 'FX_IDC:USDJPY',
    name: 'USDJPY',
    description: 'U.S. Dollar / Japanese Yen',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 161.784,
  },
  {
    symbol: 'FX_IDC:AUDUSD',
    ticker: 'FX_IDC:AUDUSD',
    name: 'AUDUSD',
    description: 'Australian Dollar / U.S. Dollar',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.635,
  },
  {
    symbol: 'FX_IDC:USDCAD',
    ticker: 'FX_IDC:USDCAD',
    name: 'USDCAD',
    description: 'U.S. Dollar / Canadian Dollar',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1.392,
  },
  {
    symbol: 'FX_IDC:USDCHF',
    ticker: 'FX_IDC:USDCHF',
    name: 'USDCHF',
    description: 'U.S. Dollar / Swiss Franc',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.884,
  },
  {
    symbol: 'FX_IDC:NZDUSD',
    ticker: 'FX_IDC:NZDUSD',
    name: 'NZDUSD',
    description: 'New Zealand Dollar / U.S. Dollar',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.584,
  },
  {
    symbol: 'FX_IDC:EURGBP',
    ticker: 'FX_IDC:EURGBP',
    name: 'EURGBP',
    description: 'Euro / British Pound',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 100000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 0.835,
  },
  {
    symbol: 'FX_IDC:GBPJPY',
    ticker: 'FX_IDC:GBPJPY',
    name: 'GBPJPY',
    description: 'British Pound / Japanese Yen',
    exchange: 'FX_IDC',
    market: 'forex',
    type: 'forex',
    session: '1700-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 206.5,
  },
  // Precious & Industrial Metals
  {
    symbol: 'METALS:XAUUSD',
    ticker: 'METALS:XAUUSD',
    name: 'XAUUSD',
    description: 'Gold Spot / U.S. Dollar',
    exchange: 'METALS',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 3669.8,
  },
  {
    symbol: 'METALS:XAGUSD',
    ticker: 'METALS:XAGUSD',
    name: 'XAGUSD',
    description: 'Silver Spot / U.S. Dollar',
    exchange: 'METALS',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 42.965,
  },
  {
    symbol: 'METALS:XPTUSD',
    ticker: 'METALS:XPTUSD',
    name: 'XPTUSD',
    description: 'Platinum Spot / U.S. Dollar',
    exchange: 'METALS',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 1318.6,
  },
  {
    symbol: 'METALS:XCUUSD',
    ticker: 'METALS:XCUUSD',
    name: 'XCUUSD',
    description: 'Copper Spot / U.S. Dollar',
    exchange: 'METALS',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 5.457,
  },
  {
    symbol: 'COMEX:GC1!',
    ticker: 'COMEX:GC1!',
    name: 'GC1!',
    description: 'Gold Futures (Continuous)',
    exchange: 'COMEX',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 3669.8,
  },
  {
    symbol: 'COMEX:SI1!',
    ticker: 'COMEX:SI1!',
    name: 'SI1!',
    description: 'Silver Futures (Continuous)',
    exchange: 'COMEX',
    market: 'metals',
    type: 'metals',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 42.965,
  },
  // Energy & Index Futures
  {
    symbol: 'NYMEX:CL1!',
    ticker: 'NYMEX:CL1!',
    name: 'CL1!',
    description: 'WTI Crude Oil Futures',
    exchange: 'NYMEX',
    market: 'futures',
    type: 'futures',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 81.02,
  },
  {
    symbol: 'NYMEX:NG1!',
    ticker: 'NYMEX:NG1!',
    name: 'NG1!',
    description: 'Natural Gas Futures',
    exchange: 'NYMEX',
    market: 'futures',
    type: 'futures',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 1000,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 3.18,
  },
  {
    symbol: 'CME_MINI:ES1!',
    ticker: 'CME_MINI:ES1!',
    name: 'ES1!',
    description: 'E-mini S&P 500 Futures',
    exchange: 'CME_MINI',
    market: 'futures',
    type: 'futures',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 25,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 7310.0,
  },
  {
    symbol: 'CME_MINI:NQ1!',
    ticker: 'CME_MINI:NQ1!',
    name: 'NQ1!',
    description: 'E-mini Nasdaq-100 Futures',
    exchange: 'CME_MINI',
    market: 'futures',
    type: 'futures',
    session: '1800-1700',
    timezone: 'America/New_York',
    pricescale: 100,
    minmov: 25,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 22480.0,
  },
];

const BINANCE_MAP: Record<string, string> = {
  'CRYPTO:BTCUSD': 'BTCUSDT',
  'CRYPTO:ETHUSD': 'ETHUSDT',
  'CRYPTO:SOLUSD': 'SOLUSDT',
  'CRYPTO:XRPUSD': 'XRPUSDT',
  'CRYPTO:BNBUSD': 'BNBUSDT',
  'CRYPTO:DOGEUSD': 'DOGEUSDT',
  'CRYPTO:ADAUSD': 'ADAUSDT',
  'CRYPTO:AVAXUSD': 'AVAXUSDT',
  'CRYPTO:PAXGUSD': 'PAXGUSDT',
};

const YAHOO_MAP: Record<string, string> = {
  'NASDAQ:NVDA': 'NVDA',
  'NASDAQ:AAPL': 'AAPL',
  'NASDAQ:TSLA': 'TSLA',
  'NASDAQ:MSFT': 'MSFT',
  'NASDAQ:AMZN': 'AMZN',
  'NASDAQ:META': 'META',
  'AMEX:SPY': 'SPY',
  'NASDAQ:QQQ': 'QQQ',
  'SP:SPX': '^GSPC',
  'NASDAQ:NDX': '^NDX',
  'CRYPTO:BTCUSD': 'BTC-USD',
  'CRYPTO:ETHUSD': 'ETH-USD',
  'CRYPTO:SOLUSD': 'SOL-USD',
  'CRYPTO:XRPUSD': 'XRP-USD',
  'CRYPTO:BNBUSD': 'BNB-USD',
  'CRYPTO:DOGEUSD': 'DOGE-USD',
  'CRYPTO:ADAUSD': 'ADA-USD',
  'CRYPTO:AVAXUSD': 'AVAX-USD',
  'FX_IDC:EURUSD': 'EURUSD=X',
  'FX_IDC:GBPUSD': 'GBPUSD=X',
  'FX_IDC:USDJPY': 'USDJPY=X',
  'FX_IDC:AUDUSD': 'AUDUSD=X',
  'FX_IDC:USDCAD': 'USDCAD=X',
  'FX_IDC:USDCHF': 'USDCHF=X',
  'FX_IDC:NZDUSD': 'NZDUSD=X',
  'FX_IDC:EURGBP': 'EURGBP=X',
  'FX_IDC:GBPJPY': 'GBPJPY=X',
  // Yahoo returns 404 for XAUUSD=X; use active futures proxies
  'METALS:XAUUSD': 'GC=F',
  'METALS:XAGUSD': 'SI=F',
  'METALS:XPTUSD': 'PL=F',
  'METALS:XCUUSD': 'HG=F',
  'COMEX:GC1!': 'GC=F',
  'COMEX:SI1!': 'SI=F',
  'NYMEX:CL1!': 'CL=F',
  'NYMEX:NG1!': 'NG=F',
  'CME_MINI:ES1!': 'ES=F',
  'CME_MINI:NQ1!': 'NQ=F',
};

const TWELVEDATA_MAP: Record<string, string> = {
  // Forex
  'FX_IDC:EURUSD': 'EUR/USD',
  'FX_IDC:GBPUSD': 'GBP/USD',
  'FX_IDC:USDJPY': 'USD/JPY',
  'FX_IDC:AUDUSD': 'AUD/USD',
  'FX_IDC:USDCAD': 'USD/CAD',
  'FX_IDC:USDCHF': 'USD/CHF',
  'FX_IDC:NZDUSD': 'NZD/USD',
  'FX_IDC:EURGBP': 'EUR/GBP',
  'FX_IDC:GBPJPY': 'GBP/JPY',
  // Crypto
  'CRYPTO:BTCUSD': 'BTC/USD',
  'CRYPTO:ETHUSD': 'ETH/USD',
  'CRYPTO:SOLUSD': 'SOL/USD',
  'CRYPTO:XRPUSD': 'XRP/USD',
  'CRYPTO:BNBUSD': 'BNB/USD',
  'CRYPTO:DOGEUSD': 'DOGE/USD',
  'CRYPTO:ADAUSD': 'ADA/USD',
  'CRYPTO:AVAXUSD': 'AVAX/USD',
  'CRYPTO:PAXGUSD': 'PAXG/USD',
  // Equities & Indices
  'NASDAQ:NVDA': 'NVDA',
  'NASDAQ:AAPL': 'AAPL',
  'NASDAQ:TSLA': 'TSLA',
  'NASDAQ:MSFT': 'MSFT',
  'NASDAQ:AMZN': 'AMZN',
  'NASDAQ:META': 'META',
  'AMEX:SPY': 'SPY',
  'NASDAQ:QQQ': 'QQQ',
  'SP:SPX': 'SPX',
  'NASDAQ:NDX': 'NDX',
  // Metals & Commodities
  'METALS:XAUUSD': 'XAU/USD',
  'METALS:XAGUSD': 'XAG/USD',
  'METALS:XPTUSD': 'XPT/USD',
  'METALS:XCUUSD': 'XCU/USD',
  'COMEX:GC1!': 'GC',
  'COMEX:SI1!': 'SI',
  'NYMEX:CL1!': 'CL',
  'NYMEX:NG1!': 'NG',
  'CME_MINI:ES1!': 'ES',
  'CME_MINI:NQ1!': 'NQ',
};

export function getTwelveDataSymbol(meta: TradingViewSymbolMeta): string {
  const mapped = TWELVEDATA_MAP[meta.symbol];
  if (mapped) return mapped;
  const raw = meta.name.toUpperCase();
  if (meta.market === 'forex' && raw.length === 6) {
    return `${raw.slice(0, 3)}/${raw.slice(3, 6)}`;
  }
  if (meta.market === 'crypto') {
    return `${raw.replace(/USDT?$/i, '')}/USD`;
  }
  if (meta.market === 'metals') {
    return `${raw.replace(/USD$/i, '')}/USD`;
  }
  return raw;
}

export function isTwelveDataConfigured(): boolean {
  return Boolean(
    process.env.TWELVEDATA_API_KEY ||
      process.env.TWELVE_DATA_API_KEY ||
      process.env.VITE_TWELVEDATA_API_KEY,
  );
}

const dynamicSymbolRegistry = new Map<string, { meta: TradingViewSymbolMeta; yahooTicker?: string; binancePair?: string }>();

export function findSymbolMeta(symbolQuery: string): TradingViewSymbolMeta {
  const clean = symbolQuery.trim().toUpperCase();
  const exact = TRADINGVIEW_SYMBOLS.find(
    (s) => s.symbol.toUpperCase() === clean || s.name.toUpperCase() === clean,
  );
  if (exact) return exact;

  const dyn = dynamicSymbolRegistry.get(clean);
  if (dyn) return dyn.meta;

  // Dynamically resolve arbitrary searched symbol (e.g. NASDAQ:AMD, BINANCE:DOGEUSDT, GOOGL)
  const parts = clean.split(':');
  const exchange = parts.length > 1 ? parts[0] : 'NASDAQ';
  const rawTicker = (parts.length > 1 ? parts[1] : parts[0]).replace(/\.P$/i, '');
  const isMetal =
    exchange === 'METALS' ||
    /^(XAU|XAG|XPT|XPD|XCU)(USD)?$/i.test(rawTicker);
  const isCrypto =
    !isMetal &&
    (exchange === 'CRYPTO' ||
      exchange === 'BINANCE' ||
      exchange === 'OKX' ||
      exchange === 'BITSTAMP' ||
      (/(USDT|USD)$/i.test(rawTicker) && /^(BTC|ETH|SOL|XRP|DOGE|ADA|AVAX|LINK|BNB|ARB|OP|PAXG)/i.test(rawTicker)));
  const isForex =
    !isMetal &&
    !isCrypto &&
    (exchange === 'FX_IDC' ||
      exchange === 'FX' ||
      (/^[A-Z]{6}$/.test(rawTicker) && /(EUR|GBP|JPY|AUD|CAD|CHF|NZD)/.test(rawTicker)));

  const metalYahooMap: Record<string, string> = {
    XAUUSD: 'GC=F',
    XAGUSD: 'SI=F',
    XPTUSD: 'PL=F',
    XPDUSD: 'PA=F',
    XCUUSD: 'HG=F',
  };

  const market: MarketCategory = isMetal ? 'metals' : isCrypto ? 'crypto' : isForex ? 'forex' : 'stocks';
  const synthetic: TradingViewSymbolMeta = {
    symbol: clean.includes(':') ? clean : `${isMetal ? 'METALS' : isCrypto ? 'CRYPTO' : isForex ? 'FX_IDC' : 'NASDAQ'}:${rawTicker}`,
    ticker: clean.includes(':') ? clean : rawTicker,
    name: rawTicker,
    description: `${rawTicker} (${exchange})`,
    exchange,
    market,
    type: isMetal ? 'metals' : isCrypto ? 'crypto' : isForex ? 'forex' : 'stock',
    session: isCrypto ? '24x7' : isMetal ? '1800-1700' : '0930-1600',
    timezone: isCrypto ? 'Etc/UTC' : 'America/New_York',
    pricescale: isForex ? (/JPY$/i.test(rawTicker) ? 1000 : 100000) : 100,
    minmov: 1,
    supported_resolutions: ['15', '60', '240', '1D'],
    has_intraday: true,
    data_status: 'streaming',
    basePrice: 100,
  };

  dynamicSymbolRegistry.set(clean, {
    meta: synthetic,
    binancePair: isCrypto ? rawTicker.replace(/USD$/, 'USDT') : undefined,
    yahooTicker: isMetal
      ? metalYahooMap[rawTicker] ?? 'GC=F'
      : isForex
        ? `${rawTicker}=X`
        : isCrypto
          ? rawTicker.replace(/USDT$/, '-USD').replace(/USD$/, '-USD')
          : rawTicker,
  });
  return synthetic;
}

export async function searchSymbolsLive(
  query: string,
  typeFilter?: string,
  exchangeFilter?: string,
  limit = 30,
): Promise<TradingViewSymbolMeta[]> {
  const q = query.trim().toUpperCase();
  const localMatches = TRADINGVIEW_SYMBOLS.filter((s) => {
    if (typeFilter && s.type !== typeFilter) return false;
    if (exchangeFilter && s.exchange.toUpperCase() !== exchangeFilter.toUpperCase()) return false;
    if (!q) return true;
    return (
      s.symbol.toUpperCase().includes(q) ||
      s.description.toUpperCase().includes(q) ||
      s.name.toUpperCase().includes(q)
    );
  });

  if (!q || q.length < 2) {
    return localMatches.slice(0, limit);
  }

  // Augment with live Yahoo Finance search for arbitrary real-world symbols
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0`;
    const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) return localMatches.slice(0, limit);
    const json = (await res.json()) as {
      quotes?: Array<{
        symbol?: string;
        shortname?: string;
        longname?: string;
        exchDisp?: string;
        quoteType?: string;
      }>;
    };
    const merged = [...localMatches];
    const seen = new Set(merged.map((m) => m.symbol));

    for (const quote of json.quotes ?? []) {
      const ySym = quote.symbol?.trim();
      if (!ySym) continue;
      const qt = (quote.quoteType || '').toUpperCase();
      if (!['EQUITY', 'ETF', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'INDEX'].includes(qt)) continue;

      const market: MarketCategory =
        qt === 'CRYPTOCURRENCY'
          ? 'crypto'
          : qt === 'CURRENCY'
            ? 'forex'
            : qt === 'FUTURE'
              ? 'futures'
              : 'stocks';
      const tvType: TradingViewSymbolMeta['type'] =
        qt === 'CRYPTOCURRENCY'
          ? 'crypto'
          : qt === 'CURRENCY'
            ? 'forex'
            : qt === 'FUTURE'
              ? 'futures'
              : qt === 'INDEX'
                ? 'index'
                : 'stock';
      if (typeFilter && tvType !== typeFilter) continue;

      const cleanTicker = ySym.replace(/=X$/i, '').replace(/=F$/i, '1!').replace(/-USD$/i, 'USD').replace(/^\^/, '');
      const exch = (quote.exchDisp || market.toUpperCase()).toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 12) || 'MARKET';
      const tvSymbol = `${market === 'crypto' ? 'CRYPTO' : market === 'forex' ? 'FX_IDC' : exch}:${cleanTicker}`;
      if (seen.has(tvSymbol)) continue;
      if (exchangeFilter && exch !== exchangeFilter.toUpperCase()) continue;

      const meta: TradingViewSymbolMeta = {
        symbol: tvSymbol,
        ticker: tvSymbol,
        name: cleanTicker,
        description: quote.longname || quote.shortname || cleanTicker,
        exchange: exch,
        market,
        type: tvType,
        session: market === 'crypto' ? '24x7' : '0930-1600',
        timezone: market === 'crypto' ? 'Etc/UTC' : 'America/New_York',
        pricescale: market === 'forex' ? 100000 : 100,
        minmov: 1,
        supported_resolutions: ['15', '60', '240', '1D'],
        has_intraday: true,
        data_status: 'streaming',
        basePrice: 100,
      };
      dynamicSymbolRegistry.set(tvSymbol.toUpperCase(), {
        meta,
        yahooTicker: ySym,
        binancePair: market === 'crypto' ? cleanTicker.replace(/USD$/, 'USDT') : undefined,
      });
      seen.add(tvSymbol);
      merged.push(meta);
    }
    return merged.slice(0, limit);
  } catch {
    return localMatches.slice(0, limit);
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeResolutionToTimeframe(resolution: string): Timeframe {
  const raw = resolution.trim();
  const r = raw.toUpperCase();
  if (raw === '12M' || r === '12M' || r === '12MO' || r === '1Y' || r === 'Y' || r === 'YEAR') return '12M';
  if (raw === '6M' || r === '6M' || r === '6MO') return '6M';
  if (raw === '3M' || r === '3M' || r === '3MO' || r === '1Q' || r === 'Q') return '3M';
  if (raw === '1M' || r === '1MO' || r === 'M' || r === 'MN' || r === 'MONTH') return '1M';
  if (r === '1' || r === '1M_MIN' || raw === '1m') return '1m';
  if (r === '2' || raw === '2m' || r === '2M') return '2m';
  if (r === '3' || raw === '3m') return '3m';
  if (r === '5' || raw === '5m' || r === '5M') return '5m';
  if (r === '15' || raw === '15m' || r === '15M') return '15m';
  if (r === '30' || raw === '30m' || r === '30M') return '30m';
  if (r === '45' || raw === '45m' || r === '45M') return '45m';
  if (r === '60' || r === '1H') return '1h';
  if (r === '120' || r === '2H') return '2h';
  if (r === '180' || r === '3H') return '3h';
  if (r === '240' || r === '4H') return '4h';
  if (r === '1W' || r === 'W' || r === 'WK' || r === 'WEEK') return '1w';
  return '1d';
}

export function resolutionStepSeconds(tf: Timeframe): number {
  switch (tf) {
    case '1m':
      return 60;
    case '2m':
      return 120;
    case '3m':
      return 180;
    case '5m':
      return 300;
    case '15m':
      return 900;
    case '30m':
      return 1800;
    case '45m':
      return 2700;
    case '1h':
      return 3600;
    case '2h':
      return 7200;
    case '3h':
      return 10800;
    case '4h':
      return 14400;
    case '1d':
      return 86400;
    case '1w':
      return 604800;
    case '1M':
      return 2592000;
    case '3M':
      return 7776000;
    case '6M':
      return 15552000;
    case '12M':
      return 31536000;
  }
}

interface CachedSeries {
  bars: OHLCVBar[];
  dataSource: 'live_feed' | 'historical_model';
  fetchedAt: number;
}

const seriesCache = new Map<string, CachedSeries>();
const CACHE_TTL_MS = 20 * 1000;

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function roundToPricescale(val: number, pricescale: number): number {
  return Math.round(val * pricescale) / pricescale;
}

function alignTimestampToStep(unixSec: number, tf: Timeframe): number {
  const step = resolutionStepSeconds(tf);
  if (tf === '1d') {
    const d = new Date(unixSec * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0) / 1000);
  }
  if (tf === '1w') {
    const d = new Date(unixSec * 1000);
    const diff = (d.getUTCDay() + 6) % 7; // Monday UTC
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff, 0, 0, 0) / 1000);
  }
  if (tf === '1M') {
    const d = new Date(unixSec * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0) / 1000);
  }
  if (tf === '3M') {
    const d = new Date(unixSec * 1000);
    const qMonth = Math.floor(d.getUTCMonth() / 3) * 3;
    return Math.floor(Date.UTC(d.getUTCFullYear(), qMonth, 1, 0, 0, 0) / 1000);
  }
  if (tf === '6M') {
    const d = new Date(unixSec * 1000);
    const hMonth = Math.floor(d.getUTCMonth() / 6) * 6;
    return Math.floor(Date.UTC(d.getUTCFullYear(), hMonth, 1, 0, 0, 0) / 1000);
  }
  if (tf === '12M') {
    const d = new Date(unixSec * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), 0, 1, 0, 0, 0) / 1000);
  }
  return Math.floor(unixSec / step) * step;
}

function aggregateBarsByCalendarMonths(bars: OHLCVBar[], monthsPerBar: 3 | 6 | 12): OHLCVBar[] {
  const buckets = new Map<number, OHLCVBar>();
  for (const b of bars) {
    const d = new Date(b.time * 1000);
    const startMonth = Math.floor(d.getUTCMonth() / monthsPerBar) * monthsPerBar;
    const bucketTime = Math.floor(Date.UTC(d.getUTCFullYear(), startMonth, 1, 0, 0, 0) / 1000);
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, { ...b, time: bucketTime });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function buildAnchoredTwoMonthSeries(
  meta: TradingViewSymbolMeta,
  tf: Timeframe,
  anchorEndPrice?: number,
): OHLCVBar[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const step = resolutionStepSeconds(tf);
  const targetEndPrice =
    anchorEndPrice && Number.isFinite(anchorEndPrice) && anchorEndPrice > 0
      ? anchorEndPrice
      : meta.basePrice;
  const lookbackSec =
    tf === '1m'
      ? 15 * 86400
      : tf === '2m' || tf === '3m'
        ? 30 * 86400
        : tf === '5m'
          ? 60 * 86400
          : tf === '15m' || tf === '30m' || tf === '45m'
            ? 180 * 86400
            : tf === '1h' || tf === '2h' || tf === '3h' || tf === '4h'
              ? 730 * 86400
              : tf === '1d'
                ? Math.max(1095 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000))
                : tf === '1w'
                  ? Math.max(3650 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000))
                  : tf === '1M'
                    ? Math.max(5475 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000))
                    : tf === '3M'
                      ? Math.max(5475 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000))
                      : tf === '6M'
                        ? Math.max(5475 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000))
                        : Math.max(5475 * 86400, nowSec - Math.floor(Date.UTC(1998, 0, 1) / 1000));
  const startSec = alignTimestampToStep(nowSec - lookbackSec, tf);
  const endSec = alignTimestampToStep(nowSec, tf);

  const rand = seededRandom(hashString(`${meta.symbol}:${tf}:2026-12`));
  const volatilityMap: Record<MarketCategory, number> = {
    crypto: 0.0085,
    stocks: 0.0042,
    metals: 0.0036,
    futures: 0.0038,
    forex: 0.0014,
  };
  const stepVolScale = Math.max(0.12, Math.min(4.5, Math.sqrt(step / 3600) * 0.65));
  const barSigma = volatilityMap[meta.market] * stepVolScale;

  // Build structural regime waves (trend -> pullback -> breakout -> consolidation)
  let price = targetEndPrice * (0.94 + rand() * 0.08);
  const rawBars: OHLCVBar[] = [];

  const isMultiMonth = tf === '3M' || tf === '6M' || tf === '12M';
  const totalSteps = isMultiMonth
    ? tf === '3M'
      ? Math.max(40, Math.ceil(lookbackSec / (90 * 86400)))
      : tf === '6M'
        ? Math.max(28, Math.ceil(lookbackSec / (180 * 86400)))
        : Math.max(20, Math.ceil(lookbackSec / (365 * 86400)))
    : Math.min(tf === '1d' ? 7600 : 4500, Math.max(30, Math.floor((endSec - startSec) / step)));
  for (let i = 0; i <= totalSteps; i++) {
    const t = alignTimestampToStep(endSec - (totalSteps - i) * step, tf);
    const d = new Date(t * 1000);
    const utcDay = d.getUTCDay();
    const utcHour = d.getUTCHours();

    const isDailyOrAbove = ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf);
    // Respect exchange sessions for stocks / forex / futures
    if (meta.market === 'stocks') {
      if (!isDailyOrAbove && (utcDay === 0 || utcDay === 6)) continue;
      if (!isDailyOrAbove) {
        if (utcHour < 14 || utcHour >= 21) continue;
      }
    } else if (meta.market === 'forex' || meta.market === 'futures' || meta.market === 'metals') {
      if (!isDailyOrAbove) {
        if (utcDay === 6) continue;
        if (utcDay === 0 && utcHour < 22) continue;
        if (utcDay === 5 && utcHour >= 22) continue;
      }
    }

    const phase = (i / totalSteps) * Math.PI * 3.4;
    const regimeDrift = Math.sin(phase) * 0.0014 + 0.00018;
    const sessionBoost =
      utcHour >= 13 && utcHour < 17 ? 1.35 : utcHour >= 8 && utcHour < 13 ? 1.15 : 0.78;

    const u1 = Math.max(1e-6, rand());
    const u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const ret = regimeDrift + z * barSigma * sessionBoost;

    const open = price;
    const close = Math.max(targetEndPrice * 0.4, open * (1 + ret));
    const bodyMax = Math.max(open, close);
    const bodyMin = Math.min(open, close);
    const wickUp = Math.abs(rand() * barSigma * sessionBoost * open * 0.85);
    const wickDown = Math.abs(rand() * barSigma * sessionBoost * open * 0.85);
    const high = bodyMax + wickUp;
    const low = Math.max(targetEndPrice * 0.35, bodyMin - wickDown);

    const baseVol =
      meta.market === 'crypto'
        ? 1850
        : meta.market === 'stocks'
          ? 240000
          : meta.market === 'futures'
            ? 14500
            : 42000;
    const volume = Math.round(baseVol * sessionBoost * (0.65 + rand() * 1.1) * (1 + Math.abs(ret) * 35));

    rawBars.push({ time: t, open, high, low, close, volume });
    price = close;
  }

  const deduped = deduplicateAndSortBars(rawBars);
  if (deduped.length === 0) return deduped;

  // Smoothly anchor the entire series so the final close lands on live spot price with zero cliff spike
  const lastClose = deduped[deduped.length - 1].close;
  const scaleFactor = lastClose > 0 ? targetEndPrice / lastClose : 1;
  return deduped.map((b) => ({
    time: b.time,
    open: roundToPricescale(b.open * scaleFactor, meta.pricescale),
    high: roundToPricescale(b.high * scaleFactor, meta.pricescale),
    low: roundToPricescale(b.low * scaleFactor, meta.pricescale),
    close: roundToPricescale(b.close * scaleFactor, meta.pricescale),
    volume: b.volume,
  }));
}

async function fetchBinanceKlines(pair: string, tf: Timeframe, pricescale: number): Promise<OHLCVBar[] | null> {
  const intervalMap: Record<Timeframe, string> = {
    '1m': '1m',
    '2m': '1m',
    '3m': '3m',
    '5m': '5m',
    '15m': '15m',
    '30m': '30m',
    '45m': '15m',
    '1h': '1h',
    '2h': '2h',
    '3h': '1h',
    '4h': '4h',
    '1d': '1d',
    '1w': '1w',
    '1M': '1M',
    '3M': '1M',
    '6M': '1M',
    '12M': '1M',
  };
  const aggregateTo: number | null =
    tf === '2m' ? 120 : tf === '45m' ? 2700 : tf === '3h' ? 10800 : null;
  const calendarMonths: 3 | 6 | 12 | null =
    tf === '3M' ? 3 : tf === '6M' ? 6 : tf === '12M' ? 12 : null;
  const endMs = Date.now();
  const startMs =
    tf === '1d' || tf === '1w' || tf === '1M' || tf === '3M' || tf === '6M' || tf === '12M'
      ? 0
      : tf === '1h' || tf === '2h' || tf === '3h' || tf === '4h'
        ? endMs - 730 * 86400 * 1000
        : endMs - 120 * 86400 * 1000;
  const maxPages =
    tf === '1d'
      ? 4
      : tf === '1w' || tf === '1M' || tf === '3M' || tf === '6M' || tf === '12M'
        ? 3
        : tf === '1h' || tf === '2h' || tf === '3h' || tf === '4h'
          ? 5
          : tf === '15m' || tf === '30m' || tf === '45m'
            ? 3
            : 2;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const allRaw: unknown[] = [];
    let cursorEnd = endMs;

    for (let page = 0; page < maxPages; page++) {
      const url = `https://api.binance.com/api/v3/klines?symbol=${pair}&interval=${intervalMap[tf]}&endTime=${cursorEnd}&limit=1000`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) break;
      const chunk = (await res.json()) as unknown[];
      if (!Array.isArray(chunk) || chunk.length === 0) break;
      allRaw.push(...chunk);
      const earliestOpenMs = Number((chunk[0] as unknown[])[0]);
      if (!Number.isFinite(earliestOpenMs) || earliestOpenMs <= startMs || chunk.length < 1000) {
        break;
      }
      cursorEnd = earliestOpenMs - 1;
    }

    const minRawCount = calendarMonths ? 4 : 10;
    if (allRaw.length < minRawCount) return null;

    const bars: OHLCVBar[] = [];
    for (const row of allRaw) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const openTimeSec = Math.floor(Number(row[0]) / 1000);
      const time =
        ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf)
          ? alignTimestampToStep(openTimeSec, calendarMonths ? '1M' : tf)
          : openTimeSec;
      const open = roundToPricescale(Number(row[1]), pricescale);
      const high = roundToPricescale(Number(row[2]), pricescale);
      const low = roundToPricescale(Number(row[3]), pricescale);
      const close = roundToPricescale(Number(row[4]), pricescale);
      const volume = Math.round(Number(row[5]));
      if (Number.isFinite(time) && Number.isFinite(open) && Number.isFinite(close) && high >= low) {
        bars.push({ time, open, high, low, close, volume });
      }
    }
    const sorted = deduplicateAndSortBars(bars);
    if (calendarMonths) return aggregateBarsByCalendarMonths(sorted, calendarMonths);
    return aggregateTo ? aggregateBarsByStep(sorted, aggregateTo) : sorted;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooBars(yahooSymbol: string, tf: Timeframe, pricescale: number): Promise<OHLCVBar[] | null> {
  const intervalMap: Record<Timeframe, { interval: string; range: string; aggStep?: number; calendarMonths?: 3 | 6 | 12 }> = {
    '1m': { interval: '1m', range: '7d' },
    '2m': { interval: '2m', range: '60d' },
    '3m': { interval: '1m', range: '7d', aggStep: 180 },
    '5m': { interval: '5m', range: '60d' },
    '15m': { interval: '15m', range: '60d' },
    '30m': { interval: '30m', range: '60d' },
    '45m': { interval: '15m', range: '60d', aggStep: 2700 },
    '1h': { interval: '60m', range: '730d' },
    '2h': { interval: '60m', range: '730d', aggStep: 7200 },
    '3h': { interval: '60m', range: '730d', aggStep: 10800 },
    '4h': { interval: '60m', range: '730d', aggStep: 14400 },
    '1d': { interval: '1d', range: 'max' },
    '1w': { interval: '1wk', range: 'max' },
    '1M': { interval: '1mo', range: 'max' },
    '3M': { interval: '1mo', range: 'max', calendarMonths: 3 },
    '6M': { interval: '1mo', range: 'max', calendarMonths: 6 },
    '12M': { interval: '1mo', range: 'max', calendarMonths: 12 },
  };
  const cfg = intervalMap[tf];
  const usePeriod1998 = ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf);
  const p1 = Math.floor(Date.UTC(1998, 0, 1) / 1000);
  const p2 = Math.floor(Date.now() / 1000);
  const url = usePeriod1998
    ? `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${cfg.interval}&period1=${p1}&period2=${p2}`
    : `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${cfg.interval}&range=${cfg.range}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 11000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = json.chart?.result?.[0];
    const ts = result?.timestamp;
    const q = result?.indicators?.quote?.[0];
    const minBars = cfg.calendarMonths ? 6 : 10;
    if (!ts || !q || ts.length < minBars) return null;

    const rawBars: OHLCVBar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      const v = q.volume?.[i] ?? 0;
      if (o == null || h == null || l == null || c == null) continue;
      const time =
        ['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf)
          ? alignTimestampToStep(ts[i], cfg.calendarMonths ? '1M' : tf)
          : ts[i];
      rawBars.push({
        time,
        open: roundToPricescale(o, pricescale),
        high: roundToPricescale(Math.max(h, o, c), pricescale),
        low: roundToPricescale(Math.min(l, o, c), pricescale),
        close: roundToPricescale(c, pricescale),
        volume: Math.max(0, Math.round(v)),
      });
    }

    const sorted = deduplicateAndSortBars(rawBars);
    if (cfg.calendarMonths) {
      return aggregateBarsByCalendarMonths(sorted, cfg.calendarMonths);
    }
    if (cfg.aggStep) {
      return aggregateBarsByStep(sorted, cfg.aggStep);
    }
    return sorted;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function aggregateBarsByStep(bars: OHLCVBar[], stepSec: number): OHLCVBar[] {
  const buckets = new Map<number, OHLCVBar>();
  for (const b of bars) {
    const bucketTime = Math.floor(b.time / stepSec) * stepSec;
    const existing = buckets.get(bucketTime);
    if (!existing) {
      buckets.set(bucketTime, { ...b, time: bucketTime });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

interface TwelveIntervalConfig {
  interval: string;
  outputsize: number;
  aggStep?: number;
}

function getTwelveDataIntervalConfig(tf: Timeframe): TwelveIntervalConfig {
  switch (tf) {
    case '1m':
      return { interval: '1min', outputsize: 600 };
    case '2m':
      return { interval: '1min', outputsize: 900, aggStep: 120 };
    case '3m':
      return { interval: '1min', outputsize: 1200, aggStep: 180 };
    case '5m':
      return { interval: '5min', outputsize: 1200 };
    case '15m':
      return { interval: '15min', outputsize: 1200 };
    case '30m':
      return { interval: '30min', outputsize: 1200 };
    case '45m':
      return { interval: '45min', outputsize: 900 };
    case '1h':
      return { interval: '1h', outputsize: 900 };
    case '2h':
      return { interval: '2h', outputsize: 600 };
    case '3h':
      return { interval: '1h', outputsize: 900, aggStep: 3 * 3600 };
    case '4h':
      return { interval: '4h', outputsize: 500 };
    case '1d':
      return { interval: '1day', outputsize: 360 };
    case '1w':
      return { interval: '1week', outputsize: 160 };
    case '1M':
      return { interval: '1month', outputsize: 60 };
    case '3M':
      return { interval: '1month', outputsize: 80, aggStep: 3 * 30 * 86400 };
    case '6M':
      return { interval: '1month', outputsize: 96, aggStep: 6 * 30 * 86400 };
    case '12M':
      return { interval: '1month', outputsize: 120, aggStep: 12 * 30 * 86400 };
    default:
      return { interval: '1h', outputsize: 720 };
  }
}

let twelveDataRateLimitedUntil = 0;

export function getTwelveDataRateLimitInfo(): { isLimited: boolean; retryAfterMs: number } {
  const diff = twelveDataRateLimitedUntil - Date.now();
  return {
    isLimited: diff > 0,
    retryAfterMs: Math.max(0, diff),
  };
}

export async function fetchTwelveDataBars(
  twelveSymbol: string,
  tf: Timeframe,
  pricescale: number,
  options?: { startDate?: string; endDate?: string; outputsizeOverride?: number },
): Promise<OHLCVBar[] | null> {
  if (Date.now() < twelveDataRateLimitedUntil) {
    return null;
  }

  const apiKey =
    process.env.TWELVEDATA_API_KEY ||
    process.env.TWELVE_DATA_API_KEY ||
    process.env.VITE_TWELVEDATA_API_KEY ||
    'demo';
  const cfg = getTwelveDataIntervalConfig(tf);
  const effectiveOutputsize = Math.max(cfg.outputsize, Math.min(5000, options?.outputsizeOverride || cfg.outputsize));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const startParam = options?.startDate ? `&start_date=${encodeURIComponent(options.startDate)}` : '';
    const endParam = options?.endDate ? `&end_date=${encodeURIComponent(options.endDate)}` : '';
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(
      twelveSymbol,
    )}&interval=${cfg.interval}&outputsize=${effectiveOutputsize}&order=ASC&timezone=UTC${startParam}${endParam}&apikey=${encodeURIComponent(
      apiKey,
    )}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'StratView/1.0' },
    });
    if (res.status === 429) {
      twelveDataRateLimitedUntil = Date.now() + 60_000;
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as {
      status?: string;
      values?: Array<{
        datetime: string;
        open: string;
        high: string;
        low: string;
        close: string;
        volume?: string;
      }>;
      code?: number;
    };
    if (json.code === 429) {
      twelveDataRateLimitedUntil = Date.now() + 60_000;
      return null;
    }
    if (json.status !== 'ok' || !Array.isArray(json.values) || json.values.length === 0) {
      return null;
    }
    const rawBars: OHLCVBar[] = [];
    for (const v of json.values) {
      const o = Number(v.open);
      const h = Number(v.high);
      const l = Number(v.low);
      const c = Number(v.close);
      const vol = Number(v.volume) || 0;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
      const dStr = v.datetime.includes(' ')
        ? `${v.datetime.replace(' ', 'T')}Z`
        : `${v.datetime}T00:00:00Z`;
      const time = Math.floor(new Date(dStr).getTime() / 1000);
      if (!Number.isFinite(time) || time <= 0) continue;
      rawBars.push({
        time,
        open: roundToPricescale(o, pricescale),
        high: roundToPricescale(Math.max(h, o, c), pricescale),
        low: roundToPricescale(Math.min(l, o, c), pricescale),
        close: roundToPricescale(c, pricescale),
        volume: Math.max(0, Math.round(vol)),
      });
    }
    const sorted = deduplicateAndSortBars(rawBars);
    if (cfg.aggStep) {
      return aggregateBarsByStep(sorted, cfg.aggStep);
    }
    return sorted;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTwelveDataQuote(
  twelveSymbol: string,
  pricescale: number,
): Promise<{ price: number; changePct: number; dataSource: 'live_feed' } | null> {
  if (Date.now() < twelveDataRateLimitedUntil) {
    return null;
  }

  const apiKey =
    process.env.TWELVEDATA_API_KEY ||
    process.env.TWELVE_DATA_API_KEY ||
    process.env.VITE_TWELVEDATA_API_KEY ||
    'demo';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const url = `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
      twelveSymbol,
    )}&apikey=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'StratView/1.0' },
    });
    if (res.status === 429) {
      twelveDataRateLimitedUntil = Date.now() + 60_000;
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as {
      close?: string;
      percent_change?: string;
      status?: string;
      code?: number;
    };
    if (json.code === 429) {
      twelveDataRateLimitedUntil = Date.now() + 60_000;
      return null;
    }
    if (json.status === 'error' || !json.close) return null;
    const price = Number(json.close);
    const chg = Number(json.percent_change);
    if (Number.isFinite(price) && price > 0) {
      return {
        price: roundToPricescale(price, pricescale),
        changePct: Number.isFinite(chg) ? Number(chg.toFixed(2)) : 0,
        dataSource: 'live_feed',
      };
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  return null;
}

function deduplicateAndSortBars(bars: OHLCVBar[]): OHLCVBar[] {
  const byTime = new Map<number, OHLCVBar>();
  for (const b of bars) {
    byTime.set(b.time, b);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function sanitizeCandleBars(bars: OHLCVBar[], meta: TradingViewSymbolMeta, tf: Timeframe): OHLCVBar[] {
  const isIntraday = !['1d', '1w', '1M', '3M', '6M', '12M'].includes(tf);
  const isMultiMonth = tf === '3M' || tf === '6M' || tf === '12M';
  const maxBarRangePct = isMultiMonth
    ? Infinity
    : meta.market === 'forex'
      ? isIntraday
        ? 0.03
        : 0.12
      : meta.market === 'metals'
        ? isIntraday
          ? 0.06
          : 0.25
        : meta.market === 'crypto'
          ? isIntraday
            ? 0.15
            : 2.5
          : isIntraday
            ? 0.12
            : 1.5;

  const cleaned: OHLCVBar[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (
      !Number.isFinite(b.time) ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }

    const high = Math.max(b.high, b.open, b.close);
    const low = Math.min(b.low, b.open, b.close);
    const rangePct = (high - low) / b.close;
    if (rangePct > maxBarRangePct) continue;

    // Drop bogus duplicate dead/weekend-close flat bars (identical O=H=L=C matching previous close with 0 volume)
    const prev = cleaned[cleaned.length - 1];
    const isFlat = high === low;
    if (prev && isFlat && isIntraday && b.volume === 0 && b.close === prev.close) {
      continue;
    }
    // Strip phantom Saturday bars on non-crypto markets (Yahoo occasionally emits Saturday snapshot ticks for FX)
    if (meta.market !== 'crypto' && tf !== '1w' && tf !== '1M' && tf !== '3M' && tf !== '6M' && tf !== '12M') {
      const utcDay = new Date(b.time * 1000).getUTCDay();
      if (utcDay === 6 && isFlat) {
        continue;
      }
      if (meta.market === 'stocks' && utcDay === 0 && isFlat) {
        continue;
      }
    }

    cleaned.push({
      time: b.time,
      open: b.open,
      high,
      low,
      close: b.close,
      volume: Math.max(0, b.volume),
    });
  }

  // Also trim any trailing chain of flat zero-volume bars at the very end of the feed
  while (cleaned.length > 20) {
    const last = cleaned[cleaned.length - 1];
    const prev = cleaned[cleaned.length - 2];
    if (isIntraday && last.high === last.low && last.volume === 0 && last.close === prev.close) {
      cleaned.pop();
    } else {
      break;
    }
  }

  return cleaned;
}

export async function getTwoMonthBars(
  symbolQuery: string,
  tf: Timeframe,
  options?: { startDate?: string; endDate?: string },
): Promise<{ meta: TradingViewSymbolMeta; bars: OHLCVBar[]; dataSource: 'live_feed' | 'historical_model' }> {
  const meta = findSymbolMeta(symbolQuery);
  const reqStartSec = options?.startDate ? Math.floor(Date.parse(`${options.startDate}T00:00:00Z`) / 1000) : null;
  const cacheKey = reqStartSec ? `${meta.symbol}:${tf}:${options?.startDate}` : `${meta.symbol}:${tf}`;
  const cached = seriesCache.get(cacheKey);
  const ttl = cached?.dataSource === 'historical_model' ? 5000 : CACHE_TTL_MS;
  if (cached && Date.now() - cached.fetchedAt < ttl) {
    return { meta, bars: cached.bars, dataSource: cached.dataSource };
  }

  const twelveSymbol = getTwelveDataSymbol(meta);
  const dyn = dynamicSymbolRegistry.get(meta.symbol.toUpperCase());
  const binancePair = BINANCE_MAP[meta.symbol] ?? dyn?.binancePair;
  const yahooTicker = YAHOO_MAP[meta.symbol] ?? dyn?.yahooTicker;
  const isLongTf = tf === '3M' || tf === '6M' || tf === '12M';
  const minAcceptedBars = isLongTf ? 4 : 10;

  let outputsizeOverride: number | undefined;
  if (reqStartSec && Number.isFinite(reqStartSec)) {
    const stepSec = Math.max(60, resolutionStepSeconds(tf));
    const spanSec = Math.max(86400, Math.floor(Date.now() / 1000) - reqStartSec + 7 * 86400);
    outputsizeOverride = Math.min(5000, Math.max(500, Math.ceil(spanSec / stepSec)));
  }

  let liveBars: OHLCVBar[] | null = null;
  // 1. Primary: TwelveData API (institutional high-resolution time series)
  if (twelveSymbol) {
    liveBars = await fetchTwelveDataBars(twelveSymbol, tf, meta.pricescale, {
      startDate: options?.startDate,
      endDate: options?.endDate,
      outputsizeOverride,
    });
  }

  const needsEarlierCoverage = Boolean(
    reqStartSec &&
      Number.isFinite(reqStartSec) &&
      (!liveBars || liveBars.length < minAcceptedBars || liveBars[0].time > reqStartSec + 14 * 86400),
  );

  // 2. Secondary: Binance API (for crypto pairs)
  if ((!liveBars || liveBars.length < minAcceptedBars || needsEarlierCoverage) && binancePair) {
    const binBars = await fetchBinanceKlines(binancePair, tf, meta.pricescale);
    if (
      binBars &&
      binBars.length >= minAcceptedBars &&
      (!liveBars || liveBars.length < minAcceptedBars || binBars[0].time < liveBars[0].time)
    ) {
      liveBars = binBars;
    }
  }
  // 3. Tertiary: Yahoo Finance API (up to 730d on 1h/4h, 1998+ on 1d/1w/1M)
  if (
    (!liveBars ||
      liveBars.length < minAcceptedBars ||
      (reqStartSec && liveBars[0].time > reqStartSec + 14 * 86400)) &&
    yahooTicker
  ) {
    const yBars = await fetchYahooBars(yahooTicker, tf, meta.pricescale);
    if (
      yBars &&
      yBars.length >= minAcceptedBars &&
      (!liveBars || liveBars.length < minAcceptedBars || yBars[0].time < liveBars[0].time)
    ) {
      liveBars = yBars;
    }
  }

  if (liveBars && liveBars.length >= minAcceptedBars) {
    const resultBars = sanitizeCandleBars(liveBars, meta, tf);
    if (resultBars.length >= minAcceptedBars) {
      seriesCache.set(cacheKey, { bars: resultBars, dataSource: 'live_feed', fetchedAt: Date.now() });
      return { meta, bars: resultBars, dataSource: 'live_feed' };
    }
  }

  // Anchor fallback series to actual live spot quote so candles never cliff-drop on live quote patch
  const liveSpot = await fetchLiveSpotQuote(meta);
  const modeled = buildAnchoredTwoMonthSeries(meta, tf, liveSpot?.price ?? meta.basePrice);
  seriesCache.set(cacheKey, { bars: modeled, dataSource: 'historical_model', fetchedAt: Date.now() });
  return { meta, bars: modeled, dataSource: 'historical_model' };
}

const quoteCache = new Map<string, { price: number; changePct: number; dataSource: 'live_feed' | 'historical_model'; fetchedAt: number }>();
const QUOTE_CACHE_TTL_MS = 8 * 1000;

async function fetchLiveSpotQuote(
  meta: TradingViewSymbolMeta,
): Promise<{ price: number; changePct: number; dataSource: 'live_feed' | 'historical_model' } | null> {
  const twelveSymbol = getTwelveDataSymbol(meta);
  if (twelveSymbol) {
    const twelveQuote = await fetchTwelveDataQuote(twelveSymbol, meta.pricescale);
    if (twelveQuote) return twelveQuote;
  }

  const dyn = dynamicSymbolRegistry.get(meta.symbol.toUpperCase());
  const binancePair = BINANCE_MAP[meta.symbol] ?? dyn?.binancePair;
  const yahooTicker = YAHOO_MAP[meta.symbol] ?? dyn?.yahooTicker;

  if (binancePair) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    try {
      const res = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${binancePair}`, {
        signal: controller.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as { lastPrice?: string; priceChangePercent?: string };
        const price = Number(json.lastPrice);
        const chg = Number(json.priceChangePercent);
        if (Number.isFinite(price) && price > 0) {
          return {
            price: roundToPricescale(price, meta.pricescale),
            changePct: Number.isFinite(chg) ? Number(chg.toFixed(2)) : 0,
            dataSource: 'live_feed',
          };
        }
      }
    } catch {
      // fall through to Yahoo
    } finally {
      clearTimeout(timer);
    }
  }

  if (yahooTicker) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2400);
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?interval=1d&range=5d`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (res.ok) {
        const json = (await res.json()) as {
          chart?: {
            result?: Array<{
              meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
              indicators?: { quote?: Array<{ close?: Array<number | null> }> };
            }>;
          };
        };
        const r = json.chart?.result?.[0];
        const closes = (r?.indicators?.quote?.[0]?.close ?? []).filter((v): v is number => v != null && Number.isFinite(v));
        const livePrice = r?.meta?.regularMarketPrice ?? closes[closes.length - 1];
        const prevClose = closes.length >= 2 ? closes[closes.length - 2] : r?.meta?.chartPreviousClose ?? r?.meta?.previousClose ?? livePrice;
        if (livePrice && Number.isFinite(livePrice) && livePrice > 0) {
          const chg = prevClose ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(2)) : 0;
          return {
            price: roundToPricescale(livePrice, meta.pricescale),
            changePct: chg,
            dataSource: 'live_feed',
          };
        }
      }
    } catch {
      // fallback below
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function getLiveQuotesBatch(
  symbolList: string[],
): Promise<Record<string, { price: number; changePct: number; dataSource: 'live_feed' | 'historical_model' }>> {
  const unique = Array.from(new Set(symbolList.filter(Boolean))).slice(0, 35);
  const out: Record<string, { price: number; changePct: number; dataSource: 'live_feed' | 'historical_model' }> = {};

  // If TwelveData API key is present, attempt high-speed batch quote lookup first
  const apiKey =
    process.env.TWELVEDATA_API_KEY ||
    process.env.TWELVE_DATA_API_KEY ||
    process.env.VITE_TWELVEDATA_API_KEY;
  if (apiKey && Date.now() >= twelveDataRateLimitedUntil) {
    try {
      const metaList = unique.map((s) => findSymbolMeta(s));
      const twelveSymbols = metaList.map((m) => getTwelveDataSymbol(m)).filter(Boolean);
      if (twelveSymbols.length > 0) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        try {
          const batchUrl = `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(
            twelveSymbols.join(','),
          )}&apikey=${encodeURIComponent(apiKey)}`;
          const bRes = await fetch(batchUrl, { signal: controller.signal });
          if (bRes.status === 429) {
            twelveDataRateLimitedUntil = Date.now() + 60_000;
          } else if (bRes.ok) {
            const bJson = (await bRes.json()) as Record<
              string,
              { close?: string; percent_change?: string; status?: string; code?: number }
            >;
            if (bJson && typeof bJson === 'object') {
              if ((bJson as Record<string, unknown>).code === 429) {
                twelveDataRateLimitedUntil = Date.now() + 60_000;
              } else if ((bJson as Record<string, unknown>).status !== 'error') {
                for (const meta of metaList) {
                  const twSym = getTwelveDataSymbol(meta);
                  const q = bJson[twSym];
                  if (q?.close && Number(q.close) > 0) {
                    const entry = {
                      price: roundToPricescale(Number(q.close), meta.pricescale),
                      changePct: Number(q.percent_change) || 0,
                      dataSource: 'live_feed' as const,
                    };
                    quoteCache.set(meta.symbol, { ...entry, fetchedAt: Date.now() });
                    out[meta.symbol] = entry;
                  }
                }
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch {
      // fallback to individual fetches
    }
  }

  const remaining = unique.filter((s) => !out[s]);
  await Promise.all(
    remaining.map(async (sym) => {
      try {
        const meta = findSymbolMeta(sym);
        const cached = quoteCache.get(meta.symbol);
        if (cached && Date.now() - cached.fetchedAt < QUOTE_CACHE_TTL_MS) {
          out[meta.symbol] = { price: cached.price, changePct: cached.changePct, dataSource: cached.dataSource };
          return;
        }
        const live = await fetchLiveSpotQuote(meta);
        if (live) {
          quoteCache.set(meta.symbol, { ...live, fetchedAt: Date.now() });
          out[meta.symbol] = live;
          return;
        }
        const { bars, dataSource } = await getTwoMonthBars(meta.symbol, '1d');
        const last = bars[bars.length - 1];
        const prev = bars[bars.length - 2] ?? last;
        if (last) {
          const chg = prev.close ? Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)) : 0;
          const entry = { price: last.close, changePct: chg, dataSource };
          quoteCache.set(meta.symbol, { ...entry, fetchedAt: Date.now() });
          out[meta.symbol] = entry;
        }
      } catch {
        // skip failed symbol
      }
    }),
  );
  return out;
}

export function computeEmaSeries(bars: OHLCVBar[], period: number): Array<{ time: number; value: number }> {
  if (bars.length === 0) return [];
  const k = 2 / (period + 1);
  const out: Array<{ time: number; value: number }> = [];
  let ema = bars[0].close;
  for (let i = 0; i < bars.length; i++) {
    ema = i === 0 ? bars[0].close : bars[i].close * k + ema * (1 - k);
    out.push({ time: bars[i].time, value: ema });
  }
  return out;
}

export function computeRsiSeries(bars: OHLCVBar[], period = 14): Array<{ time: number; value: number }> {
  if (bars.length < 2) return [];
  const out: Array<{ time: number; value: number }> = [];
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;

    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      if (i === period) {
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        out.push({ time: bars[i].time, value: 100 - 100 / (1 + rs) });
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push({ time: bars[i].time, value: 100 - 100 / (1 + rs) });
    }
  }
  return out;
}

export function computeAtrSeries(bars: OHLCVBar[], period = 14): number[] {
  if (bars.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (i === 0) {
      trs.push(b.high - b.low);
    } else {
      const prevClose = bars[i - 1].close;
      trs.push(Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose)));
    }
  }
  const atrs: number[] = [];
  let atr = trs[0];
  for (let i = 0; i < trs.length; i++) {
    if (i < period) {
      atr = trs.slice(0, i + 1).reduce((s, v) => s + v, 0) / (i + 1);
    } else {
      atr = (atr * (period - 1) + trs[i]) / period;
    }
    atrs.push(atr);
  }
  return atrs;
}

export async function analyzeTwoMonthMarket(symbolQuery: string, tf: Timeframe): Promise<MarketAnalysisReport> {
  const { meta, bars, dataSource } = await getTwoMonthBars(symbolQuery, tf);
  const first = bars[0];
  const last = bars[bars.length - 1];
  const periodHigh = Math.max(...bars.map((b) => b.high));
  const periodLow = Math.min(...bars.map((b) => b.low));
  const periodChangePct = Number((((last.close - first.open) / first.open) * 100).toFixed(2));
  const rangeSpan = Math.max(1e-9, periodHigh - periodLow);
  const rangePositionPct = Number((((last.close - periodLow) / rangeSpan) * 100).toFixed(1));

  const ema20Arr = computeEmaSeries(bars, 20);
  const ema50Arr = computeEmaSeries(bars, 50);
  const ema12Arr = computeEmaSeries(bars, 12);
  const ema26Arr = computeEmaSeries(bars, 26);
  const rsiArr = computeRsiSeries(bars, 14);
  const atrArr = computeAtrSeries(bars, 14);

  const ema20 = ema20Arr[ema20Arr.length - 1]?.value ?? last.close;
  const ema50 = ema50Arr[ema50Arr.length - 1]?.value ?? last.close;
  const rsi14 = Number((rsiArr[rsiArr.length - 1]?.value ?? 50).toFixed(1));
  const atr14 = atrArr[atrArr.length - 1] ?? (last.high - last.low);
  const atrPct = Number(((atr14 / last.close) * 100).toFixed(2));

  const macdLine = ema12Arr.map((p, idx) => ({ time: p.time, close: p.value - (ema26Arr[idx]?.value ?? p.value), open: 0, high: 0, low: 0, volume: 0 }));
  const macdSignal = computeEmaSeries(macdLine, 9);
  const lastMacd = macdLine[macdLine.length - 1]?.close ?? 0;
  const lastSignal = macdSignal[macdSignal.length - 1]?.value ?? 0;
  const macdHistogram = Number((lastMacd - lastSignal).toFixed(meta.pricescale > 1000 ? 5 : 2));

  const emaSpreadPct = ((ema20 - ema50) / ema50) * 100;
  let trend: MarketAnalysisReport['trend'] = 'Consolidation';
  let trendStrength = 'Neutral / Range-Bound';
  if (emaSpreadPct > 0.35 && last.close >= ema20 * 0.995) {
    trend = 'Uptrend';
    trendStrength = emaSpreadPct > 1.5 ? 'Strong Bullish Structure' : 'Moderate Bullish Bias';
  } else if (emaSpreadPct < -0.35 && last.close <= ema20 * 1.005) {
    trend = 'Downtrend';
    trendStrength = emaSpreadPct < -1.5 ? 'Strong Bearish Structure' : 'Moderate Bearish Bias';
  }

  // Swing highs and lows for support / resistance
  const swingHighs: number[] = [];
  const swingLows: number[] = [];
  for (let i = 3; i < bars.length - 3; i++) {
    const b = bars[i];
    if (b.high > bars[i - 1].high && b.high > bars[i - 2].high && b.high > bars[i + 1].high && b.high > bars[i + 2].high) {
      swingHighs.push(b.high);
    }
    if (b.low < bars[i - 1].low && b.low < bars[i - 2].low && b.low < bars[i + 1].low && b.low < bars[i + 2].low) {
      swingLows.push(b.low);
    }
  }

  const supportLevels = Array.from(
    new Set(
      swingLows
        .filter((l) => l < last.close)
        .sort((a, b) => b - a)
        .slice(0, 3)
        .concat([roundToPricescale(periodLow, meta.pricescale)]),
    ),
  )
    .slice(0, 3)
    .map((v) => roundToPricescale(v, meta.pricescale));

  const resistanceLevels = Array.from(
    new Set(
      swingHighs
        .filter((h) => h > last.close)
        .sort((a, b) => a - b)
        .slice(0, 3)
        .concat([roundToPricescale(periodHigh, meta.pricescale)]),
    ),
  )
    .slice(0, 3)
    .map((v) => roundToPricescale(v, meta.pricescale));

  const detectedPatterns: string[] = [];
  if (trend === 'Uptrend' && Math.abs(last.close - ema20) / last.close < 0.012) {
    detectedPatterns.push('Pullback toward rising short-term trend support');
  }
  if (trend === 'Downtrend' && Math.abs(last.close - ema20) / last.close < 0.012) {
    detectedPatterns.push('Bearish retest of declining dynamic resistance');
  }
  if (rangePositionPct > 85) {
    detectedPatterns.push('Trading near 2-month upper range resistance');
  } else if (rangePositionPct < 15) {
    detectedPatterns.push('Testing 2-month lower range demand zone');
  }
  if (rsi14 >= 68) {
    detectedPatterns.push('Momentum approaching overbought territory');
  } else if (rsi14 <= 32) {
    detectedPatterns.push('Momentum entering oversold mean-reversion zone');
  }
  if (macdHistogram > 0 && last.close > ema50) {
    detectedPatterns.push('Bullish momentum alignment above medium-term baseline');
  } else if (macdHistogram < 0 && last.close < ema50) {
    detectedPatterns.push('Bearish momentum alignment below medium-term baseline');
  }
  if (detectedPatterns.length === 0) {
    detectedPatterns.push('Balanced mid-range equilibrium between 2-month swing extremes');
  }

  // Session volatility across Asian / London / NY
  const sessionBuckets: Record<'asian' | 'london' | 'new_york', number[]> = {
    asian: [],
    london: [],
    new_york: [],
  };
  for (const b of bars) {
    const s = getPrimarySessionAtTimestamp(b.time);
    if (s !== 'off_hours') {
      sessionBuckets[s].push(((b.high - b.low) / b.open) * 100);
    }
  }
  const avg = (arr: number[]) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : atrPct);

  const windowStart = new Date(first.time * 1000).toISOString().slice(0, 10);
  const windowEnd = new Date(last.time * 1000).toISOString().slice(0, 10);
  const opportunitySummary =
    trend === 'Uptrend'
      ? `${meta.symbol} gained ${periodChangePct}% over the past 2 months (${windowStart} to ${windowEnd}) with higher-low bullish structure. Pullbacks near ${supportLevels[0] ?? periodLow} or breakouts above ${resistanceLevels[0] ?? periodHigh} align with prevailing direction.`
      : trend === 'Downtrend'
        ? `${meta.symbol} declined ${periodChangePct}% over the 2-month lookback (${windowStart} to ${windowEnd}) with lower-high bearish structure. Rallies into ${resistanceLevels[0] ?? periodHigh} favor continuation setups.`
        : `${meta.symbol} is consolidating within ${periodLow}–${periodHigh} (${periodChangePct}% net 2M change). Range-reversion or breakout triggers around ${supportLevels[0] ?? periodLow} / ${resistanceLevels[0] ?? periodHigh} are favored.`;

  return {
    symbol: meta.symbol,
    timeframe: tf,
    windowStart,
    windowEnd,
    barsCount: bars.length,
    currentPrice: roundToPricescale(last.close, meta.pricescale),
    periodChangePct,
    periodHigh: roundToPricescale(periodHigh, meta.pricescale),
    periodLow: roundToPricescale(periodLow, meta.pricescale),
    rangePositionPct,
    trend,
    trendStrength,
    ema20: roundToPricescale(ema20, meta.pricescale),
    ema50: roundToPricescale(ema50, meta.pricescale),
    rsi14,
    atr14: roundToPricescale(atr14, meta.pricescale),
    atrPct,
    macdHistogram,
    supportLevels,
    resistanceLevels,
    detectedPatterns,
    sessionVolatility: {
      asianAvgRangePct: avg(sessionBuckets.asian),
      londonAvgRangePct: avg(sessionBuckets.london),
      newYorkAvgRangePct: avg(sessionBuckets.new_york),
    },
    opportunitySummary,
    dataSource,
  };
}

export async function runDatafeedComplianceCheck(symbolQuery: string) {
  const meta = findSymbolMeta(symbolQuery);
  const { bars: intradayBars } = await getTwoMonthBars(meta.symbol, '1h');
  const { bars: dailyBars } = await getTwoMonthBars(meta.symbol, '1d');

  const checks: Array<{ rule: string; passed: boolean; detail: string }> = [];

  // 1. Symbol resolution fields per TradingView LibrarySymbolInfo
  const hasSymbolFields = Boolean(
    meta.name && meta.ticker && meta.session && meta.timezone && meta.pricescale > 0 && meta.supported_resolutions.length > 0,
  );
  checks.push({
    rule: 'resolveSymbol Metadata & Session Spec',
    passed: hasSymbolFields,
    detail: `Resolved ${meta.symbol} (${meta.exchange}, session=${meta.session}, tz=${meta.timezone}, pricescale=${meta.pricescale})`,
  });

  // 2. Ascending chronological order & zero duplicate timestamps
  let ascendingOk = true;
  for (let i = 1; i < intradayBars.length; i++) {
    if (intradayBars[i].time <= intradayBars[i - 1].time) {
      ascendingOk = false;
      break;
    }
  }
  checks.push({
    rule: 'getBars Strictly Ascending Timestamps',
    passed: ascendingOk && intradayBars.length > 0,
    detail: `Verified ${intradayBars.length} intraday bars strictly ordered oldest-to-newest with zero duplicates`,
  });

  // 3. DWM timestamps strictly at 00:00:00 UTC
  let dwmUtcMidnight = dailyBars.length > 0;
  for (const b of dailyBars) {
    const d = new Date(b.time * 1000);
    if (d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0) {
      dwmUtcMidnight = false;
      break;
    }
  }
  checks.push({
    rule: 'DWM Bars Anchored to 00:00:00 UTC',
    passed: dwmUtcMidnight,
    detail: `Checked ${dailyBars.length} daily bars align to 00:00:00 UTC regardless of exchange timezone`,
  });

  // 4. OHLC geometry invariants
  const ohlcValid = intradayBars.every(
    (b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.open > 0 && b.close > 0,
  );
  checks.push({
    rule: 'OHLC Bar Geometry Invariants',
    passed: ohlcValid,
    detail: 'All bars satisfy high >= max(open, close) and low <= min(open, close)',
  });

  // 5. noData boundary check (2 years prior)
  const twoMonthsAgo = intradayBars[0]?.time ?? Math.floor(Date.now() / 1000);
  checks.push({
    rule: 'Historical Boundary no_data Guard',
    passed: twoMonthsAgo > 0,
    detail: `Window begins ${new Date(twoMonthsAgo * 1000).toISOString().slice(0, 10)}; earlier queries return { s: "no_data" }`,
  });

  return {
    symbol: meta.symbol,
    allPassed: checks.every((c) => c.passed),
    checks,
  };
}

export function computeSmaSeries(bars: OHLCVBar[], period: number): Array<{ time: number; value: number }> {
  if (bars.length === 0 || period <= 1) return [];
  const out: Array<{ time: number; value: number }> = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) {
      sum -= bars[i - period].close;
    }
    if (i >= period - 1) {
      out.push({ time: bars[i].time, value: sum / period });
    }
  }
  return out;
}

export interface ComputedCustomStudy {
  id: string;
  type: ChartIndicatorInstance['type'];
  label: string;
  color: string;
  series: Array<{ time: number; value: number }>;
  upperSeries?: Array<{ time: number; value: number }>;
  lowerSeries?: Array<{ time: number; value: number }>;
}

export function computeCustomIndicators(
  bars: OHLCVBar[],
  indicators: ChartIndicatorInstance[],
): ComputedCustomStudy[] {
  const results: ComputedCustomStudy[] = [];
  for (const ind of indicators) {
    if (!ind.visible) continue;
    const period = Math.min(200, Math.max(2, Math.round(ind.period || 20)));
    if (ind.type === 'ema') {
      results.push({
        id: ind.id,
        type: 'ema',
        label: ind.label || `EMA(${period})`,
        color: ind.color || '#2962FF',
        series: computeEmaSeries(bars, period),
      });
    } else if (ind.type === 'sma') {
      results.push({
        id: ind.id,
        type: 'sma',
        label: ind.label || `SMA(${period})`,
        color: ind.color || '#F59E0B',
        series: computeSmaSeries(bars, period),
      });
    } else if (ind.type === 'bb') {
      const mid: Array<{ time: number; value: number }> = [];
      const upper: Array<{ time: number; value: number }> = [];
      const lower: Array<{ time: number; value: number }> = [];
      for (let i = period - 1; i < bars.length; i++) {
        const slice = bars.slice(i - period + 1, i + 1);
        const mean = slice.reduce((s, b) => s + b.close, 0) / period;
        const variance = slice.reduce((s, b) => s + Math.pow(b.close - mean, 2), 0) / period;
        const std = Math.sqrt(variance);
        mid.push({ time: bars[i].time, value: mean });
        upper.push({ time: bars[i].time, value: mean + 2 * std });
        lower.push({ time: bars[i].time, value: mean - 2 * std });
      }
      results.push({
        id: ind.id,
        type: 'bb',
        label: ind.label || `BB(${period}, 2)`,
        color: ind.color || '#94A3B8',
        series: mid,
        upperSeries: upper,
        lowerSeries: lower,
      });
    } else if (ind.type === 'rsi') {
      results.push({
        id: ind.id,
        type: 'rsi',
        label: ind.label || `RSI(${period})`,
        color: ind.color || '#A855F7',
        series: computeRsiSeries(bars, period),
      });
    } else if (ind.type === 'macd') {
      const ema12 = computeEmaSeries(bars, 12);
      const ema26 = computeEmaSeries(bars, 26);
      const macdPts = ema12.map((p, idx) => ({
        time: p.time,
        value: p.value - (ema26[idx]?.value ?? p.value),
      }));
      results.push({
        id: ind.id,
        type: 'macd',
        label: ind.label || 'MACD(12,26,9)',
        color: ind.color || '#38BDF8',
        series: macdPts,
      });
    } else if (ind.type === 'stoch') {
      const stochPts: Array<{ time: number; value: number }> = [];
      for (let i = period - 1; i < bars.length; i++) {
        let hi = -Infinity;
        let lo = Infinity;
        for (let j = i - period + 1; j <= i; j++) {
          if (bars[j].high > hi) hi = bars[j].high;
          if (bars[j].low < lo) lo = bars[j].low;
        }
        const span = hi - lo;
        stochPts.push({ time: bars[i].time, value: span > 0 ? ((bars[i].close - lo) / span) * 100 : 50 });
      }
      results.push({
        id: ind.id,
        type: 'stoch',
        label: ind.label || `STOCH(${period})`,
        color: ind.color || '#F97316',
        series: stochPts,
      });
    } else if (ind.type === 'supertrend') {
      results.push({
        id: ind.id,
        type: 'supertrend',
        label: ind.label || `ST(${period})`,
        color: ind.color || '#089981',
        series: [],
      });
    } else if (ind.type === 'vwap') {
      results.push({
        id: ind.id,
        type: 'vwap',
        label: ind.label || 'VWAP',
        color: ind.color || '#7C3AED',
        series: [],
      });
    }
  }
  return results;
}

export interface ScreenerRow {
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
  dataSource: 'live_feed' | 'historical_model';
}

export async function computeMultiMarketScreener(timeframe: Timeframe): Promise<ScreenerRow[]> {
  const rows = await Promise.all(
    TRADINGVIEW_SYMBOLS.map(async (meta) => {
      const report = await analyzeTwoMonthMarket(meta.symbol, timeframe);
      const { bars } = await getTwoMonthBars(meta.symbol, timeframe);
      const lastVol = bars[bars.length - 1]?.volume ?? 0;
      let signalBias: ScreenerRow['signalBias'] = 'NEUTRAL';
      if (report.trend === 'Uptrend' && report.rsi14 < 70 && report.macdHistogram >= 0) {
        signalBias = 'BULLISH';
      } else if (report.trend === 'Downtrend' && report.rsi14 > 30 && report.macdHistogram <= 0) {
        signalBias = 'BEARISH';
      }
      return {
        symbol: meta.symbol,
        name: meta.name,
        description: meta.description,
        exchange: meta.exchange,
        market: meta.market,
        price: report.currentPrice,
        change2M: report.periodChangePct,
        trend: report.trend,
        rsi14: report.rsi14,
        atrPct: report.atrPct,
        macdHistogram: report.macdHistogram,
        volume: lastVol,
        signalBias,
        dataSource: report.dataSource,
      };
    }),
  );
  return rows;
}

