import type { OkxTicker } from '../okx/okx-market.types.js';
import type { OkxTrade } from '../okx/okx.types.js';

export type ScalpingMarket = 'SPOT' | 'UM_XPERP';
export type ScalpingDirection = 'BUY' | 'LONG' | 'SHORT';
export type ScalpingLevel = 'NONE' | 'WATCH' | 'SETUP' | 'CONFIRMED';
export type CvdDirection = 'UP' | 'DOWN' | 'FLAT';
export type ScalpingIndicator = 'relativeVolume' | 'delta' | 'cvd' | 'momentum' | 'ema' | 'vwap' | 'sweep';
export type ScalpingWeights = Record<ScalpingIndicator, number>;
export type ScalpingIndicators = Partial<Record<ScalpingIndicator, number | null>>;

export interface ScalpingSettings {
  weights: ScalpingWeights;
  minRelativeVolume: number;
  minMomentumPercent: number;
  minTradeCount: number;
  minTurnover24h: number;
  maxSpreadPercent: number;
  cooldownMs: number;
  tickerMaxAgeMs: number;
  maxFutureTimestampMs: number;
  minScore: number;
  levelCutoffs: { low: number; medium: number; high: number };
  maxInstruments: number;
  inactiveMs: number;
  maxTradeIds: number;
}

export const DEFAULT_SCALPING_SETTINGS: Readonly<ScalpingSettings> = {
  weights: { relativeVolume: 20, delta: 20, cvd: 15, momentum: 15, ema: 10, vwap: 10, sweep: 10 },
  minRelativeVolume: 1.15,
  minMomentumPercent: 0.03,
  minTradeCount: 3,
  minTurnover24h: 100_000,
  maxSpreadPercent: 0.2,
  cooldownMs: 25_000,
  tickerMaxAgeMs: 10_000,
  maxFutureTimestampMs: 5_000,
  minScore: 40,
  levelCutoffs: { low: 40, medium: 55, high: 75 },
  maxInstruments: 1_000,
  inactiveMs: 25 * 60_000,
  maxTradeIds: 20_000
};

export type ScalpingOptions = Omit<Partial<ScalpingSettings>, 'weights' | 'levelCutoffs'> & {
  weights?: Partial<ScalpingWeights>;
  levelCutoffs?: Partial<ScalpingSettings['levelCutoffs']>;
};

export interface ScalpingSignal {
  instrument: string;
  marketType: ScalpingMarket;
  direction: ScalpingDirection;
  score: number;
  level: ScalpingLevel;
  priceChangePercent: number;
  relativeVolume: number;
  delta: number;
  cvdDirection: CvdDirection | null;
  spreadPercent: number;
  coveragePercent: number;
  timestamp: number;
  turnoverEstimated: boolean;
}

const INDICATORS: ScalpingIndicator[] = ['relativeVolume', 'delta', 'cvd', 'momentum', 'ema', 'vwap', 'sweep'];
const BUCKET_MS = 5_000;
const RETENTION_MS = 25 * 60_000;
const clamp = (value: number): number => Math.max(0, Math.min(1, value));

/** Values are directional strengths in [0, 1]; absent/non-finite values exclude their weight. */
export function calculateScalpingScore(
  indicators: ScalpingIndicators,
  weights: ScalpingWeights = DEFAULT_SCALPING_SETTINGS.weights
): { score: number; coveragePercent: number } {
  let total = 0;
  let available = 0;
  let weighted = 0;
  for (const key of INDICATORS) {
    const weight = weights[key];
    if (!Number.isFinite(weight) || weight <= 0) continue;
    total += weight;
    const value = indicators[key];
    if (value == null || !Number.isFinite(value)) continue;
    available += weight;
    weighted += weight * clamp(value);
  }
  return {
    score: available ? Math.round(100 * weighted / available) : 0,
    coveragePercent: total ? Math.round(100 * available / total) : 0
  };
}

export function getScalpingLevel(
  score: number,
  cutoffs: ScalpingSettings['levelCutoffs'] = DEFAULT_SCALPING_SETTINGS.levelCutoffs
): ScalpingLevel {
  if (!Number.isFinite(score) || score < cutoffs.low) return 'NONE';
  if (score >= cutoffs.high) return 'CONFIRMED';
  if (score >= cutoffs.medium) return 'SETUP';
  return 'WATCH';
}

interface Bucket {
  start: number;
  firstTs: number;
  lastTs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quote: number;
  signed: number;
  count: number;
}

interface Snapshot {
  priceChangePercent: number;
  relativeVolume: number;
  delta: number;
  cvdDirection: CvdDirection | null;
  direction: ScalpingDirection;
  score: number;
  coveragePercent: number;
  level: ScalpingLevel;
}

