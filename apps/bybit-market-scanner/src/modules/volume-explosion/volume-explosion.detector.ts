import type { OkxTrade } from '../okx/okx.types.js';

export interface VolumeExplosionSignal {
  instId: string;
  windowSeconds: number;
  turnover: number;
  averageTurnover: number;
  volumeRatio: number;
  tradeCount: number;
  priceChangePercent: number;
  direction: 'PUMP' | 'DUMP';
  detectedAt: number;
}

interface TradePoint {
  timestamp: number;
  turnover: number;
  price: number;
  side: 'buy' | 'sell';
}

export interface VolumeExplosionDetectorOptions {
  windowsMs?: number[];
  baselineSamples?: number;
  minRatio?: number;
  minPriceChangePercent?: number;
  minTurnover?: number;
  minTradeCount?: number;
  signalCooldownMs?: number;
  inactiveEvictionMs?: number;
}

export class VolumeExplosionDetector {
  private readonly trades = new Map<string, TradePoint[]>();
  private readonly history = new Map<string, Map<number, number[]>>();
  private readonly lastBucket = new Map<string, Map<number, number>>();
  private readonly bucketTurnover = new Map<string, Map<number, number>>();
  private readonly lastSignalAt = new Map<string, number>();
  private readonly lastSeenAt = new Map<string, number>();
  private latestTimestamp = 0;
  private lastEvictionSweepAt = 0;

  private readonly windowsMs: number[];
  private readonly maxWindowMs: number;
  private readonly baselineSamples: number;
  private readonly minRatio: number;
  private readonly minPriceChangePercent: number;
  private readonly minTurnover: number;
  private readonly minTradeCount: number;
  private readonly signalCooldownMs: number;
  private readonly inactiveEvictionMs: number;

  constructor(options: VolumeExplosionDetectorOptions = {}) {
    const windows = (options.windowsMs ?? [5_000])
      .filter((value) => Number.isFinite(value) && value > 0)
      .map((value) => Math.floor(value));

    this.windowsMs = [5_000, ...Array.from(new Set(windows)).filter((value) => value === 5_000)].slice(0, 1);
    this.maxWindowMs = 5_000;
    this.baselineSamples = Math.max(1, Math.floor(options.baselineSamples ?? 20));
    this.minRatio = Math.max(1, options.minRatio ?? 1.5);
    this.minPriceChangePercent = Math.max(0.01, options.minPriceChangePercent ?? 0.5);
    this.minTurnover = Math.max(0, options.minTurnover ?? 500);
    this.minTradeCount = Math.max(1, Math.floor(options.minTradeCount ?? 5));
    this.signalCooldownMs = Math.max(0, Math.floor(options.signalCooldownMs ?? 60_000));
    this.inactiveEvictionMs = Math.max(
      this.maxWindowMs * 3,
      Math.floor(options.inactiveEvictionMs ?? 15 * 60_000)
    );
  }

