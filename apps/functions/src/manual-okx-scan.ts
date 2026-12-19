import { createHash } from 'node:crypto';

const OKX_EEA_BASE_URL = 'https://eea.okx.com';
const CANDLE_LIMIT = 22;
const BASELINE_CANDLE_COUNT = 20;
const REQUEST_SPACING_MS = 100;
const MAX_RATE_LIMIT_RETRIES = 2;
export const MAX_BATCH_SIZE = 25;
const BATCH_TIMEOUT_MS = 40_000;

type OkxInstrumentType = 'SPOT' | 'FUTURES';
export type MarketType = 'SPOT' | 'UM_XPERP';

export type ManualOkxBatchRequest = { marketType: MarketType; offset: number; limit: number };

export function parseBatchRequest(body: unknown): ManualOkxBatchRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { marketType, offset, limit } = body as Record<string, unknown>;
  if ((marketType !== 'SPOT' && marketType !== 'UM_XPERP') ||
      !Number.isSafeInteger(offset) || (offset as number) < 0 ||
      !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_BATCH_SIZE) return null;
  return { marketType, offset: offset as number, limit: limit as number };
}

export class BatchDeadlineExceeded extends Error {
  constructor() { super('Manual OKX batch exceeded its time budget; retry the batch.'); }
}

export class OkxRateLimitExceeded extends Error {
  constructor() { super('OKX EEA rate limit exceeded after retries; retry the batch.'); }
}

export class InvalidBatchOffset extends Error {
  constructor() { super('Batch offset exceeds the discovered instrument count.'); }
}

type OkxInstrument = {
  instId: string;
  instType: OkxInstrumentType;
  state: string;
  quoteCcy?: string;
  settleCcy?: string;
  ctType?: string;
  ruleType?: string;
  instFamily?: string;
  ctVal?: string;
  ctMult?: string;
  ctValCcy?: string;
};

type OkxCandle = [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string
];

type OkxResponse<T> = {
  code: string;
  msg: string;
  data: T[];
};

type MarketInstrument = {
  instId: string;
  marketType: MarketType;
  turnoverCurrency: 'USDC' | 'USD';
};

type ManualSignal = {
  instrument: string;
  marketType: MarketType;
  direction: 'PUMP' | 'DUMP';
  priceChangePercent: number;
  volumeRatio: number;
  turnover: number;
  turnoverCurrency: 'USDC' | 'USD';
  timestamp: string;
};

type InstrumentIssue = { instrument: string; reason: string };
type ScanError = { scope: 'discovery' | 'instrument'; instrument?: string; message: string };

export type ManualOkxScanResponse = {
  scanTimestamp: string;
  marketType: MarketType;
  scannedInstruments: number;
  totalInstruments: number;
  universeVersion: string;
  offset: number;
  nextOffset: number | null;
  batchComplete: boolean;
  signals: ManualSignal[];
  skippedInstruments: InstrumentIssue[];
  errors: ScanError[];
};

type ScanOptions = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  minPriceChangePercent?: number;
  minVolumeRatio?: number;
  spotMinTurnover?: number;
  xperpMinTurnoverUsd?: number;
  batchTimeoutMs?: number;
  abortSignal?: AbortSignal;
};

let requestQueue: Promise<void> = Promise.resolve();
let nextRequestAt = 0;
let rateLimitedUntil = 0;

function envThreshold(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new BatchDeadlineExceeded()); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new BatchDeadlineExceeded()); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForRequestSlot(signal: AbortSignal): Promise<void> {
  const reservation = requestQueue.then(async () => {
    while (true) {
      if (signal.aborted) throw new BatchDeadlineExceeded();
      const waitMs = Math.max(0, nextRequestAt - Date.now(), rateLimitedUntil - Date.now());
      if (waitMs <= 0) break;
      await sleep(waitMs, signal);
    }
    nextRequestAt = Date.now() + REQUEST_SPACING_MS;
  });
  requestQueue = reservation.then(() => undefined, () => undefined);
  await reservation;
}

function retryAfterMs(value: string | null, attempt: number): number {
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
    const dateDelay = Date.parse(value) - Date.now();
    if (Number.isFinite(dateDelay) && dateDelay > 0) return Math.min(dateDelay, 30_000);
  }
  return Math.min(1_000 * 2 ** attempt, 10_000);
}

function handleRateLimit(response: Response, attempt: number): void {
  if (attempt >= MAX_RATE_LIMIT_RETRIES) throw new OkxRateLimitExceeded();
  rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + retryAfterMs(response.headers.get('retry-after'), attempt));
}

