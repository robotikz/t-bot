import assert from 'node:assert/strict';
import test from 'node:test';
import { BatchDeadlineExceeded, InvalidBatchOffset, OkxRateLimitExceeded, parseBatchRequest, scanManualOkx } from '../lib/manual-okx-scan.js';

const now = Date.parse('2026-12-19T12:00:00.000Z');

function instrument(overrides = {}) {
  return {
    instId: 'BTC-USD_UM_XPERP-310404',
    instType: 'FUTURES',
    state: 'live',
    settleCcy: 'USD',
    ctType: 'linear',
    ruleType: 'xperp',
    instFamily: 'BTC-USD_UM_XPERP',
    ctVal: '0.0001',
    ctMult: '1',
    ctValCcy: 'BTC',
    ...overrides,
  };
}

function candle(timestamp, { open = 100, close = 100, volume = 10, turnover = 1000, confirm = '1' } = {}) {
  return [String(timestamp), String(open), String(Math.max(open, close)), String(Math.min(open, close)), String(close), String(volume), String(volume), String(turnover), confirm];
}

function response(data, code = '0', msg = '') {
  return new Response(JSON.stringify({ code, msg, data }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function candleRows(latestOptions = {}) {
  return [
    candle(now, { confirm: '0' }),
    candle(now - 60_000, latestOptions),
    ...Array.from({ length: 20 }, (_, index) => candle(now - (index + 2) * 60_000)),
  ];
}

test('discovers only live USDC spot and metadata-verified USD UM X-Perps, and uses completed candles', async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    calls.push(url);
    if (url.pathname.endsWith('/public/instruments') && url.searchParams.get('instType') === 'SPOT') {
      return response([
        { instId: 'BTC-USDC', instType: 'SPOT', state: 'live', quoteCcy: 'USDC' },
        { instId: 'BTC-USDT', instType: 'SPOT', state: 'live', quoteCcy: 'USDT' },
        { instId: 'OLD-USDC', instType: 'SPOT', state: 'suspend', quoteCcy: 'USDC' },
      ]);
    }
    if (url.pathname.endsWith('/public/instruments')) {
      return response([
        instrument(),
        instrument({ instId: 'BTC-USD-261225', ruleType: 'normal', instFamily: 'BTC-USD_UM' }),
        instrument({ instId: 'BTC-USDT_UM_XPERP-310404', settleCcy: 'USDT', instFamily: 'BTC-USDT_UM_XPERP' }),
        instrument({ instId: 'STRK-USD_UM_XPERP-310919', instFamily: 'STRK-USD_UM_XPERP', ctValCcy: 'STRK' }),
      ]);
    }
    const id = url.searchParams.get('instId');
    assert.equal(url.searchParams.get('bar'), '1m');
    assert.equal(url.searchParams.get('limit'), '22');
    return response(candleRows(id.startsWith('BTC-') ? {
      open: 100,
      close: 101,
      volume: 20,
      turnover: 1200,
    } : {
      open: 100,
      close: 99,
      volume: 20,
      turnover: 1500,
    }));
  };

  const spot = await scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl, now: () => now });
  const result = await scanManualOkx({ marketType: 'UM_XPERP', offset: 0, limit: 25 }, { fetchImpl, now: () => now });
  assert.equal(spot.totalInstruments, 1);
  assert.equal(result.totalInstruments, 2);
  assert.equal(result.scannedInstruments, 2);
  assert.deepEqual([...spot.signals, ...result.signals].map(({ instrument, direction, volumeRatio }) => ({ instrument, direction, volumeRatio })).sort((a, b) => a.instrument.localeCompare(b.instrument)), [
    { instrument: 'BTC-USD_UM_XPERP-310404', direction: 'PUMP', volumeRatio: 2 },
    { instrument: 'BTC-USDC', direction: 'PUMP', volumeRatio: 2 },
    { instrument: 'STRK-USD_UM_XPERP-310919', direction: 'DUMP', volumeRatio: 2 },
  ]);
  assert(result.signals.filter((signal) => signal.marketType === 'UM_XPERP').every((signal) => signal.turnoverCurrency === 'USD'));
  assert.equal(result.errors.length, 0);
  assert(calls.some((url) => url.searchParams.get('instId') === 'STRK-USD_UM_XPERP-310919'));
  assert.equal(calls.some((url) => url.searchParams.get('instId') === 'BTC-USD-261225'), false);
});

test('reports instrument-level failures and no signal when the latest candle is incomplete', async () => {
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/public/instruments') && url.searchParams.get('instType') === 'SPOT') {
      return response([{ instId: 'BTC-USDC', instType: 'SPOT', state: 'live', quoteCcy: 'USDC' }]);
    }
    if (url.pathname.endsWith('/public/instruments')) return response([]);
    return response(candleRows());
  };
  const result = await scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl, now: () => now });
  assert.equal(result.scannedInstruments, 1);
  assert.equal(result.signals.length, 0);
  assert.equal(result.skippedInstruments.length, 0);
  assert.equal(result.errors.length, 0);
});

