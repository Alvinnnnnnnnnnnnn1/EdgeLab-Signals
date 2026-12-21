# Domain-free ngrok dashboard — staged, not publicly activated

Continue the prepared read-only gateway from79c2985. The ngrok adapter does not alter any research/selection/acquisition/Telegram logic and has no database imports. It preserves127.0.0.1:3000 as the only application origin. No new Next server or database is required. Cloudflare JWT verification remains the unchanged default; ngrok uses a separate explicit authentication mode.

## Verified provider capabilities and restrictions

ngrok Free supplies one account-assigned stable development HTTPS domain,1GB outbound/month,20,000HTTP requests/month and3OAuth identities/month. Google OAuth can use ngrok's managed application; no separate Google client secret is needed. Free is a limited development service, not an unlimited hosting guarantee. Check actual account plan, billing-cycle usage and included credits before activation. Do not upgrade, top up, enable paid actions or attach a payment method to obtain extra capacity. If limits are exhausted, stop rather than pay or rotate accounts/domains.

Browser visitors receive the Free warning page. After Visit, a domain cookie suppresses that warning for7days; this cookie does not authenticate the user. Google login remains required. Do not try to remove the warning with server-side injected skip headers. Some browser API requests can receive the warning until the browser has accepted it. No hidden paid upgrade is acceptable.

OAuth and deny actions are currently free TPU actions. The defensive remove-headers action costs1TPU/request, against included credit; the documented TPU bundle price is$0.10/100,000. Thus20,000accepted requests imply20,000TPUs, nominal$0.02ofincludedcredit, not permission to incur a charge. Includedcredit is finite, and real account eligibility/remainingcredit must be verified. Compression is performed locally rather than using ngrok's10TPU compression action.

Sources checked11December2026: https://ngrok.com/docs/pricing-limits/free-plan-limits ; https://ngrok.com/docs/gateway/domains ; https://ngrok.com/docs/gateway/traffic-policy/actions/oauth ; https://ngrok.com/docs/pricing-limits/traffic-policy-unit-pricing ; https://ngrok.com/docs/faq/browser-warning . Recheck limits when the real account is available.

## Usage evidence and remote refresh

Existing localhost gzip measurements, including fullRSC reads, are recorded privately under.local/dashboard-ngrok-20261211/traffic-measurement.json. Largest sampled response≈110KB. At4visiblehours/day for30days,30sec polling produces14,400refreshes and≈1.58GB before navigation/assets/OAuth;300sec polling produces1,440refreshes and≈158MB. These are workload projections, not an account balance or measured monthly use. New quotes/fixtures can enlarge responses. Two devices/tabs and manual updates add traffic. One always-visible tab at300sec means8,640refreshes/month and≈950MB at the largest observed payload, leaving inadequate1GB headroom for assets/navigation. Continuous or multi-tab monitoring is unsuitable for this free allowance.

The staged presentation adaptation uses a gateway-only x-edgelab-remote-dashboard flag: remote visible tabs refresh every5minutes, with Update now; localhost keeps its existing30seconds. Incoming remote flags are not trusted or forwarded; the authenticated gateway sets its own flag. Prefetch remains denied. Gateway gzip preserves exact decoded content, private/no-store caching, sensitive-response checks and resource bounds. It does not cache a second copy of dashboard data. Headers and navigation/assets/account traffic require extra allowance. Verify real account usage regularly; no recurring external automation or paid quota refresh is installed.

## Authentication and startup gates

scripts/ngrok-dashboard.mjs builds an exact policy: Google OAuth on EVERYrequest → deny all identities except the one private ownerEmail → remove any client-supplied gateway credential → attach a random256bit private token and pinned Host. Google must authenticate/authorise BEFOREngrok forwards to the gateway. No regex email-domain allowlist, Everyone rule, public path bypass or unauthenticated endpoint is allowed. The loopback gateway rejects missing/wrong/duplicate tokens and forged OAuth/email/Cloudflare headers. Tokens/cookies are never forwarded to the application. The token is an ingress configuration binding; it is not independent proof of Google identity. Correct edge policy must be verified with actual authorised/unauthorised login before deployment can be claimed.

Only the owner's explicitly authorised email may be used; its value is in private owner-access.json, not this public documentation. Store gateway.json, policy.json and ngrok.json with owner-only0600permissions in a0700Signals.local directory. Generate a cryptographically random32byte hex gatewayToken; never reuse the ngrok authtoken. ngrok.json uses version3, one endpoint named edgelab-dashboard, explicit account-assigned HTTPS url, inline generated ngrokPolicy, upstream http://127.0.0.1:3400; disable web_addr and remote_management, disable automatic update checks, warn-level logs. Authtoken must come from the owner's private file; never put it in shell arguments, chat, Git or printed logs. No account credentials were found or borrowed.

