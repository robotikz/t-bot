/** Pure, read-only spot-grid assessment. Candle timestamps are interval start times in milliseconds. */
export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
  isClosed: boolean;
}

export type WidthCategory = 'TOO_NARROW' | 'NARROW' | 'PREFERRED' | 'WIDE' | 'VERY_WIDE' | 'EXTREME';
export type Status = 'WAIT_RANGE' | 'WAIT_LOW_ZONE' | 'READY_TO_LAUNCH' | 'DOWNSIDE_RISK' | 'UP_BREAKOUT' | 'RANGE_INVALID';
export type PriceVsRange = 'BELOW_RANGE' | 'WITHIN_RANGE' | 'ABOVE_RANGE';
export type Zone = 'LOW' | 'MID' | 'HIGH' | 'OUTSIDE';

export interface Config {
  referenceCandles: number;
  minReferenceCandles: number;
  observationCandles: number;
  boundaryQuantile: number;
  touchTolerancePercent: number;
  minTouchesPerSide: number;
  minInsidePercent: number;
  maxDriftPercent: number;
  maxExpansionPercent: number;
  maxFailedBreaks: number;
  minOscillations: number;
  breakoutBufferPercent: number;
  upsideConfirmationCandles: number;
  maxTickerAgeMs: number;
  /** Closed, consecutive declining candles used for the pressure heuristic. */
  pressure15mCandles?: number;
  pressure5mCandles?: number;
  pressureDropPercentOfWidth?: number;
  pressureMaxPositionPercent?: number;
  widthThresholds: { narrow: number; preferred: number; wide: number; veryWide: number; extreme: number };
}

export const DEFAULT_CONFIG: Readonly<Config> = Object.freeze({
  referenceCandles: 48,
  minReferenceCandles: 32,
  observationCandles: 4,
  boundaryQuantile: 0.1,
  touchTolerancePercent: 10,
  minTouchesPerSide: 2,
  minInsidePercent: 75,
  maxDriftPercent: 60,
  maxExpansionPercent: 100,
  maxFailedBreaks: 4,
  minOscillations: 2,
  breakoutBufferPercent: 0.2,
  upsideConfirmationCandles: 2,
  maxTickerAgeMs: 300_000,
  pressure15mCandles: 4,
  pressure5mCandles: 6,
  pressureDropPercentOfWidth: 50,
  pressureMaxPositionPercent: 30,
  widthThresholds: Object.freeze({ narrow: 1, preferred: 2, wide: 8, veryWide: 12, extreme: 20 })
});

export interface AnalyzeInput {
  symbol: string;
  exchange: 'OKX' | 'BYBIT';
  quoteCoin: string;
  ticker: { price: number; turnover24h: number; timestamp?: number | null };
  candles15m: readonly Candle[];
  candles5m: readonly Candle[];
  /** Epoch milliseconds. No clock is read internally. */
  now: number;
  /** Keep a previously established reference window fixed across assessments. */
  referenceEndTime?: number;
  /** Disable ticker breakout events when its source time is not trustworthy. */
  useTicker?: boolean;
  config?: Partial<Omit<Config, 'widthThresholds'>> & { widthThresholds?: Partial<Config['widthThresholds']> };
  fees?: { buyRate?: number | null; sellRate?: number | null };
  order?: { gridCount?: number; quotePerGrid?: number; minQuote?: number; minBase?: number };
}

export interface Range {
  high: number; low: number; widthPercent: number; positionPercent: number;
  priceVsRange: PriceVsRange; zone: Zone; startTime: string; durationMs: number;
  touchesLow: number; touchesHigh: number; insidePercent: number; driftPercent: number;
  expansionPercent: number; stability: 'STABLE' | 'DEVELOPING' | 'UNSTABLE';
  stabilityReasons: string[]; category: WidthCategory;
  failedBreaks: number; oscillations: number;
  /** Version identifies the frozen reference and observation windows, not a persisted object. */
  boundaryVersion: string; referenceEndTime: string; observationEndTime: string;
}

