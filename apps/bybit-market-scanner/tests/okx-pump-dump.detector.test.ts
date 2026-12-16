import { describe, expect, it } from 'vitest';
import { VolumeExplosionDetector } from '../src/modules/volume-explosion/volume-explosion.detector.js';
import type { OkxTrade } from '../src/modules/okx/okx.types.js';

const BASE = 1_700_000_000_000;

function trade(ts: number, price: number, size: number, side: 'buy' | 'sell' = 'buy'): OkxTrade {
  return { instId: 'BTC-USDC', tradeId: String(ts), px: String(price), sz: String(size), side, ts: String(ts) };
}

function exactDetector(cooldownMs = 60_000): VolumeExplosionDetector {
  return new VolumeExplosionDetector({
    windowsMs: [5_000],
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
});
