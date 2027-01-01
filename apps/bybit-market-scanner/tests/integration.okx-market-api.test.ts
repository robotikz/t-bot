import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/config.js';

const spot = {
  instId: 'BTC-USDC', instType: 'SPOT', state: 'live', baseCcy: 'BTC', quoteCcy: 'USDC',
  tickSz: '0.1', lotSz: '0.00001', minSz: '0.00001'
};
const perp = {
  instId: 'BTC-USD_UM_XPERP-310404', instType: 'FUTURES', state: 'live', ruleType: 'xperp',
  instFamily: 'BTC-USD_UM_XPERP', settleCcy: 'USD', ctType: 'linear', ctVal: '0.01', ctValCcy: 'BTC', ctMult: '1',
  tickSz: '0.1', lotSz: '1', minSz: '1'
};

afterEach(() => vi.unstubAllGlobals());

describe('OKX market API routes', () => {
  it('routes market listing and trade queries to the selected OKX market', async () => {
    const requested: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      requested.push(url);
      let data: unknown[] = [];
      if (url.pathname.endsWith('/public/instruments')) {
        data = url.searchParams.get('instType') === 'SPOT' ? [spot] : [perp];
      } else if (url.pathname.endsWith('/market/candles')) {
        data = [
          ['1700000300000', '100', '110', '90', '105', '1000', '10', '1050', '0'],
          ['1700000000000', '90', '105', '80', '100', '500', '5', '500', '1']
        ];
      } else if (url.pathname.endsWith('/market/trades')) {
        data = [{ instId: perp.instId, tradeId: '1', px: '100', sz: '10', side: 'sell', ts: '1700000000000' }];
      }
      return new Response(JSON.stringify({ code: '0', msg: '', data }), { status: 200 });
    }));

    const app = createApp({ config: { ...loadConfig(), bybitBaseUrl: 'https://api.bybit.eu' } });
    const spotResponse = await app.inject({ method: 'GET', url: '/api/markets?marketType=SPOT' });
    const perpResponse = await app.inject({ method: 'GET', url: '/api/markets?marketType=UM_XPERP' });
    const tradesResponse = await app.inject({
      method: 'GET',
      url: `/api/market/${encodeURIComponent(perp.instId)}/trades?marketType=UM_XPERP&limit=10`
    });

    expect(spotResponse.statusCode).toBe(200);
    expect(spotResponse.json().data.map((item: { symbol: string }) => item.symbol)).toEqual([spot.instId]);
    expect(perpResponse.statusCode).toBe(200);
    expect(perpResponse.json().data.map((item: { symbol: string }) => item.symbol)).toEqual([perp.instId]);
    expect(tradesResponse.statusCode).toBe(200);
    expect(tradesResponse.json().trades[0]).toMatchObject({ symbol: perp.instId, size: 0.1, turnover: 10, side: 'SELL' });
    expect(requested.some((url) => url.pathname.endsWith('/public/instruments') && url.searchParams.get('instType') === 'SPOT')).toBe(true);
    expect(requested.some((url) => url.pathname.endsWith('/public/instruments') && url.searchParams.get('instType') === 'FUTURES')).toBe(true);
    expect(requested.find((url) => url.pathname.endsWith('/market/trades'))?.searchParams.get('instId')).toBe(perp.instId);

    for (const [marketType, symbol, volume] of [['SPOT', spot.instId, 500], ['UM_XPERP', perp.instId, 5]] as const) {
      const response = await app.inject({
        method: 'GET', url: `/api/market/${symbol}/candles?marketType=${marketType}&timeframe=5m`
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ symbol, timeframe: '5m', count: 2 });
      expect(response.json().candles).toMatchObject([
        { volume, turnover: 500, isClosed: true },
        { isClosed: false }
      ]);
      expect(requested.find((url) => url.pathname.endsWith('/market/candles') && url.searchParams.get('instId') === symbol)?.searchParams.get('bar')).toBe('5m');
    }

    const crossTicker = await app.inject({ method: 'GET', url: `/api/market/${spot.instId}?marketType=UM_XPERP` });
    const crossCandle = await app.inject({
      method: 'GET',
      url: `/api/market/${spot.instId}/candles?marketType=UM_XPERP&timeframe=1h&limit=100`
    });
    const crossTrades = await app.inject({
      method: 'GET',
      url: `/api/market/${spot.instId}/trades?marketType=UM_XPERP`
    });
    expect(crossTicker.statusCode).toBe(400);
    expect(crossCandle.statusCode).toBe(400);
    expect(crossTrades.statusCode).toBe(400);

    const invalidSignalMarket = await app.inject({ method: 'GET', url: '/api/okx/signals?marketType=BYBIT' });
    expect(invalidSignalMarket.statusCode).toBe(400);
    const defaultSignals = await app.inject({ method: 'GET', url: '/api/okx/signals' });
    expect(defaultSignals.statusCode).toBe(200);
    const invalidSignalStatus = await app.inject({ method: 'GET', url: '/api/okx/signals?status=READY' });
    expect(invalidSignalStatus.statusCode).toBe(400);
    const watchSignals = await app.inject({ method: 'GET', url: '/api/okx/signals?marketType=SPOT&status=WATCH' });
    expect(watchSignals.statusCode).toBe(200);
    expect(Array.isArray(watchSignals.json().data)).toBe(true);
    const spotSignals = await app.inject({ method: 'GET', url: '/api/okx/signals?marketType=SPOT' });
    const perpSignals = await app.inject({ method: 'GET', url: '/api/okx/signals?marketType=UM_XPERP' });
    expect(spotSignals.statusCode).toBe(200);
    expect(perpSignals.statusCode).toBe(200);

    await app.close();
  });

  it('rejects unsupported market types', async () => {
    const app = createApp({ config: loadConfig() });
    const response = await app.inject({ method: 'GET', url: '/api/markets?marketType=OPTIONS' });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