export interface GridProfit {
  state: 'ESTIMATED' | 'UNKNOWN' | 'UNFAVORABLE';
  spacingPercent: number | null; buyPrice: number | null; sellPrice: number | null;
  buyFeeRate: number | null; sellFeeRate: number | null; netCycleReturnPercent: number | null;
  minimumOrderWarning: string | null; assumptions: string[];
}

export interface Opportunity {
  symbol: string; exchange: 'OKX' | 'BYBIT'; quoteCoin: string; price: number; turnover24h: number;
  range: Range | null; gridProfit: GridProfit;
  breakout: { downsideRisk: boolean; upsideConfirmed: boolean; observations: { code: string; timestamp: string }[] };
  status: Status; reasons: string[];
  timestamps: { assessedAt: string; candle15mAt: string | null; candle5mAt: string | null; tickerAt: string | null };
  warnings: string[];
}

const M15 = 15 * 60_000;
const M5 = 5 * 60_000;
const iso = (time: number): string => new Date(time).toISOString();
const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
const finite = (n: number): boolean => Number.isFinite(n);

function configFor(input: AnalyzeInput['config']): Config {
  const c: Config = { ...DEFAULT_CONFIG, ...input, widthThresholds: { ...DEFAULT_CONFIG.widthThresholds, ...input?.widthThresholds } };
  const integers = [c.referenceCandles, c.minReferenceCandles, c.observationCandles, c.minTouchesPerSide, c.maxFailedBreaks, c.minOscillations, c.upsideConfirmationCandles, c.pressure15mCandles ?? 4, c.pressure5mCandles ?? 6];
  const widths = Object.values(c.widthThresholds);
  if (integers.some((v) => !Number.isInteger(v) || v < 0) || c.minReferenceCandles < 4 || c.referenceCandles < c.minReferenceCandles || c.observationCandles < 1 || c.upsideConfirmationCandles < 1 || c.upsideConfirmationCandles > c.observationCandles ||
      !finite(c.boundaryQuantile) || c.boundaryQuantile < 0 || c.boundaryQuantile >= 0.5 ||
      !finite(c.touchTolerancePercent) || c.touchTolerancePercent < 0 || c.touchTolerancePercent > 50 ||
      !finite(c.minInsidePercent) || c.minInsidePercent < 0 || c.minInsidePercent > 100 ||
      (c.pressure15mCandles ?? 4) < 3 || (c.pressure5mCandles ?? 6) < 3 ||
      !finite(c.pressureDropPercentOfWidth ?? 50) || (c.pressureDropPercentOfWidth ?? 50) <= 0 ||
      !finite(c.pressureMaxPositionPercent ?? 30) || (c.pressureMaxPositionPercent ?? 30) < 0 || (c.pressureMaxPositionPercent ?? 30) > 100 ||
      [c.maxDriftPercent, c.maxExpansionPercent, c.breakoutBufferPercent, c.maxTickerAgeMs].some((v) => !finite(v) || v < 0) ||
      widths.some((v, i) => !finite(v) || v <= 0 || (i > 0 && v <= widths[i - 1]!))) {
    throw new RangeError('Invalid spot-grid configuration');
  }
  return c;
}

function candles(input: readonly Candle[], interval: number, now: number): Candle[] {
  const result = input.filter((c) => c.isClosed && finite(c.timestamp) && c.timestamp >= 0 && c.timestamp % interval === 0 && c.timestamp + interval <= now &&
    [c.open, c.high, c.low, c.close, c.volume, c.turnover].every(finite) && c.low > 0 && c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close) && c.volume >= 0 && c.turnover >= 0)
    .slice().sort((a, b) => a.timestamp - b.timestamp);
  // Duplicate intervals are ambiguous; fail closed rather than depend on input ordering.
  if (result.some((c, i) => i > 0 && c.timestamp === result[i - 1]!.timestamp)) throw new RangeError('Duplicate candle timestamp');
  return result;
}

function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  return sorted[lower]! + (sorted[Math.ceil(index)]! - sorted[lower]!) * (index - lower);
}

