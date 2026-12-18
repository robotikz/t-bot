import type { OkxInstrument, OkxMarketType } from './okx.types.js';

const REST_BASE = 'https://eea.okx.com';

interface OkxResponse<T> {
  code: string;
  msg: string;
  data: T[];
}

export class OkxClient {
  async getWatchedInstruments(): Promise<OkxInstrument[]> {
    const [spot, futures] = await Promise.all([
      this.getInstruments('SPOT'),
      this.getInstruments('FUTURES')
    ]);

    return [
      ...spot.filter((item) =>
        item.instType === 'SPOT' && item.state === 'live' && item.quoteCcy === 'USDC'
      ),
      ...futures.filter((item) =>
        item.instType === 'FUTURES' && item.state === 'live' &&
        item.ruleType === 'xperp' && item.settleCcy === 'USD' &&
        item.ctType === 'linear' && item.instFamily?.endsWith('-USD_UM_XPERP') &&
        Number.isFinite(Number(item.ctVal)) && Number(item.ctVal) > 0 &&
        Number.isFinite(Number(item.ctMult)) && Number(item.ctMult) > 0 &&
        item.ctValCcy === item.instFamily?.split('-')[0]
      )
    ];
  }

  private async getInstruments(type: OkxMarketType): Promise<OkxInstrument[]> {
    const url = new URL('/api/v5/public/instruments', REST_BASE);
    url.searchParams.set('instType', type);

    const response = await fetch(url);
    if (!response.ok) throw new Error(`OKX ${type} instruments HTTP ${response.status}`);

    const body = await response.json() as OkxResponse<OkxInstrument>;
    if (body.code !== '0') throw new Error(`OKX API ${body.code}: ${body.msg}`);
    return body.data;
  }
}
