import { describe, expect, it } from 'vitest';
import type { MarketAnalysis } from '../src/modules/analysis/analysis.types.js';
import type { Candle } from '../src/modules/market/market.types.js';
import { detectEarlyReversal } from '../src/modules/scanner/domain/early-reversal.js';

function makeCandles(volumes = Array(8).fill(100), closes = [98, 97, 96, 95.5, 95.7, 95.9, 96, 96.2]): Candle[] {
  const lows = [98, 97, 96, 95, 95.2, 95.4, 95.6, 95.8];
  return closes.map((close, index) => ({
    timestamp: index,
    open: close - 0.1,
    high: close + 0.2,
    low: lows[index] ?? close - 0.2,
    close,
    volume: volumes[index] ?? 100,
    turnover: close * (volumes[index] ?? 100),
    isClosed: true
  }));
}

function makeAnalysis(support = 95.5): MarketAnalysis {
  return {
    symbol: 'NEARUSDC',
    price: 96.2,
    change24hPercent: -6,
    volume24h: 1_000,
    turnover24h: 100_000,
    timeframe: '15m',
    rangeHigh: 102,
    rangeLow: 95,
    rangePercent: 7.4,
    support,
    resistance: 102,
    distanceToSupportPercent: Math.abs((96.2 - support) / support) * 100,
    distanceToResistancePercent: 6,
    positionInRangePercent: 17,
    volatilityPercent: 1,
    trendDirection: 'DOWN',
    trendStrength: 80,
    liquidityScore: 80,
    gridScore: 40,
    rejectionReasons: []
  };
}

describe('detectEarlyReversal', () => {
  it('does not flag a falling coin that has not rebounded', () => {
    const closes = [98, 97, 96, 95.5, 95.4, 95.3, 95.2, 95.1];
    const result = detectEarlyReversal(makeCandles(undefined, closes), 95.15, [makeAnalysis()]);
    expect(result.rebound).toBe(false);
    expect(result.reboundPercent).toBeCloseTo(0.16, 1);
    expect(result.reversalStatus).toBe('NONE');
  });

  it('marks a support-area recovery as an early reversal watch without volume confirmation', () => {
    const result = detectEarlyReversal(makeCandles(), 96.2, [makeAnalysis()]);
    expect(result.rebound).toBe(true);
    expect(result.reboundPercent).toBeCloseTo(1.26, 1);
    expect(result.reversalStatus).toBe('EARLY_REVERSAL_WATCH');
  });

  it('confirms the rebound when recent volume increases', () => {
    const volumes = [100, 100, 100, 100, 100, 100, 160, 180];
    const result = detectEarlyReversal(makeCandles(volumes), 96.2, [makeAnalysis()]);
    expect(result.rebound).toBe(true);
    expect(result.reversalStatus).toBe('EARLY_REVERSAL_CONFIRMED');
  });

  it('keeps an unconfirmed rebound on watch when volume confirmation is absent', () => {
    const volumes = [100, 100, 100, 100, 100, 100, 100, 100];
    const result = detectEarlyReversal(makeCandles(volumes), 96.2, [makeAnalysis()]);
    expect(result.rebound).toBe(true);
    expect(result.reversalStatus).toBe('EARLY_REVERSAL_WATCH');
  });

  it('does not flag an attempted recovery that fails on the latest candle', () => {
    const closes = [98, 97, 96, 95.5, 95.7, 96, 96.2, 96.1];
    const result = detectEarlyReversal(makeCandles(undefined, closes), 96.1, [makeAnalysis()]);
    expect(result.rebound).toBe(false);
    expect(result.reversalStatus).toBe('NONE');
  });
});
