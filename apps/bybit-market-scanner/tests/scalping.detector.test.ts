import { describe, expect, it, vi } from 'vitest';
import {
  calculateScalpingScore, DEFAULT_SCALPING_SETTINGS, getScalpingLevel, ScalpingDetector,
  type ScalpingMarket, type ScalpingOptions, type ScalpingSignal
} from '../src/modules/scalping/scalping.detector.js';
import type { OkxTrade } from '../src/modules/okx/okx.types.js';
import type { OkxTicker } from '../src/modules/okx/okx-market.types.js';

const BASE = 1_700_000_000_000;
let id = 0;
function trade(offset: number, price = 100, size = 1, side: 'buy' | 'sell' = 'buy',
  marketType: ScalpingMarket = 'UM_XPERP', instId = 'BTC-USDC'): OkxTrade {
  return { marketType, instId, tradeId: String(++id), px: String(price), sz: String(size), side, ts: String(BASE + offset) };
}
function ticker(offset: number, market: ScalpingMarket = 'UM_XPERP', instId = 'BTC-USDC',
  overrides: Partial<OkxTicker> = {}): OkxTicker {
  return { instType: market === 'SPOT' ? 'SPOT' : 'FUTURES', instId, last: '100', lastSz: '1',
    askPx: '100.05', bidPx: '99.95', open24h: '100', high24h: '101', low24h: '99',
    vol24h: '100000', volCcy24h: market === 'SPOT' ? '200000' : '2000', ts: String(BASE + offset), ...overrides };
}
function prepare(detector: ScalpingDetector, market: ScalpingMarket = 'UM_XPERP', instId = 'BTC-USDC'): void {
  for (let t = 0; t <= 60_000; t += 5_000) detector.addTrade(trade(t, 100, 1, 'buy', market, instId));
}
function burst(detector: ScalpingDetector, start: number, endPrice: number, market: ScalpingMarket = 'UM_XPERP',
  instId = 'BTC-USDC', side: 'buy' | 'sell' = endPrice < 100 ? 'sell' : 'buy'): void {
  detector.addTrade(trade(start + 100, 100, 10, side, market, instId));
  detector.addTrade(trade(start + 200, 100, 10, side, market, instId));
  detector.addTrade(trade(start + 300, endPrice, 10, side, market, instId));
}
function close(detector: ScalpingDetector, offset: number, market: ScalpingMarket = 'UM_XPERP',
  instId = 'BTC-USDC'): ScalpingSignal[] {
  detector.updateTicker(market, ticker(offset, market, instId));
  return detector.addTrade(trade(offset, 100, 1, 'buy', market, instId));
}
function setup(options: ScalpingOptions = {}): ScalpingDetector {
  return new ScalpingDetector({ minScore: 0, ...options });
}

describe('scalping score and level', () => {
  it('normalizes only available weighted indicators and clamps strengths', () => {
    expect(calculateScalpingScore({ relativeVolume: 1, delta: 0.5 })).toEqual({ score: 75, coveragePercent: 40 });
    expect(calculateScalpingScore({ relativeVolume: 4, delta: -2, cvd: NaN })).toEqual({ score: 50, coveragePercent: 40 });
    expect(calculateScalpingScore({})).toEqual({ score: 0, coveragePercent: 0 });
    expect(calculateScalpingScore({ vwap: 0.5 }, { ...DEFAULT_SCALPING_SETTINGS.weights, vwap: 20 }))
      .toEqual({ score: 50, coveragePercent: 18 });
  });
  it('uses inclusive configurable level cutoffs', () => {
    expect([39, 40, 54, 55, 74, 75, 100, NaN].map((n) => getScalpingLevel(n))).toEqual(['NONE', 'WATCH', 'WATCH', 'SETUP', 'SETUP', 'CONFIRMED', 'CONFIRMED', 'NONE']);
    expect(getScalpingLevel(30, { low: 10, medium: 20, high: 30 })).toBe('CONFIRMED');
  });
  it('rejects invalid configuration', () => {
    expect(() => new ScalpingDetector({ maxTradeIds: 20_001 })).toThrow(RangeError);
    expect(() => new ScalpingDetector({ levelCutoffs: { low: 90 } })).toThrow(RangeError);
  });
});

