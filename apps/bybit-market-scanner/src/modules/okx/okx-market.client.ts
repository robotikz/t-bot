import { ExternalServiceError } from '../../shared/errors/app-error.js';
import { MemoryCache } from '../../shared/utils/cache.js';
import type { AppConfig } from '../../config/config.js';
import type { OkxMarketType } from './okx.types.js';
import type { OkxCandle, OkxTicker, OkxTradeRow } from './okx-market.types.js';
import type { OkxInstrument } from './okx.types.js';

interface OkxResponse<T> {
  code: string;
  msg: string;
  data: T[];
}

export class OkxMarketClient {
  private readonly cache = new MemoryCache<unknown>();
  private readonly baseUrl: string;

  constructor(private readonly config: AppConfig) {
    this.baseUrl = (process.env.OKX_API_BASE_URL ?? 'https://eea.okx.com').replace(/\/+$/, '');
  }

  async getInstruments(instType: OkxMarketType): Promise<OkxInstrument[]> {
    const key = `okx:instruments:${instType}`;
    const cached = this.cache.get(key) as OkxInstrument[] | undefined;
    if (cached) return cached;
    const rows = await this.request<OkxInstrument>('/api/v5/public/instruments', { instType });
    this.cache.set(key, rows, this.config.instrumentsCacheTtlMs);
    return rows;
  }

  async getTickers(instType: OkxMarketType): Promise<OkxTicker[]> {
    const key = `okx:tickers:${instType}`;
    const cached = this.cache.get(key) as OkxTicker[] | undefined;
    if (cached) return cached;
    const rows = await this.request<OkxTicker>('/api/v5/market/tickers', { instType });
    this.cache.set(key, rows, this.config.tickersCacheTtlMs);
    return rows;
  }

  async getTicker(symbol: string): Promise<OkxTicker | undefined> {
    const rows = await this.request<OkxTicker>('/api/v5/market/ticker', { instId: symbol });
    return rows.find((ticker) => ticker.instId === symbol);
  }

  async getCandles(symbol: string, bar: string, limit: number): Promise<OkxCandle[]> {
    const key = `okx:candles:${symbol}:${bar}:${limit}`;
    const cached = this.cache.get(key) as OkxCandle[] | undefined;
    if (cached) return cached;
    const rows = await this.request<OkxCandle>('/api/v5/market/candles', {
      instId: symbol,
      bar,
      limit: String(limit)
    });
    this.cache.set(key, rows, this.config.candlesCacheTtlMs);
    return rows;
  }

  async getTrades(symbol: string, limit: number): Promise<OkxTradeRow[]> {
    return this.request<OkxTradeRow>('/api/v5/market/trades', {
      instId: symbol,
      limit: String(limit)
    });
  }

  private async request<T>(path: string, query: Record<string, string>): Promise<T[]> {
    const url = new URL(path, `${this.baseUrl}/`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    } catch (error) {
      throw new ExternalServiceError(
        error instanceof Error && error.name === 'TimeoutError' ? 'OKX request timeout' : 'Failed to reach OKX EEA',
        error instanceof Error && error.name === 'TimeoutError' ? 'OKX_TIMEOUT' : 'OKX_UNAVAILABLE',
        502
      );
    }

    if (response.status === 429) {
      throw new ExternalServiceError('OKX rate limit exceeded', 'RATE_LIMIT', 429);
    }
    if (!response.ok) {
      throw new ExternalServiceError(`OKX HTTP error: ${response.status}`, 'OKX_HTTP_ERROR', 502);
    }

    const body = await response.json() as OkxResponse<T>;
    if (body.code !== '0') {
      throw new ExternalServiceError(`OKX API error (${body.code}): ${body.msg}`, 'OKX_API_ERROR', 502);
    }
    return body.data;
  }
}
