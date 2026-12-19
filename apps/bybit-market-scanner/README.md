# Bybit Market Scanner (MVP Backend)

Fastify + TypeScript backend for scanning Bybit spot markets by quote coin and ranking grid-trading candidates.

## Features

- Fastify HTTP API (no DB, no NestJS)
- Bybit v5 public market endpoints
- Configurable Bybit API base URL (`BYBIT_API_BASE_URL`, defaults to `https://api.bybit.eu`)
- Market data normalization and validation
- Analysis engine:
  - range
  - volatility
  - trend (EMA20/EMA50)
  - support/resistance (swing clustering)
- Scanner engine combining 15m + 1h analysis
- Unit + integration tests with mocked Bybit responses

## API

- `GET /api/health`
- `GET /api/markets?quoteCoin=USDT`
- `GET /api/scanner?timeframe=15m|1h&secondaryTimeframe=15m|1h&limit=100..200&minTurnover=<number>`
- `GET /api/okx/scalping-signals?marketType=SPOT|UM_XPERP`
- `GET /api/okx/signals?marketType=SPOT|UM_XPERP` (existing PUMP/DUMP mode)

## Setup

1. Install dependencies
   - `npm install`
2. Optional environment setup
   - copy `.env.example` to `.env` and adjust values
3. Start dev server
   - `npm run dev`

## Scripts

- `npm run dev` – run with watch mode
- `npm run build` – compile TypeScript
- `npm run start` – run compiled app
- `npm run test` – run test suite
- `npm run lint` – run ESLint

## Notes

- Scanner uses only Bybit public endpoints.
- Request retries and short in-memory caching are enabled in the Bybit client.
- Market/ticker/candle cache TTL and scanner thresholds are configurable via environment variables.

## Telegram Notifications

- Enable with `TELEGRAM_ENABLED=true` and set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in your `.env`.
- Messages are sent only for state transitions (e.g., `READY -> WATCH`, `WATCH -> READY`, `READY -> NO_TRADE`).
- Telegram is optional; when disabled monitoring continues and `ConsoleNotifier` remains the fallback.
- The notifier uses the Telegram Bot API `sendMessage` endpoint and respects `TELEGRAM_TIMEOUT_MS`.

## OKX Scalping Mode

- Scalping is separate from the existing PUMP/DUMP detector and uses the existing OKX ticker/trade feed. It does not place orders.
- `GET /api/okx/scalping-signals` returns recent signals isolated by `marketType`. Spot signals are BUY-only; USD UM X-Perps may be LONG or SHORT.
- Levels default to WATCH 40–54, SETUP 55–74, and CONFIRMED 75–100. Configurable weights default to relative volume 20, delta 20, CVD 15, momentum 15, EMA 10, VWAP 10, and sweep 10. Available indicator weights are normalized; missing indicators reduce displayed data coverage rather than counting as zero.
- Defaults: minimum relative volume 1.15×; minimum 15-second price change 0.03%; at least 3 trades per closed 5-second activity bucket; 24-hour turnover at least 100,000; maximum spread 0.2%; 25-second signal cooldown; ticker freshness 10 seconds.
- Override `SCALPING_*` values in `.env`; `.env.example` lists weights, score thresholds, liquidity, cooldown, and Telegram controls. Telegram minimum level defaults to SETUP and can be WATCH, SETUP, or CONFIRMED. Notifications are suppressed for same/lower levels during the per-direction Telegram cooldown; upgrades may notify.
- EMA needs 20 observed closed minute bars; sweep needs six observed closed minute bars; CVD acceleration needs two minutes of observed trade history. Missing history leaves those indicators uncovered. The 5-second/15-second price context is derived from observed trades, not fabricated candles. UM X-Perp turnover is estimated from exchange volume and price and is explicitly marked estimated.
- These are intraday screening signals, not calibrated probabilities or executable trade instructions. No order endpoints are used.
