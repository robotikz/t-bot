import type { AppConfig } from '../../config/config.js';
import {
  mapBybitInstrument,
  mapBybitTicker,
  normalizeBybitKlines,
  timeframeToBybitInterval
} from '../bybit/bybit.mapper.js';
import type { BybitClient } from '../bybit/bybit.client.js';
import type { Candle, MarketInstrument, MarketTicker, Timeframe } from './market.types.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import type { MarketTrade, MarketType } from './market-data.types.js';
import type { MarketDataAdapter } from './market-data.types.js';
import { OkxSpotAdapter } from '../okx/okx-spot.adapter.js';
import { OkxUmXPerpAdapter } from '../okx/okx-um-xperp.adapter.js';

export class MarketService {
  private readonly okxAdapters: Record<'SPOT' | 'UM_XPERP', MarketDataAdapter>;

  constructor(
    private readonly bybitClient: BybitClient,
    private readonly config: AppConfig,
    adapters?: Partial<Record<'SPOT' | 'UM_XPERP', MarketDataAdapter>>
  ) {
    this.okxAdapters = {
      SPOT: adapters?.SPOT ?? new OkxSpotAdapter(config),
      UM_XPERP: adapters?.UM_XPERP ?? new OkxUmXPerpAdapter(config)
    };
  }

  private adapter(marketType: MarketType): MarketDataAdapter | undefined {
    return marketType === 'BYBIT' ? undefined : this.okxAdapters[marketType];
  }

  async getUSDTMarkets(): Promise<MarketInstrument[]> {
    return this.getMarketsByQuoteCoin('USDT');
  }

  async getUSDCMarkets(): Promise<MarketInstrument[]> {
    return this.getMarketsByQuoteCoin('USDC');
  }

  async getMarkets(marketType: MarketType = 'BYBIT'): Promise<MarketInstrument[]> {
    const adapter = this.adapter(marketType);
    if (adapter) return adapter.getMarkets();
    const instruments = await this.bybitClient.getSpotInstruments();

    return instruments
      .map(mapBybitInstrument)
      .filter((item) => item.status === 'Trading');
  }

  async getMarketsByQuoteCoin(quoteCoin: string, marketType: MarketType = 'BYBIT'): Promise<MarketInstrument[]> {
    const adapter = this.adapter(marketType);
    if (adapter) return adapter.getMarkets(quoteCoin);
    const instruments = await this.bybitClient.getSpotInstruments();
    const normalizedQuoteCoin = quoteCoin.toUpperCase();

    return instruments
      .map(mapBybitInstrument)
      .filter(
        (item) => item.status === 'Trading' && item.quoteCoin.toUpperCase() === normalizedQuoteCoin
      );
  }

  async getAvailableQuoteCoins(marketType: MarketType = 'BYBIT'): Promise<string[]> {
    if (marketType === 'SPOT') return ['USDC'];
    if (marketType === 'UM_XPERP') return ['USD'];
    const instruments = await this.bybitClient.getSpotInstruments();

    return [...new Set(
      instruments
        .map(mapBybitInstrument)
        .filter((item) => item.status === 'Trading')
        .map((item) => item.quoteCoin.trim().toUpperCase())
        .filter((quoteCoin) => quoteCoin.length > 0)
    )].sort((left, right) => left.localeCompare(right));
  }

  async getTickers(marketType: MarketType = 'BYBIT'): Promise<MarketTicker[]> {
    const adapter = this.adapter(marketType);
    if (adapter) return adapter.getTickers();
    const tickers = await this.bybitClient.getSpotTickers();
    const now = Date.now();
    const mapped: MarketTicker[] = [];

    for (const ticker of tickers) {
      try {
        mapped.push(mapBybitTicker(ticker, now));
      } catch (error) {
        // A single malformed ticker must not abort the whole batch; skip it
        // and let callers treat the symbol as unresolved.
        continue;
      }
    }

    return mapped;
  }

  async getMarketTicker(symbol: string, marketType: MarketType = 'BYBIT'): Promise<MarketTicker> {
    const adapter = this.adapter(marketType);
    if (adapter) return adapter.getTicker(symbol);
    const directTicker = await this.bybitClient.getSpotTicker(symbol);

    if (directTicker) {
      return mapBybitTicker(directTicker, Date.now());
    }

    const tickers = await this.getTickers();
    const ticker = tickers.find((item) => item.symbol === symbol);
    if (!ticker) {
      throw new ValidationError('INVALID_SYMBOL', `Unknown symbol: ${symbol}`);
    }
    return ticker;
  }

  async getCandles(
    symbol: string,
    timeframe: Timeframe,
    limit?: number,
    marketType: MarketType = 'BYBIT'
  ): Promise<Candle[]> {
    const adapter = this.adapter(marketType);
    if (adapter) return adapter.getCandles(symbol, timeframe, limit);
    const capped = Math.max(100, Math.min(limit ?? this.config.analysisCandleLimit, 200));
    const interval = timeframeToBybitInterval(timeframe);
    const rows = await this.bybitClient.getKlines(symbol, interval, capped);
    const candles = normalizeBybitKlines(rows, timeframe, Date.now());
    if (candles.length < 2) {
      throw new ValidationError('INSUFFICIENT_CANDLES', `Insufficient candles for ${symbol}`);
    }
    return candles;
  }

  async getTrades(symbol: string, limit = 100, marketType: MarketType = 'BYBIT'): Promise<MarketTrade[]> {
    const adapter = this.adapter(marketType);
    if (!adapter) {
      throw new ValidationError('UNSUPPORTED_MARKET_DATA', 'Recent trade data is only available for OKX markets');
    }
    return adapter.getTrades(symbol, limit);
  }
}
