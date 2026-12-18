import type { OkxInstrument, OkxTrade, OkxWsMessage } from './okx.types.js';
import { logger } from '../../shared/utils/logger.js';

const WS_URL = 'wss://wseea.okx.com/ws/v5/public';

type MessageHandler = (channel: string, data: unknown[]) => void;

export type OkxWsSystemEventType =
  | 'subscriptions_prepared'
  | 'connected'
  | 'closed'
  | 'error'
  | 'reconnect_scheduled';

export interface OkxWsSystemEvent {
  type: OkxWsSystemEventType;
  message: string;
  details?: Record<string, unknown>;
}

export class OkxPublicWs {
  private socket?: WebSocket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private stopped = false;
  private readonly subscriptions: Array<{ channel: string; instId: string }> = [];
  private readonly contractSizes = new Map<string, number>();
  private lastDiagnosticsAt = 0;
  private receivedMessages = 0;
  private receivedTradeRows = 0;

  constructor(
    private readonly onData: MessageHandler,
    private readonly onSystemEvent?: (event: OkxWsSystemEvent) => void
  ) {}

  connect(instruments: OkxInstrument[]): void {
    this.stopped = false;
    this.subscriptions.length = 0;
    this.contractSizes.clear();
    for (const instrument of instruments) {
      if (instrument.ruleType === 'xperp') {
        this.contractSizes.set(instrument.instId, Number(instrument.ctVal) * Number(instrument.ctMult));
      }
      this.subscriptions.push(
        { channel: 'tickers', instId: instrument.instId },
        { channel: 'trades', instId: instrument.instId }
      );
    }
    logger.info('OKX WS preparing subscriptions', {
      instruments: instruments.length,
      channels: this.subscriptions.length
    });
    this.onSystemEvent?.({
      type: 'subscriptions_prepared',
      message: `Prepared ${this.subscriptions.length} subscriptions for ${instruments.length} instruments`,
      details: { instruments: instruments.length, channels: this.subscriptions.length }
    });
    this.open();
  }

  close(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.socket?.close();
  }

  private open(): void {
    if (this.stopped) return;
    const socket = new WebSocket(WS_URL);
    this.socket = socket;

    socket.onopen = () => {
      logger.info('OKX WS connected', { url: WS_URL, subscriptions: this.subscriptions.length });
      this.onSystemEvent?.({
        type: 'connected',
        message: 'WebSocket connected',
        details: { url: WS_URL, subscriptions: this.subscriptions.length }
      });
      // Keep requests small; OKX limits subscription operations per connection.
      const chunkSize = 50;
      for (let i = 0; i < this.subscriptions.length; i += chunkSize) {
        socket.send(JSON.stringify({
          op: 'subscribe',
          args: this.subscriptions.slice(i, i + chunkSize)
        }));
      }
      this.heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send('ping');
      }, 25_000);
    };

    socket.onmessage = (event: { data: unknown }) => {
      if (event.data === 'pong') return;
      try {
        this.receivedMessages += 1;
        const message = JSON.parse(String(event.data)) as OkxWsMessage<OkxTrade>;
        if (message.arg?.channel && message.data) {
          if (message.arg.channel === 'trades') {
            this.receivedTradeRows += message.data.length;
            const contractSize = this.contractSizes.get(message.arg.instId ?? '');
            if (contractSize !== undefined) {
              message.data = message.data.map((trade) => ({
                ...trade,
                marketType: 'UM_XPERP',
                sz: String(Number(trade.sz) * contractSize)
              }));
            } else {
              message.data = message.data.map((trade) => ({ ...trade, marketType: 'SPOT' }));
            }
          }
          this.onData(message.arg.channel, message.data);
          this.logDiagnostics();
        }
      } catch {
        // Ignore malformed POC messages.
      }
    };

    socket.onclose = () => {
      logger.warn('OKX WS closed, scheduling reconnect');
      this.onSystemEvent?.({
        type: 'closed',
        message: 'WebSocket disconnected, reconnect scheduled'
      });
      this.scheduleReconnect();
    };
    socket.onerror = () => {
      logger.warn('OKX WS error, closing socket');
      this.onSystemEvent?.({
        type: 'error',
        message: 'WebSocket error, closing connection'
      });
      socket.close();
    };
  }

  private scheduleReconnect(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.stopped) return;
    this.onSystemEvent?.({
      type: 'reconnect_scheduled',
      message: 'Reconnect in 2 seconds',
      details: { delayMs: 2000 }
    });
    this.reconnectTimer = setTimeout(() => this.open(), 2_000);
  }

  private logDiagnostics(): void {
    const now = Date.now();
    if (now - this.lastDiagnosticsAt < 15_000) return;
    this.lastDiagnosticsAt = now;
    logger.info('OKX WS flow diagnostics', {
      receivedMessages: this.receivedMessages,
      receivedTradeRows: this.receivedTradeRows
    });
  }
}
