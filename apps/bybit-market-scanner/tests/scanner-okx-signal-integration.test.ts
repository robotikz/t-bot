import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/config.js';
import { OkxPocService } from '../src/modules/okx/okx-poc.service.js';
import { ScannerService } from '../src/modules/scanner/scanner.service.js';
import type { OkxTrade } from '../src/modules/okx/okx.types.js';

const BASE = Date.now();

function makeTrade(timestamp: number, price: number, size: number, marketType: 'SPOT' | 'UM_XPERP'): OkxTrade {
  return {
    instId: marketType === 'SPOT' ? 'BTC-USDC' : 'BTC-USD_UM_XPERP-310404',
    tradeId: `${marketType}-${timestamp}`,
    px: String(price),
    sz: String(size),
    side: 'buy',
    ts: String(timestamp),
    marketType
  };
}

describe('ScannerService OKX detector integration', () => {
  afterEach(() => vi.useRealTimers());

  it('applies WATCH → CONFIRMED → EXPIRED lifecycle using existing detector confirmations', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(BASE));

    const monitor = new OkxPocService();
    const scanner = new ScannerService({} as never, {} as never, loadConfig(), monitor);

    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        scanner.processSignalTrade(makeTrade(BASE + bucket * 5_000 + 100 + i * 50, 100, 2, 'SPOT'));
      }
    }

    const firstSpike = BASE + 100_000;
    for (let i = 0; i < 4; i++) {
      scanner.processSignalTrade(makeTrade(firstSpike + i * 100, 100, 20, 'SPOT'));
    }
    scanner.processSignalTrade(makeTrade(firstSpike + 400, 100.6, 20, 'SPOT'));

    const first = scanner.getSignals('SPOT');
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ marketType: 'SPOT', type: 'PUMP', status: 'WATCH' });
    expect(scanner.getSignalsByStatus('SPOT', 'WATCH')).toHaveLength(1);
    expect(scanner.getSignalsByStatus('SPOT', 'CONFIRMED')).toHaveLength(0);

    const confirmationTradeTs = firstSpike + 1_000;
    scanner.processSignalTrade(makeTrade(confirmationTradeTs, 101, 2, 'SPOT'));

    const confirmed = scanner.getSignals('SPOT');
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({ marketType: 'SPOT', type: 'PUMP', status: 'CONFIRMED' });
    expect(scanner.getSignalsByStatus('SPOT', 'WATCH')).toHaveLength(0);
    expect(scanner.getSignalsByStatus('SPOT', 'CONFIRMED')).toHaveLength(1);

    vi.setSystemTime(new Date(confirmationTradeTs + 200_000));
    expect(scanner.getSignals('SPOT')).toHaveLength(0);
    expect(scanner.getSignalsByStatus('SPOT', 'EXPIRED')).toHaveLength(1);
    expect(scanner.getSignalsByStatus('UM_XPERP', 'EXPIRED')).toHaveLength(0);
  });

  it('ingests market-tagged trades through ScannerService and exposes isolated PUMP signals', () => {
    const monitor = new OkxPocService();
    const scanner = new ScannerService({} as never, {} as never, loadConfig(), monitor);

    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        scanner.processSignalTrade(makeTrade(BASE + bucket * 5_000 + 100 + i * 50, 100, 2, 'SPOT'));
      }
    }

    const spikeStart = BASE + 100_000;
    for (let i = 0; i < 4; i++) {
      scanner.processSignalTrade(makeTrade(spikeStart + i * 100, 100, 20, 'SPOT'));
    }
    const emitted = scanner.processSignalTrade(makeTrade(spikeStart + 400, 100.6, 20, 'SPOT'));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ marketType: 'SPOT', type: 'PUMP', status: 'WATCH', instrument: 'BTC-USDC', windowSeconds: 5 });
    expect(scanner.getSignals('SPOT')).toHaveLength(1);
    expect(scanner.getSignals('UM_XPERP')).toHaveLength(0);
    expect(scanner.getSignalActivity('SPOT')?.events.some((event) => event.type === 'SIGNAL')).toBe(true);
    expect(scanner.getSignalActivity('UM_XPERP')?.counters.receivedTrades).toBe(0);
  });

  it('retries a failed Telegram delivery without enqueuing the same signal twice', async () => {
    vi.useFakeTimers();
    const notifyOkxSignal = vi.fn()
      .mockRejectedValueOnce(new Error('temporary Telegram error'))
      .mockResolvedValue(undefined);
    const monitor = new OkxPocService({ notifyOkxSignal } as never);
    const scanner = new ScannerService({} as never, {} as never, loadConfig(), monitor);

    for (let bucket = 0; bucket < 20; bucket++) {
      for (let i = 0; i < 5; i++) {
        scanner.processSignalTrade(makeTrade(BASE + bucket * 5_000 + 100 + i * 50, 100, 2, 'SPOT'));
      }
    }
    const start = BASE + 100_000;
    for (let i = 0; i < 4; i++) scanner.processSignalTrade(makeTrade(start + i * 100, 100, 20, 'SPOT'));
    const finalTrade = makeTrade(start + 400, 100.6, 20, 'SPOT');
    scanner.processSignalTrade(finalTrade);
    scanner.processSignalTrade(finalTrade);

    await vi.advanceTimersByTimeAsync(0);
    expect(notifyOkxSignal).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(notifyOkxSignal).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