async function okxGet<T>(
  path: string,
  query: Record<string, string>,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<T[]> {
  const url = new URL(path, OKX_EEA_BASE_URL);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

  for (let attempt = 0; ; attempt += 1) {
    await waitForRequestSlot(signal);
    let response: Response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    } catch (error) {
      if (signal.aborted) throw new BatchDeadlineExceeded();
      throw new Error(error instanceof Error ? error.message : 'Network request to OKX EEA failed');
    }

    if (response.status === 429) {
      handleRateLimit(response, attempt);
      continue;
    }
    if (!response.ok) throw new Error(`OKX EEA HTTP ${response.status}`);

    const body = await response.json() as OkxResponse<T>;
    if (body.code === '50011') {
      handleRateLimit(response, attempt);
      continue;
    }
    if (body.code !== '0') {
      throw new Error(`OKX EEA ${body.code}: ${body.msg}`);
    }
    return body.data;
  }
}

function isSupportedXPerp(instrument: OkxInstrument): boolean {
  const contractValue = Number(instrument.ctVal);
  const contractMultiplier = Number(instrument.ctMult || '1');
  return instrument.instType === 'FUTURES' &&
    instrument.state === 'live' &&
    instrument.ruleType === 'xperp' &&
    instrument.settleCcy === 'USD' &&
    instrument.ctType === 'linear' &&
    Boolean(instrument.instFamily?.endsWith('-USD_UM_XPERP')) &&
    instrument.ctValCcy === instrument.instFamily?.split('-')[0] &&
    Number.isFinite(contractValue) && contractValue > 0 &&
    Number.isFinite(contractMultiplier) && contractMultiplier > 0;
}

async function discoverInstruments(marketType: MarketType, fetchImpl: typeof fetch, signal: AbortSignal): Promise<MarketInstrument[]> {
  const instruments = await okxGet<OkxInstrument>('/api/v5/public/instruments', {
    instType: marketType === 'SPOT' ? 'SPOT' : 'FUTURES',
  }, fetchImpl, signal);

  const selected: MarketInstrument[] = marketType === 'SPOT'
    ? instruments
      .filter((instrument) => instrument.instType === 'SPOT' && instrument.state === 'live' && instrument.quoteCcy === 'USDC')
      .map((instrument) => ({ instId: instrument.instId, marketType: 'SPOT' as const, turnoverCurrency: 'USDC' as const }))
    : instruments
      .filter(isSupportedXPerp)
      .map((instrument) => ({ instId: instrument.instId, marketType: 'UM_XPERP' as const, turnoverCurrency: 'USD' as const }));
  return selected.sort((a, b) => a.instId.localeCompare(b.instId));
}

function parseCompletedCandles(rows: OkxCandle[], marketType: MarketType): Array<{
  timestamp: number;
  open: number;
  close: number;
  volume: number;
  turnover: number;
}> {
  return rows
    .filter((row) => row[8] === '1')
    .map((row) => ({
      timestamp: Number(row[0]),
      open: Number(row[1]),
      close: Number(row[4]),
      volume: Number(marketType === 'UM_XPERP' ? row[6] : row[5]),
      turnover: Number(row[7]),
    }))
    .filter((candle) => [candle.timestamp, candle.open, candle.close, candle.volume, candle.turnover].every(Number.isFinite) &&
      candle.timestamp > 0 && candle.open > 0 && candle.close > 0 && candle.volume >= 0 && candle.turnover >= 0)
    .sort((a, b) => a.timestamp - b.timestamp);
}

function analyzeCandles(
  instrument: MarketInstrument,
  candles: ReturnType<typeof parseCompletedCandles>,
  options: Required<Pick<ScanOptions, 'minPriceChangePercent' | 'minVolumeRatio' | 'spotMinTurnover' | 'xperpMinTurnoverUsd'>>
): { signal?: ManualSignal; skipped?: string } {
  if (candles.length < BASELINE_CANDLE_COUNT + 1) return { skipped: 'Fewer than 21 completed 1-minute candles were returned' };
  const latest = candles.at(-1)!;
  const previous = candles.slice(-(BASELINE_CANDLE_COUNT + 1), -1);
  const averagePreviousVolume = previous.reduce((total, candle) => total + candle.volume, 0) / previous.length;
  if (averagePreviousVolume <= 0) return { skipped: 'Previous 20 completed candles have no measurable volume' };

  const priceChangePercent = ((latest.close - latest.open) / latest.open) * 100;
  const volumeRatio = latest.volume / averagePreviousVolume;
  const minimumTurnover = instrument.marketType === 'SPOT' ? options.spotMinTurnover : options.xperpMinTurnoverUsd;
  if (Math.abs(priceChangePercent) < options.minPriceChangePercent ||
      volumeRatio < options.minVolumeRatio || latest.turnover < minimumTurnover) return {};

  return {
    signal: {
      instrument: instrument.instId,
      marketType: instrument.marketType,
      direction: priceChangePercent > 0 ? 'PUMP' : 'DUMP',
      priceChangePercent,
      volumeRatio,
      turnover: latest.turnover,
      turnoverCurrency: instrument.turnoverCurrency,
      timestamp: new Date(latest.timestamp).toISOString(),
    },
  };
}

