import { ValidationError } from '../../shared/errors/app-error.js';
import type { AppConfig } from '../../config/config.js';
import type { Candle, MarketInstrument, MarketTicker, Timeframe } from '../market/market.types.js';
import type { MarketTrade } from '../market/market-data.types.js';
import type { OkxInstrument } from './okx.types.js';
import { OkxMarketClient } from './okx-market.client.js';
import type { OkxMarketAdapter, OkxTicker } from './okx-market.types.js';
import { mapOkxCandle, mapOkxInstrument, mapOkxTicker, mapOkxTrade } from './okx-market.types.js';

export abstract class BaseOkxMarketAdapter implements OkxMarketAdapter {
  abstract readonly marketType: 'SPOT' | 'UM_XPERP';
  protected abstract readonly instType: 'SPOT' | 'FUTURES';
  protected abstract readonly isXPerp: boolean;
  protected readonly client: OkxMarketClient;

  constructor(config: AppConfig) {
    this.client = new OkxMarketClient(config);
  }

  async getMarkets(quoteCoin?: string): Promise<MarketInstrument[]> {
    const expectedQuote = this.isXPerp ? 'USD' : 'USDC';
    if (quoteCoin && quoteCoin.toUpperCase() !== expectedQuote) return [];
    const instruments = await this.client.getInstruments(this.instType);
    return instruments
      .filter((instrument) => this.isSupported(instrument))
      .map((instrument) => mapOkxInstrument(instrument, expectedQuote));
  }

  async getTickers(): Promise<MarketTicker[]> {
    const [markets, tickers] = await Promise.all([
      this.getMarkets(),
      this.client.getTickers(this.instType)
    ]);
    const supported = new Set(markets.map((market) => market.symbol));
    return tickers.flatMap((ticker) => {
      if (ticker.instType !== this.instType || !supported.has(ticker.instId)) return [];
      try {
        return [mapOkxTicker(ticker, this.isXPerp)];
      } catch {
        return [];
      }
    });
  }

  async getTicker(symbol: string): Promise<MarketTicker> {
    const normalized = symbol.trim().toUpperCase();
    const instrument = (await this.client.getInstruments(this.instType)).find(
      (item) => item.instId === normalized && this.isSupported(item)
    );
    if (!instrument) throw new ValidationError('INVALID_SYMBOL', `Unknown OKX ${this.marketType} symbol: ${symbol}`);
    const ticker = await this.client.getTicker(normalized, this.instType);
    if (!ticker || ticker.instType !== this.instType || ticker.instId !== normalized) {
      throw new ValidationError('INVALID_SYMBOL', `Missing or cross-market OKX ticker for ${symbol}`);
    }
    try {
      return mapOkxTicker(ticker, this.isXPerp);
    } catch {
      throw new ValidationError('MALFORMED_OKX_TICKER', `Malformed OKX ticker: ${symbol}`);
    }
  }

  async getCandles(symbol: string, timeframe: Timeframe, limit = 200): Promise<Candle[]> {
    const normalized = symbol.trim().toUpperCase();
    const instrument = (await this.client.getInstruments(this.instType)).find(
      (item) => item.instId === normalized && this.isSupported(item)
    );
    if (!instrument) {
      throw new ValidationError('INVALID_SYMBOL', `Unknown OKX ${this.marketType} symbol: ${symbol}`);
    }
    const bar = timeframe === '5m' ? '5m' : timeframe === '15m' ? '15m' : timeframe === '4h' ? '4H' : '1H';
    const capped = Math.max(100, Math.min(Math.floor(limit), 200));
    const rows = await this.client.getCandles(normalized, bar, capped);
    try {
      const candles = rows
        .map((row) => mapOkxCandle(row, this.isXPerp))
        .reverse();
      if (candles.length < 2) throw new Error('Insufficient candles');
      return candles;
    } catch (error) {
      if (error instanceof Error && error.message === 'Insufficient candles') {
        throw new ValidationError('INSUFFICIENT_CANDLES', `Insufficient candles for ${symbol}`);
      }
      throw new ValidationError('MALFORMED_OKX_CANDLE', `Malformed OKX candles for ${symbol}`);
    }
  }

  async getTrades(symbol: string, limit = 100): Promise<MarketTrade[]> {
    const normalized = symbol.toUpperCase();
    const instruments = await this.client.getInstruments(this.instType);
    const instrument = instruments.find((item) => item.instId === normalized && this.isSupported(item));
    if (!instrument) throw new ValidationError('INVALID_SYMBOL', `Unknown OKX ${this.marketType} symbol: ${symbol}`);
    const rows = await this.client.getTrades(normalized, Math.max(1, Math.min(Math.floor(limit), 500)));
    if (rows.some((row) => row.instId !== normalized)) {
      throw new ValidationError('INVALID_SYMBOL', `OKX returned cross-market trades for ${symbol}`);
    }
    const contractMultiplier = this.isXPerp ? Number(instrument.ctVal) * Number(instrument.ctMult || '1') : 1;
    return rows.map((row) => {
      const mapped = mapOkxTrade(row);
      if (!this.isXPerp) return mapped;
      const size = mapped.size * contractMultiplier;
      return { ...mapped, size, turnover: mapped.price * size };
    });
  }

  protected abstract isSupported(instrument: OkxInstrument): boolean;

}