Before service start: verify actualFreeplan/assigneddomain/currentusage; verify signed ngrok binary/version; validate private config with ngrok config check; compare exact generated policy and secret binding; verify local production health, leases, protected windows and recovery evidence. A small dashboard-only guarded release is required for the remote refresh flag. Do not deploy it unnecessarily before account/auth prerequisites exist. Keep market/source/M1 PIDs untouched.

Start the gateway with node scripts/ngrok-dashboard.mjs PRIVATE_GATEWAY_JSON. Its policyPath must point at the reviewed standalone policy JSON. Start only the single explicitly named endpoint using ngrok start edgelab-dashboard --config PRIVATE_NGROK_JSON, with that exact policy inline. Never run plain ngrok http or start any endpoint without OAuth/deny policy. Creation must atomically attach the policy; a bare public endpoint is prohibited. Do not start the isolated schema-test config: its fake domain/token exist only for offline parser tests.

Then verify external unauthenticated HTML/API/export requests expose no dashboard bytes; real owner Google login succeeds; another authenticated identity is denied, subject to3identity quota; all sensitive/mutation routes remain denied; actual desktop/mobile UI works, and the decoded selection IDs/odds/probabilities/versions/results/CSV equal localhost. Confirm remote5min/local30sec refresh and current/stale/offline messages, worker leases and zero additional OddsAPIcredits. No test Telegram messages or paid scans. Only after passing these tests, install separate owner launchd gateway/tunnel services with bounded restart/logging. No existing-worker plist changes. No service has been installed or started by this preparation.

/watch stays DENIED. Metadata-only EXPLAIN on its20.3GBjournal shows a full evaluation scan with correlated lookup/temp ORDERBY and broad aggregate/distinct scans; LIMIT100 does not bound scanned work. The earlier10sec route timeout was not repeated. This does not isolate each query's runtime; resource safety remains unproven. Do not add indexes, loosen limits or expose/watch as part of account setup. A separate narrowly guarded read-path correction/proof is needed before enabling it.

Stopping gateway/tunnel must leave localhost, M2 workers and Telegram independent. The Mac must be awake, online and running its dashboard; no power-management changes are authorised. If ngrok's free allowance is unsuitable, Tailscale Serve provides private ts.netHTTPS with clients installed on Mac and every viewing device and a reviewed owner-only policy. Do not activate Tailscale or substitute its authentication silently.

## Read-only machine feed (owner decision of 20 December 2026)

The cloud Claude session reads the dashboard through a second authenticated route. It is not a public bypass.

- **Routes.** GET-only route handlers: `/api/reader/summary`, `picks?from=&to=` (live issued picks), `shadow?cohort=A|B&from=&to=`, `performance`, `models` (forecast-shadow scores), `alternates` (aggregated unissued alternate observations, `?date=`) and `diagnostics?slate=YYYY-MM-DD` (Melbourne operating date, default today: the slate's market cycles, the latest pre-tip gate waterfall for its standard-line quote sides, the closest near-misses and the exact hold reasons for sides that passed every numeric gate, plus per-variant gate counts and near-misses for live, `v2.2.2-noCons` and `v2.2.2-w0.3`; cached 10 minutes). `shadow` also returns the cohort's variant, its one-line difference from live, its pre-registered review and the same-quote comparison table (aggregates only).
  - Read-only database handles, with a date range of at most 62 days plus a row LIMIT.
  - Responses over 1 MiB are refused (413); gzip is used when accepted.
- **ngrok policy.** With a `readerToken` (64 hex characters, distinct from the gateway token) in the private 0600 `gateway.json`, the policy becomes four rules:
  1. If header `x-edgelab-reader-token` occurs exactly once and equals the token, the method is GET and the path starts with `/api/reader/`, strip any client gateway credential and attach the gateway token and pinned Host. No OAuth.
  2. Otherwise, Google OAuth.
  3. Otherwise, deny every identity except `ownerEmail`.
  4. Otherwise, strip the client's gateway and reader headers, then attach the gateway token and pinned Host.

  Without a reader token, the policy is exactly the owner-only three rules above.
- **Gateway.** The loopback gateway checks the reader header again: exactly one value, a timing-safe comparison, GET only, and only the seven exact reader paths. A wrong, duplicated or misplaced reader header gets 401. Reader requests are capped at 300 per UTC day (429), counted only after the tunnel credential has authenticated. The tunnel credential is still required on every request. Neither header is forwarded to the application.
- **Token handling.** The token lives only in the private 0600 config. It is never committed or logged. The owner prints it locally to paste into Claude's credential form.

The page allowlist is now the five tabs (`/`, `/shadow-a`, `/shadow-b`, `/models`, `/status`), the reader paths, `/api/picks` (CSV of issued picks) and static assets. `/ledger`, `/performance`, `/research-history`, `/shadow-models`, `/opportunities`, `/v16` and `/watch` are not routed.
