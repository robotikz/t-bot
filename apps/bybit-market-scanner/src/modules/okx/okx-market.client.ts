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
  private static requestQueue: Promise<void> = Promise.resolve();
  private static nextRequestAt = 0;
  private static blockedUntil = 0;
  private static readonly requestSpacingMs = 100;
  private readonly cache = new MemoryCache<unknown>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly baseUrl: string;

  constructor(private readonly config: AppConfig) {
    this.baseUrl = (process.env.OKX_API_BASE_URL ?? 'https://eea.okx.com').replace(/\/+$/, '');
  }

  async getInstruments(instType: OkxMarketType): Promise<OkxInstrument[]> {
    const key = `okx:instruments:${instType}`;
    return this.cachedRequest(key, this.config.instrumentsCacheTtlMs, () =>
      this.request<OkxInstrument>('/api/v5/public/instruments', { instType })
    );
  }

  async getTickers(instType: OkxMarketType): Promise<OkxTicker[]> {
    const key = `okx:tickers:${instType}`;
    return this.cachedRequest(key, this.config.tickersCacheTtlMs, () =>
      this.request<OkxTicker>('/api/v5/market/tickers', { instType })
    );
  }

  async getTicker(symbol: string, instType: OkxMarketType): Promise<OkxTicker | undefined> {
    const rows = await this.getTickers(instType);
    return rows.find((ticker) => ticker.instId === symbol);
  }

  async getCandles(symbol: string, bar: string, limit: number): Promise<OkxCandle[]> {
    const key = `okx:candles:${symbol}:${bar}:${limit}`;
    return this.cachedRequest(key, this.config.candlesCacheTtlMs, () =>
      this.request<OkxCandle>('/api/v5/market/candles', {
        instId: symbol,
        bar,
        limit: String(limit)
      })
    );
  }

  async getTrades(symbol: string, limit: number): Promise<OkxTradeRow[]> {
    return this.request<OkxTradeRow>('/api/v5/market/trades', {
      instId: symbol,
      limit: String(limit)
    });
  }

  private async cachedRequest<T>(key: string, ttlMs: number, load: () => Promise<T[]>): Promise<T[]> {
    const cached = this.cache.get(key) as T[] | undefined;
    if (cached) return cached;

    const existing = this.inFlight.get(key) as Promise<T[]> | undefined;
    if (existing) return existing;

    const request = load().then((rows) => {
      this.cache.set(key, rows, ttlMs);
      return rows;
    }).finally(() => {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    });
    this.inFlight.set(key, request);
    return request;
  }

  private async request<T>(path: string, query: Record<string, string>): Promise<T[]> {
    const url = new URL(path, `${this.baseUrl}/`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    let response: Response;
    try {
      await this.waitForRequestSlot();
      response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    } catch (error) {
      throw new ExternalServiceError(
        error instanceof Error && error.name === 'TimeoutError' ? 'OKX request timeout' : 'Failed to reach OKX EEA',
        error instanceof Error && error.name === 'TimeoutError' ? 'OKX_TIMEOUT' : 'OKX_UNAVAILABLE',
        502
      );
    }

    if (response.status === 429) {
      OkxMarketClient.blockedUntil = Math.max(
        OkxMarketClient.blockedUntil,
        Date.now() + this.retryDelayMs(response.headers.get('retry-after'))
      );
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

  private async waitForRequestSlot(): Promise<void> {
    const queued = OkxMarketClient.requestQueue.then(async () => {
      while (true) {
        const now = Date.now();
        const availableAt = Math.max(OkxMarketClient.nextRequestAt, OkxMarketClient.blockedUntil);
        if (availableAt > now) {
          await new Promise((resolve) => setTimeout(resolve, availableAt - now));
          continue;
        }
        OkxMarketClient.nextRequestAt = now + OkxMarketClient.requestSpacingMs;
        return;
      }
    });
    OkxMarketClient.requestQueue = queued.then(() => undefined, () => undefined);
    await queued;
  }

  private retryDelayMs(retryAfter: string | null): number {
    if (!retryAfter) return 30_000;
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(120_000, seconds * 1000);
    const retryAt = Date.parse(retryAfter);
    return Number.isFinite(retryAt) ? Math.min(120_000, Math.max(0, retryAt - Date.now())) : 30_000;
  }
}
