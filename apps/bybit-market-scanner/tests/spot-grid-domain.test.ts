import { describe, expect, it } from 'vitest';
import * as domain from '../src/modules/spot-grid/domain/index.js';
import { analyzeOpportunity, classifyWidth, DEFAULT_CONFIG } from '../src/modules/spot-grid/domain/index.js';
import type { AnalyzeInput, Candle } from '../src/modules/spot-grid/domain/index.js';

const M15 = 900_000;
const M5 = 300_000;
const END = 2_000_000 * M15;

function candle(timestamp: number, close = 105, low = 100, high = 110): Candle {
  return { timestamp, open: close, close, low, high, volume: 1, turnover: 105, isClosed: true };
}
function input(): AnalyzeInput {
  const ref = Array.from({ length: 48 }, (_, i) => candle(END - (52 - i) * M15, i % 2 ? 108 : 102));
  const observation = Array.from({ length: 4 }, (_, i) => candle(END - (4 - i) * M15));
  return { symbol: 'TESTUSDT', exchange: 'BYBIT', quoteCoin: 'USDT', ticker: { price: 101, turnover24h: 123, timestamp: END },
    now: END, candles15m: [...ref, ...observation], candles5m: [],
    fees: { buyRate: 0, sellRate: 0 }, order: { gridCount: 10, quotePerGrid: 20, minQuote: 1, minBase: 0.001 } };
}
function withCloses(values: number[]): Candle[] {
  return values.map((value, i) => candle(END - (4 - i) * M15, value, Math.min(100, value), Math.max(110, value)));
}
function changeObservations(x: AnalyzeInput, values: number[]): void {
  x.candles15m = [...x.candles15m.slice(0, -4), ...withCloses(values)];
}

