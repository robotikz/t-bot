import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/config.js';
import { OkxSpotAdapter } from '../src/modules/okx/okx-spot.adapter.js';
import { OkxUmXPerpAdapter } from '../src/modules/okx/okx-um-xperp.adapter.js';

const spot = {
  instId: 'BTC-USDC', instType: 'SPOT', state: 'live', baseCcy: 'BTC', quoteCcy: 'USDC',
  tickSz: '0.1', lotSz: '0.00001', minSz: '0.00001'
};
const xperp = {
  instId: 'BTC-USD_UM_XPERP-310404', instType: 'FUTURES', state: 'live', ruleType: 'xperp',
  instFamily: 'BTC-USD_UM_XPERP', settleCcy: 'USD', ctType: 'linear', ctVal: '0.01', ctValCcy: 'BTC', ctMult: '1',
  tickSz: '0.1', lotSz: '1', minSz: '1'
};

function mockOkxFetch() {
  const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    let data: unknown[] = [];
    if (url.pathname.endsWith('/public/instruments')) {
      data = url.searchParams.get('instType') === 'SPOT'
        ? [spot, { ...spot, instId: 'BTC-USDT', quoteCcy: 'USDT' }]
        : [xperp, { ...xperp, instId: 'BTC-USD-SWAP', ruleType: 'normal' }, { ...xperp, settleCcy: 'USDC' }];
    } else if (url.pathname.endsWith('/market/tickers')) {
      data = url.searchParams.get('instType') === 'SPOT'
        ? [{ instType: 'SPOT', instId: spot.instId, last: '110', open24h: '100', high24h: '120', low24h: '90', vol24h: '10', volCcy24h: '1000', bidPx: '109', askPx: '111', ts: '1700000000000' }]
        : [{ instType: 'FUTURES', instId: xperp.instId, last: '110', open24h: '100', high24h: '120', low24h: '90', vol24h: '1000', volCcy24h: '10', bidPx: '109', askPx: '111', ts: '1700000000000' }];
    } else if (url.pathname.endsWith('/market/candles')) {
      data = [
        ['1700003600000', '110', '120', '100', '115', '1000', '10', '1150', '0'],
        ['1700000000000', '100', '115', '90', '110', '500', '5', '550', '1']
      ];
    } else if (url.pathname.endsWith('/market/trades')) {
      data = [{ instId: xperp.instId, tradeId: '1', px: '110', sz: '5', side: 'buy', ts: '1700000000000' }];
    } else if (url.pathname.endsWith('/market/ticker')) {
      data = [{ instType: 'FUTURES', instId: xperp.instId, last: '110', open24h: '100', high24h: '120', low24h: '90', vol24h: '1000', volCcy24h: '10', bidPx: '109', askPx: '111', ts: '1700000000000' }];
    }
    return { ok: true, status: 200, json: async () => ({ code: '0', msg: '', data }) } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('OKX market adapters', () => {
  it('uses SPOT and FUTURES instrument types with market-specific filters', async () => {
    const fetchMock = mockOkxFetch();
    const spotAdapter = new OkxSpotAdapter(loadConfig());
    const perpAdapter = new OkxUmXPerpAdapter(loadConfig());

    expect((await spotAdapter.getMarkets()).map(({ symbol, quoteCoin }) => [symbol, quoteCoin])).toEqual([['BTC-USDC', 'USDC']]);
    expect((await perpAdapter.getMarkets()).map(({ symbol, quoteCoin }) => [symbol, quoteCoin])).toEqual([[xperp.instId, 'USD']]);
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('instType'))).toEqual(['SPOT', 'FUTURES']);
  });

  it('normalizes ticker turnover and recent trades in underlying units', async () => {
    mockOkxFetch();
    const spotTicker = (await new OkxSpotAdapter(loadConfig()).getTickers())[0]!;
    const perpAdapter = new OkxUmXPerpAdapter(loadConfig());
    const perpTicker = (await perpAdapter.getTickers())[0]!;
    const trades = await perpAdapter.getTrades(xperp.instId, 20);

    expect(spotTicker).toMatchObject({ symbol: 'BTC-USDC', volume24h: 10, turnover24h: 1000, change24hPercent: 10 });
    expect(perpTicker).toMatchObject({ symbol: xperp.instId, volume24h: 10, turnover24h: 1100, turnover24hEstimated: true, change24hPercent: 10 });
    expect(trades[0]).toMatchObject({ size: 0.05, turnover: 5.5, side: 'BUY' });
  });

  it('maps OKX candle rows chronologically with base and quote volumes', async () => {
    mockOkxFetch();
    const candles = await new OkxUmXPerpAdapter(loadConfig()).getCandles(xperp.instId, '1h', 100);

    expect(candles.map(({ timestamp }) => timestamp)).toEqual([1700000000000, 1700003600000]);
    expect(candles[0]).toMatchObject({ volume: 5, turnover: 550, isClosed: true });
  });

  it('requests 5m candles and preserves confirmation and market-specific volumes', async () => {
    const fetchMock = mockOkxFetch();
    const spotCandles = await new OkxSpotAdapter(loadConfig()).getCandles(spot.instId, '5m', 100);
    const perpCandles = await new OkxUmXPerpAdapter(loadConfig()).getCandles(xperp.instId, '5m', 100);

    const requests = fetchMock.mock.calls.map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname.endsWith('/market/candles'));
    expect(requests.map((url) => [url.searchParams.get('instId'), url.searchParams.get('bar')]))
      .toEqual([[spot.instId, '5m'], [xperp.instId, '5m']]);
    expect(spotCandles.map(({ isClosed }) => isClosed)).toEqual([true, false]);
    expect(perpCandles.map(({ isClosed }) => isClosed)).toEqual([true, false]);
    expect(spotCandles[0]).toMatchObject({ timestamp: 1700000000000, volume: 500, turnover: 550 });
    expect(perpCandles[0]).toMatchObject({ timestamp: 1700000000000, volume: 5, turnover: 550 });
  });

  it('coalesces concurrent ticker and candle cache misses', async () => {
    const fetchMock = mockOkxFetch();
    const spotAdapter = new OkxSpotAdapter(loadConfig());

    await Promise.all([
      spotAdapter.getTickers(),
      spotAdapter.getTicker(spot.instId),
      spotAdapter.getTicker(spot.instId)
    ]);
    await Promise.all([
      spotAdapter.getCandles(spot.instId, '1h', 100),
      spotAdapter.getCandles(spot.instId, '1h', 100),
      spotAdapter.getCandles(spot.instId, '1h', 100)
    ]);

    const requestedPaths = fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
    expect(requestedPaths.filter((path) => path.endsWith('/market/tickers'))).toHaveLength(1);
    expect(requestedPaths.filter((path) => path.endsWith('/market/candles'))).toHaveLength(1);
    expect(requestedPaths.some((path) => path.endsWith('/market/ticker'))).toBe(false);
  });

  it('honors OKX Retry-After before sending the next REST request', async () => {
    let requestCount = 0;
    let applyRateLimit = false;
    const fetchMock = vi.fn(async () => {
      requestCount++;
      if (applyRateLimit && requestCount === 1) {
        return new Response('', { status: 429, headers: { 'retry-after': '0.4' } });
      }
      return new Response(JSON.stringify({ code: '0', msg: '', data: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OkxSpotAdapter(loadConfig());
    await adapter.getMarkets();
    requestCount = 0;
    applyRateLimit = true;
    fetchMock.mockClear();

    await expect(adapter.getTickers()).rejects.toMatchObject({ code: 'RATE_LIMIT' });
    const retryStartedAt = Date.now();
    await adapter.getTickers();

    expect(Date.now() - retryStartedAt).toBeGreaterThanOrEqual(350);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
