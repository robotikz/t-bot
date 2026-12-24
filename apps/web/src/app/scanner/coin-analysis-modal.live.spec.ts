import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { CoinAnalysisModalComponent } from './coin-analysis-modal.component';
import { ScannerService } from './scanner.service';

describe('CoinAnalysisModalComponent live market data', () => {
  it('updates the selected instrument ticker and candles while rejecting cross-instrument frames', async () => {
    await TestBed.configureTestingModule({
      imports: [CoinAnalysisModalComponent],
      providers: [{ provide: ScannerService, useValue: {} }],
    }).compileComponents();

    const fixture = TestBed.createComponent(CoinAnalysisModalComponent);
    const component = fixture.componentInstance;
    const series1h = { update: vi.fn() };
    component.series1h = series1h;

    (component as any).handleLiveMessage(JSON.stringify({
      arg: { channel: 'tickers', instId: 'BTC-USDC' },
      data: [{ last: '67200.25' }],
    }), 'BTC-USDC');
    expect(component.livePrice).toBe(67200.25);

    (component as any).handleLiveMessage(JSON.stringify({
      arg: { channel: 'candle1H', instId: 'ETH-USDC' },
      data: [['1710000000000', '10', '12', '9', '11']],
    }), 'BTC-USDC');
    expect(series1h.update).not.toHaveBeenCalled();

    (component as any).handleLiveMessage(JSON.stringify({
      arg: { channel: 'candle1H', instId: 'BTC-USDC' },
      data: [['1710000000000', '10', '12', '9', '11']],
    }), 'BTC-USDC');
    expect(series1h.update).toHaveBeenCalledWith({
      time: 1710000000,
      open: 10,
      high: 12,
      low: 9,
      close: 11,
    });
    fixture.destroy();
  });

  it('records source ticker timestamps and never accepts a different instrument', async () => {
    await TestBed.configureTestingModule({ imports: [CoinAnalysisModalComponent], providers: [{ provide: ScannerService, useValue: {} }] }).compileComponents();
    const fixture = TestBed.createComponent(CoinAnalysisModalComponent);
    const component = fixture.componentInstance;
    (component as any).handleLiveMessage(JSON.stringify({ arg: { channel: 'tickers', instId: 'BTC-USDC' }, data: [{ last: '100', ts: '1710000000000' }] }), 'BTC-USDC');
    expect(component.liveTickerAt).toBe('2024-03-09T16:00:00.000Z');
    (component as any).handleLiveMessage(JSON.stringify({ arg: { channel: 'tickers', instId: 'ETH-USDC' }, data: [{ last: '200', ts: '1710000001000' }] }), 'BTC-USDC');
    expect(component.livePrice).toBe(100);
    expect(component.liveTickerAt).toBe('2024-03-09T16:00:00.000Z');
    (component as any).handleLiveMessage(JSON.stringify({ arg: { channel: 'tickers', instId: 'BTC-USDC' }, data: [{ last: '101' }] }), 'BTC-USDC');
    expect(component.liveTickerAt).toBeNull();
    fixture.destroy();
  });
});
