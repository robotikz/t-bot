import type { FastifyInstance } from 'fastify';
import type { ScannerService } from './scanner.service.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import type { Timeframe } from '../market/market.types.js';
import type { MarketType } from '../market/market-data.types.js';

function parseMarketType(input: string | undefined): MarketType {
  if (!input) return 'BYBIT';
  if (input === 'BYBIT' || input === 'SPOT' || input === 'UM_XPERP') return input;
  throw new ValidationError('INVALID_MARKET_TYPE', `Unsupported marketType: ${input}`);
}

function parseOkxMarketType(input: string | undefined): 'SPOT' | 'UM_XPERP' {
  if (!input) return 'SPOT';
  if (input === 'SPOT' || input === 'UM_XPERP') return input;
  throw new ValidationError('INVALID_MARKET_TYPE', 'OKX signals require marketType=SPOT or UM_XPERP');
}

function parseOkxSignalStatus(input: string | undefined): 'WATCH' | 'CONFIRMED' | 'EXPIRED' | 'ALL' | undefined {
  if (!input) return undefined;
  if (input === 'WATCH' || input === 'CONFIRMED' || input === 'EXPIRED' || input === 'ALL') return input;
  throw new ValidationError('INVALID_SIGNAL_STATUS', 'OKX signals require status=WATCH|CONFIRMED|EXPIRED|ALL');
}

function parseTimeframe(input: string | undefined, fallback: Timeframe): Timeframe {
  if (!input) return fallback;
  if (input === '1h' || input === '5m' || input === '15m' || input === '4h') return input;
  throw new ValidationError('INVALID_TIMEFRAME', `Unsupported timeframe: ${input}`);
}

export function registerScannerRoutes(app: FastifyInstance, scannerService: ScannerService): void {
  app.get('/api/okx/signals', async (request) => {
    const query = request.query as { marketType?: string; status?: string };
    const marketType = parseOkxMarketType(query.marketType);
    const status = parseOkxSignalStatus(query.status);
    const data = scannerService.getSignalsByStatus(marketType, status);
    return { count: data.length, data };
  });

  app.get('/api/okx/scalping-signals', async (request) => {
    const query = request.query as { marketType?: string };
    const data = scannerService.getScalpingSignals(parseOkxMarketType(query.marketType));
    return { count: data.length, data };
  });

  app.get('/api/okx/activity', async (request) => {
    const query = request.query as { marketType?: string };
    const marketType = parseOkxMarketType(query.marketType);
    const data = scannerService.getSignalActivity(marketType);
    return { data };
  });

  app.get('/api/scanner', async (request) => {
    const query = request.query as {
      quoteCoin?: string;
      marketType?: string;
      timeframe?: string;
      secondaryTimeframe?: string;
      limit?: string;
      minTurnover?: string;
    };

    const marketType = parseMarketType(query.marketType);
    const quoteCoin = (query.quoteCoin ?? (marketType === 'UM_XPERP' ? 'USD' : marketType === 'SPOT' ? 'USDC' : 'USDT')).trim().toUpperCase();
    if (!quoteCoin) {
      throw new ValidationError('INVALID_QUOTE_COIN', 'quoteCoin must be a non-empty string');
    }

    const timeframe = parseTimeframe(query.timeframe, '1h');
    const secondaryTimeframe = parseTimeframe(query.secondaryTimeframe, '15m');

    const limit = query.limit ? Number(query.limit) : undefined;
    if (limit !== undefined && (!Number.isFinite(limit) || limit < 1)) {
      throw new ValidationError('INVALID_LIMIT', 'limit must be a positive integer');
    }

    const minTurnover = query.minTurnover ? Number(query.minTurnover) : undefined;
    if (minTurnover !== undefined && (!Number.isFinite(minTurnover) || minTurnover < 0)) {
      throw new ValidationError('INVALID_MIN_TURNOVER', 'minTurnover must be a non-negative number');
    }

    const scanOptions: NonNullable<Parameters<ScannerService['scan']>[0]> = {
      quoteCoin,
      marketType,
      timeframe,
      secondaryTimeframe,
    };
    if (limit !== undefined) {
      scanOptions.limit = limit;
    }
    if (minTurnover !== undefined) {
      scanOptions.minTurnover = minTurnover;
    }

    const data = await scannerService.scan(scanOptions);
    return { data };
  });
}
