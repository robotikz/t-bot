import { describe, expect, it } from 'vitest';
import { VolumeExplosionDetector } from '../src/modules/volume-explosion/volume-explosion.detector.js';
import type { OkxTrade } from '../src/modules/okx/okx.types.js';

const BASE = 1_700_000_000_000;

function trade(ts: number, price: number, size: number, side: 'buy' | 'sell' = 'buy'): OkxTrade {
  return { instId: 'BTC-USDC', tradeId: String(ts), px: String(price), sz: String(size), side, ts: String(ts) };
}

function exactDetector(cooldownMs = 60_000, windowMs = 5_000): VolumeExplosionDetector {
  return new VolumeExplosionDetector({
    windowsMs: [windowMs],
    baselineSamples: 20,
    minRatio: 1.5,
    minPriceChangePercent: 0.5,
    minTurnover: 500,
    minTradeCount: 5,
    signalCooldownMs: cooldownMs
  });
}

function warmBaseline(detector: VolumeExplosionDetector): void {
  for (let bucket = 0; bucket < 20; bucket++) {
    for (let tradeIndex = 0; tradeIndex < 5; tradeIndex++) {
      detector.addTrade(trade(BASE + bucket * 5_000 + 100 + tradeIndex * 100, 100, 2, 'buy'));
    }
  }
}