/** Width thresholds are lower inclusive, except EXTREME is strictly greater than its threshold. */
export function classifyWidth(width: number, t: Config['widthThresholds'] = DEFAULT_CONFIG.widthThresholds): WidthCategory {
  const thresholds = [t.narrow, t.preferred, t.wide, t.veryWide, t.extreme];
  if (!finite(width) || width < 0 || thresholds.some((v, i) => !finite(v) || v <= 0 || (i > 0 && v <= thresholds[i - 1]!))) throw new RangeError('Invalid width or thresholds');
  if (width < t.narrow) return 'TOO_NARROW';
  if (width < t.preferred) return 'NARROW';
  if (width < t.wide) return 'PREFERRED';
  if (width < t.veryWide) return 'WIDE';
  if (width <= t.extreme) return 'VERY_WIDE';
  return 'EXTREME';
}

function makeRange(ref: Candle[], price: number, refEnd: number, obsEnd: number, c: Config): Range | null {
  const low = quantile(ref.map((x) => x.low), c.boundaryQuantile);
  const high = quantile(ref.map((x) => x.high), 1 - c.boundaryQuantile);
  const width = high - low;
  if (!(width > 0)) return null;
  const positionPercent = (price - low) / width * 100;
  const priceVsRange: PriceVsRange = price < low ? 'BELOW_RANGE' : price > high ? 'ABOVE_RANGE' : 'WITHIN_RANGE';
  const zone: Zone = priceVsRange !== 'WITHIN_RANGE' ? 'OUTSIDE' : positionPercent <= 20 ? 'LOW' : positionPercent < 80 ? 'MID' : 'HIGH';
  const touchesLow = ref.filter((x) => x.low <= low + width * c.touchTolerancePercent / 100).length;
  const touchesHigh = ref.filter((x) => x.high >= high - width * c.touchTolerancePercent / 100).length;
  const insidePercent = ref.filter((x) => x.close >= low && x.close <= high).length / ref.length * 100;
  const quarter = Math.max(1, Math.floor(ref.length / 4));
  const driftPercent = Math.abs(mean(ref.slice(-quarter).map((x) => x.close)) - mean(ref.slice(0, quarter).map((x) => x.close))) / width * 100;
  const mid = Math.floor(ref.length / 2);
  const firstSpread = mean(ref.slice(0, mid).map((x) => x.high - x.low));
  const secondSpread = mean(ref.slice(mid).map((x) => x.high - x.low));
  const expansionPercent = firstSpread === 0 ? (secondSpread === 0 ? 0 : Number.MAX_VALUE) : (secondSpread / firstSpread - 1) * 100;
  if (![low, high, width, positionPercent, width / low * 100, insidePercent, driftPercent, expansionPercent, firstSpread, secondSpread].every(finite)) {
    throw new RangeError('Range calculations must be finite');
  }
  const buffer = c.breakoutBufferPercent / 100;
  const failedBreaks = ref.filter((x) => (x.low < low * (1 - buffer) || x.high > high * (1 + buffer)) && x.close >= low && x.close <= high).length;
  let lastSide = 0;
  let oscillations = 0;
  for (const x of ref) {
    const side = x.close <= low + width * 0.35 ? -1 : x.close >= low + width * 0.65 ? 1 : 0;
    if (side && lastSide && side !== lastSide) oscillations++;
    if (side) lastSide = side;
  }
  const unstable: string[] = [];
  const developing: string[] = [];
  if (insidePercent < c.minInsidePercent) unstable.push('INSUFFICIENT_TIME_INSIDE');
  if (driftPercent > c.maxDriftPercent) unstable.push('EXCESSIVE_DRIFT');
  if (expansionPercent > c.maxExpansionPercent) unstable.push('EXCESSIVE_EXPANSION');
  if (failedBreaks > c.maxFailedBreaks) unstable.push('TOO_MANY_FAILED_BREAKS');
  if (touchesLow < c.minTouchesPerSide) developing.push('INSUFFICIENT_LOW_TOUCHES');
  if (touchesHigh < c.minTouchesPerSide) developing.push('INSUFFICIENT_HIGH_TOUCHES');
  if (oscillations < c.minOscillations) developing.push('INSUFFICIENT_OSCILLATIONS');
  const first = ref[0]!;
  const last = ref[ref.length - 1]!;
  return { high, low, widthPercent: width / low * 100, positionPercent, priceVsRange, zone,
    startTime: iso(first.timestamp), durationMs: last.timestamp + M15 - first.timestamp,
    touchesLow, touchesHigh, insidePercent, driftPercent, expansionPercent, failedBreaks, oscillations,
    stability: unstable.length ? 'UNSTABLE' : developing.length ? 'DEVELOPING' : 'STABLE',
    stabilityReasons: [...unstable, ...developing], category: classifyWidth(width / low * 100, c.widthThresholds),
    boundaryVersion: `spot-grid-v1:${first.timestamp}:${refEnd}:${obsEnd}:${low}:${high}`, referenceEndTime: iso(refEnd), observationEndTime: iso(obsEnd) };
}

