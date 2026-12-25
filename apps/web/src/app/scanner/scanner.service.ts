import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { map, Observable, tap } from 'rxjs';

const API_BASE_URL = '/api';

interface ApiEnvelope<T> {
  data: T;
}

export type ScannerTimeframe = '15m' | '1h';
export type ScannerMarketType = 'SPOT' | 'UM_XPERP';
export type CandidateStatus = 'CANDIDATE' | 'WATCH' | 'REJECTED';
export type TrendDirection = 'UP' | 'DOWN' | 'SIDEWAYS';
export type EntryTimingState = 'READY' | 'WAIT_PULLBACK' | 'WAIT_BREAKOUT_RETEST' | 'WAIT_CONFIRMATION' | 'NO_ENTRY';
export type ReversalStatus = 'NONE' | 'EARLY_REVERSAL_WATCH' | 'EARLY_REVERSAL_CONFIRMED';

export interface MarketTicker {
  symbol: string;
  lastPrice: number;
  change24hPercent: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  turnover24h: number;
  turnover24hEstimated?: boolean;
  bidPrice?: number;
  askPrice?: number;
  timestamp: number;
}

export interface MarketAnalysis {
  symbol: string;
  price: number;
  change24hPercent: number;
  volume24h: number;
  turnover24h: number;
  turnover24hEstimated?: boolean;
  timeframe: ScannerTimeframe;
  rangeHigh: number;
  rangeLow: number;
  rangePercent: number;
  support: number;
  resistance: number;
  distanceToSupportPercent: number;
  distanceToResistancePercent: number;
  positionInRangePercent: number;
  volatilityPercent: number;
  trendDirection: TrendDirection;
  trendStrength: number;
  liquidityScore: number;
  gridScore: number;
  rejectionReasons: string[];
}

export interface ScannerCandidate {
  symbol: string;
  score: number;
  entryScore?: number;
  entryTiming?: EntryTimingState;
  rebound?: boolean;
  reboundPercent?: number | null;
  reversalStatus?: ReversalStatus;
  status: CandidateStatus;
  market: MarketTicker;
  analysis15m?: MarketAnalysis;
  analysis1h?: MarketAnalysis;
  reasons: string[];
  rejectionReasons: string[];
}

export interface ScanResult {
  timestamp: string;
  count: number;
  candidates: ScannerCandidate[];
}

export interface QuoteCoinsResult {
  count: number;
  data: string[];
}

export interface MarketsResult {
  count: number;
  data: MarketInstrument[];
}

export interface MarketInstrument {
  symbol: string;
  baseCoin: string;
  quoteCoin: string;
  status: string;
}

export interface ScannerQuery {
  marketType?: ScannerMarketType;
  timeframe?: ScannerTimeframe;
  secondaryTimeframe?: ScannerTimeframe;
  limit?: number;
  minTurnover?: number;
  quoteCoin?: string;
}

export interface SpotGridOpportunity {
  symbol: string;
  exchange: 'OKX' | 'BYBIT';
  quoteCoin: string;
  price: number;
  turnover24h: number;
  range: null | {
    high: number; low: number; widthPercent: number; positionPercent: number;
    priceVsRange: string; zone: string; startTime: string; durationMs: number;
    touchesLow: number; touchesHigh: number; insidePercent: number; driftPercent: number;
    expansionPercent: number; stability: 'STABLE' | 'DEVELOPING' | 'UNSTABLE';
    stabilityReasons: string[];
    category: 'TOO_NARROW' | 'NARROW' | 'PREFERRED' | 'WIDE' | 'VERY_WIDE' | 'EXTREME';
  };
  gridProfit: {
    state: 'ESTIMATED' | 'UNKNOWN' | 'UNFAVORABLE';
    spacingPercent: number | null; buyPrice: number | null; sellPrice: number | null;
    buyFeeRate: number | null; sellFeeRate: number | null; netCycleReturnPercent: number | null;
    minimumOrderWarning: string | null; assumptions: string[];
  };
  breakout: { downsideRisk: boolean; upsideConfirmed: boolean; observations: { code: string; timestamp: string }[] };
  status: 'WAIT_RANGE' | 'WAIT_LOW_ZONE' | 'READY_TO_LAUNCH' | 'DOWNSIDE_RISK' | 'UP_BREAKOUT' | 'RANGE_INVALID';
  reasons: string[];
  timestamps: { assessedAt: string; candle15mAt: string | null; candle5mAt: string | null; tickerAt: string | null };
  warnings: string[];
}

