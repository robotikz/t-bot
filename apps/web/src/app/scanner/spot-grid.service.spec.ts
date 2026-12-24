import '@angular/compiler';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ScannerService } from './scanner.service';

describe('spot grid read-only client', () => {
  it('uses the dedicated endpoint and fixed OKX spot query without unwrapping the response', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const service = TestBed.inject(ScannerService);
    const http = TestBed.inject(HttpTestingController);
    const result = {
      generatedAt: '2026-12-24T12:00:00Z',
      count: 0,
      total: 0,
      opportunities: [],
      unresolvedSymbols: [{ symbol: 'BTC-USDC', reasonCode: 'X' }],
      warnings: [],
    };
    let response: unknown;
    service.getSpotGridOpportunities({ minTurnover: 0, limit: 25 }).subscribe(value => response = value);
    const request = http.expectOne(req => req.url === '/api/spot-grid/opportunities');
    expect(request.request.method).toBe('GET');
    expect(request.request.params.toString()).toBe('exchange=OKX&quoteCoin=USDC&timeframe=15m&minTurnover=0&limit=25');
    request.flush(result);
    expect(response).toEqual(result);
    http.verify();
  });
});