interface State {
  buckets: Bucket[];
  ids: Map<string, number>;
  lastTradeTs: number;
  ticker: OkxTicker | null;
  lastAccess: number;
  snapshotBoundary: number;
  snapshot: Snapshot | null;
  emitted: Partial<Record<ScalpingDirection, { timestamp: number; level: ScalpingLevel }>>;
}

const LEVEL_RANK: Record<ScalpingLevel, number> = { NONE: 0, WATCH: 1, SETUP: 2, CONFIRMED: 3 };

/** Standalone event-time detector. Missing marketType on a trade defaults to SPOT. */
export class ScalpingDetector {
  readonly settings: ScalpingSettings;
  private readonly states = new Map<string, State>();
  private operations = 0;

  constructor(options: ScalpingOptions = {}) {
    this.settings = {
      ...DEFAULT_SCALPING_SETTINGS,
      ...options,
      weights: { ...DEFAULT_SCALPING_SETTINGS.weights, ...options.weights },
      levelCutoffs: { ...DEFAULT_SCALPING_SETTINGS.levelCutoffs, ...options.levelCutoffs }
    };
    const s = this.settings;
    if (INDICATORS.some((key) => !Number.isFinite(s.weights[key]) || s.weights[key] < 0) ||
        !INDICATORS.some((key) => s.weights[key] > 0) ||
        ![s.minRelativeVolume, s.minMomentumPercent, s.minTradeCount, s.minTurnover24h,
          s.maxSpreadPercent, s.cooldownMs, s.tickerMaxAgeMs, s.maxFutureTimestampMs, s.minScore,
          s.levelCutoffs.low, s.levelCutoffs.medium, s.levelCutoffs.high, s.inactiveMs].every((v) => Number.isFinite(v) && v >= 0) ||
        s.minScore > 100 || s.levelCutoffs.high > 100 || s.levelCutoffs.low > s.levelCutoffs.medium ||
        s.levelCutoffs.medium > s.levelCutoffs.high ||
        !Number.isInteger(s.minTradeCount) || s.minTradeCount < 1 ||
        !Number.isInteger(s.maxInstruments) || s.maxInstruments < 1 ||
        !Number.isInteger(s.maxTradeIds) || s.maxTradeIds < 1 || s.maxTradeIds > 20_000) {
      throw new RangeError('Invalid scalping settings');
    }
  }

  /** Ticker timestamps are exchange event times; older updates cannot replace newer ones. */
  updateTicker(marketType: ScalpingMarket, ticker: OkxTicker): void {
    const ts = Number(ticker.ts);
    if (!this.validMarket(marketType) || !ticker.instId ||
        ticker.instType !== (marketType === 'SPOT' ? 'SPOT' : 'FUTURES') ||
        !this.validTimestamp(ts)) return;
    const state = this.getState(marketType, ticker.instId);
    if (!state.ticker || ts >= Number(state.ticker.ts)) state.ticker = { ...ticker };
  }

  addTrade(trade: OkxTrade): ScalpingSignal[] {
    const market = trade.marketType ?? 'SPOT';
    const ts = Number(trade.ts);
    const price = Number(trade.px);
    const size = Number(trade.sz);
    const quote = price * size;
    if (!this.validMarket(market) || !trade.instId || !trade.tradeId ||
        !this.validTimestamp(ts) || !Number.isFinite(price) || price <= 0 ||
        !Number.isFinite(size) || size <= 0 || !Number.isFinite(quote) ||
        (trade.side !== 'buy' && trade.side !== 'sell')) return [];

    const state = this.getState(market, trade.instId);
    if (ts < state.lastTradeTs || state.ids.has(trade.tradeId)) return [];
    const start = Math.floor(ts / BUCKET_MS) * BUCKET_MS;
    let bucket = state.buckets.at(-1);
    if (!bucket || bucket.start !== start) {
      bucket = { start, firstTs: ts, lastTs: ts, open: price, high: price, low: price,
        close: price, volume: 0, quote: 0, signed: 0, count: 0 };
      state.buckets.push(bucket);
    }
    if (!Number.isFinite(bucket.volume + size) || !Number.isFinite(bucket.quote + quote)) return [];
    bucket.lastTs = ts;
    bucket.high = Math.max(bucket.high, price);
    bucket.low = Math.min(bucket.low, price);
    bucket.close = price;
    bucket.volume += size;
    bucket.quote += quote;
    bucket.signed += trade.side === 'buy' ? size : -size;
    bucket.count++;
    state.lastTradeTs = ts;
    state.ids.set(trade.tradeId, ts);
    while (state.buckets.length && state.buckets[0]!.start < start - RETENTION_MS + BUCKET_MS) state.buckets.shift();
    while (state.ids.size) {
      const first = state.ids.entries().next().value as [string, number] | undefined;
      if (!first || (state.ids.size <= this.settings.maxTradeIds && first[1] >= ts - RETENTION_MS)) break;
      state.ids.delete(first[0]);
    }

    if (state.snapshotBoundary !== start) {
      state.snapshotBoundary = start;
      state.snapshot = this.computeSnapshot(state, market, start);
    }
    const snapshot = state.snapshot;
    if (!snapshot) return [];
    const liquidity = this.liquidity(state.ticker, market, ts);
    if (!liquidity) return [];
    const prior = state.emitted[snapshot.direction];
    if (prior && ts - prior.timestamp < this.settings.cooldownMs) {
      if (LEVEL_RANK[snapshot.level] <= LEVEL_RANK[prior.level]) return [];
      prior.level = snapshot.level; // Upgrades do not extend the original cooldown.
    } else {
      state.emitted[snapshot.direction] = { timestamp: ts, level: snapshot.level };
    }
    return [{ instrument: trade.instId, marketType: market, ...snapshot,
      spreadPercent: liquidity.spreadPercent, timestamp: ts, turnoverEstimated: market === 'UM_XPERP' }];
  }