function profit(range: Range | null, input: AnalyzeInput): GridProfit {
  const buyFeeRate = input.fees?.buyRate ?? null;
  const sellFeeRate = input.fees?.sellRate ?? null;
  for (const fee of [buyFeeRate, sellFeeRate]) if (fee !== null && (!finite(fee) || fee < 0 || fee >= 1)) throw new RangeError('Fee rates must be fractions in [0, 1)');
  const o = input.order;
  if (o?.gridCount !== undefined && (!Number.isInteger(o.gridCount) || o.gridCount < 1)) throw new RangeError('Invalid grid count');
  for (const value of [o?.quotePerGrid, o?.minQuote, o?.minBase]) if (value !== undefined && (!finite(value) || value <= 0)) throw new RangeError('Order amounts must be positive');
  const buyPrice = range && o?.gridCount ? range.low : null;
  const sellPrice = buyPrice !== null && range && o?.gridCount ? buyPrice + (range.high - range.low) / o.gridCount : null;
  const spacingPercent = buyPrice !== null && sellPrice !== null ? (sellPrice / buyPrice - 1) * 100 : null;
  if (buyPrice !== null && buyFeeRate !== null && !finite(buyPrice * (1 + buyFeeRate))) throw new RangeError('Grid profit calculations must be finite');
  const netCycleReturnPercent = buyPrice !== null && sellPrice !== null && buyFeeRate !== null && sellFeeRate !== null ?
    ((sellPrice * (1 - sellFeeRate)) / (buyPrice * (1 + buyFeeRate)) - 1) * 100 : null;
  if ([buyPrice, sellPrice, spacingPercent, netCycleReturnPercent].some((v) => v !== null && !finite(v))) throw new RangeError('Grid profit calculations must be finite');
  const violations: string[] = [];
  if (o?.quotePerGrid !== undefined && o.minQuote !== undefined && o.quotePerGrid < o.minQuote) violations.push('quote amount below minimum');
  // The highest grid buy level has the smallest base quantity for a fixed quote amount.
  const highestBuyPrice = range && o?.gridCount ? range.high - (range.high - range.low) / o.gridCount : null;
  if (o?.quotePerGrid !== undefined && o.minBase !== undefined && highestBuyPrice !== null && o.quotePerGrid / highestBuyPrice < o.minBase) violations.push('base quantity below minimum');
  if (o?.quotePerGrid === undefined || o.minQuote === undefined || o.minBase === undefined || highestBuyPrice === null) violations.push('minimum order requirements unverified');
  const minimumOrderWarning = violations.length ? violations.join('; ') : null;
  return { state: netCycleReturnPercent === null ? 'UNKNOWN' : netCycleReturnPercent <= 0 ? 'UNFAVORABLE' : 'ESTIMATED',
    spacingPercent, buyPrice, sellPrice, buyFeeRate, sellFeeRate, netCycleReturnPercent, minimumOrderWarning,
    assumptions: ['Arithmetic grid; illustrative first level at range low.', 'Fee rates are fractions charged in quote on both legs.', 'Excludes spread, slippage, rounding, taxes and exchange constraints.', 'No fills or returns are guaranteed.'] };
}