export interface SpotGridResult {
  duration: '12h' | '24h';
  generatedAt: string;
  count: number;
  total: number;
  opportunities: SpotGridOpportunity[];
  unresolvedSymbols: { symbol: string; reasonCode: string; detail?: string }[];
  warnings: string[];
}

export interface SpotGridQuery {
  minTurnover?: number;
  limit?: number;
  duration?: '12h' | '24h';
}

@Injectable({ providedIn: 'root' })
export class ScannerService {
  constructor(private readonly http: HttpClient) {}

  getSpotGridOpportunities(query: SpotGridQuery = {}): Observable<SpotGridResult> {
    let params = new HttpParams().set('exchange', 'OKX').set('quoteCoin', 'USDC').set('timeframe', '15m').set('duration', query.duration ?? '12h');
    if (query.minTurnover != null) params = params.set('minTurnover', String(query.minTurnover));
    if (query.limit != null) params = params.set('limit', String(query.limit));
    return this.http.get<SpotGridResult>(`${API_BASE_URL}/spot-grid/opportunities`, { params });
  }

  getQuoteCoins(marketType: ScannerMarketType = 'SPOT'): Observable<string[]> {
    const params = new HttpParams().set('marketType', marketType);
    return this.http
      .get<QuoteCoinsResult | ApiEnvelope<QuoteCoinsResult>>(`${API_BASE_URL}/markets/quote-coins`, { params })
      .pipe(
        tap((response) => console.log('[scanner-service] quoteCoins response', response)),
        map((response) => {
          if (Array.isArray((response as QuoteCoinsResult)?.data)) {
            return (response as QuoteCoinsResult).data;
          }

          const nestedData = (response as ApiEnvelope<QuoteCoinsResult>)?.data?.data;
          return Array.isArray(nestedData) ? nestedData : [];
        }),
        tap((quoteCoins) => console.log('[scanner-service] quoteCoins data', quoteCoins)),
      );
  }

  scan(query: ScannerQuery = {}): Observable<ScanResult> {
    let params = new HttpParams();

    params = params.set('timeframe', query.timeframe ?? '1h');
    params = params.set('secondaryTimeframe', query.secondaryTimeframe ?? '15m');
    params = params.set('limit', String(query.limit ?? 10));
    params = params.set('quoteCoin', (query.quoteCoin ?? 'USDC').toUpperCase());
    params = params.set('marketType', query.marketType ?? 'SPOT');

    if (query.minTurnover !== undefined && query.minTurnover !== null) {
      params = params.set('minTurnover', String(query.minTurnover));
    }

    return this.http.get<ApiEnvelope<ScanResult>>(`${API_BASE_URL}/scanner`, { params }).pipe(map((response) => response.data));
  }

  getMarketsByQuoteCoin(quoteCoin: string, marketType: ScannerMarketType = 'SPOT'): Observable<MarketInstrument[]> {
    const params = new HttpParams().set('quoteCoin', quoteCoin.toUpperCase()).set('marketType', marketType);

    return this.http
      .get<MarketsResult | ApiEnvelope<MarketsResult>>(`${API_BASE_URL}/markets`, { params })
      .pipe(
        map((response) => {
          if (Array.isArray((response as MarketsResult)?.data)) {
            return (response as MarketsResult).data;
          }

          const nestedData = (response as ApiEnvelope<MarketsResult>)?.data?.data;
          return Array.isArray(nestedData) ? nestedData : [];
        }),
      );
  }

  getAnalysis(symbol: string, timeframe: ScannerTimeframe, marketType: ScannerMarketType = 'SPOT'): Observable<MarketAnalysis> {
    const params = new HttpParams().set('timeframe', timeframe).set('marketType', marketType);

    return this.http
      .get<ApiEnvelope<MarketAnalysis>>(`${API_BASE_URL}/analysis/${symbol.toUpperCase()}`, { params })
      .pipe(map((response) => response.data));
  }
}