  private computeSnapshot(state: State, market: ScalpingMarket, boundary: number): Snapshot | null {
    const buckets = state.buckets.filter((b) => b.start < boundary);
    if (!buckets.length || buckets[0]!.firstTs > boundary - 65_000) return null;
    const activity = buckets.find((b) => b.start === boundary - BUCKET_MS);
    if (!activity || activity.count < this.settings.minTradeCount) return null;
    const baseline = buckets.filter((b) => b.start >= boundary - 65_000 && b.start < boundary - BUCKET_MS);
    const baselineVolume = baseline.reduce((sum, b) => sum + b.volume, 0);
    if (!(baselineVolume > 0)) return null;
    const relativeVolume = activity.volume / (baselineVolume / 12);
    if (!Number.isFinite(relativeVolume) || relativeVolume < this.settings.minRelativeVolume) return null;

    const recent = buckets.filter((b) => b.start >= boundary - 15_000);
    const first = recent[0];
    const last = recent.at(-1);
    if (!first || !last || first.firstTs === last.lastTs) return null;
    const priceChangePercent = (last.close / first.open - 1) * 100;
    if (!Number.isFinite(priceChangePercent) || Math.abs(priceChangePercent) < this.settings.minMomentumPercent || priceChangePercent === 0) return null;
    const sign = priceChangePercent > 0 ? 1 : -1;
    if (market === 'SPOT' && sign < 0) return null;
    const direction: ScalpingDirection = market === 'SPOT' ? 'BUY' : sign > 0 ? 'LONG' : 'SHORT';
    const delta = activity.signed / activity.volume;

    const sumSigned = (from: number, to: number): number => buckets
      .filter((b) => b.start >= from && b.start < to).reduce((sum, b) => sum + b.signed, 0);
    const currentCvd = sumSigned(boundary - 60_000, boundary);
    const cvdDirection: CvdDirection = currentCvd > 0 ? 'UP' : currentCvd < 0 ? 'DOWN' : 'FLAT';
    let cvd: number | null = null;
    if (buckets[0]!.firstTs <= boundary - 120_000) {
      const previousCvd = sumSigned(boundary - 120_000, boundary - 60_000);
      const scale = Math.abs(currentCvd) + Math.abs(previousCvd);
      cvd = (clamp((sign * Math.sign(currentCvd) + 1) / 2) +
        (scale ? clamp((sign * (currentCvd - previousCvd) / scale + 1) / 2) : 0.5)) / 2;
    }

    // Only observed closed minute bins become bars; gaps are not filled.
    const minuteBoundary = Math.floor(boundary / 60_000) * 60_000;
    const bars: Bucket[] = [];
    for (const b of buckets) {
      const minute = Math.floor(b.start / 60_000) * 60_000;
      if (minute >= minuteBoundary) continue;
      const bar = bars.at(-1);
      if (!bar || bar.start !== minute) bars.push({ ...b, start: minute });
      else {
        bar.high = Math.max(bar.high, b.high);
        bar.low = Math.min(bar.low, b.low);
        bar.close = b.close;
        bar.volume += b.volume;
        bar.quote += b.quote;
        bar.signed += b.signed;
        bar.count += b.count;
      }
    }
    let ema: number | null = null;
    if (bars.length >= 20) {
      let fast = bars[0]!.close;
      let slow = fast;
      for (const bar of bars.slice(1)) {
        fast += (bar.close - fast) * (2 / 10);
        slow += (bar.close - slow) * (2 / 21);
      }
      ema = sign * (fast - slow) > 0 ? 1 : sign * (fast - slow) < 0 ? 0 : 0.5;
    }
    const fiveMinutes = buckets.filter((b) => b.start >= boundary - 300_000);
    const volume5m = fiveMinutes.reduce((sum, b) => sum + b.volume, 0);
    const quote5m = fiveMinutes.reduce((sum, b) => sum + b.quote, 0);
    const vwapPrice = quote5m / volume5m;
    const vwap = Number.isFinite(vwapPrice) && vwapPrice > 0
      ? sign * (last.close - vwapPrice) > 0 ? 1 : sign * (last.close - vwapPrice) < 0 ? 0 : 0.5
      : null;
    const momentumParts = [clamp(Math.abs(priceChangePercent) / 0.3)];
    const minute = buckets.filter((b) => b.start >= boundary - 60_000);
    if (minute[0] && minute[0].firstTs <= boundary - 55_000) {
      momentumParts.push(clamp((sign * (last.close / minute[0].open - 1) * 100 / 0.3 + 1) / 2));
    }
    if (fiveMinutes[0] && fiveMinutes[0].firstTs <= boundary - 295_000) {
      momentumParts.push(clamp((sign * (last.close / fiveMinutes[0].open - 1) * 100 / 0.5 + 1) / 2));
    }
    const sweepBars = bars.filter((b) => b.start >= minuteBoundary - 360_000);
    let sweep: number | null = null;
    if (sweepBars.length >= 6) {
      const latest = sweepBars.at(-1)!;
      const previous = sweepBars.slice(-6, -1);
      const low = Math.min(...previous.map((b) => b.low));
      const high = Math.max(...previous.map((b) => b.high));
      sweep = sign > 0 ? Number(latest.low < low && latest.close > low) : Number(latest.high > high && latest.close < high);
    }
    const { score, coveragePercent } = calculateScalpingScore({
      relativeVolume: clamp((relativeVolume - 1) / 2),
      delta: clamp((sign * delta + 1) / 2),
      cvd,
      momentum: momentumParts.reduce((sum, part) => sum + part, 0) / momentumParts.length,
      ema, vwap, sweep
    }, this.settings.weights);
    if (score < this.settings.minScore || score < this.settings.levelCutoffs.low) return null;
    return { priceChangePercent, relativeVolume, delta, cvdDirection, direction, score, coveragePercent,
      level: getScalpingLevel(score, this.settings.levelCutoffs) };
  }

