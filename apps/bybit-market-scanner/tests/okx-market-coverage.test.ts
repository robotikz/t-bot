import { afterEach, describe, expect, it, vi } from 'vitest';
import { OkxClient } from '../src/modules/okx/okx.client.js';
import { OkxPublicWs } from '../src/modules/okx/okx.public-ws.js';
import type { OkxInstrument } from '../src/modules/okx/okx.types.js';

const spot = { instId: 'BTC-USDC', instType: 'SPOT', state: 'live', quoteCcy: 'USDC', tickSz: '1', lotSz: '1', minSz: '1' } as const;
const xperp = { instId: 'STRK-USD_UM_XPERP-310919', instFamily: 'STRK-USD_UM_XPERP', instType: 'FUTURES', state: 'live', ruleType: 'xperp', settleCcy: 'USD', ctType: 'linear', ctVal: '0.01', ctValCcy: 'STRK', ctMult: '1', tickSz: '1', lotSz: '1', minSz: '1' } as const;

afterEach(() => vi.unstubAllGlobals());

describe('OKX market coverage', () => {
  it('only discovers live USDC spot and metadata-confirmed USD UM X-Perps', async () => {
    const fetchMock = vi.fn(async (url: URL) => ({
      ok: true,
      json: async () => ({ code: '0', data: url.searchParams.get('instType') === 'SPOT'
        ? [spot, { ...spot, instId: 'BTC-USDT', quoteCcy: 'USDT', tradeQuoteCcyList: ['USDC'] }, { ...spot, state: 'suspend' }]
        : [xperp, { ...xperp, instId: 'fake-name', ruleType: 'normal' }, { ...xperp, settleCcy: 'USDC' }, { ...xperp, ctType: 'inverse' }, { ...xperp, state: 'suspend' }, { ...xperp, ctVal: '' }]
      })
    }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await new OkxClient().getWatchedInstruments()).toEqual([spot, xperp]);
    expect(fetchMock.mock.calls.map(([url]) => url.searchParams.get('instType'))).toEqual(['SPOT', 'FUTURES']);
  });

  it('subscribes to actual contract IDs and converts X-Perp contracts to base units', () => {
    class MockWebSocket {
      static OPEN = 1;
      static instance: MockWebSocket;
      readyState = 1;
      onopen?: () => void;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      send = vi.fn();
      constructor() { MockWebSocket.instance = this; }
      close() { this.onclose?.(); }
    }
    vi.stubGlobal('WebSocket', MockWebSocket);
    const onData = vi.fn();
    const ws = new OkxPublicWs(onData);
    ws.connect([spot, xperp] as OkxInstrument[]);
    const socket = MockWebSocket.instance;
    socket.onopen?.();
    const subscription = JSON.parse(socket.send.mock.calls[0]![0] as unknown as string);
    expect(subscription.args).toContainEqual({ channel: 'trades', instId: xperp.instId });
    expect(subscription.args).toContainEqual({ channel: 'trades', instId: spot.instId });
    socket.onmessage?.({ data: JSON.stringify({ arg: { channel: 'trades', instId: xperp.instId }, data: [{ instId: xperp.instId, sz: '120', px: '10' }] }) });
    expect(onData.mock.calls[0]![1][0].sz).toBe('1.2');
    socket.onmessage?.({ data: JSON.stringify({ arg: { channel: 'trades', instId: spot.instId }, data: [{ instId: spot.instId, sz: '120', px: '10' }] }) });
    expect(onData.mock.calls[1]![1][0].sz).toBe('120');
    ws.close();
  });
});
