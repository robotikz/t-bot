import type { AppConfig } from '../../config/config.js';
import type { OkxInstrument } from './okx.types.js';
import { BaseOkxMarketAdapter } from './okx-market.adapter.js';

export class OkxSpotAdapter extends BaseOkxMarketAdapter {
  readonly marketType = 'SPOT' as const;
  protected readonly instType = 'SPOT' as const;
  protected readonly isXPerp = false;

  constructor(config: AppConfig) {
    super(config);
  }

  protected isSupported(instrument: OkxInstrument): boolean {
    return instrument.instType === 'SPOT' && instrument.state === 'live' && instrument.quoteCcy === 'USDC';
  }
}
