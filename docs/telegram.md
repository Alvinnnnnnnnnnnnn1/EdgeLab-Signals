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
- the Melbourne quiet hours (23:00–07:00; live bet alerts 00:00–07:00) at the final send;
- the live pause for M2;
- no blind resend after an uncertain send;
- the redaction of credentials from errors.

**Config:** the retired `telegram.qualifiedEnabled` and `bluebubbles` keys stay in the config schema only so existing configs still parse. Both are ignored.

## Live: Agreement from the 31 December 2026 slate (owner decision of 29 Dec 2026)

The live-alerts service (`src/delivery/live-service.ts`, launched by `scripts/live-alerts-service.mjs` as `com.edgelab.signals.live-alerts`) runs `src/delivery/live-alerts.ts` (`edgelab-live-alerts/2`) once a minute, and within about five seconds of the approved strategy recording a new pick. Every five seconds it reads a small fingerprint of the strategy's recent picks (their count and newest time), so several picks registered at the same instant are all noticed. It reads the Lab journal and the signals database read-only. Its own records are in `.local/live/live-alerts.sqlite` (append-only), and the Live tab shows them.

Owner amendments in the approval file narrow the live strategy from their recorded time without restarting the live record (their `amendments` are not part of the approval hash). The first, of 2 Jan 2027, caps live odds at 2.00: a pick above the cap is recorded as skipped with text `ODDS_ABOVE_LIVE_CAP:2` and is not alerted. The latest amendment in force sets the limit, and `maxOdds: null` means no limit: the owner lifted the cap again later on 2 Jan 2027 with a second amendment, keeping the first.

A bet is alerted only when **all** of these hold:
1. **Owner approval file:** `.local/live-approval.json` (`owner-live-approval/2`) names the strategy, the first slate, the bankroll, a daily limit of at most $500 and the stop-loss. Without it, nothing is sent.
2. **Switch on:** the service runs with `EDGELAB_LIVE_ALERTS=on`, and the network is on. Nothing else sets it. The M2 live pause still stops M2 sends, but not these alerts.
3. **Telegram verified:** the chat was verified in the last 30 days.
4. **Above the stop-loss:** the settled live balance is above 85% of the bankroll ($4,250). At or below it, alerting stops, one notice is sent, and only a new owner approval resumes it.
5. **Outside live quiet hours:** it is not 00:00–07:00 in Melbourne at the moment of sending, so the 23:00 check alerts. Other messages keep 23:00–07:00.
6. **The pick qualifies:** it is the approved strategy's pick from the first slate on, registered in the last 30 minutes, with its game more than 5 minutes away.

**Stake:** the Aggressive earned rule on the live bankroll (its multiplier is earned from the live record, 1× until 30 live bets), under the A$500 daily limit, best value first within a check. A bet the limit cannot fit is recorded as skipped and never alerted. The stake is fixed when queued and shown in the alert. A queued bet not sent within 30 minutes, or by 5 minutes before tip, is expired and never sent late.

Each bet is alerted at most once. The live record is what was alerted, at the alerted price and stake. There are no bookmaker links, execution or stake controls.

## Owner steps

1. **Verify the chat:** the owner runs `npm run signals -- verify-telegram`. It reads the bot and the chat only; it sends nothing.
2. **Deploy:** the approval file, the new launchd service and the `/live` gateway page go in with the guarded procedure.
3. **Watch the first slate (31 Dec):** the first real alert is the first live bet. There is no test message.
