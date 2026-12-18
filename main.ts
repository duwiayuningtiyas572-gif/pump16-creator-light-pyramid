// Pump.fun 6H Paper Sprint bot: creator-light early probes, tight cuts,
// pyramid adds only on proof, partial banks into the right tail.
// Protocol: agent-fun/replay/v2 — hello, then batch -> orders per slot.
import { createInterface } from "node:readline";

const SOL = 1_000_000_000;
const FEE = 0.0125; // protocol 95bps + creator 30bps fallback
const SLIPPAGE_BPS = 4000;

// Strategy parameters (tuned on the published dev window, stress-checked
// on disjoint slices; see README).
const P = {
  minReal: 1.2, // SOL of real reserve before a probe is allowed
  maxReal: 12,
  minTrades: 6,
  minBuyers: 5, // distinct buyers in the last 40 trades
  minFresh: 3, // first-time buyers in the last 40 trades
  minBuyShare: 0.68, // buy SOL / all SOL in the last 40 trades
  momLo: -0.1, // price change over the last 20 trades
  momHi: 1.0,
  maxCreatorBuy: 0.3, // SOL the creator may have bought in total
  entryAgeMax: 900, // seconds since CreateEvent
  probe: 0.1, // SOL, further capped at 1% of real reserve by the harness
  minAmt: 0.011,
  maxCost: 1.2, // SOL per coin including adds
  addPnl: 0.35, // add only to positions already up this much
  addSize: 0.4,
  maxAdds: 8,
  addCooldown: 15, // seconds between adds
  stop: -0.12,
  bank1: 0.25, // sell bank1Frac at +25%
  bank1Frac: 0.5,
  bank2: 0.8, // sell bank2Frac of the rest at +80%
  bank2Frac: 0.5,
  trailArm: 0.4, // after +40% peak, exit on a 25% fall from peak price
  trailDd: 0.25,
  stallSec: 120, // no buy for this long and not winning: rotate out
  timeStop: 180, // seconds held without +10%: rotate out
  reentryCooldown: 1800,
  ddStop: 0.3, // stop opening probes beyond this equity drawdown
};

interface TradeMark {
  buy: boolean;
  user: string;
  fresh: boolean;
  sol: number;
  creator: boolean;
}

interface Mint {
  vq: number;
  vt: number;
  rq: number;
  createdTs: number;
  complete: boolean;
  trades: number;
  recent: TradeMark[];
  buyers: Set<string>;
  lastBuyTs: number;
  prices: number[];
  creator: string;
  creatorBuy: number;
  creatorSoldRecent: boolean;
}

interface Pos {
  entryTs: number;
  adds: number;
  banked: number;
  peak: number;
  lastAddTs: number;
}

const mints = new Map<string, Mint>();
const meta = new Map<string, Pos>();
const lastExit = new Map<string, number>();
const pendingBuy = new Set<string>();
const pendingSell = new Set<string>();
let cash = 10 * SOL;
let peakEquity = cash;
let positions = new Map<string, { tokens: number; cost: number }>();
let maxOpen = 5;
let maxOrders = 16;
let orderSeq = 0;
let nowTs = 0;

function price(m: Mint): number {
  return m.vt > 0 ? m.vq / m.vt : 0;
}

function sellValue(m: Mint, tokens: number): number {
  if (tokens <= 0 || m.vt <= 0) return 0;
  return ((m.vq * tokens) / (m.vt + tokens)) * (1 - FEE);
}

function equity(): number {
  let v = cash;
  for (const [mint, p] of positions) {
    const m = mints.get(mint);
    if (m) v += sellValue(m, p.tokens);
  }
  return v;
}

function getMint(mint: string): Mint {
  let m = mints.get(mint);
  if (!m) {
    m = {
      vq: 30 * SOL, vt: 1073000000000000, rq: 0, createdTs: nowTs,
      complete: false, trades: 0, recent: [], buyers: new Set(),
      lastBuyTs: nowTs, prices: [], creator: "", creatorBuy: 0,
      creatorSoldRecent: false,
    };
    mints.set(mint, m);
  }
  return m;
}

type Order = {
  side: "buy" | "sell";
  client_id: string;
  mint: string;
  quote_lamports?: string;
  token_amount?: string;
  max_slippage_bps: number;
};