function breakoutFor(range: Range | null, fifteen: Candle[], five: Candle[], price: number, tickerTime: number, useTicker: boolean, c: Config): Opportunity['breakout'] {
  const result: Opportunity['breakout'] = { downsideRisk: false, upsideConfirmed: false, observations: [] };
  if (!range) return result;
  const lower = range.low * (1 - c.breakoutBufferPercent / 100);
  const upper = range.high * (1 + c.breakoutBufferPercent / 100);
  if (!finite(lower) || !finite(upper)) throw new RangeError('Breakout levels must be finite');
  const events = [...fifteen.map((x) => ({ x, interval: M15 })), ...five.map((x) => ({ x, interval: M5 }))]
    .sort((a, b) => a.x.timestamp + a.interval - (b.x.timestamp + b.interval) || b.interval - a.interval);
  const downsideTimes = new Set(events.filter(({ x }) => x.close < lower).map(({ x, interval }) => x.timestamp + interval));
  const invalidatingFiveTimes = new Set(five.filter((x) => x.close < lower || (x.close >= range.low && x.close <= range.high)).map((x) => x.timestamp + M5));
  let aboveCount = 0;
  let previous15: number | null = null;
  let upCandidate = false;
  const add = (code: string, time: number): void => { result.observations.push({ code, timestamp: iso(time) }); };
  for (const { x, interval } of events) {
    const time = x.timestamp + interval;
    if (x.close >= range.low && x.close <= range.high) {
      if (x.low < lower) add('DOWNSIDE_FAILED_BREAK', time);
      if (x.high > upper) add('UPSIDE_FAILED_BREAK', time);
    }
    if (interval === M15) {
      aboveCount = x.close > upper ? (previous15 === x.timestamp - M15 ? aboveCount + 1 : 1) : 0;
      previous15 = x.timestamp;
    }
    if (x.close < lower) {
      if (!result.downsideRisk) add('DOWNSIDE_BREAK', time);
      result.downsideRisk = true;
      result.upsideConfirmed = false;
      upCandidate = false;
      aboveCount = 0;
    } else if (x.close > upper) {
      if (!upCandidate) add('UPSIDE_BREAK', time);
      upCandidate = true;
      if (interval === M15 && aboveCount >= c.upsideConfirmationCandles && !result.upsideConfirmed && !invalidatingFiveTimes.has(time)) {
        result.upsideConfirmed = true;
        add('UPSIDE_CONFIRMED', time);
      }
    } else if (x.close >= range.low && x.close <= range.high && !downsideTimes.has(time)) {
      if (result.downsideRisk) add('DOWNSIDE_REENTRY', time);
      if (upCandidate || result.upsideConfirmed) add('UPSIDE_REENTRY', time);
      result.downsideRisk = false;
      result.upsideConfirmed = false;
      upCandidate = false;
      // Any in-range context invalidates consecutive confirmation, even between 15m closes.
      aboveCount = 0;
    }
  }
  if (!useTicker) return result;
  if (price < range.low) {
    if (!result.downsideRisk) add('TICKER_BELOW_RANGE', tickerTime);
    result.downsideRisk = true;
    result.upsideConfirmed = false;
  } else if (price >= range.low && price <= range.high) {
    // Equal timestamps do not establish that the ticker followed the candle close.
    const laterThanLastEvent = !events.length || tickerTime > events[events.length - 1]!.x.timestamp + events[events.length - 1]!.interval;
    if (result.downsideRisk && laterThanLastEvent) add('TICKER_DOWNSIDE_REENTRY', tickerTime);
    if (upCandidate || result.upsideConfirmed) add('TICKER_UPSIDE_REENTRY', tickerTime);
    if (laterThanLastEvent) result.downsideRisk = false;
    result.upsideConfirmed = false;
  } else if (price > range.high && result.downsideRisk) {
    // A ticker above the range is not evidence that the downside was safely reclaimed.
    result.upsideConfirmed = false;
  }
  return result;
}