  private liquidity(ticker: OkxTicker | null, market: ScalpingMarket, ts: number): { spreadPercent: number } | null {
    if (!ticker) return null;
    const tickerTs = Number(ticker.ts);
    const bid = Number(ticker.bidPx);
    const ask = Number(ticker.askPx);
    const last = Number(ticker.last);
    const volume = Number(ticker.volCcy24h);
    if (tickerTs > ts || ts - tickerTs > this.settings.tickerMaxAgeMs ||
        !Number.isFinite(bid) || bid <= 0 || !Number.isFinite(ask) || ask < bid ||
        !Number.isFinite(volume) || volume < 0 ||
        (market === 'UM_XPERP' && (!Number.isFinite(last) || last <= 0))) return null;
    const turnover = market === 'UM_XPERP' ? volume * last : volume;
    const spreadPercent = (ask - bid) / ((ask + bid) / 2) * 100;
    if (!Number.isFinite(turnover) || turnover < this.settings.minTurnover24h ||
        !Number.isFinite(spreadPercent) || spreadPercent > this.settings.maxSpreadPercent) return null;
    return { spreadPercent };
  }

  private validMarket(market: string): market is ScalpingMarket {
    return market === 'SPOT' || market === 'UM_XPERP';
  }

  private validTimestamp(ts: number): boolean {
    return Number.isSafeInteger(ts) && ts > 0 && ts <= Date.now() + this.settings.maxFutureTimestampMs;
  }

  private getState(market: ScalpingMarket, instrument: string): State {
    const now = Date.now();
    if (++this.operations % 128 === 0) {
      for (const [key, state] of this.states) {
        if (now - state.lastAccess > this.settings.inactiveMs) this.states.delete(key);
      }
    }
    const key = JSON.stringify([market, instrument]);
    let state = this.states.get(key);
    if (state && now - state.lastAccess > this.settings.inactiveMs) {
      this.states.delete(key);
      state = undefined;
    }
    if (!state) {
      while (this.states.size >= this.settings.maxInstruments) this.states.delete(this.states.keys().next().value!);
      state = { buckets: [], ids: new Map(), lastTradeTs: 0, ticker: null, lastAccess: now,
        snapshotBoundary: -1, snapshot: null, emitted: {} };
    } else this.states.delete(key);
    state.lastAccess = now;
    this.states.set(key, state);
    return state;
  }
}
