import type { MarketAnalysis } from '../../analysis/analysis.types.js';
import type { Candle } from '../../market/market.types.js';

export type ReversalStatus = 'NONE' | 'EARLY_REVERSAL_WATCH' | 'EARLY_REVERSAL_CONFIRMED';

export interface EarlyReversalResult {
  rebound: boolean;
  reboundPercent: number | null;
  reversalStatus: ReversalStatus;
}

const MIN_REBOUND_PERCENT = 0.4;
const MAX_REBOUND_PERCENT = 5;
const SUPPORT_DISTANCE_PERCENT = 2.5;
const VOLUME_CONFIRMATION_RATIO = 1.25;

function percentDistance(price: number, level: number): number {
  return level > 0 ? (Math.abs(price - level) / level) * 100 : Number.POSITIVE_INFINITY;
}

function isNearSupport(price: number, analyses: MarketAnalysis[]): boolean {
  return analyses.some((analysis) => analysis.support > 0 && percentDistance(price, analysis.support) <= SUPPORT_DISTANCE_PERCENT);
}

function hasVolumeConfirmation(candles: Candle[]): boolean {
  const recent = candles.slice(-2);
  const previous = candles.slice(-5, -2);
  if (recent.length < 2 || previous.length < 2) return false;

  const recentAverage = recent.reduce((sum, candle) => sum + candle.volume, 0) / recent.length;
  const previousAverage = previous.reduce((sum, candle) => sum + candle.volume, 0) / previous.length;
  return previousAverage > 0 && recentAverage >= previousAverage * VOLUME_CONFIRMATION_RATIO;
}

export function detectEarlyReversal(
  candles: Candle[],
  currentPrice: number,
  analyses: MarketAnalysis[]
): EarlyReversalResult {
  const recent = candles.filter((candle) => candle.isClosed).slice(-8);
  const noSignal: EarlyReversalResult = { rebound: false, reboundPercent: null, reversalStatus: 'NONE' };
  if (recent.length < 4 || !Number.isFinite(currentPrice) || currentPrice <= 0) return noSignal;

  const localLow = Math.min(...recent.map((candle) => candle.low));
  const localLowIndex = recent.findIndex((candle) => candle.low === localLow);
  if (localLow <= 0 || localLowIndex >= recent.length - 1) return noSignal;

  const reboundPercent = ((currentPrice - localLow) / localLow) * 100;
  const previous = recent[recent.length - 2];
  const latest = recent[recent.length - 1];
  if (!previous || !latest) return noSignal;

  const rebound =
    reboundPercent >= MIN_REBOUND_PERCENT &&
    reboundPercent <= MAX_REBOUND_PERCENT &&
    latest.close > previous.close;
  if (!rebound) return { rebound: false, reboundPercent: Math.max(0, reboundPercent), reversalStatus: 'NONE' };

  if (!isNearSupport(currentPrice, analyses)) {
    return { rebound: true, reboundPercent, reversalStatus: 'NONE' };
  }

  return {
    rebound: true,
    reboundPercent,
    reversalStatus: hasVolumeConfirmation(recent) ? 'EARLY_REVERSAL_CONFIRMED' : 'EARLY_REVERSAL_WATCH'
  };
}
