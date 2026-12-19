import { onRequest } from 'firebase-functions/v2/https';
import { BatchDeadlineExceeded, InvalidBatchOffset, MAX_BATCH_SIZE, OkxRateLimitExceeded, parseBatchRequest, scanManualOkx } from './manual-okx-scan.js';

let scanInProgress = false;

export const manualOkxScan = onRequest(
  {
    region: 'europe-west2',
    timeoutSeconds: 540,
    memory: '512MiB',
    maxInstances: 1,
  },
  async (request, response) => {
    if (request.method !== 'POST') {
      response.set('Allow', 'POST').status(405).json({ error: 'Method not allowed; use POST.' });
      return;
    }
    const batch = parseBatchRequest(request.body);
    if (!batch) {
      response.status(400).json({ error: `marketType must be SPOT or UM_XPERP, offset a non-negative safe integer, and limit an integer from 1 to ${MAX_BATCH_SIZE}.` });
      return;
    }
    if (scanInProgress) {
      response.status(409).json({ error: 'A manual OKX scan is already in progress.' });
      return;
    }

    scanInProgress = true;
    const abort = new AbortController();
    const onClose = () => { if (!response.writableFinished) abort.abort(); };
    response.once('close', onClose);
    try {
      const result = await scanManualOkx(batch, { abortSignal: abort.signal });
      if (result.errors.some((error) => error.scope === 'discovery')) {
        response.status(502).json(result);
        return;
      }
      response.status(200).json(result);
    } catch (error) {
      if (abort.signal.aborted) return;
      const status = error instanceof InvalidBatchOffset ? 416 :
        error instanceof BatchDeadlineExceeded || error instanceof OkxRateLimitExceeded ? 503 : 500;
      response.status(status).json({
        scanTimestamp: new Date().toISOString(),
        marketType: batch.marketType,
        scannedInstruments: 0,
        totalInstruments: 0,
        universeVersion: '',
        offset: batch.offset,
        nextOffset: null,
        batchComplete: false,
        signals: [],
        skippedInstruments: [],
        errors: [{
          scope: 'discovery',
          message: error instanceof Error ? error.message : 'Manual OKX scan failed',
        }],
      });
    } finally {
      response.off('close', onClose);
      scanInProgress = false;
    }
  },
);
