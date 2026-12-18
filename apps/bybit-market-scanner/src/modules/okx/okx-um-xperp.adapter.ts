import type { AppConfig } from '../../config/config.js';
import type { OkxInstrument } from './okx.types.js';
import { BaseOkxMarketAdapter } from './okx-market.adapter.js';

export class OkxUmXPerpAdapter extends BaseOkxMarketAdapter {
  readonly marketType = 'UM_XPERP' as const;
  protected readonly instType = 'FUTURES' as const;
  protected readonly isXPerp = true;

  constructor(config: AppConfig) {
    super(config);
  }

  protected isSupported(instrument: OkxInstrument): boolean {
    return (
      instrument.instType === 'FUTURES' &&
      instrument.state === 'live' &&
      instrument.ruleType === 'xperp' &&
      instrument.settleCcy === 'USD' &&
      instrument.ctType === 'linear' &&
      Boolean(instrument.instFamily?.endsWith('-USD_UM_XPERP')) &&
      instrument.ctValCcy === instrument.instFamily?.split('-')[0] &&
      Number.isFinite(Number(instrument.ctVal)) &&
      Number(instrument.ctVal) > 0 &&
      Number.isFinite(Number(instrument.ctMult || '1')) &&
      Number(instrument.ctMult || '1') > 0
    );
  }
}
