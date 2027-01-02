# Dashboard over Tailscale (owner decision of 2 January 2027)

The owner chose Tailscale to reach the dashboard without ngrok's free-plan "Visit Site" warning. The dashboard is then reachable only from the owner's own devices on their tailnet: it is not on the public internet. There's no Google sign-in every hour, and pages refresh every 30 seconds as on the Mac itself.

## How it works

- **Tailscale Serve** on the Mac, tailnet only (never Funnel), terminates HTTPS at `https://<mac>.<tailnet>.ts.net/`. It proxies to `http://127.0.0.1:3401` and adds `Tailscale-User-Login`, removing any copy a client sent.
- **`scripts/tailscale-dashboard.mjs`** (launchd `com.edgelab.signals.tailscale-gateway`) listens on 127.0.0.1:3401.
  - It accepts a request only when `Tailscale-User-Login` occurs once and equals the private `ownerLogin`.
  - It then applies the same gateway as the ngrok route: the page allowlist, GET/HEAD only, no prefetch, rate limits, and private no-store responses.
  - It has no reader route.
- **Private config:** `.local/dashboard-tailscale/gateway.json` (0600, in a 0700 folder):

  ```json
  { "version": "tailscale-gateway/1", "hostname": "<mac>.<tailnet>.ts.net", "ownerLogin": "<owner login, lower case; an email or a GitHub-style name@github>" }
  ```
- **Unchanged:** the dashboard on 127.0.0.1:3000. The ngrok route and its reader feed for the cloud session stay as they are, and can be retired later.

## Owner steps (they need the owner's password and sign-in)

1. On the Mac, install Tailscale (the Mac App Store app or the standalone package from tailscale.com) and sign in.
2. On the phone, install Tailscale and sign in with the same account.
3. In the Tailscale admin console, keep MagicDNS on and enable HTTPS certificates. `tailscale serve` prints the link if they are off.

## Then (done from the Signals session)

1. Write the private config with the Mac's ts.net name (`tailscale status --json`, `Self.DNSName`) and the owner's login.
2. Install and start the gateway LaunchAgent from a sealed release.
3. Run `tailscale serve --bg --https=443 http://127.0.0.1:3401`. The configuration persists in Tailscale; `tailscale serve status` shows it, and `tailscale serve reset` removes it.
4. Check:
   - the owner's phone loads every tab with no warning page;
   - a request without the identity header is refused;
   - `tailscale funnel status` shows nothing public.
