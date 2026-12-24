# Read-only spot-grid opportunities

`GET /api/spot-grid/opportunities` accepts `exchange=OKX|BYBIT` (default OKX), `quoteCoin` (default USDC for OKX, USDT for Bybit), `timeframe=15m`, `minTurnover` (0 to 10^15, default 0) and `limit` (integer 1–500, default 100). OKX supports USDC spot only. Turnover is in the quote asset. The response includes `generatedAt` (ISO response generation time), `opportunities`, `total` successfully assessed before limiting, `count` returned, `unresolvedSymbols` (objects with `symbol`, `reasonCode`, and optional `detail`), and response-level `warnings`. Clients expecting `timestamp` must adapt to `generatedAt`. Every width category remains eligible. The score is a status-priority ordering (100 for READY_TO_LAUNCH, then 85, 70, 55, 40, 25 for WAIT_LOW_ZONE, WAIT_RANGE, RANGE_INVALID, DOWNSIDE_RISK, UP_BREAKOUT); ties use turnover and symbol. It is not a forecast or investment recommendation.

Optional server environment variables: `SPOT_GRID_BUY_FEE_RATE` and `SPOT_GRID_SELL_FEE_RATE` are fractions in [0,1), `SPOT_GRID_GRID_COUNT` is an integer 1–10000, and `SPOT_GRID_QUOTE_PER_GRID` is positive and at most 10^15. Missing fees or grid count leave the estimate UNKNOWN. No exchange order minimum is inferred. Invalid server configuration fails the request.

Range references are fixed at their first valid assessment, including for wick breaches, closes, price crossings and reentries. `rangeState.version` and `asOf` identify that reference; ticker transitions are retained separately. Completed candle revisions cannot erase previously observed data. A ticker or candle downside breach remains unresolved until a strictly later observed in-range ticker or candle; an above-range price alone cannot clear it. A 15m gap or stale feed normally causes WAIT_RANGE, but must not hide DOWNSIDE_RISK or an observed RANGE_INVALID. Missing or stale 5m context produces warnings. The Bybit adapter's ticker timestamp is generated locally, so it is reported as unknown and Bybit assessments wait rather than claiming readiness. OKX ticker timestamps come from the exchange. Candle timestamps in the response are interval close times.

Candle requests use a bounded pool and scans are serialized within an instance. An upstream rate limit or other systemic failure fails the response and stops scheduling additional candle requests once detected; already in-flight requests cannot be cancelled. There is no cross-instance or client-facing rate limiter.

Snapshots are bounded to seven days, held only in process memory, and not shared across instances. Expiration or an unrecoverable observation gap explicitly invalidates the snapshot and requires a process restart to re-establish it. A restart loses all snapshots and may select a new range even during an existing breakout; first assessment cannot reconstruct a range that rolled away before the process observed it. Do not rely on this endpoint for automated execution. Only public spot market data is used; there is no order placement.

## Non-invasive calibration replay

The Spot Grid module includes a **read-only** calibration and replay report tool:

- Entry point: [src/modules/spot-grid/calibration/run-calibration.ts](src/modules/spot-grid/calibration/run-calibration.ts)
- Core module: [src/modules/spot-grid/calibration/index.ts](src/modules/spot-grid/calibration/index.ts)

Run with:

```bash
pnpm exec tsx src/modules/spot-grid/calibration/run-calibration.ts \
	--input <dataset-path> \
	--output <report-dir>
```

Defaults:

- Input: `data/backtest/candles`
- Output: `data/backtest/reports/spot-grid-calibration`

If no compatible archived dataset is found, the tool writes an import-format guide (`spot-grid-calibration-import-format.md`) and does **not** fabricate data.

### Supported dataset formats

1. Manifest JSON (`spot-grid-calibration-v1`) with instruments and both `candles15m` and `candles5m`.
2. Directory of per-symbol JSON files with existing candle-cache style objects (`SYMBOL_15m.json`, `SYMBOL_5m.json`) where source includes `okx` and symbol is a USDC spot instrument.

### Replay constraints

- Completed candles only.
- 15m primary assessment with 5m context.
- Strict chronological replay (no look-ahead bias).
- Future candles are used only for outcome evaluation at fixed horizons (1h, 4h, 12h, 24h).
- No threshold optimization, no bot/order execution, and no persistence.
