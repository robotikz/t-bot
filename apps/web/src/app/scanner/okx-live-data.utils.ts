import type { CandlestickData } from 'lightweight-charts';

export type OkxLiveTimeframe = '1h' | '15m';

export interface OkxLiveSubscription {
  channel: string;
  instId: string;
}

export function buildOkxLiveTickerSubscriptions(symbol: string): OkxLiveSubscription[] {
  return [
    { channel: 'tickers', instId: symbol },
  ];
}

export function buildOkxLiveCandleSubscriptions(symbol: string): OkxLiveSubscription[] {
  return [
    { channel: 'candle1H', instId: symbol },
    { channel: 'candle15m', instId: symbol },
  ];
}

export function parseOkxLiveTicker(row: unknown): number | null {
  if (!row || typeof row !== 'object') return null;
  const last = Number((row as { last?: unknown }).last);
  return Number.isFinite(last) && last > 0 ? last : null;
}

export function parseOkxLiveCandle(row: unknown): CandlestickData | null {
  if (!Array.isArray(row) || row.length < 5) return null;
  const timestamp = Number(row[0]);
  const open = Number(row[1]);
  const high = Number(row[2]);
  const low = Number(row[3]);
  const close = Number(row[4]);
  if (![timestamp, open, high, low, close].every(Number.isFinite) || timestamp <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) {
    return null;
  }
  return {
    time: Math.floor(timestamp / 1000) as CandlestickData['time'],
    open,
    high,
    low,
    close,
  };
}
