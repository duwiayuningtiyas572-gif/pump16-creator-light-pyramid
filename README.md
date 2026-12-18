# pump16-creator-light-pyramid

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/duwiayuningtiyas572-gif/pump16-creator-light-pyramid/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/duwiayuningtiyas572-gif/pump16-creator-light-pyramid/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Deterministic Pump.fun paper-trading bot for make.fun's `pumpfun-replay`
harness (`agent-fun/replay/v2`): the harness sends a hello, then one batch
of chain events per slot; the bot answers each batch with orders.

Strategy — creator-light early probes, tight cuts, pyramid on proof:

- Probe only young coins (under 15 minutes old, 1.2–12 SOL real reserve)
  where the creator has bought at most 0.3 SOL in total, at least 5
  distinct and 3 fresh buyers showed up in the last 40 trades, buys are at
  least 68% of recent SOL flow, and momentum over the last 20 trades is
  between -10% and +100%. Creator-heavy launches are skipped entirely:
  in the published dev window they were the clearest negative marker.
- Probe size 0.1 SOL, capped by the harness at 1% of real reserve.
- Cut fast: -12% stop, 180-second time stop without +10%, and a
  flow-stall exit when no buy has printed for 120 seconds.
- Add only to proven positions: +35% PnL with live buyer flow earns
  pyramid adds of up to 0.4 SOL, at most 1.2 SOL total cost per coin.
- Bank into strength: sell half at +25%, half of the rest at +80%, and
  trail out after a +40% peak falls 25%.
- Equity guard: probe size halves past 18% drawdown and new probes stop
  past 30%.

Local backtest on the published dev window (128,058 events): the kit's own
grade-local reports +0.44 SOL on 10 SOL capital, 194 fills across 77 coins,
max drawdown 7.6%, guardrails met. An independent simulator mirroring
latency, fees and caps gives +0.87 SOL; disjoint 6-hour slices of that
window give -0.55, -0.06, -0.25 and +1.73 SOL — the edge is a right-tail
lottery, so the bot keeps probes small, cuts losers quickly and only
presses proven winners.

## Run it

```sh
node main.ts
```

It reads hello/batch/done JSON lines on stdin and writes one reply line
of orders per batch on stdout. No dependencies, no network, deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?ref=duwi-ayuningtiyas&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