describe('OKX PUMP/DUMP detector', () => {
  it('has no signal during warm-up', () => {
    const detector = exactDetector();
    for (let bucket = 0; bucket < 19; bucket++) {
      for (let tradeIndex = 0; tradeIndex < 5; tradeIndex++) {
        detector.addTrade(trade(BASE + bucket * 5_000 + 100 + tradeIndex * 100, 100, 2, 'buy'));
      }
    }

    const signals = detector.addTrade(trade(BASE + 95_500, 101, 200, 'buy'));
    expect(signals).toHaveLength(0);
  });

  it('emits PUMP for >=0.5% rise with turnover, ratio and 5 trades', () => {
    const detector = exactDetector();
    warmBaseline(detector);

    const start = BASE + 100_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(start + i * 100, 100, 20, 'buy'));
    const signals = detector.addTrade(trade(start + 400, 100.6, 20, 'buy'));

    expect(signals).toHaveLength(1);
    expect(signals[0]?.direction).toBe('PUMP');
    expect(signals[0]?.priceChangePercent).toBeGreaterThanOrEqual(0.5);
    expect(signals[0]?.volumeRatio).toBeGreaterThanOrEqual(1.5);
    expect(signals[0]?.turnover).toBeGreaterThanOrEqual(500);
    expect(signals[0]?.tradeCount).toBeGreaterThanOrEqual(5);
  });

  it('emits DUMP for <=-0.5% drop with turnover, ratio and 5 trades', () => {
    const detector = exactDetector();
    warmBaseline(detector);

    const start = BASE + 100_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(start + i * 100, 100, 20, 'sell'));
    const signals = detector.addTrade(trade(start + 400, 99.4, 20, 'sell'));

    expect(signals).toHaveLength(1);
    expect(signals[0]?.direction).toBe('DUMP');
    expect(signals[0]?.priceChangePercent).toBeLessThanOrEqual(-0.5);
  });

  it('rejects price movement below threshold and volume below ratio', () => {
    const detector = exactDetector();
    warmBaseline(detector);

    const start = BASE + 100_000;
    for (let i = 0; i < 5; i++) detector.addTrade(trade(start + i * 100, 100.1, 20, 'buy'));
    expect(detector.addTrade(trade(start + 500, 100.1, 20, 'buy'))).toHaveLength(0);

    const lowVolumeDetector = exactDetector();
    warmBaseline(lowVolumeDetector);
    const lowStart = BASE + 100_000;
    for (let i = 0; i < 5; i++) lowVolumeDetector.addTrade(trade(lowStart + i * 100, 100, 1, 'buy'));
    expect(lowVolumeDetector.addTrade(trade(lowStart + 500, 101, 1, 'buy'))).toHaveLength(0);
  });

  it('applies 60-second cooldown per instrument and direction', () => {
    const detector = exactDetector(60_000);
    warmBaseline(detector);

    const first = BASE + 100_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(first + i * 100, 100, 20, 'buy'));
    expect(detector.addTrade(trade(first + 400, 100.6, 20, 'buy'))).toHaveLength(1);

    const duplicate = BASE + 130_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(duplicate + i * 100, 100, 20, 'buy'));
    expect(detector.addTrade(trade(duplicate + 400, 100.6, 20, 'buy'))).toHaveLength(0);

    const afterCooldown = BASE + 160_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(afterCooldown + i * 100, 100, 20, 'buy'));
    expect(detector.addTrade(trade(afterCooldown + 400, 100.6, 20, 'buy'))).toHaveLength(1);
  });

  it.each([
    { windowMs: 5_000, label: '5s' },
    { windowMs: 15_000, label: '15s' },
    { windowMs: 60_000, label: '60s' }
  ])('uses an independent $label rolling window and advances each baseline bucket once', ({ windowMs }) => {
    const detector = exactDetector(60_000, windowMs);
    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        detector.addTrade(trade(BASE + bucket * windowMs + 100 + i * 10, 100, 2));
      }
    }
    const start = BASE + 20 * windowMs + 100;
    const output = [];
    for (let i = 0; i < 4; i++) output.push(...detector.addTrade(trade(start + i * 10, 100, 20)));
    output.push(...detector.addTrade(trade(start + 40, 100.6, 20)));
    expect(output).toHaveLength(1);
    expect(output[0]?.windowSeconds).toBe(windowMs / 1000);
    expect(output[0]?.direction).toBe('PUMP');
  });

  it('deduplicates exchange trade IDs before sample and trade counting', () => {
    const detector = exactDetector();
    warmBaseline(detector);
    const repeated = trade(BASE + 100_100, 100, 20);
    for (let i = 0; i < 4; i++) detector.addTrade(trade(BASE + 100_000 + i * 50, 100, 20));
    detector.addTrade(repeated);
    expect(detector.addTrade(repeated)).toHaveLength(0);
    const signal = detector.addTrade(trade(BASE + 100_500, 100.6, 20));
    expect(signal[0]?.tradeCount).toBe(5);
  });

  it('does not duplicate finalized baseline buckets when several trades share the current bucket', () => {
    const detector = exactDetector();
    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        detector.addTrade(trade(BASE + bucket * 5_000 + 100 + i * 50, 100, bucket + 1));
      }
    }
    const start = BASE + 100_000;
    for (let i = 0; i < 4; i++) detector.addTrade(trade(start + i * 100, 100, 20));
    const [signal] = detector.addTrade(trade(start + 400, 100.6, 20));
    expect(signal?.averageTurnover).toBe(5_250);
  });

  it('orders recent out-of-order trades by exchange timestamp and keeps market cooldowns isolated', () => {
    const detector = exactDetector(60_000);
    warmBaseline(detector);
    const start = BASE + 100_000;
    const tradeAt = (offset: number, price: number, marketType: 'SPOT' | 'UM_XPERP') => ({
      ...trade(start + offset, price, 20),
      marketType
    });
    const reordered = [
      tradeAt(0, 100, 'SPOT'),
      tradeAt(200, 100.2, 'SPOT'),
      tradeAt(100, 100.1, 'SPOT'),
      tradeAt(300, 100.4, 'SPOT'),
      tradeAt(400, 100.6, 'SPOT')
    ];
    let spotSignals: ReturnType<typeof detector.addTrade> = [];
    for (const item of reordered) spotSignals = detector.addTrade(item);
    expect(spotSignals[0]?.direction).toBe('PUMP');

    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        detector.addTrade({
          ...trade(BASE + bucket * 5_000 + 100 + i * 10, 100, 2),
          marketType: 'UM_XPERP'
        });
      }
    }
    let perpSignals: ReturnType<typeof detector.addTrade> = [];
    for (const item of reordered.map((item) => ({ ...item, marketType: 'UM_XPERP' as const }))) {
      perpSignals = detector.addTrade(item);
    }
    expect(perpSignals[0]?.marketType).toBe('UM_XPERP');
  });
});
