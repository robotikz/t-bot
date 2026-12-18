import type { Candle, MarketInstrument, MarketTicker, Timeframe } from './market.types.js';

export type MarketType = 'BYBIT' | 'SPOT' | 'UM_XPERP';

export interface MarketTrade {
  symbol: string;
  tradeId: string;
  price: number;
  size: number;
  turnover: number;
  side: 'BUY' | 'SELL';
  timestamp: number;
}

export interface MarketDataAdapter {
  getMarkets(quoteCoin?: string): Promise<MarketInstrument[]>;
  getTickers(): Promise<MarketTicker[]>;
  getTicker(symbol: string): Promise<MarketTicker>;
  getCandles(symbol: string, timeframe: Timeframe, limit?: number): Promise<Candle[]>;
  getTrades(symbol: string, limit?: number): Promise<MarketTrade[]>;
}
