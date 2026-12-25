import type { MarketService } from '../market/market.service.js';
import type { Candle, MarketTicker } from '../market/market.types.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import { mapWithConcurrency } from '../../shared/utils/promise-pool.js';
import { analyzeOpportunity, DEFAULT_CONFIG, type AnalyzeInput, type Opportunity } from './domain/index.js';

export interface SpotGridQuery { exchange: 'OKX' | 'BYBIT'; quoteCoin: string; minTurnover: number; limit: number; duration: '12h' | '24h' }
interface Snapshot {
  referenceEnd: number;
  version: string;
  low: number;
  high: number;
  fifteen: Candle[];
  five: Candle[];
  lastTickerSide: string | null;
  tickerEvents: { code: string; timestamp: string }[];
  latestDownsideAt: number | null;
  latestReentryAt: number | null;
  invalidationReason: string | null;
}
const M15 = 900_000;
const M5 = 300_000;
const MAX_AGE = 7 * 24 * 60 * 60_000;
const DURATION_REFERENCE_CANDLES: Record<SpotGridQuery['duration'], number> = { '12h': 48, '24h': 96 };
const rank: Record<Opportunity['status'], number> = { READY_TO_LAUNCH: 0, WAIT_LOW_ZONE: 1, WAIT_RANGE: 2, RANGE_INVALID: 3, DOWNSIDE_RISK: 4, UP_BREAKOUT: 5 };

function envNumber(name: string, validate: (v: number) => boolean): number | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n) || !validate(n)) throw new Error(`Invalid ${name}`);
  return n;
}

function settings(): Pick<AnalyzeInput, 'fees' | 'order'> {
  const buy = envNumber('SPOT_GRID_BUY_FEE_RATE', (v) => v >= 0 && v < 1);
  const sell = envNumber('SPOT_GRID_SELL_FEE_RATE', (v) => v >= 0 && v < 1);
  const count = envNumber('SPOT_GRID_GRID_COUNT', (v) => Number.isInteger(v) && v >= 1 && v <= 10000);
  const quote = envNumber('SPOT_GRID_QUOTE_PER_GRID', (v) => v > 0 && v <= 1e15);
  return { fees: { buyRate: buy ?? null, sellRate: sell ?? null }, order: { ...(count !== undefined ? { gridCount: count } : {}), ...(quote !== undefined ? { quotePerGrid: quote } : {}) } };
}