function resolve(range: Range | null, breakout: Opportunity['breakout'], staleTicker: boolean, unknownTicker: boolean, disabledTicker: boolean, gridProfit: GridProfit): { status: Status; reasons: string[] } {
  const pressureReasons = range?.stabilityReasons.filter((reason) => reason.startsWith('CURRENT_DOWNSIDE_PRESSURE_')) ?? [];
  if (breakout.downsideRisk) return { status: 'DOWNSIDE_RISK', reasons: pressureReasons.length ? pressureReasons : ['DOWNSIDE_BREAK_OR_PRICE_BELOW_RANGE'] };
  if (breakout.upsideConfirmed) return { status: 'UP_BREAKOUT', reasons: ['UPSIDE_BREAKOUT_CONFIRMED'] };
  if (unknownTicker) return { status: 'WAIT_RANGE', reasons: ['UNKNOWN_TICKER_SOURCE_TIME'] };
  if (staleTicker) return { status: 'WAIT_RANGE', reasons: ['STALE_TICKER'] };
  if (disabledTicker) return { status: 'WAIT_RANGE', reasons: ['TICKER_DISABLED'] };
  if (!range) return { status: 'WAIT_RANGE', reasons: ['INSUFFICIENT_VALID_REFERENCE_OR_OBSERVATIONS'] };
  if (range.priceVsRange !== 'WITHIN_RANGE') return { status: 'RANGE_INVALID', reasons: ['PRICE_OUTSIDE_RANGE'] };
  if (range.stability === 'UNSTABLE') return { status: 'RANGE_INVALID', reasons: range.stabilityReasons.slice() };
  if (range.stability === 'DEVELOPING') return { status: 'WAIT_RANGE', reasons: range.stabilityReasons.slice() };
  if (range.zone !== 'LOW') return { status: 'WAIT_LOW_ZONE', reasons: ['PRICE_NOT_IN_LOW_ZONE'] };
  const blockers: string[] = [];
  if (gridProfit.state === 'UNKNOWN') blockers.push('NET_FEE_ESTIMATE_UNKNOWN');
  if (gridProfit.state === 'UNFAVORABLE') blockers.push('NET_FEE_ESTIMATE_UNFAVORABLE');
  if (gridProfit.minimumOrderWarning?.includes('below minimum')) blockers.push('MINIMUM_ORDER_VIOLATION');
  if (gridProfit.minimumOrderWarning?.includes('unverified')) blockers.push('MINIMUM_ORDER_UNVERIFIED');
  if (blockers.length) return { status: 'WAIT_RANGE', reasons: blockers };
  return { status: 'READY_TO_LAUNCH', reasons: ['STABLE_RANGE_AND_LOW_ZONE'] };
}

function pressure(range: Range, observations: Candle[], interval: number, asOf: number, count: number, c: Config): boolean {
  const recent = observations.slice(-count);
  if (recent.length !== count || recent[recent.length - 1]!.timestamp + interval !== Math.floor(asOf / interval) * interval ||
      recent.some((x, i) => i > 0 && (x.timestamp !== recent[i - 1]!.timestamp + interval || x.close >= recent[i - 1]!.close))) return false;
  const width = range.high - range.low;
  const drop = (recent[0]!.close - recent[recent.length - 1]!.close) / width * 100;
  const position = (recent[recent.length - 1]!.close - range.low) / width * 100;
  if (!finite(drop) || !finite(position)) throw new RangeError('Pressure calculations must be finite');
  return drop >= (c.pressureDropPercentOfWidth ?? 50) && position <= (c.pressureMaxPositionPercent ?? 30);
}

