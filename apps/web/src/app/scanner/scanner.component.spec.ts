import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ScanResult, ScannerService } from './scanner.service';
import { ScannerComponent } from './scanner.component';
import { MarketSelectionService } from '../market-selection.service';

const scanResult: ScanResult = {
  timestamp: '2026-10-04T12:00:00.000Z',
  count: 2,
  candidates: [
    {
      symbol: 'ETHUSDT',
      score: 72.5,
      status: 'WATCH',
      market: {
        symbol: 'ETHUSDT',
        lastPrice: 3500,
        change24hPercent: 2.3,
        high24h: 3600,
        low24h: 3400,
        volume24h: 250000,
        turnover24h: 7000000,
        timestamp: 1,
      },
      analysis1h: {
        symbol: 'ETHUSDT',
        price: 3500,
        change24hPercent: 2.3,
        volume24h: 250000,
        turnover24h: 7000000,
        timeframe: '1h',
        rangeHigh: 3600,
        rangeLow: 3400,
        rangePercent: 4.5,
        distanceToSupportPercent: 2.1,
        distanceToResistancePercent: 1.8,
        volatilityPercent: 3.1,
        trendDirection: 'UP',
        trendStrength: 64,
        positionInRangePercent: 62,
        support: 3300,
        resistance: 3600,
        liquidityScore: 72,
        gridScore: 70,
        rejectionReasons: [],
      },
      analysis15m: {
        symbol: 'ETHUSDT',
        price: 3500,
        change24hPercent: 2.3,
        volume24h: 250000,
        turnover24h: 7000000,
        timeframe: '15m',
        rangeHigh: 3520,
        rangeLow: 3460,
        rangePercent: 1.4,
        distanceToSupportPercent: 1.2,
        distanceToResistancePercent: 1,
        volatilityPercent: 1.2,
        trendDirection: 'SIDEWAYS',
        trendStrength: 42,
        positionInRangePercent: 48,
        support: 3460,
        resistance: 3520,
        liquidityScore: 60,
        gridScore: 68,
        rejectionReasons: [],
      },
      reasons: ['MODERATE_SCORE'],
      rejectionReasons: ['LOW_RANGE'],
    },
    {
      symbol: 'BTCUSDT',
      score: 90.12,
      status: 'CANDIDATE',
      market: {
        symbol: 'BTCUSDT',
        lastPrice: 63500,
        change24hPercent: -1.2,
        high24h: 64000,
        low24h: 62000,
        volume24h: 500000,
        turnover24h: 12000000,
        timestamp: 1,
      },
      analysis1h: {
        symbol: 'BTCUSDT',
        price: 63500,
        change24hPercent: -1.2,
        volume24h: 500000,
        turnover24h: 12000000,
        timeframe: '1h',
        rangeHigh: 64500,
        rangeLow: 61000,
        rangePercent: 6.9,
        distanceToSupportPercent: 2.1,
        distanceToResistancePercent: 1.3,
        volatilityPercent: 4.8,
        trendDirection: 'UP',
        trendStrength: 78,
        positionInRangePercent: 57,
        support: 61000,
        resistance: 64500,
        liquidityScore: 88,
        gridScore: 91,
        rejectionReasons: [],
      },
      analysis15m: {
        symbol: 'BTCUSDT',
        price: 63500,
        change24hPercent: -1.2,
        volume24h: 500000,
        turnover24h: 12000000,
        timeframe: '15m',
        rangeHigh: 63800,
        rangeLow: 62800,
        rangePercent: 2.1,
        distanceToSupportPercent: 1,
        distanceToResistancePercent: 0.6,
        volatilityPercent: 1.9,
        trendDirection: 'UP',
        trendStrength: 69,
        positionInRangePercent: 55,
        support: 62800,
        resistance: 63800,
        liquidityScore: 85,
        gridScore: 89,
        rejectionReasons: [],
      },
      reasons: ['HIGH_SCORE', 'PASSES_FILTERS'],
      rejectionReasons: [],
    },
  ],
};

