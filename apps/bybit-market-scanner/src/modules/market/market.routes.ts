import type { FastifyInstance } from 'fastify';
import type { MarketService } from './market.service.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import type { Timeframe } from './market.types.js';
import type { MarketType } from './market-data.types.js';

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

export function registerMarketRoutes(app: FastifyInstance, marketService: MarketService): void {
  app.get('/api/markets/quote-coins', async (request) => {
    const query = request.query as { marketType?: string };
    const data = await marketService.getAvailableQuoteCoins(parseMarketType(query.marketType));
    return { count: data.length, data };
  });

  app.get('/api/markets', async (request) => {
    const query = request.query as { quoteCoin?: string; marketType?: string };
    const marketType = parseMarketType(query.marketType);
    const quoteCoin = (query.quoteCoin ?? (marketType === 'UM_XPERP' ? 'USD' : marketType === 'SPOT' ? 'USDC' : 'USDT')).trim().toUpperCase();

    if (!quoteCoin) {
      throw new ValidationError('INVALID_QUOTE_COIN', 'quoteCoin must be a non-empty string');
    }

    const data = await marketService.getMarketsByQuoteCoin(quoteCoin, marketType);
    return { count: data.length, data };
  });

  app.get('/api/market/:symbol', async (request) => {
    const params = request.params as { symbol: string };
    const query = request.query as { marketType?: string };
    const symbol = params.symbol.toUpperCase();
    const marketType = parseMarketType(query.marketType);

    const [ticker, markets] = await Promise.all([
      marketService.getMarketTicker(symbol, marketType),
      marketService.getMarkets(marketType)
    ]);

    const instrument = markets.find((item) => item.symbol === symbol);
    if (!instrument) {
      throw new ValidationError('INVALID_SYMBOL', `Unknown symbol: ${symbol}`);
    }

    return { symbol, instrument, ticker };
  });

  app.get('/api/market/:symbol/candles', async (request) => {
    const params = request.params as { symbol: string };
    const query = request.query as { timeframe?: string; limit?: string; marketType?: string };

    const symbol = params.symbol.toUpperCase();
    const marketType = parseMarketType(query.marketType);
    const timeframe = parseTimeframe(query.timeframe);
    const limit = query.limit ? Number(query.limit) : undefined;

    if (limit !== undefined && (!Number.isFinite(limit) || limit < 100 || limit > 200)) {
      throw new ValidationError('INVALID_LIMIT', 'Limit must be between 100 and 200');
    }

    const candles = await marketService.getCandles(symbol, timeframe, limit, marketType);
    return { symbol, timeframe, count: candles.length, candles };
  });

  app.get('/api/market/:symbol/trades', async (request) => {
    const params = request.params as { symbol: string };
    const query = request.query as { marketType?: string; limit?: string };
    const marketType = parseMarketType(query.marketType);
    const limit = query.limit ? Number(query.limit) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
      throw new ValidationError('INVALID_LIMIT', 'Trade limit must be between 1 and 500');
    }
    const symbol = params.symbol.toUpperCase();
    const trades = await marketService.getTrades(symbol, limit, marketType);
    return { symbol, count: trades.length, trades };
  });

}