  addTrade(trade: OkxTrade): VolumeExplosionSignal[] {
    const timestamp = Number(trade.ts);
    const price = Number(trade.px);
    const turnover = price * Number(trade.sz);
    if (!Number.isFinite(timestamp) || !Number.isFinite(price) || !Number.isFinite(turnover) || turnover <= 0) {
      return [];
    }

    this.latestTimestamp = Math.max(this.latestTimestamp, timestamp);
    this.lastSeenAt.set(trade.instId, Math.max(this.lastSeenAt.get(trade.instId) ?? 0, timestamp));

    const points = this.trades.get(trade.instId) ?? [];
    this.insertByTimestamp(points, { timestamp, turnover, price, side: trade.side });

    const cutoff = this.latestTimestamp - this.maxWindowMs * 2;
    while (points.length && points[0]!.timestamp < cutoff) points.shift();
    this.trades.set(trade.instId, points);

    const bucketMap = this.bucketTurnover.get(trade.instId) ?? new Map<number, number>();
    const tradeBucket = Math.floor(timestamp / 5_000);
    bucketMap.set(tradeBucket, (bucketMap.get(tradeBucket) ?? 0) + turnover);
    this.bucketTurnover.set(trade.instId, bucketMap);

    this.evictInactive(this.latestTimestamp);

    const byWindowHistory = this.history.get(trade.instId) ?? new Map<number, number[]>();
    const byWindowBucket = this.lastBucket.get(trade.instId) ?? new Map<number, number>();

    this.history.set(trade.instId, byWindowHistory);
    this.lastBucket.set(trade.instId, byWindowBucket);

    const windowMs = 5_000;
    const currentBucket = Math.floor(timestamp / windowMs);
    const previousBucket = byWindowBucket.get(windowMs);

    if (previousBucket !== undefined && currentBucket < previousBucket) {
      return [];
    }

    const samples = byWindowHistory.get(windowMs) ?? [];

    if (previousBucket !== undefined && currentBucket > previousBucket) {
      for (let bucket = previousBucket; bucket < currentBucket; bucket++) {
        const completed = this.bucketTurnover.get(trade.instId)?.get(bucket) ?? 0;
        samples.push(completed);
        if (samples.length > this.baselineSamples) samples.shift();
      }
    }

    byWindowBucket.set(windowMs, previousBucket ?? currentBucket);
    byWindowHistory.set(windowMs, samples);

    // Require exactly 20 completed windows before evaluating the current window.
    if (samples.length < this.baselineSamples) return [];

    const activePoints = points.filter((item) => item.timestamp >= timestamp - windowMs && item.timestamp <= timestamp);
    const current = activePoints.reduce((sum, item) => sum + item.turnover, 0);

    if (current < this.minTurnover || activePoints.length < this.minTradeCount) return [];

    const sortedSamples = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(sortedSamples.length / 2);
    const median = sortedSamples.length % 2 === 0
      ? (sortedSamples[middle - 1]! + sortedSamples[middle]!) / 2
      : sortedSamples[middle]!;

    if (median <= 0) return [];

    const ratio = current / median;
    if (ratio < this.minRatio) return [];

    const firstPoint = activePoints[0];
    const lastPoint = activePoints[activePoints.length - 1];
    if (!firstPoint || !lastPoint || firstPoint.price <= 0) return [];

    const priceChangePercent = ((lastPoint.price - firstPoint.price) / firstPoint.price) * 100;

    let direction: 'PUMP' | 'DUMP' | null = null;
    if (priceChangePercent >= this.minPriceChangePercent) direction = 'PUMP';
    else if (priceChangePercent <= -this.minPriceChangePercent) direction = 'DUMP';

    if (!direction) return [];

    const cooldownKey = `${trade.instId}:${direction}`;
    const lastSignalTimestamp = this.lastSignalAt.get(cooldownKey) ?? 0;
    if (timestamp - lastSignalTimestamp < this.signalCooldownMs) return [];

    this.lastSignalAt.set(cooldownKey, timestamp);

    return [{
      instId: trade.instId,
      windowSeconds: 5,
      turnover: current,
      averageTurnover: median,
      volumeRatio: ratio,
      tradeCount: activePoints.length,
      priceChangePercent,
      direction,
      detectedAt: timestamp
    }];
  }

  private insertByTimestamp(points: TradePoint[], point: TradePoint): void {
    if (points.length === 0 || points[points.length - 1]!.timestamp <= point.timestamp) {
      points.push(point);
      return;
    }

    let left = 0;
    let right = points.length;
    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      if (points[mid]!.timestamp <= point.timestamp) left = mid + 1;
      else right = mid;
    }
    points.splice(left, 0, point);
  }

  private evictInactive(referenceTimestamp: number): void {
    if (referenceTimestamp - this.lastEvictionSweepAt < 5_000) return;
    this.lastEvictionSweepAt = referenceTimestamp;

    const cutoff = referenceTimestamp - this.inactiveEvictionMs;
    for (const [instId, seenAt] of this.lastSeenAt.entries()) {
      if (seenAt >= cutoff) continue;
      this.lastSeenAt.delete(instId);
      this.trades.delete(instId);
      this.history.delete(instId);
      this.lastBucket.delete(instId);
      this.bucketTurnover.delete(instId);

      for (const key of this.lastSignalAt.keys()) {
        if (key.startsWith(`${instId}:`)) this.lastSignalAt.delete(key);
      }
    }
  }
}
