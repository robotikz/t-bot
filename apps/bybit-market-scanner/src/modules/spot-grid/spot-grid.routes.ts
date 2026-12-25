import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../config/config.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import type { MarketService } from '../market/market.service.js';
import { SpotGridService, type SpotGridQuery } from './spot-grid.service.js';

export function registerSpotGridRoutes(app: FastifyInstance, market: MarketService, config: AppConfig): void {
  const service = new SpotGridService(market, config.maxConcurrentCandleRequests);
  app.get('/api/spot-grid/opportunities', async (request) => {
    const raw = request.query as Record<string, unknown>;
    const text = (name: string, fallback: string): string => {
      const value = raw[name];
      if (value === undefined) return fallback;
      if (typeof value !== 'string' || !value.trim()) throw new ValidationError('INVALID_PARAMETER', `Invalid ${name}`);
      return value.trim().toUpperCase();
    };
    const exchange = text('exchange', 'OKX');
    if (exchange !== 'OKX' && exchange !== 'BYBIT') throw new ValidationError('INVALID_EXCHANGE', 'exchange must be OKX or BYBIT');
    const quoteCoin = text('quoteCoin', exchange === 'OKX' ? 'USDC' : 'USDT');
    if (!/^[A-Z0-9]{2,12}$/.test(quoteCoin) || (exchange === 'OKX' && quoteCoin !== 'USDC')) {
      throw new ValidationError('INVALID_QUOTE_COIN', 'OKX supports USDC only; quoteCoin must be an alphanumeric asset');
    }
    if (text('timeframe', '15M') !== '15M') throw new ValidationError('INVALID_TIMEFRAME', 'Only 15m is supported');
    const durationRaw = raw.duration;
    let duration: '12h' | '24h' = '12h';
    if (durationRaw !== undefined) {
      if (typeof durationRaw !== 'string' || !durationRaw.trim()) throw new ValidationError('INVALID_DURATION', 'duration must be 12h or 24h');
      const normalized = durationRaw.trim().toLowerCase();
      if (normalized !== '12h' && normalized !== '24h') throw new ValidationError('INVALID_DURATION', 'duration must be 12h or 24h');
      duration = normalized;
    }
    const number = (name: string, fallback: number, min: number, max: number, integer = false): number => {
      const value = raw[name];
      if (value === undefined) return fallback;
      if (typeof value !== 'string' || !value.trim() || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) {
        throw new ValidationError('INVALID_PARAMETER', `Invalid ${name}`);
      }
      const n = Number(value);
      if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
        throw new ValidationError('INVALID_PARAMETER', `Invalid ${name}`);
      }
      return n;
    };
    const query: SpotGridQuery = { exchange, quoteCoin, minTurnover: number('minTurnover', 0, 0, 1e15), limit: number('limit', 100, 1, 500, true), duration };
    return service.scan(query);
  });
}
