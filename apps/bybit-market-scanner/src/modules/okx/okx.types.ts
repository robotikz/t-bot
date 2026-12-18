export type OkxMarketType = 'SPOT' | 'SWAP' | 'FUTURES';

export interface OkxInstrument {
  instId: string;
  instType: OkxMarketType;
  baseCcy?: string;
  quoteCcy?: string;
  settleCcy?: string;
  tradeQuoteCcyList?: string[];
  instFamily?: string;
  ruleType?: string;
  ctType?: string;
  ctVal?: string;
  ctValCcy?: string;
  ctMult?: string;
  tickSz: string;
  lotSz: string;
  minSz: string;
  state: string;
}

export interface OkxTrade {
  marketType?: 'SPOT' | 'UM_XPERP';
  instId: string;
  tradeId: string;
  px: string;
  sz: string;
  side: 'buy' | 'sell';
  ts: string;
}

export interface OkxWsMessage<T> {
  arg?: { channel?: string; instId?: string };
  data?: T[];
  event?: string;
  code?: string;
  msg?: string;
}
