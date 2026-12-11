# BenjiWorks (consolidated)

Holiday shopping guide + 25 paid API services (x402, USDC on Base
mainnet) in one Node/Express service. Migrated off Vercel Dec 11, 2026
after the team hit Vercel's fair-use block; formerly 11 separate
Vercel apps, now mounted unchanged under `apps/` behind one entry
server (`server.mjs`) with aggregated discovery docs
(`/.well-known/x402.json`, `/openapi.json`, `/.well-known/agent-card.json`).

- Guide: `/`, `/deals`, `/delivery-cutoffs`, `/return-deadlines`,
  `/store-hours`, `/crypto-year-end`, `/market-year-end`
- Paid routes: `POST /api/*` — unpaid requests return HTTP 402 with a
  `Payment-Required` header (x402 v2, exact scheme, eip155:8453).
- Health: `/health`

Run: `npm install && npm start` (listens on `$PORT`, default 10000).
`BASE_URL` env sets the public origin used in discovery docs.
Deploy: `render.yaml` Blueprint, one free web service.
