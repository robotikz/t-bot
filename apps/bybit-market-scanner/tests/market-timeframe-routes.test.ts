import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerMarketRoutes } from '../src/modules/market/market.routes.js';
import type { MarketService } from '../src/modules/market/market.service.js';
import { registerAnalysisRoutes } from '../src/modules/analysis/analysis.routes.js';
import type { AnalysisService } from '../src/modules/analysis/analysis.service.js';
import { registerScannerRoutes } from '../src/modules/scanner/scanner.routes.js';
import type { ScannerService } from '../src/modules/scanner/scanner.service.js';

describe('market timeframe routes', () => {
  it('passes 5m, defaults and market types through, and rejects invalid intervals', async () => {
    const app = Fastify();
    const getCandles = vi.fn().mockResolvedValue([]);
    const analyzeSymbol = vi.fn().mockResolvedValue({});
    const scan = vi.fn().mockResolvedValue({});
    registerMarketRoutes(app, { getCandles } as unknown as MarketService);
    registerAnalysisRoutes(app, { analyzeSymbol } as unknown as AnalysisService);
    registerScannerRoutes(app, { scan } as unknown as ScannerService);
    try {
      for (const marketType of ['BYBIT', 'SPOT', 'UM_XPERP']) {
        const candles = await app.inject(`/api/market/btc/candles?timeframe=5m&marketType=${marketType}`);
        expect(candles.statusCode).toBe(200);
        expect(candles.json().timeframe).toBe('5m');
        expect(getCandles).toHaveBeenLastCalledWith('BTC', '5m', undefined, marketType);
        const analysis = await app.inject(`/api/analysis/btc?timeframe=5m&marketType=${marketType}`);
        expect(analysis.statusCode).toBe(200);
        expect(analyzeSymbol).toHaveBeenLastCalledWith('BTC', '5m', { marketType });
      }

      expect((await app.inject('/api/market/btc/candles')).statusCode).toBe(200);
      expect(getCandles).toHaveBeenLastCalledWith('BTC', '1h', undefined, 'BYBIT');
      expect((await app.inject('/api/analysis/btc')).statusCode).toBe(200);
      expect(analyzeSymbol).toHaveBeenLastCalledWith('BTC', '1h', { marketType: 'BYBIT' });
      expect((await app.inject('/api/scanner')).statusCode).toBe(200);
      expect(scan).toHaveBeenLastCalledWith({ quoteCoin: 'USDT', marketType: 'BYBIT', timeframe: '1h', secondaryTimeframe: '15m' });

      expect((await app.inject('/api/scanner?timeframe=5m&marketType=UM_XPERP')).statusCode).toBe(200);
      expect(scan).toHaveBeenLastCalledWith({ quoteCoin: 'USD', marketType: 'UM_XPERP', timeframe: '5m', secondaryTimeframe: '15m' });
      expect((await app.inject('/api/scanner?secondaryTimeframe=5m&marketType=SPOT')).statusCode).toBe(200);
      expect(scan).toHaveBeenLastCalledWith({ quoteCoin: 'USDC', marketType: 'SPOT', timeframe: '1h', secondaryTimeframe: '5m' });

      for (const url of ['/api/market/btc/candles?timeframe=3m', '/api/analysis/btc?timeframe=3m', '/api/scanner?timeframe=3m', '/api/scanner?secondaryTimeframe=3m']) {
        expect((await app.inject(url)).statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });
});