describe('ScannerComponent', () => {
  let fixture: ComponentFixture<ScannerComponent>;
  let component: ScannerComponent;
  let api: {
    scan: ReturnType<typeof vi.fn>;
    getQuoteCoins: ReturnType<typeof vi.fn>;
    getMarketsByQuoteCoin: ReturnType<typeof vi.fn>;
    getAnalysis: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    localStorage.clear();

    api = {
      scan: vi.fn(() => of(scanResult)),
      getQuoteCoins: vi.fn(() => of(['USDT', 'USDC'])),
      getMarketsByQuoteCoin: vi.fn(() =>
        of([
          { symbol: 'BTCUSDC', baseCoin: 'BTC', quoteCoin: 'USDC', status: 'Trading' },
          { symbol: 'ETHUSDC', baseCoin: 'ETH', quoteCoin: 'USDC', status: 'Trading' },
        ]),
      ),
      getAnalysis: vi.fn((symbol: string, timeframe: '1h' | '15m') =>
        of({
          symbol,
          price: symbol === 'BTCUSDC' ? 63480 : 3490,
          change24hPercent: 1.9,
          volume24h: 120000,
          turnover24h: symbol === 'BTCUSDC' ? 1800000 : 600000,
          timeframe,
          rangeHigh: symbol === 'BTCUSDC' ? 64500 : 3600,
          rangeLow: symbol === 'BTCUSDC' ? 62000 : 3400,
          rangePercent: timeframe === '1h' ? 3.9 : 1.8,
          support: symbol === 'BTCUSDC' ? 62500 : 3450,
          resistance: symbol === 'BTCUSDC' ? 64000 : 3550,
          distanceToSupportPercent: timeframe === '1h' ? 1.2 : 1.5,
          distanceToResistancePercent: timeframe === '1h' ? 1.4 : 1.2,
          positionInRangePercent: timeframe === '1h' ? 52 : 48,
          volatilityPercent: timeframe === '1h' ? 2.4 : 1.2,
          trendDirection: 'UP' as const,
          trendStrength: 54,
          liquidityScore: 85,
          gridScore: 86,
          rejectionReasons: [],
        }),
      ),
    };

    await TestBed.configureTestingModule({
      imports: [ScannerComponent],
      providers: [{ provide: ScannerService, useValue: api }],
    }).compileComponents();

    fixture = TestBed.createComponent(ScannerComponent);
    component = fixture.componentInstance;
  });

  const createUsdcAnalysis = (
    timeframe: '1h' | '15m',
    overrides: Partial<{
      price: number;
      change24hPercent: number;
      turnover24h: number;
      rangeHigh: number;
      rangeLow: number;
      rangePercent: number;
      support: number;
      resistance: number;
      distanceToSupportPercent: number;
      distanceToResistancePercent: number;
      positionInRangePercent: number;
      volatilityPercent: number;
      trendDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
    }> = {},
  ) => ({
    symbol: 'BTCUSDC',
    price: 5.252,
    change24hPercent: 1.4,
    volume24h: 420000,
    turnover24h: 1500000,
    timeframe,
    rangeHigh: timeframe === '1h' ? 5.45 : 5.31,
    rangeLow: timeframe === '1h' ? 4.832 : 4.978,
    rangePercent: timeframe === '1h' ? 6.6 : 2.7,
    support: timeframe === '1h' ? 4.832 : 4.978,
    resistance: timeframe === '1h' ? 5.45 : 5.31,
    distanceToSupportPercent: timeframe === '1h' ? 2.9 : 3.6,
    distanceToResistancePercent: timeframe === '1h' ? 3.1 : 1.2,
    positionInRangePercent: timeframe === '1h' ? 61 : 81,
    volatilityPercent: timeframe === '1h' ? 2.3 : 1.8,
    trendDirection: 'UP' as const,
    trendStrength: 58,
    liquidityScore: 84,
    gridScore: 82,
    rejectionReasons: [],
    ...overrides,
  });

  it('handles a successful response', async () => {
    fixture.detectChanges();

    component.scan();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.scan).toHaveBeenCalledTimes(1);
    expect(component.state).toBe('success');
    expect(component.candidates[0]?.symbol).toBe('BTCUSDT');
    expect(component.selectedCandidate?.symbol).toBe('BTCUSDT');
  });

  it('shows loading state while request is in flight', async () => {
    const pending$ = new Subject<ScanResult>();
    api.scan.mockReturnValueOnce(pending$);

    fixture.detectChanges();
    component.scan();
    fixture.detectChanges();

    expect(component.state).toBe('loading');
    expect(component.isLoading).toBe(true);

    pending$.next(scanResult);
    pending$.complete();
    await fixture.whenStable();
  });

  it('switches scanner market and ignores a late result from the previous market', async () => {
    const staleResult = new Subject<ScanResult>();
    api.scan.mockReturnValueOnce(staleResult).mockReturnValueOnce(of({ ...scanResult, candidates: [], count: 0 }));
    fixture.detectChanges();
    component.scan();
    expect(api.scan).toHaveBeenCalledTimes(1);

    TestBed.inject(MarketSelectionService).setMarketType('UM_XPERP');
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(api.scan.mock.calls[1]?.[0]).toMatchObject({ marketType: 'UM_XPERP', quoteCoin: 'USD' });
    expect(component.state).toBe('empty');

    staleResult.next(scanResult);
    staleResult.complete();
    expect(component.state).toBe('empty');
    expect(component.candidates).toEqual([]);
  });

  it('renders API error state', async () => {
    api.scan.mockReturnValueOnce(throwError(() => new Error('backend failed')));

    fixture.detectChanges();
    component.form.controls.minTurnover.setValue(100000);
    component.scan();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.state).toBe('error');
    expect(component.errorMessage).toContain('Unable to load market data.');
  });

  it('renders empty result state', async () => {
    api.scan.mockReturnValueOnce(
      of({
        timestamp: '2026-10-04T12:00:00.000Z',
        count: 0,
        candidates: [],
      }),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.state).toBe('empty');
    expect(component.selectedCandidate).toBeNull();
  });

  it('allows candidate selection', async () => {
    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();
    fixture.detectChanges();

    component.selectCandidate(component.candidates[1]);

    expect(component.selectedCandidate?.symbol).toBe('ETHUSDT');
  });

  it('renders score and status in table', async () => {
    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.candidates[0]?.score).toBe(90.12);
    expect(component.candidates[0]?.status).toBe('CANDIDATE');
  });

  it('renders rejection reasons in detail panel', async () => {
    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    component.selectCandidate(component.candidates[1]);

    expect(component.selectedCandidate?.rejectionReasons).toContain('LOW_RANGE');
  });

  it('formats tiny prices without collapsing them to 0.0000 in the analysis copy', () => {
    component.selectedCandidate = {
      ...scanResult.candidates[0],
      market: {
        ...scanResult.candidates[0].market,
        lastPrice: 0.000004095,
      },
      analysis1h: {
        ...scanResult.candidates[0].analysis1h!,
        support: 0.00000401,
        resistance: 0.0000043,
      },
      analysis15m: {
        ...scanResult.candidates[0].analysis15m!,
        support: 0.00000402,
        resistance: 0.00000428,
      },
    } as any;

    expect(component.analysisText).toContain('Price: 0.00000410');
    expect(component.analysisText).toContain('Support: 0.00000401');
  });

  it('enforces pullback entry below current price when status is WAIT_PULLBACK', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 5.252,
              support: 4.832,
              resistance: 5.45,
              distanceToResistancePercent: 3.2,
            })
          : createUsdcAnalysis('15m', {
              price: 5.252,
              support: 4.978,
              resistance: 5.31,
              positionInRangePercent: 81,
              trendDirection: 'SIDEWAYS',
              distanceToSupportPercent: 3.9,
              distanceToResistancePercent: 1.3,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('WAIT_PULLBACK');
    expect(component.usdcExecution?.recommendation).toBeDefined();
    expect((component.usdcExecution?.recommendation?.entryHigh ?? Number.POSITIVE_INFINITY)).toBeLessThan(
      component.usdcExecution?.market?.currentPrice ?? 0,
    );
  });

  it('allows READY entry zone to include current price', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 5.12,
              positionInRangePercent: 52,
              distanceToSupportPercent: 1.8,
              distanceToResistancePercent: 3.3,
            })
          : createUsdcAnalysis('15m', {
              price: 5.12,
              positionInRangePercent: 48,
              distanceToSupportPercent: 1.2,
              distanceToResistancePercent: 2.7,
              trendDirection: 'UP',
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    const recommendation = component.usdcExecution?.recommendation;
    const currentPrice = component.usdcExecution?.market?.currentPrice ?? 0;

    expect(component.usdcExecution?.status).toBe('READY');
    expect(recommendation).toBeDefined();
    expect((recommendation?.entryLow ?? 0) <= currentPrice && (recommendation?.entryHigh ?? 0) >= currentPrice).toBe(true);
  });

  it('does not create an actionable entry zone for NO_ENTRY', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              turnover24h: 1500,
              distanceToSupportPercent: 2.2,
              distanceToResistancePercent: 2.5,
            })
          : createUsdcAnalysis('15m', {
              volatilityPercent: 0.1,
              positionInRangePercent: 50,
              distanceToSupportPercent: 2,
              distanceToResistancePercent: 2,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('NO_ENTRY');
    expect(component.usdcExecution?.recommendation).toBeUndefined();
  });

  it('builds WAIT_BREAKOUT_RETEST entry around retest area, not around current price', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 100,
              support: 92,
              resistance: 112,
              distanceToResistancePercent: 1,
              trendDirection: 'UP',
            })
          : createUsdcAnalysis('15m', {
              price: 100,
              support: 95,
              resistance: 110,
              positionInRangePercent: 78,
              distanceToResistancePercent: 0.7,
              trendDirection: 'UP',
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    const recommendation = component.usdcExecution?.recommendation;
    const retestMid = ((recommendation?.entryLow ?? 0) + (recommendation?.entryHigh ?? 0)) / 2;

    expect(component.usdcExecution?.status).toBe('WAIT_BREAKOUT_RETEST');
    expect(recommendation).toBeDefined();
    expect(retestMid).toBeGreaterThan(104);
  });

  it('keeps WAIT_CONFIRMATION as WAIT while still showing a future entry zone', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 5.3,
              trendDirection: 'SIDEWAYS',
              distanceToSupportPercent: 1.7,
              distanceToResistancePercent: 2.9,
              rangePercent: 8.6,
              volatilityPercent: 0.95,
            })
          : createUsdcAnalysis('15m', {
              price: 5.3,
              positionInRangePercent: 55,
              distanceToSupportPercent: 1.2,
              distanceToResistancePercent: 2.4,
              trendDirection: 'SIDEWAYS',
              volatilityPercent: 0.35,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('WAIT_CONFIRMATION');
    expect(component.usdcExecution?.decision).toBe('WAIT');
    expect(component.usdcExecution?.recommendation).toBeDefined();
  });

  it('returns READY for sideways 1H with support stabilization', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              trendDirection: 'SIDEWAYS',
              positionInRangePercent: 50,
              distanceToSupportPercent: 1.8,
              distanceToResistancePercent: 3,
            })
          : createUsdcAnalysis('15m', {
              trendDirection: 'UP',
              positionInRangePercent: 44,
              distanceToSupportPercent: 1.1,
              distanceToResistancePercent: 2.9,
              volatilityPercent: 1.2,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('READY');
  });

  it('returns WAIT_PULLBACK when position is above 70%', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', { positionInRangePercent: 68, trendDirection: 'SIDEWAYS' })
          : createUsdcAnalysis('15m', {
              positionInRangePercent: 74,
              trendDirection: 'UP',
              distanceToResistancePercent: 1.4,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('WAIT_PULLBACK');
  });

  it('returns WAIT_PULLBACK when position is above 85%', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', { positionInRangePercent: 72, trendDirection: 'UP' })
          : createUsdcAnalysis('15m', {
              positionInRangePercent: 87,
              trendDirection: 'UP',
              distanceToResistancePercent: 0.9,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('WAIT_PULLBACK');
    expect(component.usdcExecution?.entryScore ?? 0).toBeLessThan(60);
  });

  it('returns NO_ENTRY when both 1H and 15M trends are DOWN', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', { trendDirection: 'DOWN', positionInRangePercent: 45 })
          : createUsdcAnalysis('15m', { trendDirection: 'DOWN', positionInRangePercent: 40 }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('NO_ENTRY');
    expect(component.usdcExecution?.decision).toBe('DO_NOT_LAUNCH');
  });

  it('returns NO_ENTRY on breakdown below support', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 4.75,
              support: 4.9,
              trendDirection: 'SIDEWAYS',
              positionInRangePercent: 20,
            })
          : createUsdcAnalysis('15m', {
              price: 4.75,
              support: 4.88,
              trendDirection: 'SIDEWAYS',
              positionInRangePercent: 18,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('NO_ENTRY');
  });

  it('returns NO_ENTRY when liquidity is below threshold', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        // The component's default `minTurnover` is 25000. This fixture uses
        // `turnover24h: 15000` to intentionally represent insufficient liquidity
        // so the component should mark the execution `NO_ENTRY` for liquidity.
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              turnover24h: 15000,
              trendDirection: 'SIDEWAYS',
              volatilityPercent: 1.2,
              positionInRangePercent: 50,
            })
          : createUsdcAnalysis('15m', {
              turnover24h: 15000,
              trendDirection: 'SIDEWAYS',
              volatilityPercent: 0.8,
              positionInRangePercent: 48,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('NO_ENTRY');
  });

  it('treats turnover equal to minTurnover as sufficient (boundary)', async () => {
    // Boundary: turnover == component default minTurnover (25000) should not
    // fail the liquidity check when other conditions are suitable for READY.
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              turnover24h: 25000,
              trendDirection: 'SIDEWAYS',
              positionInRangePercent: 50,
              distanceToSupportPercent: 1.8,
              distanceToResistancePercent: 3,
            })
          : createUsdcAnalysis('15m', {
              turnover24h: 25000,
              trendDirection: 'UP',
              positionInRangePercent: 44,
              distanceToSupportPercent: 1.1,
              distanceToResistancePercent: 2.9,
              volatilityPercent: 1.2,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('READY');
  });

  it('returns READY after breakout retest success pattern', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 101,
              support: 98,
              resistance: 108,
              trendDirection: 'UP',
              distanceToSupportPercent: 1.4,
              distanceToResistancePercent: 2.8,
            })
          : createUsdcAnalysis('15m', {
              price: 101,
              support: 100,
              resistance: 107,
              trendDirection: 'UP',
              positionInRangePercent: 52,
              distanceToSupportPercent: 0.9,
              distanceToResistancePercent: 2.5,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('READY');
    expect(component.usdcExecution?.executionEligibilityDecision).toBe('CAN_LAUNCH');
    expect(component.usdcExecution?.decision).toBe('WAIT');
  });

  it.each([
    { support: 0, resistance: 0 },
    { support: -1, resistance: 1 },
    { support: Number.NaN, resistance: 1 },
    { support: 1, resistance: Number.POSITIVE_INFINITY },
    { support: 5, resistance: 5 },
  ])('returns DO_NOT_LAUNCH for invalid support/resistance data %#', async (invalid) => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              ...invalid,
              trendDirection: 'UP',
              positionInRangePercent: 45,
            } as any)
          : createUsdcAnalysis('15m', {
              ...invalid,
              trendDirection: 'UP',
              positionInRangePercent: 48,
            } as any),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.status).toBe('NO_ENTRY');
    expect(component.usdcExecution?.decision).toBe('DO_NOT_LAUNCH');
    expect(component.usdcExecution?.reason).toContain('Invalid support/resistance data');
  });

  it('returns WAIT_PULLBACK for strong pump with high position', async () => {
    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              change24hPercent: 12.5,
              positionInRangePercent: 73,
              trendDirection: 'UP',
            })
          : createUsdcAnalysis('15m', {
              change24hPercent: 12.5,
              positionInRangePercent: 79,
              trendDirection: 'UP',
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(['WAIT_PULLBACK', 'NO_ENTRY']).toContain(component.usdcExecution?.status);
  });

  it('returns UNAVAILABLE when analysis base has no corresponding USDC pair', async () => {
    api.getMarketsByQuoteCoin.mockImplementation(() =>
      of([{ symbol: 'ETHUSDC', baseCoin: 'ETH', quoteCoin: 'USDC', status: 'Trading' }]),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.available).toBe(false);
    expect(component.usdcExecution?.status).toBe('UNAVAILABLE');
    expect(component.usdcExecution?.decision).toBe('UNAVAILABLE');
  });

  it('computes USDC execution analysis when USDC pair exists', async () => {
    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.available).toBe(true);
    expect(component.usdcExecution?.analysis1h).toBeDefined();
    expect(component.usdcExecution?.analysis15m).toBeDefined();
    expect(component.usdcExecution?.entryScore ?? 0).toBeGreaterThanOrEqual(0);
  });

  it('keeps authoritative decision at DO_NOT_LAUNCH when scanner status is REJECTED but execution pair checks are launch-ready', async () => {
    api.scan.mockReturnValueOnce(
      of({
        timestamp: '2026-10-04T12:00:00.000Z',
        count: 1,
        candidates: [
          {
            ...scanResult.candidates[0],
            symbol: 'BTCUSDT',
            status: 'REJECTED',
            entryTiming: 'READY',
            score: 82,
          },
        ],
      }),
    );

    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              price: 5.12,
              trendDirection: 'UP',
              distanceToSupportPercent: 1.8,
              distanceToResistancePercent: 3.3,
              positionInRangePercent: 52,
            })
          : createUsdcAnalysis('15m', {
              price: 5.12,
              trendDirection: 'UP',
              distanceToSupportPercent: 1.2,
              distanceToResistancePercent: 2.7,
              positionInRangePercent: 48,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.analysisDecision).toBe('DO_NOT_LAUNCH');
    expect(component.usdcExecution?.executionEligibilityDecision).toBe('CAN_LAUNCH');
    expect(component.usdcExecution?.decision).toBe('DO_NOT_LAUNCH');
  });

  it('keeps authoritative decision at WAIT when market analysis is WAIT and execution pair checks are launch-ready', async () => {
    api.scan.mockReturnValueOnce(
      of({
        timestamp: '2026-10-04T12:00:00.000Z',
        count: 1,
        candidates: [
          {
            ...scanResult.candidates[0],
            symbol: 'BTCUSDT',
            status: 'WATCH',
            entryTiming: 'WAIT_CONFIRMATION',
            score: 78,
          },
        ],
      }),
    );

    api.getAnalysis.mockImplementation((symbol: string, timeframe: '1h' | '15m') =>
      of(
        timeframe === '1h'
          ? createUsdcAnalysis('1h', {
              trendDirection: 'UP',
              distanceToSupportPercent: 1.7,
              distanceToResistancePercent: 3.2,
              positionInRangePercent: 51,
            })
          : createUsdcAnalysis('15m', {
              trendDirection: 'UP',
              distanceToSupportPercent: 1.1,
              distanceToResistancePercent: 2.6,
              positionInRangePercent: 46,
            }),
      ),
    );

    fixture.detectChanges();
    component.scan();
    await fixture.whenStable();

    expect(component.usdcExecution?.analysisDecision).toBe('WAIT');
    expect(component.usdcExecution?.executionEligibilityDecision).toBe('CAN_LAUNCH');
    expect(component.usdcExecution?.decision).toBe('WAIT');
  });
});
