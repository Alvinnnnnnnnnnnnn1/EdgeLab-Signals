# EdgeLab Signals

NBA player-prop research and recommendation system. It forecasts player points, rebounds, assists and made threes, compares those forecasts with real bookmaker prices, issues qualifying recommendations by Telegram, and grades every issued recommendation against official final statistics. It never places bets.

**Start here: [docs/current-state.md](docs/current-state.md).** It describes what runs today, the main line of development and where the older per-release documents fit.

Requires **Node 24** (`node:sqlite` features used by the storage layer are not in Node 22).

```sh
npm ci
npm run verify        # typecheck, full test suite, production build
npm run dev           # loopback dashboard at http://127.0.0.1:3000
```

Other entry points (all read `.env.local` when present; network acquisition and real delivery stay off unless private configuration enables them):

```sh
npm run audit          # local status, no source requests
npm run signals -- help
npm run research -- audit
npm run reliability    # research reliability tools
npm run intelligence   # research intelligence CLI
npm run multi          # multi-bookmaker tools
```

Dashboard routes: `/` overview, `/opportunities`, `/performance`, `/ledger`, `/models`, `/shadow-models`, `/research-history`, `/v16`, `/status`. `/watch` is retired and returns 404.

The dashboard is loopback-only by default. Remote access goes only through the owner-authenticated gateway described in [docs/dashboard-ngrok.md](docs/dashboard-ngrok.md). Never expose the SQLite dashboard directly.

Private configuration, secrets and data (`.local`, `.env*`, `config/local.json`) stay out of Git. See [AGENTS.md](AGENTS.md) for the project rules.