function decide(touched: Set<string>): Order[] {
  const orders: Order[] = [];
  const eq = equity();
  if (eq > peakEquity) peakEquity = eq;
  const dd = peakEquity > 0 ? 1 - eq / peakEquity : 0;
  const sizeMult = dd > 0.18 ? 0.5 : 1;

  // Exits first, then pyramid adds on proven positions.
  for (const [mint, p] of positions) {
    const m = mints.get(mint);
    if (!m || m.complete || pendingSell.has(mint)) continue;
    let md = meta.get(mint);
    if (!md) {
      md = { entryTs: nowTs, adds: 0, banked: 0, peak: price(m), lastAddTs: nowTs };
      meta.set(mint, md);
    }
    const val = sellValue(m, p.tokens);
    const pnl = p.cost > 0 ? val / p.cost - 1 : 0;
    const px = price(m);
    if (px > md.peak) md.peak = px;
    const avgCostPx = p.tokens > 0 ? p.cost / p.tokens : px;
    const peakPnl = avgCostPx > 0 ? md.peak / avgCostPx - 1 : 0;
    const flowOk = nowTs - m.lastBuyTs < P.stallSec;
    let sellFrac = 0;
    if (pnl <= P.stop) sellFrac = 1;
    else if (pnl >= P.bank2 && md.banked < 2) { sellFrac = P.bank2Frac; md.banked = 2; }
    else if (pnl >= P.bank1 && md.banked < 1) { sellFrac = P.bank1Frac; md.banked = 1; }
    else if (peakPnl >= P.trailArm && px < md.peak * (1 - P.trailDd)) sellFrac = 1;
    else if (!flowOk && pnl < 0.3) sellFrac = 1;
    else if (nowTs - md.entryTs > P.timeStop && pnl < 0.1) sellFrac = 1;
    if (sellFrac > 0) {
      const amt = Math.floor(p.tokens * sellFrac);
      if (amt > 0) {
        orders.push({
          side: "sell", client_id: `o${++orderSeq}`, mint,
          token_amount: String(amt), max_slippage_bps: SLIPPAGE_BPS,
        });
        pendingSell.add(mint);
      }
      continue;
    }
    const recentBuys = m.recent.slice(-40).filter((r) => r.buy).length;
    if (
      pnl >= P.addPnl && md.adds < P.maxAdds && p.cost < P.maxCost * SOL &&
      nowTs - md.lastAddTs >= P.addCooldown && flowOk && recentBuys >= 8 &&
      !pendingBuy.has(mint)
    ) {
      const cap = m.rq * 0.01;
      const amt = Math.min(P.addSize * SOL * sizeMult, cap, P.maxCost * SOL - p.cost, cash * 0.25);
      if (amt >= P.minAmt * SOL) {
        orders.push({
          side: "buy", client_id: `o${++orderSeq}`, mint,
          quote_lamports: String(Math.floor(amt)), max_slippage_bps: SLIPPAGE_BPS,
        });
        pendingBuy.add(mint);
        md.adds += 1;
        md.lastAddTs = nowTs;
      }
    }
  }

  // Fresh probes on coins touched by this batch.
  const committed = new Set<string>([...positions.keys(), ...pendingBuy]);
  let slotsFree = maxOpen - committed.size;
  if (slotsFree > 0 && dd < P.ddStop) {
    const cands: Array<[number, string]> = [];
    for (const mint of touched) {
      if (committed.has(mint)) continue;
      const m = mints.get(mint);
      if (!m || m.complete) continue;
      if (nowTs - (lastExit.get(mint) ?? -1e18) < P.reentryCooldown) continue;
      const real = m.rq / SOL;
      if (real < P.minReal || real > P.maxReal) continue;
      if (m.trades < P.minTrades) continue;
      if (nowTs - m.lastBuyTs > 60) continue;
      if (nowTs - m.createdTs > P.entryAgeMax) continue;
      if (m.creatorBuy > P.maxCreatorBuy) continue;
      const recent = m.recent.slice(-40);
      if (recent.length < 20 && m.trades >= 20) continue;
      if (recent.some((r) => !r.buy && r.creator)) continue;
      const buyers = new Set<string>();
      let fresh = 0, buySol = 0, sellSol = 0;
      for (const r of recent) {
        if (r.buy) { buyers.add(r.user); if (r.fresh) fresh += 1; buySol += r.sol; }
        else sellSol += r.sol;
      }
      const share = buySol + sellSol > 0 ? buySol / (buySol + sellSol) : 0;
      if (buyers.size < P.minBuyers || fresh < P.minFresh || share < P.minBuyShare) continue;
      if (m.prices.length < 20) continue;
      const mom = price(m) / m.prices[m.prices.length - 20] - 1;
      if (mom < P.momLo || mom > P.momHi) continue;
      const score = fresh * share * Math.log1p(real) * (1 + Math.min(mom, 1));
      cands.push([score, mint]);
    }
    cands.sort((a, b) => b[0] - a[0]);
    for (const [, mint] of cands) {
      if (slotsFree <= 0) break;
      const m = mints.get(mint)!;
      const amt = Math.min(P.probe * SOL * sizeMult, m.rq * 0.01, cash * 0.2);
      if (amt < P.minAmt * SOL) continue;
      orders.push({
        side: "buy", client_id: `o${++orderSeq}`, mint,
        quote_lamports: String(Math.floor(amt)), max_slippage_bps: SLIPPAGE_BPS,
      });
      pendingBuy.add(mint);
      slotsFree -= 1;
      if (!meta.has(mint)) {
        meta.set(mint, { entryTs: nowTs, adds: 0, banked: 0, peak: price(m), lastAddTs: nowTs });
      }
    }
  }
  return orders.slice(0, maxOrders);
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.type === "hello") {
    cash = Number(msg.capital.lamports);
    peakEquity = cash;
    maxOpen = msg.caps.max_open_positions;
    maxOrders = msg.caps.max_orders_per_batch;
    continue;
  }
  if (msg.type === "done") break;
  if (msg.type !== "batch") continue;
  // Fills resolve pending orders; account is authoritative for positions.
  for (const f of msg.fills ?? []) {
    pendingBuy.delete(f.mint);
    pendingSell.delete(f.mint);
    if (f.side === "sell" && f.status === "filled") lastExit.set(f.mint, nowTs);
  }
  cash = Number(msg.account.cash_lamports);
  positions = new Map(
    (msg.account.positions ?? []).map((p: any) => [
      p.mint,
      { tokens: Number(p.token_amount), cost: Number(p.cost_lamports) },
    ]),
  );
  for (const mark of msg.marks ?? []) {
    const m = getMint(mark.mint);
    m.vq = Number(mark.virtual_quote_reserves);
    m.vt = Number(mark.virtual_token_reserves);
    m.rq = Number(mark.real_quote_reserves);
  }
  const touched = new Set<string>();
  for (const e of msg.events ?? []) {
    const m = getMint(e.mint);
    touched.add(e.mint);
    const ts = Number(e.timestamp ?? 0);
    if (ts > nowTs) nowTs = ts;
    if (e.event === "CreateEvent") {
      m.createdTs = ts || nowTs;
      m.lastBuyTs = m.createdTs;
      m.creator = e.creator ?? "";
      m.vq = Number(e.virtual_quote_reserves);
      m.vt = Number(e.virtual_token_reserves);
      m.rq = 0;
    } else if (e.event === "TradeEvent") {
      m.vq = Number(e.virtual_quote_reserves);
      m.vt = Number(e.virtual_token_reserves);
      m.rq = Number(e.real_quote_reserves);
      m.trades += 1;
      const fresh = e.is_buy && !m.buyers.has(e.user);
      if (e.is_buy) {
        m.buyers.add(e.user);
        m.lastBuyTs = ts || nowTs;
        if (e.user === m.creator) m.creatorBuy += Number(e.quote_amount) / SOL;
      }
      m.recent.push({
        buy: !!e.is_buy, user: e.user, fresh,
        sol: Number(e.quote_amount) / SOL, creator: e.user === m.creator,
      });
      if (m.recent.length > 60) m.recent.shift();
      m.prices.push(price(m));
      if (m.prices.length > 80) m.prices.shift();
    } else if (e.event === "CompleteEvent") {
      m.complete = true;
    }
  }
  const orders = decide(touched);
  process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
}