describe('read-only spot-grid domain', () => {
  it('assesses an actual-duration stable reference and low entry zone deterministically, without mutation or execution', () => {
    const x = input();
    const before = JSON.parse(JSON.stringify(x));
    Object.freeze(x.ticker); Object.freeze(x.candles15m); Object.freeze(x.candles5m); Object.freeze(x);
    const result = analyzeOpportunity(x);
    expect(analyzeOpportunity(x)).toEqual(result);
    expect(x).toEqual(before);
    expect(result.status).toBe('READY_TO_LAUNCH');
    expect(result.range).toMatchObject({ low: 100, high: 110, durationMs: 48 * M15, touchesLow: 48, touchesHigh: 48,
      insidePercent: 100, driftPercent: 0, expansionPercent: 0, stability: 'STABLE', zone: 'LOW' });
    expect(result.range!.oscillations).toBeGreaterThan(2);
    expect(result.range!.referenceEndTime).toBe(new Date(END - 4 * M15).toISOString());
    expect(result.gridProfit.state).toBe('ESTIMATED');
    expect(result.gridProfit.assumptions.join(' ')).toContain('No fills');
    expect(Object.keys(domain).sort()).toEqual(['DEFAULT_CONFIG', 'analyzeOpportunity', 'classifyWidth']);
    expect(Object.keys(result)).not.toContain('execute');
  });

  it.each([[0.999, 'TOO_NARROW'], [1, 'NARROW'], [1.999, 'NARROW'], [2, 'PREFERRED'], [7.999, 'PREFERRED'],
    [8, 'WIDE'], [11.999, 'WIDE'], [12, 'VERY_WIDE'], [20, 'VERY_WIDE'], [20.001, 'EXTREME']] as const)
  ('classifies width %s as %s without rejecting on width', (width, category) => {
    expect(classifyWidth(width)).toBe(category);
    const x = input();
    x.candles15m = x.candles15m.map((v) => ({ ...v, low: 100, high: 100 + width, open: 100 + width / 2, close: 100 + width / 2 }));
    x.ticker.price = 100;
    x.config = { minOscillations: 0 };
    expect(analyzeOpportunity(x).status).toBe('READY_TO_LAUNCH');
  });

  it.each([[99, -10, 'BELOW_RANGE', 'OUTSIDE', 'DOWNSIDE_RISK'], [100, 0, 'WITHIN_RANGE', 'LOW', 'READY_TO_LAUNCH'],
    [102, 20, 'WITHIN_RANGE', 'LOW', 'READY_TO_LAUNCH'], [102.01, 20.1, 'WITHIN_RANGE', 'MID', 'WAIT_LOW_ZONE'],
    [108, 80, 'WITHIN_RANGE', 'HIGH', 'WAIT_LOW_ZONE'], [110, 100, 'WITHIN_RANGE', 'HIGH', 'WAIT_LOW_ZONE'],
    [111, 110, 'ABOVE_RANGE', 'OUTSIDE', 'RANGE_INVALID']] as const)
  ('uses unclamped position and explicit zones for price %s', (price, position, relation, zone, status) => {
    const x = input(); x.ticker.price = price;
    const result = analyzeOpportunity(x);
    expect(result.range!.positionPercent).toBeCloseTo(position);
    expect(result.range).toMatchObject({ priceVsRange: relation, zone });
    expect(result.status).toBe(status);
  });

  it('ignores a single extreme wick instead of using whole-window extrema', () => {
    const x = input(); x.candles15m = x.candles15m.map((v, i) => i === 10 ? { ...v, low: 1, high: 1000 } : v);
    expect(analyzeOpportunity(x).range).toMatchObject({ low: 100, high: 110 });
  });

  it('freezes historical boundaries and excludes observation candles, future, open and incomplete candles', () => {
    const x = input();
    const before = analyzeOpportunity(x);
    changeObservations(x, [105, 105, 111, 112]);
    x.ticker.price = 112;
    x.candles15m = [...x.candles15m, candle(END, 500, 500, 500), { ...candle(END - 100 * M15), isClosed: false }];
    x.candles5m = [candle(END, 1, 1, 1), { ...candle(END - M5, 1, 1, 1), isClosed: false }];
    const after = analyzeOpportunity(x);
    expect(after.range).toMatchObject({ low: before.range!.low, high: before.range!.high, boundaryVersion: before.range!.boundaryVersion });
    expect(after.status).toBe('UP_BREAKOUT');
    expect(after.breakout.observations).toContainEqual({ code: 'UPSIDE_CONFIRMED', timestamp: new Date(END).toISOString() });
    expect(after.timestamps.candle5mAt).toBeNull();
  });

  it('never forms a range with missing recent 15m observation or a gap in its reference', () => {
    const x = input(); x.candles15m = x.candles15m.filter((_, i) => i !== 49);
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', range: null });
    const y = input(); y.candles15m = y.candles15m.filter((_, i) => i !== 20);
    expect(analyzeOpportunity(y)).toMatchObject({ status: 'WAIT_RANGE', range: null });
  });

  it('uses the shorter contiguous reference duration when sufficient history exists', () => {
    const x = input(); x.candles15m = x.candles15m.slice(10);
    expect(analyzeOpportunity(x).range).toMatchObject({ durationMs: 38 * M15, startTime: new Date(END - 42 * M15).toISOString() });
  });

  it('rejects a trending reference, regardless of low-zone price', () => {
    const x = input();
    x.candles15m = x.candles15m.map((v, i) => i < 48 ? { ...v, open: 100 + i * 0.2, close: 100 + i * 0.2 } : v);
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('RANGE_INVALID');
    expect(r.range!.stabilityReasons).toContain('EXCESSIVE_DRIFT');
  });

  it('explains weak touches, oscillations, inside time, expansion and failed breaks', () => {
    const x = input();
    x.config = { minTouchesPerSide: 49, minOscillations: 50, minInsidePercent: 100, maxExpansionPercent: 10, maxFailedBreaks: 0, maxDriftPercent: 1000 };
    x.candles15m = x.candles15m.map((v, i) => i < 24 ? { ...v, low: 101, high: 109 } : i < 48 ? { ...v, low: i === 25 ? 90 : 100, high: 111 } : v);
    const r = analyzeOpportunity(x);
    expect(r.range!.stabilityReasons).toEqual(expect.arrayContaining(['INSUFFICIENT_LOW_TOUCHES', 'INSUFFICIENT_HIGH_TOUCHES', 'INSUFFICIENT_OSCILLATIONS', 'EXCESSIVE_EXPANSION', 'TOO_MANY_FAILED_BREAKS']));
    const y = input(); y.config = { boundaryQuantile: 0.25, minInsidePercent: 100 };
    y.candles15m = y.candles15m.map((v, i) => i < 4 ? { ...v, low: 90, close: 95, open: 95 } : v);
    expect(analyzeOpportunity(y).range!.stabilityReasons).toContain('INSUFFICIENT_TIME_INSIDE');
  });

  it('tracks downside, reentry and upside confirmation using only the out-of-sample window', () => {
    const x = input(); x.ticker.price = 112;
    changeObservations(x, [98, 105, 111, 112]);
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('UP_BREAKOUT');
    expect(r.breakout).toMatchObject({ downsideRisk: false, upsideConfirmed: true });
    expect(r.breakout.observations).toEqual([
      { code: 'DOWNSIDE_BREAK', timestamp: new Date(END - 3 * M15).toISOString() },
      { code: 'DOWNSIDE_REENTRY', timestamp: new Date(END - 2 * M15).toISOString() },
      { code: 'UPSIDE_BREAK', timestamp: new Date(END - M15).toISOString() },
      { code: 'UPSIDE_CONFIRMED', timestamp: new Date(END).toISOString() }
    ]);
    x.ticker.price = 105;
    const reentered = analyzeOpportunity(x);
    expect(reentered.breakout.upsideConfirmed).toBe(false);
    expect(reentered.breakout.observations.at(-1)?.code).toBe('TICKER_UPSIDE_REENTRY');
    expect(reentered.status).toBe('WAIT_LOW_ZONE');
  });

  it('uses 5m downside and reentry context only from the observation window and no later than now', () => {
    const x = input();
    x.candles5m = [candle(END - 5 * M15, 98, 98, 110), candle(END - M5, 98, 98, 110), candle(END, 98, 98, 110)];
    x.ticker.price = 99;
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('DOWNSIDE_RISK');
    expect(r.breakout.observations).toEqual([{ code: 'DOWNSIDE_BREAK', timestamp: new Date(END).toISOString() }]);
    x.ticker.price = 101;
    expect(analyzeOpportunity(x).status).toBe('DOWNSIDE_RISK');
    x.now = END + 1; x.ticker.timestamp = x.now;
    expect(analyzeOpportunity(x).breakout.observations.at(-1)?.code).toBe('TICKER_DOWNSIDE_REENTRY');
    x.candles5m = [candle(END - 5 * M15, 98, 98, 110), candle(END, 98, 98, 110)];
    expect(analyzeOpportunity(x).breakout.observations).toEqual([]);
  });

  it('uses completed 5m context after the last 15m close, but not a still-forming 5m candle', () => {
    const x = input(); x.now = END + M5; x.ticker.timestamp = x.now; x.ticker.price = 99;
    x.candles5m = [candle(END, 98, 98, 110), candle(END + M5, 98, 98, 110)];
    const r = analyzeOpportunity(x);
    expect(r.breakout.observations).toEqual([{ code: 'DOWNSIDE_BREAK', timestamp: new Date(END + M5).toISOString() }]);
    expect(r.timestamps.candle5mAt).toBe(new Date(END + M5).toISOString());
  });

  it('records failed wick breaks without declaring confirmed breakouts', () => {
    const x = input();
    x.candles5m = [candle(END - M5, 105, 99, 111)];
    const r = analyzeOpportunity(x);
    expect(r.breakout.observations).toEqual([
      { code: 'DOWNSIDE_FAILED_BREAK', timestamp: new Date(END).toISOString() },
      { code: 'UPSIDE_FAILED_BREAK', timestamp: new Date(END).toISOString() }
    ]);
    expect(r.breakout).toMatchObject({ downsideRisk: false, upsideConfirmed: false });
  });

  it('does not allow a stale ticker to erase newer downside evidence or indicate readiness', () => {
    const x = input(); changeObservations(x, [105, 105, 105, 98]);
    x.ticker.timestamp = END - M15;
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'DOWNSIDE_RISK', breakout: { downsideRisk: true } });
    changeObservations(x, [105, 105, 105, 105]);
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', reasons: ['STALE_TICKER'] });
  });

  it('treats a 5m reentry as invalidating an upside confirmation streak', () => {
    const x = input(); x.ticker.price = 112; changeObservations(x, [105, 111, 111, 111]);
    x.candles5m = [candle(END - 2 * M15 + M5, 105)];
    const r = analyzeOpportunity(x);
    expect(r.breakout.observations.map((v) => v.code)).toContain('UPSIDE_REENTRY');
    expect(r.breakout.upsideConfirmed).toBe(true); // the final two 15m closes form a new streak
  });

  it('resets the 15m upside streak on an intervening 5m downside close', () => {
    const x = input(); x.ticker.price = 112; changeObservations(x, [105, 105, 111, 111]);
    x.candles5m = [candle(END - M15 + M5, 98, 98, 110)];
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('DOWNSIDE_RISK');
    expect(r.breakout.upsideConfirmed).toBe(false);
    expect(r.breakout.observations.map((v) => v.code)).not.toContain('UPSIDE_CONFIRMED');
  });

  it('waits for more evidence when the reference is developing', () => {
    const x = input(); x.config = { minTouchesPerSide: 49 };
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('WAIT_RANGE');
    expect(r.range!.stability).toBe('DEVELOPING');
    expect(r.reasons).toContain('INSUFFICIENT_LOW_TOUCHES');
  });

  it('estimates fee-aware grid returns, detects unfavorable cycles and minimum order warnings', () => {
    const x = input(); x.order = { gridCount: 10, quotePerGrid: 5, minQuote: 10, minBase: 0.1 };
    delete x.fees;
    const unknown = analyzeOpportunity(x).gridProfit;
    expect(unknown).toMatchObject({ state: 'UNKNOWN', spacingPercent: 1.0000000000000009, netCycleReturnPercent: null });
    expect(unknown.minimumOrderWarning).toContain('quote amount');
    expect(unknown.minimumOrderWarning).toContain('base quantity');
    x.fees = { buyRate: 0.001, sellRate: 0.001 };
    const estimated = analyzeOpportunity(x).gridProfit;
    expect(estimated.state).toBe('ESTIMATED');
    expect(estimated.netCycleReturnPercent).toBeCloseTo((101 * 0.999 / (100 * 1.001) - 1) * 100);
    x.fees = { buyRate: 0.01, sellRate: 0.01 };
    expect(analyzeOpportunity(x).gridProfit.state).toBe('UNFAVORABLE');
  });

  it('requires positive net return and verified minimums before readiness', () => {
    const x = input();
    delete x.fees; delete x.order;
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', reasons: ['NET_FEE_ESTIMATE_UNKNOWN', 'MINIMUM_ORDER_UNVERIFIED'] });
    x.fees = { buyRate: 0.1, sellRate: 0 };
    x.order = { gridCount: 1, quotePerGrid: 20, minQuote: 1, minBase: 0.001 };
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', reasons: ['NET_FEE_ESTIMATE_UNFAVORABLE'], gridProfit: { state: 'UNFAVORABLE' } });
    x.fees = { buyRate: 0, sellRate: 0 }; x.order.minQuote = 21;
    expect(analyzeOpportunity(x).reasons).toContain('MINIMUM_ORDER_VIOLATION');
    x.order.minQuote = 1; x.order.minBase = 0.21;
    expect(analyzeOpportunity(x).reasons).toContain('MINIMUM_ORDER_VIOLATION');
    delete x.order.minBase;
    expect(analyzeOpportunity(x).reasons).toContain('MINIMUM_ORDER_UNVERIFIED');
    x.order.minBase = 0.001;
    expect(analyzeOpportunity(x).status).toBe('READY_TO_LAUNCH');
  });

  it('checks base minimum at the highest buy level, not only the first', () => {
    const x = input(); x.order = { gridCount: 10, quotePerGrid: 10, minQuote: 1, minBase: 0.095 };
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('WAIT_RANGE');
    expect(r.gridProfit.minimumOrderWarning).toContain('base quantity below minimum');
  });

  it('marks sustained 15m decline within an old stable range as current downside pressure', () => {
    const x = input(); changeObservations(x, [109, 106, 103, 101]);
    const r = analyzeOpportunity(x);
    expect(r).toMatchObject({ status: 'DOWNSIDE_RISK', range: { low: 100, high: 110, stability: 'UNSTABLE' }, breakout: { downsideRisk: true } });
    expect(r.reasons).toContain('CURRENT_DOWNSIDE_PRESSURE_15M');
    expect(r.breakout.observations).toContainEqual({ code: 'CURRENT_DOWNSIDE_PRESSURE_15M', timestamp: new Date(END).toISOString() });
    x.config = { pressureDropPercentOfWidth: 90 };
    expect(analyzeOpportunity(x).status).toBe('READY_TO_LAUNCH');
    x.config = {}; changeObservations(x, [109, 106, 107, 101]);
    expect(analyzeOpportunity(x).status).toBe('READY_TO_LAUNCH');
  });

  it('uses only fresh consecutive closed 5m candles for pressure', () => {
    const x = input();
    x.candles5m = [109, 107, 105, 104, 102, 101].map((p, i) => candle(END - (6 - i) * M5, p));
    expect(analyzeOpportunity(x).reasons).toContain('CURRENT_DOWNSIDE_PRESSURE_5M');
    x.candles5m = x.candles5m.filter((_, i) => i !== 2);
    const gap = analyzeOpportunity(x);
    expect(gap.status).toBe('READY_TO_LAUNCH');
    expect(gap.warnings.join(' ')).toContain('5m context is missing, stale, or has gaps');
    x.candles5m = [...x.candles5m, candle(END, 99, 99, 110)];
    expect(analyzeOpportunity(x).status).toBe('READY_TO_LAUNCH');
  });

  it('does not trust an unknown or disabled ticker to clear a downside or establish readiness', () => {
    const x = input(); x.ticker.timestamp = null;
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', reasons: ['UNKNOWN_TICKER_SOURCE_TIME'] });
    changeObservations(x, [105, 105, 105, 98]);
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'DOWNSIDE_RISK', breakout: { downsideRisk: true } });
    x.ticker.timestamp = END; x.useTicker = false; changeObservations(x, [105, 105, 105, 105]);
    expect(analyzeOpportunity(x)).toMatchObject({ status: 'WAIT_RANGE', reasons: ['TICKER_DISABLED'] });
  });

  it('does not let simultaneous conflicting 5m and 15m closes erase downside evidence', () => {
    const x = input(); changeObservations(x, [105, 105, 105, 98]);
    x.candles5m = [candle(END - M5, 105)];
    const r = analyzeOpportunity(x);
    expect(r.status).toBe('DOWNSIDE_RISK');
    expect(r.breakout.observations.map((v) => v.code)).not.toContain('DOWNSIDE_REENTRY');
    x.now = END + M5; x.ticker.timestamp = x.now;
    x.candles5m = [...x.candles5m, candle(END, 105)];
    expect(analyzeOpportunity(x).breakout.downsideRisk).toBe(false);
  });

  it('reports partial, stale and gapped 5m coverage but not complete coverage', () => {
    const x = input(); x.candles5m = Array.from({ length: 12 }, (_, i) => candle(END - (12 - i) * M5));
    expect(analyzeOpportunity(x).warnings.join(' ')).not.toContain('5m context');
    for (const index of [0, 5, 11]) {
      const y = { ...x, candles5m: x.candles5m.filter((_, i) => i !== index) };
      expect(analyzeOpportunity(y).warnings.join(' ')).toContain('5m context is missing, stale, or has gaps');
    }
  });

  it('rejects derived numeric overflow instead of emitting non-finite metrics', () => {
    const x = input();
    x.candles15m = x.candles15m.map((v) => ({ ...v, low: 1, high: 1e308, open: 1e308, close: 1e308 }));
    expect(() => analyzeOpportunity(x)).toThrow('finite');
    const y = input(); y.config = { pressure15mCandles: 2 };
    expect(() => analyzeOpportunity(y)).toThrow('configuration');
  });

  it('supports configurable thresholds and rejects invalid or ambiguous inputs', () => {
    const x = input(); x.config = { widthThresholds: { preferred: 3 } };
    expect(analyzeOpportunity(x).range!.category).toBe('WIDE');
    expect(classifyWidth(2.5, { ...DEFAULT_CONFIG.widthThresholds, preferred: 3 })).toBe('NARROW');
    x.config = { boundaryQuantile: 0.5 };
    expect(() => analyzeOpportunity(x)).toThrow(RangeError);
    x.config = {}; x.ticker.timestamp = END + 1;
    expect(() => analyzeOpportunity(x)).toThrow(RangeError);
    x.ticker.timestamp = END; x.candles15m = [...x.candles15m, x.candles15m[0]!];
    expect(() => analyzeOpportunity(x)).toThrow('Duplicate candle');
  });
});