export function analyzeOpportunity(input: AnalyzeInput): Opportunity {
  const c = configFor(input.config);
  if (!finite(input.now) || input.now < 0 || input.now > 8.64e15 || !finite(input.ticker.price) || input.ticker.price <= 0 || !finite(input.ticker.turnover24h) || input.ticker.turnover24h < 0 ||
    (input.ticker.timestamp != null && (!finite(input.ticker.timestamp) || input.ticker.timestamp < 0 || input.ticker.timestamp > input.now))) throw new RangeError('Invalid assessment time or ticker');
  const all15 = candles(input.candles15m, M15, input.now);
  const all5 = candles(input.candles5m, M5, input.now);
  const end = Math.floor(input.now / M15) * M15;
  const refEnd = input.referenceEndTime ?? end - c.observationCandles * M15;
  if (!Number.isSafeInteger(refEnd) || refEnd < 0 || refEnd % M15 !== 0 || refEnd > end - c.observationCandles * M15) {
    throw new RangeError('Invalid reference end time');
  }
  const refStart = refEnd - c.referenceCandles * M15;
  const ref = all15.filter((x) => x.timestamp >= refStart && x.timestamp < refEnd);
  const observation15 = all15.filter((x) => x.timestamp >= refEnd && x.timestamp < end);
  const observation5 = all5.filter((x) => x.timestamp >= refEnd && x.timestamp + M5 <= input.now);
  const latestObservationTime = Math.max(refEnd, observation15.length ? observation15[observation15.length - 1]!.timestamp + M15 : refEnd, observation5.length ? observation5[observation5.length - 1]!.timestamp + M5 : refEnd);
  const staleTicker = input.ticker.timestamp != null && (input.now - input.ticker.timestamp > c.maxTickerAgeMs || input.ticker.timestamp < latestObservationTime);
  const contiguous = ref.length >= c.minReferenceCandles && ref[ref.length - 1]!.timestamp + M15 === refEnd && ref.every((x, i) => i === 0 || x.timestamp === ref[i - 1]!.timestamp + M15);
  const observationComplete = observation15.length === (end - refEnd) / M15 && observation15.every((x, i) => x.timestamp === refEnd + i * M15);
  const range = contiguous && observationComplete ? makeRange(ref, input.ticker.price, refEnd, refEnd + c.observationCandles * M15, c) : null;
  const unknownTicker = input.ticker.timestamp == null;
  const breakout = breakoutFor(range, observation15, observation5, input.ticker.price, input.ticker.timestamp ?? input.now, !unknownTicker && !staleTicker && input.useTicker !== false, c);
  if (range) {
    const pressure15 = pressure(range, observation15, M15, input.now, c.pressure15mCandles ?? 4, c);
    const pressure5 = pressure(range, observation5, M5, input.now, c.pressure5mCandles ?? 6, c);
    for (const [active, label] of [[pressure15, '15M'], [pressure5, '5M']] as const) {
      if (active) {
        const code = `CURRENT_DOWNSIDE_PRESSURE_${label}`;
        range.stabilityReasons.push(code);
        breakout.observations.push({ code, timestamp: iso(Math.floor(input.now / (label === '15M' ? M15 : M5)) * (label === '15M' ? M15 : M5)) });
      }
    }
    if (pressure15 || pressure5) {
      range.stability = 'UNSTABLE';
      breakout.downsideRisk = true;
      breakout.upsideConfirmed = false;
      breakout.observations.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    }
  }
  const warnings: string[] = [];
  if (!contiguous) warnings.push('Reference candles are insufficient, stale, or have gaps.');
  if (!observationComplete) warnings.push('The complete 15m observation window is required.');
  const fiveEnd = Math.floor(input.now / M5) * M5;
  const fiveComplete = observation5.length === (fiveEnd - refEnd) / M5 && observation5.every((x, i) => x.timestamp === refEnd + i * M5);
  if (!fiveComplete) warnings.push('5m context is missing, stale, or has gaps in the observation window.');
  if (input.ticker.timestamp == null) warnings.push('Ticker timestamp is unknown.');
  if (staleTicker) warnings.push('Ticker is stale or precedes the latest observation.');
  const gridProfit = profit(range, input);
  if (gridProfit.minimumOrderWarning) warnings.push(gridProfit.minimumOrderWarning);
  const resolved = resolve(range, breakout, staleTicker, unknownTicker, input.useTicker === false, gridProfit);
  return { symbol: input.symbol, exchange: input.exchange, quoteCoin: input.quoteCoin, price: input.ticker.price, turnover24h: input.ticker.turnover24h,
    range, gridProfit, breakout, ...resolved,
    timestamps: { assessedAt: iso(input.now), candle15mAt: all15.length ? iso(all15[all15.length - 1]!.timestamp + M15) : null,
      candle5mAt: all5.length ? iso(all5[all5.length - 1]!.timestamp + M5) : null, tickerAt: input.ticker.timestamp == null ? null : iso(input.ticker.timestamp) }, warnings };
}