export async function scanManualOkx(batch: ManualOkxBatchRequest, options: ScanOptions = {}): Promise<ManualOkxScanResponse> {
  if (!parseBatchRequest(batch)) throw new TypeError('Invalid manual OKX batch request');
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const scanTimestamp = new Date(now()).toISOString();
  const stopWorkers = new AbortController();
  const timeoutSignal = AbortSignal.timeout(options.batchTimeoutMs ?? BATCH_TIMEOUT_MS);
  const signal = AbortSignal.any([timeoutSignal, stopWorkers.signal, ...(options.abortSignal ? [options.abortSignal] : [])]);
  const thresholds = {
    minPriceChangePercent: options.minPriceChangePercent ?? envThreshold('MANUAL_OKX_MIN_PRICE_CHANGE_PERCENT', 0.5),
    minVolumeRatio: options.minVolumeRatio ?? envThreshold('MANUAL_OKX_MIN_VOLUME_RATIO', 1.5),
    spotMinTurnover: options.spotMinTurnover ?? envThreshold('MANUAL_OKX_SPOT_MIN_TURNOVER_USDC', 500),
    xperpMinTurnoverUsd: options.xperpMinTurnoverUsd ?? envThreshold('MANUAL_OKX_XPERP_MIN_TURNOVER_USD', 500),
  };

  let instruments: MarketInstrument[];
  try {
    instruments = await discoverInstruments(batch.marketType, fetchImpl, signal);
  } catch (error) {
    if (signal.aborted || error instanceof BatchDeadlineExceeded) throw new BatchDeadlineExceeded();
    if (error instanceof OkxRateLimitExceeded) throw error;
    return {
      scanTimestamp,
      marketType: batch.marketType,
      scannedInstruments: 0,
      totalInstruments: 0,
      universeVersion: '',
      offset: batch.offset,
      nextOffset: null,
      batchComplete: false,
      signals: [],
      skippedInstruments: [],
      errors: [{ scope: 'discovery', message: error instanceof Error ? error.message : 'Instrument discovery failed' }],
    };
  }

  const totalInstruments = instruments.length;
  if (batch.offset > totalInstruments) throw new InvalidBatchOffset();
  const universeVersion = createHash('sha256').update(JSON.stringify(instruments.map((instrument) => instrument.instId))).digest('hex');
  instruments = instruments.slice(batch.offset, batch.offset + batch.limit);
  const endOffset = Math.min(batch.offset + instruments.length, totalInstruments);
  const result: ManualOkxScanResponse = {
    scanTimestamp,
    marketType: batch.marketType,
    scannedInstruments: 0,
    totalInstruments,
    universeVersion,
    offset: batch.offset,
    nextOffset: endOffset < totalInstruments ? endOffset : null,
    batchComplete: true,
    signals: [],
    skippedInstruments: [],
    errors: [],
  };
  let nextInstrument = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextInstrument++;
      const instrument = instruments[index];
      if (!instrument) return;
      result.scannedInstruments += 1;
      try {
        const rows = await okxGet<OkxCandle>('/api/v5/market/candles', {
          instId: instrument.instId,
          bar: '1m',
          limit: String(CANDLE_LIMIT),
        }, fetchImpl, signal);
        const analysis = analyzeCandles(instrument, parseCompletedCandles(rows, instrument.marketType), thresholds);
        if (analysis.signal) result.signals.push(analysis.signal);
        if (analysis.skipped) result.skippedInstruments.push({ instrument: instrument.instId, reason: analysis.skipped });
      } catch (error) {
        if (error instanceof OkxRateLimitExceeded) {
          stopWorkers.abort();
          throw error;
        }
        if (signal.aborted || error instanceof BatchDeadlineExceeded) throw new BatchDeadlineExceeded();
        result.errors.push({
          scope: 'instrument',
          instrument: instrument.instId,
          message: error instanceof Error ? error.message : 'Candle request failed',
        });
      }
    }
  };

  const workers = await Promise.allSettled(Array.from({ length: Math.min(5, instruments.length) }, () => worker()));
  const failure = workers.find((worker) => worker.status === 'rejected' && worker.reason instanceof OkxRateLimitExceeded) ??
    workers.find((worker) => worker.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  if (signal.aborted) throw new BatchDeadlineExceeded();
  result.signals.sort((a, b) => Math.abs(b.priceChangePercent) - Math.abs(a.priceChangePercent));
  return result;
}
