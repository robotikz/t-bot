import { DEFAULT_SCALPING_SETTINGS, type ScalpingOptions, type ScalpingWeights } from './scalping.detector.js';

function numberEnv(name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === '' ? fallback : Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function loadScalpingOptions(): ScalpingOptions {
  const defaults = DEFAULT_SCALPING_SETTINGS;
  const weights: ScalpingWeights = {
    relativeVolume: numberEnv('SCALPING_WEIGHT_RELATIVE_VOLUME', defaults.weights.relativeVolume),
    delta: numberEnv('SCALPING_WEIGHT_DELTA', defaults.weights.delta),
    cvd: numberEnv('SCALPING_WEIGHT_CVD', defaults.weights.cvd),
    momentum: numberEnv('SCALPING_WEIGHT_MOMENTUM', defaults.weights.momentum),
    ema: numberEnv('SCALPING_WEIGHT_EMA', defaults.weights.ema),
    vwap: numberEnv('SCALPING_WEIGHT_VWAP', defaults.weights.vwap),
    sweep: numberEnv('SCALPING_WEIGHT_SWEEP', defaults.weights.sweep)
  };
  // An all-zero score has no meaning; preserve defaults instead of disabling all indicators.
  const validWeights = Object.values(weights).some((value) => value > 0) ? weights : { ...defaults.weights };
  const low = numberEnv('SCALPING_WATCH_SCORE', defaults.levelCutoffs.low, 0, 100);
  const medium = numberEnv('SCALPING_SETUP_SCORE', defaults.levelCutoffs.medium, low, 100);
  const high = numberEnv('SCALPING_CONFIRMED_SCORE', defaults.levelCutoffs.high, medium, 100);
  return {
    weights: validWeights,
    minRelativeVolume: numberEnv('SCALPING_MIN_RELATIVE_VOLUME', defaults.minRelativeVolume),
    minMomentumPercent: numberEnv('SCALPING_MIN_MOMENTUM_PERCENT', defaults.minMomentumPercent),
    minTradeCount: Math.floor(numberEnv('SCALPING_MIN_TRADES', defaults.minTradeCount, 1)),
    minTurnover24h: numberEnv('SCALPING_MIN_TURNOVER_24H', defaults.minTurnover24h),
    maxSpreadPercent: numberEnv('SCALPING_MAX_SPREAD_PERCENT', defaults.maxSpreadPercent),
    cooldownMs: numberEnv('SCALPING_COOLDOWN_MS', defaults.cooldownMs),
    tickerMaxAgeMs: numberEnv('SCALPING_TICKER_MAX_AGE_MS', defaults.tickerMaxAgeMs),
    maxFutureTimestampMs: numberEnv('SCALPING_MAX_CLOCK_SKEW_MS', defaults.maxFutureTimestampMs),
    minScore: low,
    levelCutoffs: { low, medium, high }
  };
}

export function loadScalpingTelegramConfig(): { minLevel: 'WATCH' | 'SETUP' | 'CONFIRMED'; cooldownMs: number } {
  const value = process.env.SCALPING_TELEGRAM_MIN_LEVEL?.trim().toUpperCase();
  const minLevel = value === 'WATCH' || value === 'CONFIRMED' ? value : 'SETUP';
  return { minLevel, cooldownMs: numberEnv('SCALPING_TELEGRAM_COOLDOWN_MS', 300_000) };
}
