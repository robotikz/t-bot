import { afterEach, describe, expect, it, vi } from 'vitest';
import { OkxPocService } from '../src/modules/okx/okx-poc.service.js';

describe('OKX activity detection configuration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reports the effective settings used by the detector', () => {
    vi.stubEnv('OKX_POC_MIN_PRICE_CHANGE_PERCENT', '0.7');
    vi.stubEnv('OKX_POC_MIN_VOLUME_RATIO', '2');
    vi.stubEnv('OKX_POC_MIN_TURNOVER', '-10');
    vi.stubEnv('OKX_POC_MIN_TRADE_COUNT', '6');
    vi.stubEnv('OKX_POC_BASELINE_SAMPLES', '25');
    vi.stubEnv('OKX_POC_SIGNAL_COOLDOWN_MS', '30000');

    expect(new OkxPocService().getActivity().detection).toEqual({
      windowSeconds: 5,
      windowsSeconds: [5, 15, 60],
      minPriceChangePercent: 0.7,
      minVolumeRatio: 2,
      minTurnover: 0,
      minTradeCount: 6,
      baselineSamples: 25,
      cooldownMs: 30000,
    });
  });
});
