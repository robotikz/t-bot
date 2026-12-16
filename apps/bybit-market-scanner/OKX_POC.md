# OKX EEA POC

Enable with `OKX_POC_ENABLED=true` in the scanner environment.

- REST: `https://eea.okx.com`
- Public WebSocket: `wss://wseea.okx.com/ws/v5/public`
- Discovers live USDC Spot instruments and USDC-settled perpetual swaps.
- Subscribes to public `tickers` and `trades` channels.
- Logs Volume Explosion / Buy Pressure / Sell Pressure events.

Requires Node.js 22+ for the built-in WebSocket client. No API key is used.
This is a POC: volume baselines warm up from live 15-second buckets and are not persisted.
