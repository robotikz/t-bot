import type { OkxTrade } from '../okx/okx.types.js';

export interface VolumeExplosionSignal {
  marketType: 'SPOT' | 'UM_XPERP';
  instId: string;
  windowSeconds: number;
  turnover: number;
  averageTurnover: number;
  volumeRatio: number;
  tradeCount: number;
  price: number;
  priceChangePercent: number;
  direction: 'PUMP' | 'DUMP';
  detectedAt: number;
}

interface TradePoint {
  tradeId: string;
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
  private readonly bucketTurnover = new Map<string, Map<number, Map<number, number>>>();
  private readonly seenTradeIds = new Map<string, Set<string>>();
  private readonly tradeIdQueues = new Map<string, string[]>();
  private readonly lastSignalAt = new Map<string, number>();
  private readonly lastSeenAt = new Map<string, number>();
  private readonly latestTimestamp = new Map<string, number>();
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

    this.windowsMs = [...new Set(windows.length > 0 ? windows : [5_000])].sort((a, b) => a - b);
    this.maxWindowMs = Math.max(...this.windowsMs);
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

  addTrade(trade: OkxTrade & { marketType?: 'SPOT' | 'UM_XPERP' }): VolumeExplosionSignal[] {
    const marketType = trade.marketType ?? 'SPOT';
    const instrumentKey = `${marketType}:${trade.instId}`;
    const timestamp = Number(trade.ts);
    const price = Number(trade.px);
    const turnover = price * Number(trade.sz);
    if (
      !trade.tradeId ||
      !Number.isFinite(timestamp) ||
      timestamp <= 0 ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(turnover) ||
      turnover <= 0
    ) {
      return [];
    }

    const seenIds = this.seenTradeIds.get(instrumentKey) ?? new Set<string>();
    if (seenIds.has(trade.tradeId)) return [];
    seenIds.add(trade.tradeId);
    const idQueue = this.tradeIdQueues.get(instrumentKey) ?? [];
    idQueue.push(trade.tradeId);
    while (idQueue.length > 20_000) seenIds.delete(idQueue.shift()!);
    this.seenTradeIds.set(instrumentKey, seenIds);
    this.tradeIdQueues.set(instrumentKey, idQueue);

    const currentLatest = Math.max(this.latestTimestamp.get(instrumentKey) ?? timestamp, timestamp);
    this.latestTimestamp.set(instrumentKey, currentLatest);
    this.lastSeenAt.set(instrumentKey, Math.max(this.lastSeenAt.get(instrumentKey) ?? 0, currentLatest));

    const points = this.trades.get(instrumentKey) ?? [];
    this.insertByTimestamp(points, { tradeId: trade.tradeId, timestamp, turnover, price, side: trade.side });

    const cutoff = currentLatest - (this.maxWindowMs * (this.baselineSamples + 2));
    while (points.length && points[0]!.timestamp < cutoff) points.shift();
    this.trades.set(instrumentKey, points);

    const byWindowTurnover = this.bucketTurnover.get(instrumentKey) ?? new Map<number, Map<number, number>>();
    const byWindowHistory = this.history.get(instrumentKey) ?? new Map<number, number[]>();
    const byWindowBucket = this.lastBucket.get(instrumentKey) ?? new Map<number, number>();

    for (const windowMs of this.windowsMs) {
      const currentBucket = Math.floor(timestamp / windowMs);
      const amounts = byWindowTurnover.get(windowMs) ?? new Map<number, number>();
      const maxBucketToKeep = Math.floor(currentLatest / windowMs);
      // Late trades may contribute to a still-open current window, but never
      // rewrite a finalized baseline bucket.
      if (currentBucket >= maxBucketToKeep) {
        amounts.set(currentBucket, (amounts.get(currentBucket) ?? 0) + turnover);
      }
      for (const bucket of amounts.keys()) {
        if (bucket < maxBucketToKeep - this.baselineSamples - 2) amounts.delete(bucket);
      }
      byWindowTurnover.set(windowMs, amounts);

      const currentLatestBucket = Math.floor(currentLatest / windowMs);
      const previousFinalized = byWindowBucket.get(windowMs);
      const samples = byWindowHistory.get(windowMs) ?? [];

      if (previousFinalized === undefined) {
        // Start measuring at the first observed bucket; do not fabricate prior samples.
        byWindowBucket.set(windowMs, currentLatestBucket - 1);
        byWindowHistory.set(windowMs, samples);
        continue;
      }

      if (currentLatestBucket > previousFinalized) {
        const firstNewFinalized = Math.max(previousFinalized + 1, currentLatestBucket - this.baselineSamples);
        for (let bucket = firstNewFinalized; bucket < currentLatestBucket; bucket++) {
          samples.push(bucket);
        if (samples.length > this.baselineSamples) samples.shift();
        }
        byWindowBucket.set(windowMs, currentLatestBucket - 1);
      }
      byWindowHistory.set(windowMs, samples);
    }

    this.bucketTurnover.set(instrumentKey, byWindowTurnover);
    this.history.set(instrumentKey, byWindowHistory);
    this.lastBucket.set(instrumentKey, byWindowBucket);
    this.evictInactive(currentLatest);

    const result: VolumeExplosionSignal[] = [];
    const cooldownKeys = new Set<string>();
    for (const windowMs of this.windowsMs) {
      const samples = byWindowHistory.get(windowMs) ?? [];
      if (samples.length < this.baselineSamples) continue;
      const activePoints = points.filter(
        (item) => item.timestamp > currentLatest - windowMs && item.timestamp <= currentLatest
      );
      const current = activePoints.reduce((sum, item) => sum + item.turnover, 0);
      if (current < this.minTurnover || activePoints.length < this.minTradeCount) continue;

      const bucketAmounts = byWindowTurnover.get(windowMs)!;
      const sampleValues = samples.map((bucket) => bucketAmounts.get(bucket) ?? 0);
      const sortedSamples = [...sampleValues].sort((a, b) => a - b);
      const middle = Math.floor(sortedSamples.length / 2);
      const median = sortedSamples.length % 2 === 0
        ? (sortedSamples[middle - 1]! + sortedSamples[middle]!) / 2
        : sortedSamples[middle]!;
      if (median <= 0) continue;

      const ratio = current / median;
      if (ratio < this.minRatio) continue;
      const firstPoint = activePoints[0];
      const lastPoint = activePoints[activePoints.length - 1];
      if (!firstPoint || !lastPoint || firstPoint.price <= 0) continue;
      const priceChangePercent = ((lastPoint.price - firstPoint.price) / firstPoint.price) * 100;
      const direction = priceChangePercent >= this.minPriceChangePercent
        ? 'PUMP'
        : priceChangePercent <= -this.minPriceChangePercent
          ? 'DUMP'
          : null;
      if (!direction) continue;

      const cooldownKey = `${marketType}:${trade.instId}:${direction}`;
      const lastSignalTimestamp = this.lastSignalAt.get(cooldownKey) ?? 0;
      if (currentLatest - lastSignalTimestamp < this.signalCooldownMs) continue;
      cooldownKeys.add(cooldownKey);
      result.push({
        marketType,
        instId: trade.instId,
        windowSeconds: windowMs / 1_000,
        turnover: current,
        averageTurnover: median,
        volumeRatio: ratio,
        tradeCount: activePoints.length,
        price: lastPoint.price,
        priceChangePercent,
        direction,
        detectedAt: currentLatest
      });
    }
    for (const key of cooldownKeys) this.lastSignalAt.set(key, currentLatest);
    return result;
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
    for (const [instrumentKey, seenAt] of this.lastSeenAt.entries()) {
      if (seenAt >= cutoff) continue;
      this.lastSeenAt.delete(instrumentKey);
      this.latestTimestamp.delete(instrumentKey);
      this.trades.delete(instrumentKey);
      this.history.delete(instrumentKey);
      this.lastBucket.delete(instrumentKey);
      this.bucketTurnover.delete(instrumentKey);
      this.seenTradeIds.delete(instrumentKey);
      this.tradeIdQueues.delete(instrumentKey);

      for (const key of this.lastSignalAt.keys()) {
        if (key.startsWith(`${instrumentKey}:`)) this.lastSignalAt.delete(key);
      }
    }
  }
}