// First observed completed data wins: revisions cannot erase previously seen breaks.
function merge(old: Candle[], incoming: Candle[], interval: number, now: number): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of [...old, ...incoming]) {
    if (c.isClosed && Number.isSafeInteger(c.timestamp) && c.timestamp >= 0 && c.timestamp % interval === 0 && c.timestamp + interval <= now &&
        [c.open, c.high, c.low, c.close, c.volume, c.turnover].every(Number.isFinite) && c.low > 0 && c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close) && c.volume >= 0 && c.turnover >= 0 && !map.has(c.timestamp)) map.set(c.timestamp, { ...c });
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export class SpotGridService {
  private readonly snapshots = new Map<string, Snapshot>();
  private queue: Promise<void> = Promise.resolve();
  private readonly concurrency: number;
  constructor(private readonly market: MarketService, concurrency: number) {
    this.concurrency = Number.isFinite(concurrency) ? Math.max(1, Math.min(20, Math.floor(concurrency))) : 1;
  }

  scan(query: SpotGridQuery) {
    // Serialize whole scans so two requests cannot establish competing versions.
    const task = this.queue.then(() => this.run(query));
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private async run(query: SpotGridQuery) {
    const cfg = settings();
    const marketType = query.exchange === 'OKX' ? 'SPOT' : 'BYBIT';
    const [markets, tickers] = await Promise.all([this.market.getMarketsByQuoteCoin(query.quoteCoin, marketType), this.market.getTickers(marketType)]);
    const tickerMap = new Map<string, MarketTicker>();
    for (const t of tickers) tickerMap.set(t.symbol, t);
    const unresolvedSymbols: { symbol: string; reasonCode: string; detail?: string }[] = [];
    const eligible: MarketTicker[] = [];
    for (const instrument of markets) {
      if (instrument.status !== 'Trading' || instrument.quoteCoin.toUpperCase() !== query.quoteCoin) continue;
      const t = tickerMap.get(instrument.symbol);
      if (!t) { unresolvedSymbols.push({ symbol: instrument.symbol, reasonCode: 'MISSING_TICKER' }); continue; }
      if (!Number.isFinite(t.lastPrice) || t.lastPrice <= 0 || !Number.isFinite(t.turnover24h) || t.turnover24h < 0 ||
          (query.exchange === 'OKX' && (!Number.isFinite(t.timestamp) || t.timestamp <= 0 || t.timestamp > Date.now()))) {
        unresolvedSymbols.push({ symbol: instrument.symbol, reasonCode: 'INVALID_TICKER' }); continue;
      }
      if (t.turnover24h >= query.minTurnover) eligible.push(t);
    }
    let fatalError: unknown = null;
    const checkFatal = () => { if (fatalError !== null) throw fatalError; };
    const results = await mapWithConcurrency(eligible, this.concurrency, async (ticker) => {
      try { checkFatal(); return { value: await this.assess(query, ticker, cfg, checkFatal), error: null }; }
      catch (error) {
        if (!(error instanceof ValidationError) && !(error instanceof RangeError) && fatalError === null) fatalError = error;
        return { value: null, error };
      }
    });
    // Rate limits and systemic failures must not be hidden as per-symbol data gaps.
    const fatal = results.find((r) => r.error && !(r.error instanceof ValidationError) && !(r.error instanceof RangeError));
    if (fatal) throw fatal.error;
    const opportunities: Array<NonNullable<(typeof results)[number]['value']>> = [];
    results.forEach((r, i) => {
      if (r.value) opportunities.push(r.value);
      else unresolvedSymbols.push({ symbol: eligible[i]!.symbol, reasonCode: 'INVALID_MARKET_DATA', detail: r.error instanceof Error ? r.error.message : 'Invalid market data' });
    });
    opportunities.sort((a, b) => b.score - a.score || b.turnover24h - a.turnover24h || a.symbol.localeCompare(b.symbol));
    return { exchange: query.exchange, quoteCoin: query.quoteCoin, timeframe: '15m', duration: query.duration, generatedAt: new Date().toISOString(), count: Math.min(query.limit, opportunities.length), total: opportunities.length, opportunities: opportunities.slice(0, query.limit), unresolvedSymbols,
      warnings: ['Snapshots are process-local and are lost on restart; instances do not share state.', 'On first observation the historical range may already have rolled past an earlier breakout.', 'Results are observational only; no orders are placed.'] };
  }

  private async assess(query: SpotGridQuery, ticker: MarketTicker, cfg: Pick<AnalyzeInput, 'fees' | 'order'>, checkFatal: () => void) {
    const marketType = query.exchange === 'OKX' ? 'SPOT' : 'BYBIT';
    const warnings: string[] = [];
    const fetch = async (timeframe: '15m' | '5m'): Promise<Candle[]> => {
      try { checkFatal(); return await this.market.getCandles(ticker.symbol, timeframe, 200, marketType); }
      catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        warnings.push(`${timeframe} candle data unavailable: ${error.code}.`);
        return [];
      }
    };
    // Sequential per symbol means the shared pool bounds actual in-flight candle requests.
    const fresh15 = await fetch('15m');
    const fresh5 = await fetch('5m');
    checkFatal();
    const now = Date.now();
    const key = `${query.exchange}:${ticker.symbol}:${query.duration}`;
    let snap = this.snapshots.get(key);
    const referenceCandles = DURATION_REFERENCE_CANDLES[query.duration];
    const clean15 = merge([], fresh15, M15, now);
    const clean5 = merge([], fresh5, M5, now);
    // Do not backfill the frozen reference: a shorter valid reference must not
    // expand or change its quantiles when older exchange history appears later.
    const frozenEnd = snap?.referenceEnd;
    const fifteen = merge(snap?.fifteen ?? [], frozenEnd !== undefined ? clean15.filter((c) => c.timestamp >= frozenEnd) : clean15, M15, now);
    const five = merge(snap?.five ?? [], clean5, M5, now);
    const end = Math.floor(now / M15) * M15;
    if (snap && !snap.invalidationReason && end - snap.referenceEnd > MAX_AGE) snap.invalidationReason = 'SNAPSHOT_MAX_AGE_EXCEEDED';
    if (snap && !snap.invalidationReason && snap.fifteen.length && clean15.length &&
        clean15[0]!.timestamp > snap.fifteen.at(-1)!.timestamp + M15) snap.invalidationReason = 'OBSERVATION_HISTORY_LOST';
    if (snap && !snap.invalidationReason && clean15.length) {
      let expected = snap.referenceEnd;
      for (const c of fifteen) {
        if (c.timestamp < expected) continue;
        if (c.timestamp > expected) break;
        expected += M15;
      }
      if (expected < end && expected < clean15[0]!.timestamp) snap.invalidationReason = 'OBSERVATION_HISTORY_LOST';
    }
    const start = snap?.referenceEnd ?? end - DEFAULT_CONFIG.observationCandles * M15;
    const relevant15 = clean15.filter((c) => c.timestamp >= Math.max(start, end - 200 * M15));
    const invalid15 = relevant15.length < Math.min(DEFAULT_CONFIG.observationCandles, (end - start) / M15) || !relevant15.length || relevant15.at(-1)!.timestamp + M15 !== end ||
      relevant15.some((c, i) => i > 0 && c.timestamp !== relevant15[i - 1]!.timestamp + M15) ||
      new Set(fresh15.filter((c) => c.isClosed && c.timestamp + M15 <= now).map((c) => c.timestamp)).size !== fresh15.filter((c) => c.isClosed && c.timestamp + M15 <= now).length;
    if (invalid15) warnings.push('15m candles are missing, stale, duplicated, or have gaps.');
    const expected5End = Math.floor(now / M5) * M5;
    const relevant5 = five.filter((c) => c.timestamp >= start && c.timestamp < expected5End);
    const freshLast5 = clean5.at(-1);
    if (relevant5.length !== (expected5End - start) / M5 || !freshLast5 || freshLast5.timestamp + M5 !== expected5End || relevant5.some((c, i) => c.timestamp !== start + i * M5)) {
      warnings.push('5m context is missing, stale, or has gaps; breakout evidence may be incomplete.');
    }
    const tickerTimestamp = query.exchange === 'OKX' ? ticker.timestamp : null;
    if (tickerTimestamp === null) warnings.push('Bybit ticker source timestamp is unavailable; local mapping time is not a source timestamp.');
    const input: AnalyzeInput = { symbol: ticker.symbol, exchange: query.exchange, quoteCoin: query.quoteCoin,
      ticker: { price: ticker.lastPrice, turnover24h: ticker.turnover24h, timestamp: tickerTimestamp }, candles15m: fifteen, candles5m: five, now,
      useTicker: tickerTimestamp !== null,
      config: { referenceCandles },
      ...cfg,
      ...(snap ? { referenceEndTime: snap.referenceEnd } : {}) };
    const result = analyzeOpportunity(input);
    if (!snap && result.range && !invalid15) {
      snap = { referenceEnd: Date.parse(result.range.referenceEndTime), version: result.range.boundaryVersion, low: result.range.low, high: result.range.high, fifteen, five, lastTickerSide: null, tickerEvents: [], latestDownsideAt: null, latestReentryAt: null, invalidationReason: null };
      this.snapshots.set(key, snap);
    } else if (snap && !snap.invalidationReason) {
      snap.fifteen = fifteen;
      snap.five = five;
    }
    const trustedTicker = tickerTimestamp !== null && now - tickerTimestamp <= DEFAULT_CONFIG.maxTickerAgeMs && tickerTimestamp >= Date.parse(result.timestamps.candle15mAt ?? '1970-01-01T00:00:00Z') && tickerTimestamp >= Date.parse(result.timestamps.candle5mAt ?? '1970-01-01T00:00:00Z');
    if (snap) {
      // Event times are independent of the bounded display list. A simultaneous
      // or older reentry cannot erase a newer downside breach.
      const record = (price: number, time: number, downsideLimit: number) => {
        if (price < downsideLimit) snap!.latestDownsideAt = Math.max(snap!.latestDownsideAt ?? -1, time);
        else if (price >= snap!.low && price <= snap!.high) snap!.latestReentryAt = Math.max(snap!.latestReentryAt ?? -1, time);
      };
      const lower = snap.low * (1 - DEFAULT_CONFIG.breakoutBufferPercent / 100);
      for (const c of fifteen) if (c.timestamp >= snap.referenceEnd) record(c.close, c.timestamp + M15, lower);
      for (const c of five) if (c.timestamp >= snap.referenceEnd) record(c.close, c.timestamp + M5, lower);
      if (trustedTicker && tickerTimestamp !== null) record(ticker.lastPrice, tickerTimestamp, snap.low);
    }
    if (snap && trustedTicker && tickerTimestamp !== null) {
      const side = ticker.lastPrice < snap.low ? 'BELOW_RANGE' : ticker.lastPrice > snap.high ? 'ABOVE_RANGE' : 'WITHIN_RANGE';
      if (side !== snap.lastTickerSide && (side !== 'WITHIN_RANGE' || (snap.lastTickerSide !== null && snap.lastTickerSide !== 'WITHIN_RANGE'))) {
        snap.tickerEvents.push({ code: `TICKER_${side}`, timestamp: new Date(tickerTimestamp).toISOString() });
        if (snap.tickerEvents.length > 100) snap.tickerEvents.shift();
      }
      snap.lastTickerSide = side;
    }
    const persistentDownside = snap?.latestDownsideAt != null && snap.latestDownsideAt >= (snap.latestReentryAt ?? -1);
    if (persistentDownside && snap?.latestDownsideAt != null) {
      result.breakout.downsideRisk = true;
      result.breakout.upsideConfirmed = false;
      result.breakout.observations.push({ code: 'PERSISTENT_DOWNSIDE_BREACH', timestamp: new Date(snap.latestDownsideAt).toISOString() });
      result.status = 'DOWNSIDE_RISK';
      if (!result.reasons.includes('UNRESOLVED_DOWNSIDE_BREACH')) result.reasons.push('UNRESOLVED_DOWNSIDE_BREACH');
      warnings.push('A previously observed downside breach remains unresolved until a later in-range observation.');
    }
    const conservative = invalid15 || !trustedTicker;
    if (conservative && result.status !== 'DOWNSIDE_RISK' && result.range?.stability === 'UNSTABLE') {
      result.status = 'RANGE_INVALID';
      result.reasons = [...result.range.stabilityReasons, ...result.reasons.filter((reason) => !result.range!.stabilityReasons.includes(reason))];
    }
    if (snap?.invalidationReason) {
      if (result.status !== 'DOWNSIDE_RISK' && result.status !== 'RANGE_INVALID') result.status = 'WAIT_RANGE';
      result.reasons = [...(result.status === 'WAIT_RANGE' ? [] : result.reasons), snap.invalidationReason]; result.range = null;
      result.gridProfit = { ...result.gridProfit, state: 'UNKNOWN', spacingPercent: null, buyPrice: null, sellPrice: null, netCycleReturnPercent: null };
      warnings.push('Snapshot invalidated; restart is required to establish a new range.');
    } else if (conservative || !result.range) {
      if (result.status !== 'DOWNSIDE_RISK' && result.status !== 'RANGE_INVALID') {
        result.status = 'WAIT_RANGE';
        if (invalid15) result.reasons = ['INCOMPLETE_15M_DATA'];
        else if (tickerTimestamp === null) result.reasons = ['UNKNOWN_TICKER_SOURCE_TIME'];
        else if (!trustedTicker) result.reasons = ['STALE_TICKER'];
      } else if (invalid15) result.reasons.push('INCOMPLETE_15M_DATA');
      else if (tickerTimestamp === null) result.reasons.push('UNKNOWN_TICKER_SOURCE_TIME');
      else if (!trustedTicker && !result.reasons.includes('STALE_TICKER')) result.reasons.push('STALE_TICKER');
    }
    if (ticker.turnover24hEstimated) warnings.push('24h quote turnover is estimated.');
    return { ...result, score: 100 - rank[result.status] * 15, warnings: [...result.warnings, ...warnings], rangeState: { state: snap?.invalidationReason ? 'INVALIDATED' : snap ? 'ACTIVE' : 'UNESTABLISHED', version: snap?.version ?? null,
      asOf: snap ? new Date(snap.referenceEnd).toISOString() : null, invalidationReason: snap?.invalidationReason ?? null, persistence: 'PROCESS_MEMORY', tickerEvents: snap?.tickerEvents.slice() ?? [] } };
  }
}