describe('ScalpingDetector', () => {
  it.each([
    ['UM_XPERP', 100.2, 'LONG', true], ['UM_XPERP', 99.8, 'SHORT', true],
    ['SPOT', 100.2, 'BUY', false]
  ] as const)('emits %s %s as %s with honest partial coverage', (market, price, direction, estimated) => {
    const detector = setup();
    prepare(detector, market);
    burst(detector, 65_000, price, market);
    const [signal] = close(detector, 70_000, market);
    expect(signal).toMatchObject({ instrument: 'BTC-USDC', marketType: market, direction, turnoverEstimated: estimated });
    expect(signal!.priceChangePercent * (price > 100 ? 1 : -1)).toBeGreaterThan(0.03);
    expect(signal!.relativeVolume).toBeGreaterThan(1.15);
    expect(signal!.delta).toBe(price > 100 ? 1 : -1);
    expect(signal!.coveragePercent).toBe(65); // rvol + delta + momentum + VWAP
    expect(signal!.score).toBeGreaterThanOrEqual(0);
    expect(signal!.score).toBeLessThanOrEqual(100);
    expect(signal!.spreadPercent).toBeCloseTo(0.1);
  });

  it('never emits a spot sell or a signal during warmup or before the activity bin closes', () => {
    const detector = setup();
    detector.updateTicker('SPOT', ticker(65_300, 'SPOT'));
    prepare(detector, 'SPOT');
    const early = trade(64_000, 99, 50, 'sell', 'SPOT');
    expect(detector.addTrade(early)).toEqual([]);
    burst(detector, 65_000, 99.8, 'SPOT');
    expect(close(detector, 70_000, 'SPOT')).toEqual([]);
  });

  it('enforces configurable activity, momentum and relative-volume thresholds', () => {
    for (const options of [{ minTradeCount: 4 }, { minMomentumPercent: 0.3 }, { minRelativeVolume: 100 }]) {
      const detector = setup(options);
      prepare(detector);
      burst(detector, 65_000, 100.2);
      expect(close(detector, 70_000)).toEqual([]);
    }
  });

  it('isolates markets and symbols even with identical trade IDs', () => {
    const detector = setup();
    for (const [market, symbol] of [['SPOT', 'BTC-USDC'], ['UM_XPERP', 'BTC-USDC'], ['SPOT', 'ETH-USDC']] as const) {
      id = 0;
      prepare(detector, market, symbol);
      burst(detector, 65_000, 100.2, market, symbol);
      expect(close(detector, 70_000, market, symbol)[0]).toMatchObject({ marketType: market, instrument: symbol });
    }
  });

  it('ignores duplicate IDs and rejects late trades without changing activity, prices, or time', () => {
    const detector = setup();
    prepare(detector);
    const a = trade(65_100, 100, 10);
    const b = trade(65_200, 100, 10);
    detector.addTrade(a);
    detector.addTrade(b);
    expect(detector.addTrade({ ...a, ts: String(BASE + 65_250), px: '9999' })).toEqual([]);
    expect(detector.addTrade(trade(65_150, 1000, 1000))).toEqual([]);
    expect(close(detector, 70_000)).toEqual([]); // Only two accepted trades in the closed bin.
    burst(detector, 75_000, 100.2);
    const [signal] = close(detector, 80_000);
    expect(signal!.priceChangePercent).toBeCloseTo(0.2);
    expect(signal!.delta).toBe(1);
  });

  it('rejects stale, future, crossed, illiquid and wrong-market tickers', () => {
    for (const bad of [
      ticker(59_000), ticker(70_001), ticker(70_000, 'UM_XPERP', 'BTC-USDC', { bidPx: '101', askPx: '100' }),
      ticker(70_000, 'UM_XPERP', 'BTC-USDC', { bidPx: '99', askPx: '101' }),
      ticker(70_000, 'UM_XPERP', 'BTC-USDC', { volCcy24h: '999' }),
      ticker(70_000, 'SPOT')
    ]) {
      const detector = setup();
      prepare(detector);
      burst(detector, 65_000, 100.2);
      detector.updateTicker('UM_XPERP', bad);
      expect(detector.addTrade(trade(70_000))).toEqual([]);
    }
  });

  it('does not replace a newer ticker with an older one, and can emit later in the same bucket with a fresh ticker', () => {
    const detector = setup();
    prepare(detector);
    burst(detector, 65_000, 100.2);
    detector.updateTicker('UM_XPERP', ticker(69_000));
    detector.updateTicker('UM_XPERP', ticker(68_000, 'UM_XPERP', 'BTC-USDC', { bidPx: '101', askPx: '100' }));
    expect(detector.addTrade(trade(70_000))).toHaveLength(1);

    const delayed = setup();
    prepare(delayed);
    burst(delayed, 65_000, 100.2);
    expect(delayed.addTrade(trade(70_000))).toEqual([]);
    delayed.updateTicker('UM_XPERP', ticker(70_100));
    expect(delayed.addTrade(trade(70_100))).toHaveLength(1);
  });

  it('suppresses repeats, permits level upgrades without extending cooldown, then emits anew', () => {
    const detector = setup({ weights: { relativeVolume: 0, delta: 0, cvd: 0, momentum: 1, ema: 0, vwap: 0, sweep: 0 },
      levelCutoffs: { low: 10, medium: 50, high: 65 }, cooldownMs: 25_000 });
    prepare(detector);
    burst(detector, 65_000, 100.06);
    expect(close(detector, 70_000)[0]?.level).toBe('WATCH');
    burst(detector, 70_000, 100.06);
    expect(close(detector, 75_000)).toEqual([]);
    burst(detector, 75_000, 100.25);
    expect(close(detector, 80_000)[0]?.level).toBe('CONFIRMED');
    burst(detector, 80_000, 100.25);
    expect(close(detector, 85_000)).toEqual([]);
    burst(detector, 90_000, 100.25);
    expect(close(detector, 95_000)).toHaveLength(1);
  });

  it('maintains separate cooldowns for long and short', () => {
    const detector = setup();
    prepare(detector);
    burst(detector, 65_000, 100.2);
    expect(close(detector, 70_000)[0]?.direction).toBe('LONG');
    burst(detector, 70_000, 99.8);
    expect(close(detector, 75_000)[0]?.direction).toBe('SHORT');
  });

  it('requires observed closed minute bars for EMA and sweep rather than filling gaps', () => {
    const detector = setup();
    for (let minute = 0; minute < 20; minute++) detector.addTrade(trade(minute * 60_000, 100));
    const start = 20 * 60_000;
    for (let t = start; t <= start + 60_000; t += 5_000) detector.addTrade(trade(t));
    burst(detector, start + 65_000, 100.2);
    const [signal] = close(detector, start + 70_000);
    expect(signal!.coveragePercent).toBe(100);

    const sparse = setup();
    sparse.addTrade(trade(0));
    for (let t = start; t <= start + 60_000; t += 5_000) sparse.addTrade(trade(t));
    burst(sparse, start + 65_000, 100.2);
    const [partial] = close(sparse, start + 70_000);
    expect(partial!.coveragePercent).toBeLessThan(100);
  });

  it('rejects far-future events and evicts inactive state', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(BASE + 70_000);
      const detector = setup({ inactiveMs: 1_000 });
      prepare(detector);
      burst(detector, 65_000, 100.2);
      expect(detector.addTrade(trade(90_000))).toEqual([]);
      vi.advanceTimersByTime(1_001);
      expect(close(detector, 70_000)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('bounds ID retention and instrument state', () => {
    const limited = setup({ maxTradeIds: 2, minTradeCount: 4 });
    prepare(limited);
    const a = trade(65_100, 100, 10);
    limited.addTrade(a);
    limited.addTrade(trade(65_200, 100, 10));
    limited.addTrade(trade(65_300, 100, 10));
    // Once capacity evicts its ID, an on-time event with that ID can be accepted again.
    limited.addTrade({ ...a, ts: String(BASE + 65_400), px: '100.2' });
    expect(close(limited, 70_000)).toHaveLength(1);

    const detector = setup({ maxInstruments: 1 });
    prepare(detector);
    prepare(detector, 'UM_XPERP', 'ETH-USDC'); // Evicts the original instrument.
    burst(detector, 65_000, 100.2);
    expect(close(detector, 70_000)).toEqual([]);
  });
});