test('returns a predictable response when instrument discovery fails', async () => {
  const result = await scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl: async () => new Response('unavailable', { status: 503 }), now: () => now });
  assert.equal(result.scanTimestamp, new Date(now).toISOString());
  assert.equal(result.batchComplete, false);
  assert.equal(result.scannedInstruments, 0);
  assert.equal(result.signals.length, 0);
  assert.equal(result.errors[0].scope, 'discovery');
});

test('validates required batch fields and maximum size', async () => {
  for (const body of [null, [], {}, { marketType: 'SWAP', offset: 0, limit: 25 },
    { marketType: 'SPOT', offset: -1, limit: 25 }, { marketType: 'SPOT', offset: 0.5, limit: 25 },
    { marketType: 'SPOT', offset: Number.MAX_SAFE_INTEGER + 1, limit: 1 },
    { marketType: 'SPOT', offset: 0, limit: 0 }, { marketType: 'SPOT', offset: 0, limit: 26 },
    { marketType: 'SPOT', offset: 0, limit: '25' }]) {
    assert.equal(parseBatchRequest(body), null);
    await assert.rejects(() => scanManualOkx(body), TypeError);
  }
  assert.deepEqual(parseBatchRequest({ marketType: 'UM_XPERP', offset: 0, limit: 25 }), { marketType: 'UM_XPERP', offset: 0, limit: 25 });
});

test('paginates deterministically, scans only the requested batch, and handles empty pages', async () => {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/public/instruments')) return response(['D', 'B', 'C', 'A', 'E'].map((name) => ({
      instId: `${name}-USDC`, instType: 'SPOT', state: 'live', quoteCcy: 'USDC',
    })));
    calls.push(url.searchParams.get('instId'));
    if (url.searchParams.get('instId') === 'D-USDC') return new Response('error', { status: 503 });
    return response(candleRows());
  };
  const first = await scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 2 }, { fetchImpl });
  assert.equal(first.totalInstruments, 5);
  assert.equal(first.scannedInstruments, 2);
  assert.equal(first.nextOffset, 2);
  assert.deepEqual(calls, ['A-USDC', 'B-USDC']);
  const second = await scanManualOkx({ marketType: 'SPOT', offset: 2, limit: 2 }, { fetchImpl });
  assert.equal(second.offset, 2);
  assert.equal(second.nextOffset, 4);
  assert.equal(first.universeVersion, second.universeVersion);
  assert.equal(second.errors[0].instrument, 'D-USDC');
  const last = await scanManualOkx({ marketType: 'SPOT', offset: 4, limit: 2 }, { fetchImpl });
  assert.equal(last.scannedInstruments, 1);
  assert.equal(last.nextOffset, null);
  assert.equal(last.batchComplete, true);
  const empty = await scanManualOkx({ marketType: 'SPOT', offset: 5, limit: 2 }, { fetchImpl });
  assert.equal(empty.scannedInstruments, 0);
  assert.equal(empty.nextOffset, null);
  await assert.rejects(() => scanManualOkx({ marketType: 'SPOT', offset: 6, limit: 2 }, { fetchImpl }), InvalidBatchOffset);
  assert.deepEqual(calls, ['A-USDC', 'B-USDC', 'C-USDC', 'D-USDC', 'E-USDC']);
});

test('aborts slow batches without returning partial results', async () => {
  let fetchStarted = false;
  let fetchAborted = false;
  const fetchImpl = async (_input, options) => new Promise((_resolve, reject) => {
    fetchStarted = true;
    // A real in-flight HTTP request keeps Node alive; AbortSignal.timeout alone does not.
    const watchdog = setTimeout(() => reject(new Error('mock fetch was not aborted')), 5_000);
    const onAbort = () => {
      clearTimeout(watchdog);
      fetchAborted = true;
      reject(new Error('aborted'));
    };
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  });
  await assert.rejects(
    () => scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl, batchTimeoutMs: 1_000 }),
    BatchDeadlineExceeded,
  );
  assert.equal(fetchStarted, true);
  assert.equal(fetchAborted, true);
});

test('retries OKX application rate limits and fails the whole batch when exhausted', async () => {
  let attempts = 0;
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/public/instruments')) return response([
      { instId: 'A-USDC', instType: 'SPOT', state: 'live', quoteCcy: 'USDC' },
    ]);
    attempts += 1;
    return new Response(JSON.stringify({ code: '50011', msg: 'Rate limit reached', data: [] }), {
      status: 200, headers: { 'retry-after': '0' },
    });
  };
  await assert.rejects(() => scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl }), OkxRateLimitExceeded);
  assert.equal(attempts, 3);
});

test('cancels work on request disconnect without returning a partial batch', async () => {
  const abort = new AbortController();
  const fetchImpl = async (_input, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    setTimeout(() => abort.abort(), 20);
  });
  await assert.rejects(
    () => scanManualOkx({ marketType: 'SPOT', offset: 0, limit: 25 }, { fetchImpl, abortSignal: abort.signal }),
    BatchDeadlineExceeded,
  );
});
