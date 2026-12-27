# Telegram bet alerts

Audit and redesign of 27 December 2026 (owner request): "clear alert, odds, team/the bet, bookie, very short blurb to why". Live issuance is still **paused**. Nothing here sends a message, and nothing was sent while building it.

## The alert

There is one alert format for every bet (`src/delivery/alert.ts`, `edgelab-alert/1`), one message per bet:

```
🏀 BET · Agreement
Nikola Jokić (Nuggets) — OVER 11.5 Rebounds
Nuggets @ Jazz · Mon 28 Dec, 1:00pm
Sportsbet @ 1.91 · stake $35
💡 Both models agree · projects 13.2 reb (last 10: 12.4) · 61% to win, 52% needed
```

| Line | What it says |
|---|---|
| 1 | That this is a bet, and which strategy issued it |
| 2 | The player, the player's team and the bet. An alternate half-line over reads `12+`; other lines are exact |
| 3 | The game (away @ home) and the tip-off in Melbourne time |
| 4 | The bookmaker by name, the price and the stake: the Aggressive stake under the daily limit |
| 5 | Why, in one line: the strategy's reason, the projection when its lineage matches, and the win chance against the chance the price needs |

Unknown values are left out, never invented. Every text field is HTML-escaped. The format's only markup is its own bold tags.

The Standouts tab shows each standout's latest bet as this alert.

## What the audit found, and what changed

| Found | Change |
|---|---|
| Three different bet formats: the M2 "NBA Signal" card, a four-field plain card and an old fallback list | One format for all of them |
| The last real alert (21 Dec) showed the bookmaker as `dabble_au`, gave no player team, and ended with a 64-character reference | Bookmaker names for every feed key; the player's team; no reference codes (IDs stay in the records) |
| Several picks from one game were batched into one long message | One message per bet |
| Bold text depended on guessing from the header text which messages were HTML | Bet alerts are always HTML; warnings are always plain text |
| The BlueBubbles iMessage relay: a second channel, never used in production | Removed (`verify-relay`, the relay adapter and its worker branch) |
| A Telegram "canary" test-send command | Removed: test sends are not allowed (AGENTS.md) |
| A daily "NBA Research" digest ("Qualified opportunities: 0") in the bet chat | Removed |
| Operational warnings with job hashes and boilerplate | Shortened to two lines: what was missed and why ("no bet") |
| A legacy "qualified signal" Telegram path, never enabled | Removed |
| Telegram verification lasts 30 days, and sends since 26 Dec were refused as "unverified", so it has lapsed | Re-verify before going live (checklist step 3) |

**Kept:**
- every past record and outbox row;
- the allowlisted private-chat check;
- protected content;
- the Melbourne quiet hours (23:00–07:00) at the final send;
- the live pause;
- no blind resend after an uncertain send;
- the redaction of credentials from errors.

**Config:** the retired `telegram.qualifiedEnabled` and `bluebubbles` keys stay in the config schema only so existing configs still parse. Both are ignored.

## How going live will work

`src/delivery/live-alerts.ts` (`edgelab-live-alerts/1`) sends the bets of **one** promoted Strategy Lab strategy. It is built and tested, but **off**, and nothing calls it on a schedule yet.

A bet is alerted only when **all** of these hold:
1. **Owner approval file:** `.local/live-approval.json` (`owner-live-approval/1`) names the strategy, the approval time, a daily limit of at most $500, and the review evidence. Without it, nothing is sent.
2. **Live issuance is not paused.**
3. **Switch on:** `telegram.liveAlertsEnabled` is true. It is false by default.
4. **Telegram verified:** the chat was verified in the last 30 days.
5. **Outside quiet hours:** it is not 23:00–07:00 in Melbourne at the moment of sending.
6. **The pick qualifies:** it was registered in the last 30 minutes, its game starts more than 5 minutes later, and it has an Aggressive stake. A pick skipped because the day's limit was used is never alerted.

Each bet is alerted at most once (its evaluation ID is the key). Alert records are append-only.

## Go-live checklist (owner approval needed for steps 1, 2 and 4)

1. **The review:** the strategy passes its §4 review at 250 graded bets under `docs/forecasting-review/preregistrations/strategy-lab.md`, and the owner approves going live.
2. **Approval and resume:** write the approval file. The owner approves resuming live issuance (the pause file comes off the markets service).
3. **Verify the chat:** the owner runs `npm run signals -- verify-telegram`. It reads the bot and the chat only; it sends nothing.
4. **Switch on:** set `telegram.liveAlertsEnabled` and deploy the small change that calls `enqueueLiveAlerts` and `dispatchLiveAlerts` after each Lab check. Deploy it with the usual guarded procedure.
5. **Watch the first slate:** the first real alert is the first live bet. There is no test message.
