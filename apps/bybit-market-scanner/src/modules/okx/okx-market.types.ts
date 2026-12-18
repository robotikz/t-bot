import type { Candle, MarketInstrument, MarketTicker, Timeframe } from '../market/market.types.js';
import type { MarketDataAdapter, MarketTrade } from '../market/market-data.types.js';
import type { OkxInstrument, OkxMarketType } from './okx.types.js';

export interface OkxTicker {
  instType: OkxMarketType;
  instId: string;
  last: string;
  lastSz: string;
  askPx: string;
  bidPx: string;
  open24h: string;
  high24h: string;
  low24h: string;
  vol24h: string;
  volCcy24h: string;
  ts: string;
}

export type OkxCandle = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string
];

export interface OkxTradeRow {
  instId: string;
  tradeId: string;
  px: string;
  sz: string;
  side: 'buy' | 'sell';
  ts: string;
}

export interface OkxMarketAdapter extends MarketDataAdapter {
  readonly marketType: 'SPOT' | 'UM_XPERP';
  getMarkets(quoteCoin?: string): Promise<MarketInstrument[]>;
  getTickers(): Promise<MarketTicker[]>;
  getTicker(symbol: string): Promise<MarketTicker>;
  getCandles(symbol: string, timeframe: Timeframe, limit?: number): Promise<Candle[]>;
  getTrades(symbol: string, limit?: number): Promise<MarketTrade[]>;
}

export function mapOkxInstrument(instrument: OkxInstrument, quoteCoin: string): MarketInstrument {
  return {
    symbol: instrument.instId,
    baseCoin: instrument.baseCcy || instrument.instFamily?.split('-')[0] || instrument.instId.split('-')[0] || '',
    quoteCoin,
    status: instrument.state === 'live' ? 'Trading' : instrument.state,
    lotSizeFilter: { qtyStep: instrument.lotSz },
    minOrderQty: instrument.minSz,
    tickSize: instrument.tickSz,
    quotePrecision: instrument.tickSz.includes('.') ? String(instrument.tickSz.split('.')[1]?.length ?? 0) : '0'
  };
}

export function mapOkxTicker(ticker: OkxTicker, isXPerp: boolean): MarketTicker {
  const lastPrice = Number(ticker.last);
  const open24h = Number(ticker.open24h);
  const high24h = Number(ticker.high24h);
  const low24h = Number(ticker.low24h);
  const volume24h = isXPerp ? Number(ticker.volCcy24h) : Number(ticker.vol24h);
  const quoteTurnover = Number(ticker.volCcy24h);
  const turnover24h = isXPerp ? quoteTurnover * lastPrice : quoteTurnover;
  const timestamp = Number(ticker.ts);
  const bidPrice = Number(ticker.bidPx);
  const askPrice = Number(ticker.askPx);

  if (
    ![lastPrice, open24h, high24h, low24h, volume24h, turnover24h, timestamp].every(Number.isFinite) ||
    lastPrice <= 0 || open24h <= 0 || volume24h < 0 || turnover24h < 0
  ) {
    throw new Error(`Malformed OKX ticker: ${ticker.instId}`);
  }

  return {
    symbol: ticker.instId,
    lastPrice,
    change24hPercent: ((lastPrice - open24h) / open24h) * 100,
    high24h,
    low24h,
    volume24h,
    turnover24h,
    ...(isXPerp ? { turnover24hEstimated: true } : {}),
    ...(Number.isFinite(bidPrice) && bidPrice > 0 ? { bidPrice } : {}),
    ...(Number.isFinite(askPrice) && askPrice > 0 ? { askPrice } : {}),
    timestamp
  };
}

export function mapOkxCandle(row: OkxCandle, isXPerp: boolean): Candle {
  const [timestamp, open, high, low, close, volume, volumeCurrency, volumeQuote, confirm] = row;
  const candle: Candle = {
    timestamp: Number(timestamp),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(isXPerp ? volumeCurrency : volume),
    turnover: Number(isXPerp ? volumeQuote : volumeQuote || volumeCurrency),
    isClosed: confirm === '1'
  };

  if (
    ![
      candle.timestamp,
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
      candle.turnover
    ].every(Number.isFinite)
  ) {
    throw new Error('Malformed OKX candle payload');
  }
  return candle;
}

export function mapOkxTrade(row: OkxTradeRow): MarketTrade {
  const price = Number(row.px);
  const rawSize = Number(row.sz);
  const size = rawSize;
  const timestamp = Number(row.ts);
  if (![price, rawSize, timestamp].every(Number.isFinite) || price <= 0 || rawSize < 0) {
    throw new Error(`Malformed OKX trade: ${row.instId}`);
  }
  return {
    symbol: row.instId,
    tradeId: row.tradeId,
    price,
    size,
    turnover: price * size,
    side: row.side === 'buy' ? 'BUY' : 'SELL',
    timestamp
  };
}
