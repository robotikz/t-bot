import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/config.js';
import type { Candle, MarketTicker } from '../src/modules/market/market.types.js';
import type { MarketService } from '../src/modules/market/market.service.js';
import { registerSpotGridRoutes } from '../src/modules/spot-grid/spot-grid.routes.js';
import { ExternalServiceError, ValidationError } from '../src/shared/errors/app-error.js';
import { handleHttpError } from '../src/shared/http/error-handler.js';

const M15 = 900_000;
const M5 = 300_000;
const END = 2_000_000 * M15;
const candle = (timestamp: number, close = 105, low = 100, high = 110): Candle => ({ timestamp, open: close, close, low, high, volume: 1, turnover: 105, isClosed: true });
const ticker = (symbol = 'TEST-USDC', price = 101): MarketTicker => ({ symbol, lastPrice: price, turnover24h: 1000, timestamp: Date.now(), change24hPercent: 0, high24h: 110, low24h: 100, volume24h: 1 });

function fixture() {
  let time = END;
  let price = 101;
  let candles15 = Array.from({ length: 60 }, (_, i) => candle(END - (60 - i) * M15, i < 56 ? (i % 2 ? 108 : 102) : 105));
  let candles5 = Array.from({ length: 12 }, (_, i) => candle(END - (12 - i) * M5));
  let tickers: MarketTicker[] | null = null;
  const service = {
    getMarketsByQuoteCoin: vi.fn(async (_quote: string, market: string) => [{ symbol: market === 'BYBIT' ? 'TESTUSDT' : 'TEST-USDC', baseCoin: 'TEST', quoteCoin: market === 'BYBIT' ? 'USDT' : 'USDC', status: 'Trading' }]),
    getTickers: vi.fn(async (market: string) => tickers ?? [ticker(market === 'BYBIT' ? 'TESTUSDT' : 'TEST-USDC', price)]),
    getCandles: vi.fn(async (_symbol: string, tf: string) => tf === '15m' ? candles15 : candles5)
  };
  const app = Fastify();
  app.setErrorHandler(handleHttpError);
  registerSpotGridRoutes(app, service as unknown as MarketService, { ...loadConfig(), maxConcurrentCandleRequests: 2 });
  return { app, service, set15: (v: Candle[]) => { candles15 = v; }, set5: (v: Candle[]) => { candles5 = v; }, setTickers: (v: MarketTicker[]) => { tickers = v; },
    advance: (close: number, lastPrice = close, low = Math.min(100, close), high = Math.max(110, close)) => {
      candles15 = [...candles15, candle(time, close, low, high)];
      candles5 = [...candles5, ...Array.from({ length: 3 }, (_, i) => candle(time + i * M5, close, low, high))];
      time += M15; price = lastPrice; vi.setSystemTime(time);
    }, get15: () => candles15, get5: () => candles5 };
}
const url = '/api/spot-grid/opportunities';
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(END); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('read-only spot-grid API', () => {
  it('defaults to 12h duration and returns effective duration in response', async () => {
    const f = fixture();
    const response = await f.app.inject(url);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.duration).toBe('12h');
    await f.app.close();
  });

  it('uses selected duration window and isolates snapshot state per duration', async () => {
    const f = fixture();
    const now = END;
    const candles15 = Array.from({ length: 140 }, (_, i) => {
      const ts = now - (140 - i) * M15;
      const close = i < 80 ? 104 : 106;
      return candle(ts, close, 100, 110);
    });
    const candles5 = Array.from({ length: 140 * 3 }, (_, i) => candle(now - (140 * 3 - i) * M5, 105, 100, 110));
    f.set15(candles15);
    f.set5(candles5);

    const twelve = (await f.app.inject(`${url}?duration=12h`)).json().opportunities[0];
    const twentyFour = (await f.app.inject(`${url}?duration=24h`)).json().opportunities[0];

    expect((await f.app.inject(`${url}?duration=12h`)).json().duration).toBe('12h');
    expect((await f.app.inject(`${url}?duration=24h`)).json().duration).toBe('24h');

    expect(twelve.range.durationMs).toBe(48 * M15);
    expect(twentyFour.range.durationMs).toBe(96 * M15);
    expect(twelve.range.boundaryVersion).not.toBe(twentyFour.range.boundaryVersion);
    expect(twelve.rangeState.version).not.toBe(twentyFour.rangeState.version);
    await f.app.close();
  });

  it('joins OKX spot, maps 5m, uses unknown fees and exposes honest source times', async () => {
    const f = fixture();
    f.set5([...f.get5().slice(0, -1), candle(END - M5, 98, 98, 110)]);
    const response = await f.app.inject(url);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ exchange: 'OKX', quoteCoin: 'USDC', timeframe: '15m', duration: '12h', generatedAt: new Date(END).toISOString(), count: 1, total: 1, unresolvedSymbols: [] });
    expect(body.warnings).toEqual(expect.arrayContaining([expect.stringContaining('process-local')]));
    expect(body.opportunities[0]).toMatchObject({ status: 'DOWNSIDE_RISK', gridProfit: { state: 'UNKNOWN', buyFeeRate: null, sellFeeRate: null }, timestamps: { tickerAt: new Date(END).toISOString(), candle5mAt: new Date(END).toISOString() }, rangeState: { state: 'ACTIVE', persistence: 'PROCESS_MEMORY' } });
    expect(body.opportunities[0].breakout.observations.map((v: { code: string }) => v.code)).toContain('DOWNSIDE_BREAK');
    expect(f.service.getCandles).toHaveBeenCalledWith('TEST-USDC', '5m', 200, 'SPOT');
    expect(f.service.getCandles).toHaveBeenCalledWith('TEST-USDC', '15m', 200, 'SPOT');
    expect(Object.keys(f.service)).toEqual(['getMarketsByQuoteCoin', 'getTickers', 'getCandles']);
    await f.app.close();
  });

  it('keeps the original range across ticker crossing, wick breach, close breach, and reentry', async () => {
    const f = fixture();
    const first = (await f.app.inject(url)).json().opportunities[0];
    f.advance(105, 112, 99, 112);
    const wick = (await f.app.inject(url)).json().opportunities[0];
    expect(wick.range.boundaryVersion).toBe(first.range.boundaryVersion);
    expect(wick.rangeState.tickerEvents).toContainEqual({ code: 'TICKER_ABOVE_RANGE', timestamp: new Date(END + M15).toISOString() });
    expect(wick.breakout.observations.some((v: { code: string }) => v.code === 'UPSIDE_FAILED_BREAK')).toBe(true);
    f.advance(112, 112); f.advance(112, 112);
    const breakout = (await f.app.inject(url)).json().opportunities[0];
    expect(breakout.range).toMatchObject({ low: first.range.low, high: first.range.high, boundaryVersion: first.range.boundaryVersion });
    expect(breakout.status).toBe('UP_BREAKOUT');
    f.advance(105, 101);
    const reentry = (await f.app.inject(url)).json().opportunities[0];
    expect(reentry.range.boundaryVersion).toBe(first.range.boundaryVersion);
    expect(reentry.breakout.observations.map((v: { code: string }) => v.code)).toContain('UPSIDE_REENTRY');
    expect(reentry.rangeState.tickerEvents.map((v: { code: string }) => v.code)).toContain('TICKER_WITHIN_RANGE');
    await f.app.close();
  });

  it('retains a ticker-only downside breach through an upside breakout until a later in-range observation', async () => {
    const f = fixture();
    const first = (await f.app.inject(url)).json().opportunities[0];
    vi.setSystemTime(END + 1);
    f.setTickers([ticker('TEST-USDC', 99)]);
    const breach = (await f.app.inject(url)).json().opportunities[0];
    expect(breach.status).toBe('DOWNSIDE_RISK');
    f.advance(112, 112); f.advance(112, 112);
    f.setTickers([ticker('TEST-USDC', 112)]);
    const breakout = (await f.app.inject(url)).json().opportunities[0];
    expect(breakout).toMatchObject({ status: 'DOWNSIDE_RISK', breakout: { downsideRisk: true, upsideConfirmed: false }, range: { low: first.range.low, high: first.range.high, boundaryVersion: first.range.boundaryVersion } });
    expect(breakout.reasons).toContain('UNRESOLVED_DOWNSIDE_BREACH');
    expect(breakout.warnings.join(' ')).toContain('previously observed downside breach');
    expect(breakout.breakout.observations).toContainEqual({ code: 'PERSISTENT_DOWNSIDE_BREACH', timestamp: new Date(END + 1).toISOString() });
    vi.setSystemTime(END + 2 * M15 + 1);
    f.setTickers([ticker('TEST-USDC', 105)]);
    const reentry = (await f.app.inject(url)).json().opportunities[0];
    expect(reentry.breakout.downsideRisk).toBe(false);
    expect(reentry.status).not.toBe('DOWNSIDE_RISK');
    expect(reentry.range.boundaryVersion).toBe(first.range.boundaryVersion);
    await f.app.close();
  });

  it('does not clear a downside breach with an older or simultaneous ticker reentry', async () => {
    const f = fixture();
    await f.app.inject(url);
    vi.setSystemTime(END + 2);
    f.setTickers([{ ...ticker('TEST-USDC', 99), timestamp: END + 2 }]);
    await f.app.inject(url);
    f.setTickers([{ ...ticker('TEST-USDC', 105), timestamp: END + 2 }]);
    expect((await f.app.inject(url)).json().opportunities[0].status).toBe('DOWNSIDE_RISK');
    f.setTickers([{ ...ticker('TEST-USDC', 105), timestamp: END + 1 }]);
    expect((await f.app.inject(url)).json().opportunities[0].status).toBe('DOWNSIDE_RISK');
    await f.app.close();
  });

  it('preserves downside and range-invalid statuses when fresh 15m data has a gap', async () => {
    const f = fixture();
    await f.app.inject(url);
    f.advance(105, 111);
    f.set15(f.get15().filter((c) => c.timestamp !== END - M15));
    const invalid = (await f.app.inject(url)).json().opportunities[0];
    expect(invalid.status).toBe('RANGE_INVALID');
    expect(invalid.reasons).toContain('INCOMPLETE_15M_DATA');
    f.setTickers([ticker('TEST-USDC', 99)]);
    const downside = (await f.app.inject(url)).json().opportunities[0];
    expect(downside.status).toBe('DOWNSIDE_RISK');
    expect(downside.reasons).toContain('INCOMPLETE_15M_DATA');
    await f.app.close();
  });

  it('preserves unresolved downside through snapshot expiry and stale ticker data', async () => {
    const f = fixture();
    await f.app.inject(url);
    vi.setSystemTime(END + 1);
    f.setTickers([ticker('TEST-USDC', 99)]);
    await f.app.inject(url);
    f.setTickers([{ ...ticker('TEST-USDC', 105), timestamp: END }]);
    vi.setSystemTime(END + 8 * 24 * 60 * 60_000);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item).toMatchObject({ status: 'DOWNSIDE_RISK', breakout: { downsideRisk: true, upsideConfirmed: false }, range: null, rangeState: { state: 'INVALIDATED', invalidationReason: 'SNAPSHOT_MAX_AGE_EXCEEDED' } });
    expect(item.reasons).toContain('SNAPSHOT_MAX_AGE_EXCEEDED');
    await f.app.close();
  });

  it('does not expand a short frozen reference if older history becomes available', async () => {
    const f = fixture();
    const full = f.get15();
    f.set15(full.slice(-36));
    const first = (await f.app.inject(url)).json().opportunities[0];
    expect(first.range.durationMs).toBe(32 * M15);
    f.set15([...full.slice(0, -36).map((c) => ({ ...c, low: 90, high: 120 })), ...full.slice(-36)]);
    const next = (await f.app.inject(url)).json().opportunities[0];
    expect(next.range).toMatchObject({ low: first.range.low, high: first.range.high, durationMs: first.range.durationMs, boundaryVersion: first.range.boundaryVersion });
    await f.app.close();
  });

  it('fails closed on a later 15m gap even when old snapshot candles are available', async () => {
    const f = fixture();
    const first = (await f.app.inject(url)).json().opportunities[0];
    f.advance(105, 101);
    f.set15(f.get15().filter((c) => c.timestamp !== END - M15));
    const next = (await f.app.inject(url)).json().opportunities[0];
    expect(next.status).toBe('WAIT_RANGE');
    expect(next.reasons).toContain('INCOMPLETE_15M_DATA');
    expect(next.rangeState.version).toBe(first.rangeState.version);
    await f.app.close();
  });

  it('ignores future and open candles and warns when 5m context is stale', async () => {
    const f = fixture();
    f.set5([candle(END - 2 * M5, 98, 98, 110), { ...candle(END - M5, 98, 98, 110), isClosed: false }, candle(END, 98, 98, 110)]);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item.timestamps.candle5mAt).toBe(new Date(END - M5).toISOString());
    expect(item.warnings.join(' ')).toContain('5m context is missing, stale, or has gaps');
    expect(item.breakout.observations.every((v: { timestamp: string }) => Date.parse(v.timestamp) <= END)).toBe(true);
    await f.app.close();
  });

  it('waits on stale or gapped 15m candles and warns on absent 5m', async () => {
    const f = fixture();
    f.set15(f.get15().filter((c) => c.timestamp !== END - 2 * M15));
    f.set5([]);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item).toMatchObject({ status: 'WAIT_RANGE', range: null, rangeState: { state: 'UNESTABLISHED' } });
    expect(item.warnings.join(' ')).toContain('15m');
    expect(item.warnings.join(' ')).toContain('5m');
    await f.app.close();
  });

  it('handles stale ticker and keeps its actual source timestamp', async () => {
    const f = fixture();
    f.setTickers([{ ...ticker(), timestamp: END - 10 * M15 }]);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item.status).toBe('WAIT_RANGE');
    expect(item.timestamps.tickerAt).toBe(new Date(END - 10 * M15).toISOString());
    expect(item.warnings.join(' ')).toContain('Ticker is stale');
    await f.app.close();
  });

  it('does not present a confirmed upside breakout as actionable with a stale ticker', async () => {
    const f = fixture();
    await f.app.inject(url);
    f.advance(112, 112); f.advance(112, 112);
    f.setTickers([{ ...ticker('TEST-USDC', 112), timestamp: END }]);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item.breakout.upsideConfirmed).toBe(true);
    expect(item.status).toBe('WAIT_RANGE');
    expect(item.reasons).toContain('STALE_TICKER');
    await f.app.close();
  });

  it('does not mask an unstable range when the ticker is stale', async () => {
    const f = fixture();
    f.set15(f.get15().map((c, i) => ({ ...c, open: i < 32 ? 101 : i < 56 ? 109 : 105, close: i < 32 ? 101 : i < 56 ? 109 : 105 })));
    f.setTickers([{ ...ticker(), timestamp: END - 10 * M15 }]);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item).toMatchObject({ status: 'RANGE_INVALID', range: { stability: 'UNSTABLE' } });
    expect(item.reasons).toContain('EXCESSIVE_DRIFT');
    expect(item.warnings.join(' ')).toContain('Ticker is stale');
    await f.app.close();
  });

  it('does not mark an otherwise favorable low-zone setup ready with unknown fees', async () => {
    const f = fixture();
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item).toMatchObject({ status: 'WAIT_RANGE', gridProfit: { state: 'UNKNOWN' }, range: { zone: 'LOW' } });
    expect(item.reasons).toContain('NET_FEE_ESTIMATE_UNKNOWN');
    await f.app.close();
  });

  it('never presents the locally generated Bybit ticker time as an exchange timestamp', async () => {
    const f = fixture();
    const item = (await f.app.inject(`${url}?exchange=BYBIT`)).json().opportunities[0];
    expect(item).toMatchObject({ exchange: 'BYBIT', status: 'WAIT_RANGE', timestamps: { tickerAt: null }, reasons: ['UNKNOWN_TICKER_SOURCE_TIME'] });
    expect(item.warnings.join(' ')).toContain('source timestamp is unavailable');
    expect(f.service.getCandles).toHaveBeenCalledWith('TESTUSDT', '5m', 200, 'BYBIT');
    await f.app.close();
  });

  it.each(['exchange=foo', 'quoteCoin=USDT', 'timeframe=1h', 'duration=36h', 'duration=', 'limit=0', 'limit=501', 'limit=1.5', 'limit=Infinity', 'minTurnover=NaN', 'minTurnover=-1', 'limit=1&limit=2', 'quoteCoin='])('rejects invalid parameters: %s', async (query) => {
    const f = fixture();
    expect((await f.app.inject(`${url}?${query}`)).statusCode).toBe(400);
    expect(f.service.getCandles).not.toHaveBeenCalled();
    await f.app.close();
  });

  it('supports configured fees and order assumptions without invented exchange minimums', async () => {
    vi.stubEnv('SPOT_GRID_BUY_FEE_RATE', '0.001'); vi.stubEnv('SPOT_GRID_SELL_FEE_RATE', '0.001');
    vi.stubEnv('SPOT_GRID_GRID_COUNT', '10'); vi.stubEnv('SPOT_GRID_QUOTE_PER_GRID', '5');
    const f = fixture();
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item.gridProfit).toMatchObject({ state: 'ESTIMATED', buyFeeRate: 0.001, sellFeeRate: 0.001, minimumOrderWarning: 'minimum order requirements unverified' });
    expect(item.status).toBe('WAIT_RANGE');
    await f.app.close();
  });

  it('degrades validation errors in 5m but propagates systemic and rate-limit errors', async () => {
    const f = fixture();
    f.service.getCandles.mockImplementation(async (_s, tf) => { if (tf === '5m') throw new ValidationError('INSUFFICIENT_CANDLES', 'missing'); return f.get15(); });
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item.warnings.join(' ')).toContain('5m candle data unavailable');
    f.service.getCandles.mockRejectedValue(new ExternalServiceError('rate limited', 'RATE_LIMIT', 429));
    expect((await f.app.inject(url)).statusCode).toBe(429);
    f.service.getCandles.mockRejectedValue(new ExternalServiceError('unavailable', 'OKX_UNAVAILABLE', 502));
    expect((await f.app.inject(url)).statusCode).toBe(502);
    await f.app.close();
  });

  it('stops scheduling candle requests after an upstream rate limit', async () => {
    const f = fixture();
    const symbols = Array.from({ length: 10 }, (_, i) => `T${i}-USDC`);
    f.service.getMarketsByQuoteCoin.mockResolvedValue(symbols.map((symbol) => ({ symbol, baseCoin: symbol, quoteCoin: 'USDC', status: 'Trading' })));
    f.setTickers(symbols.map((symbol) => ticker(symbol)));
    f.service.getCandles.mockRejectedValue(new ExternalServiceError('rate limited', 'RATE_LIMIT', 429));
    const response = await f.app.inject(url);
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error: { code: 'RATE_LIMIT' } });
    expect(f.service.getCandles.mock.calls.length).toBeLessThanOrEqual(2);
    await f.app.close();
  });

  it('reports missing tickers and filters turnover without suppressing widths', async () => {
    const f = fixture();
    f.service.getMarketsByQuoteCoin.mockResolvedValue([{ symbol: 'TEST-USDC', baseCoin: 'TEST', quoteCoin: 'USDC', status: 'Trading' }, { symbol: 'MISSING-USDC', baseCoin: 'MISSING', quoteCoin: 'USDC', status: 'Trading' }]);
    const body = (await f.app.inject(`${url}?minTurnover=100&limit=1`)).json();
    expect(body.unresolvedSymbols).toContainEqual({ symbol: 'MISSING-USDC', reasonCode: 'MISSING_TICKER' });
    expect(body.opportunities[0].range.widthPercent).toBe(10);
    expect((await f.app.inject(`${url}?minTurnover=2000`)).json().count).toBe(0);
    await f.app.close();
  });

  it('assesses the entire eligible universe before scoring and limiting', async () => {
    const f = fixture();
    f.service.getMarketsByQuoteCoin.mockResolvedValue([{ symbol: 'HIGH-USDC', baseCoin: 'HIGH', quoteCoin: 'USDC', status: 'Trading' }, { symbol: 'LOW-USDC', baseCoin: 'LOW', quoteCoin: 'USDC', status: 'Trading' }]);
    f.setTickers([{ ...ticker('HIGH-USDC', 112), turnover24h: 9999 }, ticker('LOW-USDC', 101)]);
    const body = (await f.app.inject(`${url}?limit=1`)).json();
    expect(body).toMatchObject({ count: 1, total: 2, opportunities: [{ symbol: 'LOW-USDC' }] });
    expect(f.service.getCandles).toHaveBeenCalledTimes(4);
    await f.app.close();
  });

  it('invalidates an expired snapshot instead of silently rolling it', async () => {
    const f = fixture();
    const first = (await f.app.inject(url)).json().opportunities[0];
    vi.setSystemTime(END + 8 * 24 * 60 * 60_000);
    const item = (await f.app.inject(url)).json().opportunities[0];
    expect(item).toMatchObject({ status: 'WAIT_RANGE', range: null, rangeState: { state: 'INVALIDATED', version: first.rangeState.version, invalidationReason: 'SNAPSHOT_MAX_AGE_EXCEEDED' } });
    await f.app.close();
  });

  it('is wired into the main app without removing legacy health', async () => {
    const f = fixture();
    const app = createApp({ config: loadConfig(), services: { marketService: f.service as unknown as MarketService } });
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    expect((await app.inject(url)).statusCode).toBe(200);
    await app.close(); await f.app.close();
  });
});
