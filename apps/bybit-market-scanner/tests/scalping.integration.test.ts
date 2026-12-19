import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/config.js';
import { OkxSignalService } from '../src/modules/okx/okx-poc.service.js';
import { ScannerService } from '../src/modules/scanner/scanner.service.js';

const BASE = 1_700_000_000_000;
const spot = { instId: 'BTC-USDC', instType: 'SPOT', state: 'live', quoteCcy: 'USDC', tickSz: '1', lotSz: '1', minSz: '1' };
const perp = { instId: 'BTC-USD_UM_XPERP-310404', instFamily: 'BTC-USD_UM_XPERP', instType: 'FUTURES', state: 'live', ruleType: 'xperp', settleCcy: 'USD', ctType: 'linear', ctVal: '1', ctValCcy: 'BTC', ctMult: '1', tickSz: '1', lotSz: '1', minSz: '1' };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('scalping scanner integration', () => {
  it('filters notifications by level and only sends upgrades or a later cooldown event', async () => {
    vi.stubEnv('SCALPING_TELEGRAM_MIN_LEVEL', 'SETUP');
    vi.stubEnv('SCALPING_TELEGRAM_COOLDOWN_MS', '300000');
    const notifyScalpingSignal = vi.fn().mockResolvedValue(undefined);
    const monitor = new OkxSignalService({ notifyScalpingSignal } as never);
    const signal = {
      instrument: spot.instId, marketType: 'SPOT', direction: 'BUY', score: 45, level: 'WATCH',
      priceChangePercent: 0.1, relativeVolume: 2, delta: 0.8, cvdDirection: 'UP',
      spreadPercent: 0.1, coveragePercent: 65, timestamp: BASE, turnoverEstimated: false
    };
    const record = (value: object) => (monitor as any).recordScalpingSignal(value);
    record(signal);
    expect(notifyScalpingSignal).not.toHaveBeenCalled();
    record({ ...signal, level: 'SETUP', score: 60, timestamp: BASE + 1_000 });
    record({ ...signal, level: 'SETUP', score: 68, timestamp: BASE + 26_000 });
    record({ ...signal, level: 'CONFIRMED', score: 80, timestamp: BASE + 30_000 });
    record({ ...signal, level: 'CONFIRMED', score: 85, timestamp: BASE + 31_000 });
    expect(notifyScalpingSignal).toHaveBeenCalledTimes(2);
    record({ ...signal, level: 'SETUP', score: 60, timestamp: BASE + 330_001 });
    expect(notifyScalpingSignal).toHaveBeenCalledTimes(3);
    expect(monitor.getScalpingSignals('SPOT')).toHaveLength(1);
  });

  it('ingests the existing ticker/trade feed and exposes isolated signals and filtered notifications', async () => {
    vi.stubEnv('SCALPING_TELEGRAM_MIN_LEVEL', 'SETUP');
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => ({
      ok: true,
      json: async () => ({ code: '0', data: url.searchParams.get('instType') === 'SPOT' ? [spot] : [perp] })
    })));
    class MockSocket {
      static instance: MockSocket;
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      constructor() { MockSocket.instance = this; }
      send() {}
      close() { this.onclose?.(); }
    }
    vi.stubGlobal('WebSocket', MockSocket);
    const notifyScalpingSignal = vi.fn().mockResolvedValue(undefined);
    const monitor = new OkxSignalService({ notifyScalpingSignal } as never);
    const scanner = new ScannerService({} as never, {} as never, loadConfig(), monitor);
    const app = createApp({ services: { scannerService: scanner } });
    await monitor.start();
    const emit = (channel: string, instId: string, row: object) => MockSocket.instance.onmessage?.({
      data: JSON.stringify({ arg: { channel, instId }, data: [row] })
    });
    for (const [instrument, market, direction] of [[spot.instId, 'SPOT', 1], [perp.instId, 'FUTURES', -1]] as const) {
      const pushTrade = (offset: number, price: number, size: number, suffix: string) => emit('trades', instrument, {
        instId: instrument, tradeId: `${instrument}:${suffix}`, px: String(price), sz: String(size),
        side: direction === 1 ? 'buy' : 'sell', ts: String(BASE + offset)
      });
      for (let t = 0; t <= 60_000; t += 5_000) pushTrade(t, 100, 1, String(t));
      pushTrade(65_100, 100, 10, 'a');
      pushTrade(65_200, 100, 10, 'b');
      pushTrade(65_300, 100 + direction * 0.2, 10, 'c');
      emit('tickers', instrument, { instId: instrument, instType: market, last: '100', bidPx: '99.95', askPx: '100.05', volCcy24h: market === 'SPOT' ? '200000' : '2000', ts: String(BASE + 70_000) });
      pushTrade(70_000, 100, 1, 'close');
      pushTrade(70_000, 100, 1, 'close');
    }
    const spotResult = await app.inject('/api/okx/scalping-signals?marketType=SPOT');
    const perpResult = await app.inject('/api/okx/scalping-signals?marketType=UM_XPERP');
    expect(spotResult.statusCode).toBe(200);
    expect(spotResult.json().data).toEqual([expect.objectContaining({ instrument: spot.instId, marketType: 'SPOT', direction: 'BUY', turnoverEstimated: false })]);
    expect(perpResult.json().data).toEqual([expect.objectContaining({ instrument: perp.instId, marketType: 'UM_XPERP', direction: 'SHORT', turnoverEstimated: true })]);
    expect((await app.inject('/api/okx/scalping-signals?marketType=BYBIT')).statusCode).toBe(400);
    expect(scanner.getSignals('SPOT')).toEqual([]);
    expect(notifyScalpingSignal).toHaveBeenCalledTimes(2);
    await app.close();
  });
});
