import { describe, expect, it } from 'vitest';
import { buildOkxLiveCandleSubscriptions, buildOkxLiveTickerSubscriptions, parseOkxLiveCandle, parseOkxLiveTicker } from './okx-live-data.utils';

describe('OKX live market data helpers', () => {
  it('creates one ticker and one subscription per chart timeframe for only the selected instrument', () => {
    expect(buildOkxLiveTickerSubscriptions('BTC-USD_UM_XPERP-310404')).toEqual([
      { channel: 'tickers', instId: 'BTC-USD_UM_XPERP-310404' },
    ]);
    expect(buildOkxLiveCandleSubscriptions('BTC-USD_UM_XPERP-310404')).toEqual([
      { channel: 'candle1H', instId: 'BTC-USD_UM_XPERP-310404' },
      { channel: 'candle15m', instId: 'BTC-USD_UM_XPERP-310404' },
    ]);
  });

  it('parses valid ticker and candle updates and ignores malformed payloads', () => {
    expect(parseOkxLiveTicker({ last: '67234.5' })).toBe(67234.5);
    expect(parseOkxLiveTicker({ last: '0' })).toBeNull();
    expect(parseOkxLiveCandle(['1710000000000', '10', '12', '9', '11', '3'])).toEqual({
      time: 1710000000,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
    });
    expect(parseOkxLiveCandle(['bad', '10', '12', '9', '11'])).toBeNull();
  });
});
