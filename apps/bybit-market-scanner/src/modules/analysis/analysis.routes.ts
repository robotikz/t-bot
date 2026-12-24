import type { FastifyInstance } from 'fastify';
import type { AnalysisService } from './analysis.service.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import type { Timeframe } from '../market/market.types.js';
import type { MarketType } from '../market/market-data.types.js';

function parseMarketType(input: string | undefined): MarketType {
  if (!input) return 'BYBIT';
  if (input === 'BYBIT' || input === 'SPOT' || input === 'UM_XPERP') return input;
  throw new ValidationError('INVALID_MARKET_TYPE', `Unsupported marketType: ${input}`);
}

function parseTimeframe(input: string | undefined): Timeframe {
  if (!input || input === '1h') return '1h';
  if (input === '5m') return '5m';
  if (input === '15m') return '15m';
  if (input === '4h') return '4h';
  throw new ValidationError('INVALID_TIMEFRAME', `Unsupported timeframe: ${input}`);
}

export function registerAnalysisRoutes(app: FastifyInstance, analysisService: AnalysisService): void {
  app.get('/api/analysis/:symbol', async (request) => {
    const params = request.params as { symbol: string };
    const query = request.query as { timeframe?: string; marketType?: string };

    const symbol = params.symbol.toUpperCase();
    const timeframe = parseTimeframe(query.timeframe);
    const marketType = parseMarketType(query.marketType);

    const rawMinTurnover = request.query && (request.query as any).minTurnover ? Number((request.query as any).minTurnover) : undefined;
    const minTurnover = Number.isFinite(rawMinTurnover) ? rawMinTurnover : undefined;

    const options: { minTurnover?: number; marketType: MarketType } = { marketType };
    if (minTurnover !== undefined) options.minTurnover = minTurnover;

    const data = await analysisService.analyzeSymbol(symbol, timeframe, options);
    return { data };
  });
}
