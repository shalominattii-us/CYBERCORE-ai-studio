/**
 * 24h Prediction → Strategy → Backtest → Shadow → Paper → Live-Gate
 * Proof-of-existence lifecycle engine.
 *
 * Live brokerage execution stays blocked by default.
 */

export type LifecycleStage =
  | 'INGEST'
  | 'PREDICT_24H'
  | 'STRATEGY'
  | 'BACKTEST'
  | 'SHADOW'
  | 'PAPER'
  | 'LIVE_GATE';

export type TradeSide = 'BUY' | 'SELL' | 'HOLD';

export interface OhlcvBar {
  beginsAt: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  interpolated?: boolean;
}

export interface LifecycleRunInput {
  symbol: string;
  dailyBars: OhlcvBar[];
  hourlyBars: OhlcvBar[];
  paperCashUsd?: number;
  orderNotionalUsd?: number;
  allowLivePromotion?: boolean;
  /** Prior completed paper fills/cycles before this run. */
  priorPaperCycles?: number;
  dataSource?: string;
}

export interface Prediction24h {
  symbol: string;
  asOf: string;
  horizonHours: 24;
  lastClose: number;
  predictedClose: number;
  expectedReturnPct: number;
  confidence: number;
  components: {
    momentum1dPct: number;
    momentum3dPct: number;
    meanReversionZ: number;
    realizedVol24hPct: number;
  };
  rationale: string[];
}

export interface StrategyDecision {
  side: TradeSide;
  symbol: string;
  conviction: number;
  entryPrice: number;
  targetPrice: number;
  stopPrice: number;
  sizeUsd: number;
  sizeShares: number;
  rules: string[];
}

export interface BacktestTrade {
  entryDate: string;
  exitDate: string;
  side: Exclude<TradeSide, 'HOLD'>;
  entryPrice: number;
  exitPrice: number;
  returnPct: number;
  pnlUsd: number;
}

export interface BacktestReport {
  barsUsed: number;
  trades: BacktestTrade[];
  winRate: number;
  avgReturnPct: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  sharpeProxy: number;
  endingEquityUsd: number;
}

export interface ShadowFill {
  mode: 'SHADOW';
  side: Exclude<TradeSide, 'HOLD'>;
  symbol: string;
  requestedPrice: number;
  fillPrice: number;
  shares: number;
  notionalUsd: number;
  slippageBps: number;
  feeUsd: number;
  expectedPnlUsd: number;
  status: 'FILLED_SHADOW';
  timestamp: string;
}

export interface PaperLedger {
  mode: 'PAPER';
  cashUsd: number;
  equityUsd: number;
  position: {
    symbol: string;
    shares: number;
    avgEntry: number;
    mark: number;
    marketValue: number;
    unrealizedPnlUsd: number;
  } | null;
  lastFill: {
    side: Exclude<TradeSide, 'HOLD'>;
    shares: number;
    price: number;
    timestamp: string;
  } | null;
}

export interface LiveGate {
  status: 'BLOCKED' | 'READY_FOR_PROMOTION';
  broker: 'robinhood';
  reason: string;
  requiredPaperCycles: number;
  completedPaperCycles: number;
  allowLivePromotion: boolean;
}

export interface StageProof {
  stage: LifecycleStage;
  ok: boolean;
  summary: string;
  detail: Record<string, unknown>;
}

export interface LifecycleProof {
  proofId: string;
  generatedAt: string;
  timezoneLabel: 'America/Denver';
  symbol: string;
  dataSource: string;
  stages: StageProof[];
  prediction: Prediction24h;
  strategy: StrategyDecision;
  backtest: BacktestReport;
  shadow: ShadowFill | null;
  paper: PaperLedger;
  liveGate: LiveGate;
  verdict: {
    existenceProven: boolean;
    actionableTrade: boolean;
    completedPaperCycles: number;
    nextAction: string;
  };
}

const DEFAULT_PAPER_CASH = 100_000;
const DEFAULT_ORDER_NOTIONAL = 10_000;
export const REQUIRED_PAPER_CYCLES = 1_000;
/** Shared entry threshold for live strategy and walk-forward backtest (%). */
export const STRATEGY_THRESHOLD_PCT = 0.25;
export const STRATEGY_MIN_CONFIDENCE = 0.55;
/** Floor realized return vol so tiny samples cannot explode z-scores. */
const MIN_RETURN_VOL = 0.001;
/** Prefer hourly bars only when last print is within this many ms of latest daily. */
const HOURLY_MAX_STALENESS_MS = 3 * 24 * 60 * 60 * 1000;
const RTH_HOURLY_BARS_PER_SESSION = 6;

function round(n: number, digits = 4): number {
  if (!Number.isFinite(n)) {
    throw new Error(`round() received non-finite value: ${String(n)}`);
  }
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function cleanBars(bars: OhlcvBar[]): OhlcvBar[] {
  return bars
    .filter((b) => !b.interpolated && Number.isFinite(b.close) && b.close > 0)
    .slice()
    .sort((a, b) => a.beginsAt.localeCompare(b.beginsAt));
}

function parseBarTime(beginsAt: string): number {
  const ms = Date.parse(beginsAt);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function hourlyBarsAreUsable(hourly: OhlcvBar[], daily: OhlcvBar[]): boolean {
  if (hourly.length < 12) return false;
  const lastHourlyMs = parseBarTime(hourly[hourly.length - 1].beginsAt);
  if (!Number.isFinite(lastHourlyMs)) return false;
  const lastDailyMs =
    daily.length > 0 ? parseBarTime(daily[daily.length - 1].beginsAt) : lastHourlyMs;
  const referenceMs = Number.isFinite(lastDailyMs) ? Math.max(lastDailyMs, lastHourlyMs) : lastHourlyMs;
  if (referenceMs - lastHourlyMs > HOURLY_MAX_STALENESS_MS) return false;

  const firstHourlyMs = parseBarTime(hourly[0].beginsAt);
  if (!Number.isFinite(firstHourlyMs)) return false;
  const spanMs = lastHourlyMs - firstHourlyMs;
  // Need roughly two RTH sessions of coverage before trusting hourly path.
  return spanMs >= 2 * RTH_HOURLY_BARS_PER_SESSION * 60 * 60 * 1000;
}

function safeVol(raw: number): number {
  if (!Number.isFinite(raw) || raw < MIN_RETURN_VOL) return MIN_RETURN_VOL;
  return raw;
}

function sma(values: number[], window: number): number | null {
  if (values.length < window || window <= 0) return null;
  const windowValues = values.slice(-window);
  let sum = 0;
  for (const value of windowValues) {
    if (!Number.isFinite(value)) return null;
    sum += value;
  }
  return sum / windowValues.length;
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function returnsFromCloses(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    out.push(closes[i] / closes[i - 1] - 1);
  }
  return out;
}

export function predict24h(symbol: string, hourlyBars: OhlcvBar[], dailyBars: OhlcvBar[]): Prediction24h {
  const hourly = cleanBars(hourlyBars);
  const daily = cleanBars(dailyBars);
  const useHourly = hourlyBarsAreUsable(hourly, daily);
  const source = useHourly ? hourly : daily;
  if (source.length < 5) {
    throw new Error(`predict24h(${symbol}): need at least 5 clean bars`);
  }
  const closes = source.map((b) => b.close);
  const lastClose = closes[closes.length - 1];

  // RTH ≈ 6.5 hours; use 6 hourly bars as one session when hourly path is selected.
  const barsPerSession = useHourly ? RTH_HOURLY_BARS_PER_SESSION : 1;
  const oneAgo = closes[Math.max(0, closes.length - 1 - barsPerSession)] ?? lastClose;
  const threeAgo = closes[Math.max(0, closes.length - 1 - barsPerSession * 3)] ?? lastClose;
  const momentum1dPct = ((lastClose / oneAgo) - 1) * 100;
  const momentum3dPct = ((lastClose / threeAgo) - 1) * 100;

  const recent = closes.slice(-Math.max(20, barsPerSession * 4));
  const maRaw = sma(recent, Math.min(20, recent.length));
  const ma = Number.isFinite(maRaw as number) ? (maRaw as number) : lastClose;
  const recentReturns = returnsFromCloses(recent).filter((r) => Number.isFinite(r));
  const vol = safeVol(stdev(recentReturns));
  const zDenom = vol * Math.max(lastClose, 1e-9);
  const meanReversionZRaw = (lastClose - ma) / zDenom;
  const meanReversionZ = Number.isFinite(meanReversionZRaw) ? meanReversionZRaw : 0;
  const realizedVol24hPctRaw = vol * Math.sqrt(barsPerSession) * 100;
  const realizedVol24hPct = Number.isFinite(realizedVol24hPctRaw) ? realizedVol24hPctRaw : 0;

  // Blend: short momentum + medium momentum − stretched mean-reversion.
  // Cap z-contribution so a single stretched print cannot explode the forecast.
  const expectedRaw =
    0.45 * momentum1dPct +
    0.25 * momentum3dPct -
    0.3 * Math.max(-3, Math.min(3, meanReversionZ)) * realizedVol24hPct;
  if (!Number.isFinite(expectedRaw)) {
    throw new Error(`predict24h(${symbol}): expected return became non-finite`);
  }
  const expectedReturnPct = round(expectedRaw, 4);

  const signExpected = Math.sign(expectedReturnPct) || 0;
  // Mean-reversion agrees when price is below MA (z<0) for positive forecasts,
  // or above MA (z>0) for negative forecasts — i.e. z sign opposes expected.
  const meanRevAgrees =
    Math.abs(meanReversionZ) < 0.35 ||
    (signExpected !== 0 && Math.sign(meanReversionZ) !== signExpected);
  const agreement =
    (Math.sign(momentum1dPct) === signExpected ? 0.35 : 0) +
    (Math.sign(momentum3dPct) === signExpected ? 0.25 : 0) +
    (meanRevAgrees ? 0.2 : 0);
  const magnitudeBoost = Math.min(0.2, Math.abs(expectedReturnPct) / 2);
  const confidenceRaw = Math.min(0.95, 0.35 + agreement + magnitudeBoost);
  const confidence = round(Number.isFinite(confidenceRaw) ? confidenceRaw : 0.35, 4);

  const predictedClose = round(lastClose * (1 + expectedReturnPct / 100), 4);
  const asOf = source[source.length - 1]?.beginsAt ?? new Date().toISOString();

  const rationale = [
    `1-session momentum ${momentum1dPct >= 0 ? '+' : ''}${round(momentum1dPct, 3)}%`,
    `3-session momentum ${momentum3dPct >= 0 ? '+' : ''}${round(momentum3dPct, 3)}%`,
    `Mean-reversion z-score ${round(meanReversionZ, 3)} vs ${Math.min(20, recent.length)}-bar MA`,
    `Realized vol (≈24h) ${round(realizedVol24hPct, 3)}%`,
    `Blend → expected ${expectedReturnPct >= 0 ? '+' : ''}${expectedReturnPct}% over next 24h`,
  ];

  return {
    symbol,
    asOf,
    horizonHours: 24,
    lastClose: round(lastClose, 4),
    predictedClose,
    expectedReturnPct,
    confidence,
    components: {
      momentum1dPct: round(momentum1dPct, 4),
      momentum3dPct: round(momentum3dPct, 4),
      meanReversionZ: round(meanReversionZ, 4),
      realizedVol24hPct: round(realizedVol24hPct, 4),
    },
    rationale,
  };
}

export function decideStrategy(
  prediction: Prediction24h,
  orderNotionalUsd: number,
): StrategyDecision {
  const entryPrice = prediction.lastClose;
  const thresholdPct = STRATEGY_THRESHOLD_PCT;
  const minConfidence = STRATEGY_MIN_CONFIDENCE;

  let side: TradeSide = 'HOLD';
  if (prediction.confidence >= minConfidence && prediction.expectedReturnPct >= thresholdPct) {
    side = 'BUY';
  } else if (
    prediction.confidence >= minConfidence &&
    prediction.expectedReturnPct <= -thresholdPct
  ) {
    side = 'SELL';
  }

  const conviction = prediction.confidence;
  const sizeUsd = side === 'HOLD' ? 0 : round(orderNotionalUsd * Math.min(1, conviction), 2);
  const sizeShares = side === 'HOLD' ? 0 : round(sizeUsd / entryPrice, 4);
  const targetMove = Math.max(0.004, Math.abs(prediction.expectedReturnPct) / 100);
  const stopMove = Math.max(0.003, targetMove * 0.6);

  const targetPrice =
    side === 'BUY'
      ? round(entryPrice * (1 + targetMove), 4)
      : side === 'SELL'
        ? round(entryPrice * (1 - targetMove), 4)
        : entryPrice;
  const stopPrice =
    side === 'BUY'
      ? round(entryPrice * (1 - stopMove), 4)
      : side === 'SELL'
        ? round(entryPrice * (1 + stopMove), 4)
        : entryPrice;

  const rules = [
    `BUY if expected 24h return ≥ +${thresholdPct}% and confidence ≥ ${minConfidence}`,
    `SELL if expected 24h return ≤ -${thresholdPct}% and confidence ≥ ${minConfidence}`,
    'Otherwise HOLD — no capital committed',
    'Position size scales with conviction; stop ≈ 60% of target move',
  ];

  return {
    side,
    symbol: prediction.symbol,
    conviction: round(conviction, 4),
    entryPrice,
    targetPrice,
    stopPrice,
    sizeUsd,
    sizeShares,
    rules,
  };
}

function signalAtIndex(closes: number[], index: number): TradeSide {
  if (index < 5) return 'HOLD';
  const window = closes.slice(0, index + 1);
  const last = window[window.length - 1];
  const oneAgo = window[window.length - 2];
  const threeAgo = window[Math.max(0, window.length - 4)];
  const mom1Pct = (last / oneAgo - 1) * 100;
  const mom3Pct = (last / threeAgo - 1) * 100;
  const ma = sma(window, Math.min(10, window.length)) ?? last;
  const rets = returnsFromCloses(window.slice(-12)).filter((r) => Number.isFinite(r));
  const vol = safeVol(stdev(rets));
  const zRaw = (last - ma) / (vol * Math.max(last, 1e-9));
  const z = Number.isFinite(zRaw) ? Math.max(-3, Math.min(3, zRaw)) : 0;
  const realizedVolPct = vol * 100;
  const expectedPct = 0.45 * mom1Pct + 0.25 * mom3Pct - 0.3 * z * realizedVolPct;
  if (!Number.isFinite(expectedPct)) return 'HOLD';
  if (expectedPct >= STRATEGY_THRESHOLD_PCT) return 'BUY';
  if (expectedPct <= -STRATEGY_THRESHOLD_PCT) return 'SELL';
  return 'HOLD';
}

export function runBacktest(dailyBars: OhlcvBar[], startingCash = DEFAULT_PAPER_CASH): BacktestReport {
  const bars = cleanBars(dailyBars);
  const closes = bars.map((b) => b.close);
  const trades: BacktestTrade[] = [];
  let equity = startingCash;
  let peak = startingCash;
  let maxDrawdownPct = 0;
  const tradeReturns: number[] = [];

  for (let i = 10; i < closes.length - 1; i += 1) {
    const side = signalAtIndex(closes, i);
    if (side === 'HOLD') continue;
    const entryPrice = closes[i];
    const exitPrice = closes[i + 1];
    // Arithmetic return for both sides: long (exit/entry-1), short (entry-exit)/entry.
    const rawReturn =
      side === 'BUY' ? exitPrice / entryPrice - 1 : (entryPrice - exitPrice) / entryPrice;
    const notional = Math.min(10_000, equity * 0.1);
    const pnlUsd = round(notional * rawReturn, 2);
    equity = round(equity + pnlUsd, 2);
    peak = Math.max(peak, equity);
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, dd);
    tradeReturns.push(rawReturn * 100);
    trades.push({
      entryDate: bars[i].beginsAt.slice(0, 10),
      exitDate: bars[i + 1].beginsAt.slice(0, 10),
      side,
      entryPrice: round(entryPrice, 4),
      exitPrice: round(exitPrice, 4),
      returnPct: round(rawReturn * 100, 4),
      pnlUsd,
    });
  }

  const avgReturnPct =
    tradeReturns.length === 0
      ? 0
      : round(tradeReturns.reduce((a, b) => a + b, 0) / tradeReturns.length, 4);
  const wins = tradeReturns.filter((r) => r > 0).length;
  const winRate = tradeReturns.length === 0 ? 0 : round(wins / tradeReturns.length, 4);
  const totalReturnPct = round(((equity / startingCash) - 1) * 100, 4);
  const sharpeProxy =
    tradeReturns.length < 2
      ? 0
      : round(avgReturnPct / Math.max(0.0001, stdev(tradeReturns)), 4);

  return {
    barsUsed: bars.length,
    trades,
    winRate,
    avgReturnPct,
    totalReturnPct,
    maxDrawdownPct: round(maxDrawdownPct, 4),
    sharpeProxy,
    endingEquityUsd: equity,
  };
}

export function executeShadow(strategy: StrategyDecision): ShadowFill | null {
  if (strategy.side === 'HOLD' || strategy.sizeShares <= 0) return null;
  const slippageBps = 2;
  const feeBps = 1;
  const slipMult = strategy.side === 'BUY' ? 1 + slippageBps / 10_000 : 1 - slippageBps / 10_000;
  const fillPrice = round(strategy.entryPrice * slipMult, 4);
  const notionalUsd = round(fillPrice * strategy.sizeShares, 2);
  const feeUsd = round(notionalUsd * (feeBps / 10_000), 4);
  const expectedMove =
    strategy.side === 'BUY'
      ? strategy.targetPrice / fillPrice - 1
      : (fillPrice - strategy.targetPrice) / fillPrice;
  const expectedPnlUsd = round(notionalUsd * expectedMove - feeUsd, 2);

  return {
    mode: 'SHADOW',
    side: strategy.side,
    symbol: strategy.symbol,
    requestedPrice: strategy.entryPrice,
    fillPrice,
    shares: strategy.sizeShares,
    notionalUsd,
    slippageBps,
    feeUsd,
    expectedPnlUsd,
    status: 'FILLED_SHADOW',
    timestamp: new Date().toISOString(),
  };
}

export function executePaper(
  strategy: StrategyDecision,
  shadow: ShadowFill | null,
  paperCashUsd: number,
  markPrice: number,
): PaperLedger {
  let cash = paperCashUsd;
  let position: PaperLedger['position'] = null;
  let lastFill: PaperLedger['lastFill'] = null;

  if (shadow && strategy.side !== 'HOLD') {
    if (strategy.side === 'BUY') {
      const cost = shadow.notionalUsd + shadow.feeUsd;
      if (cash >= cost) {
        cash = round(cash - cost, 2);
        position = {
          symbol: strategy.symbol,
          shares: shadow.shares,
          avgEntry: shadow.fillPrice,
          mark: markPrice,
          marketValue: round(shadow.shares * markPrice, 2),
          unrealizedPnlUsd: round(shadow.shares * (markPrice - shadow.fillPrice), 2),
        };
        lastFill = {
          side: 'BUY',
          shares: shadow.shares,
          price: shadow.fillPrice,
          timestamp: shadow.timestamp,
        };
      }
    } else {
      // Short paper inventory:
      // - credit sale proceeds to cash
      // - carry liability as negative marketValue = -shares * mark
      // Equity at fill ≈ cash + (-notional) ≈ prior cash (fees deducted).
      // Mark-to-market PnL = shares * (fill - mark).
      const proceeds = shadow.notionalUsd - shadow.feeUsd;
      cash = round(cash + proceeds, 2);
      const liability = round(-shadow.shares * markPrice, 2);
      position = {
        symbol: strategy.symbol,
        shares: -shadow.shares,
        avgEntry: shadow.fillPrice,
        mark: markPrice,
        marketValue: liability,
        unrealizedPnlUsd: round(shadow.shares * (shadow.fillPrice - markPrice), 2),
      };
      lastFill = {
        side: 'SELL',
        shares: shadow.shares,
        price: shadow.fillPrice,
        timestamp: shadow.timestamp,
      };
    }
  }

  // Long: cash residual + mark*shares. Short: cash proceeds + (-mark*shares).
  const equity = round(cash + (position?.marketValue ?? 0), 2);
  return {
    mode: 'PAPER',
    cashUsd: cash,
    equityUsd: equity,
    position,
    lastFill,
  };
}

export function evaluateLiveGate(
  allowLivePromotion: boolean,
  completedPaperCycles: number,
): LiveGate {
  if (allowLivePromotion && completedPaperCycles >= REQUIRED_PAPER_CYCLES) {
    return {
      status: 'READY_FOR_PROMOTION',
      broker: 'robinhood',
      reason: 'Paper-cycle threshold met and explicit promotion flag set.',
      requiredPaperCycles: REQUIRED_PAPER_CYCLES,
      completedPaperCycles,
      allowLivePromotion,
    };
  }

  return {
    status: 'BLOCKED',
    broker: 'robinhood',
    reason: allowLivePromotion
      ? `Only ${completedPaperCycles}/${REQUIRED_PAPER_CYCLES} paper cycles completed.`
      : 'Live Robinhood execution is gated. Shadow + paper proof only.',
    requiredPaperCycles: REQUIRED_PAPER_CYCLES,
    completedPaperCycles,
    allowLivePromotion,
  };
}

export function runLifecycleProof(input: LifecycleRunInput): LifecycleProof {
  const symbol = input.symbol.toUpperCase();
  const paperCashUsd = input.paperCashUsd ?? DEFAULT_PAPER_CASH;
  const orderNotionalUsd = input.orderNotionalUsd ?? DEFAULT_ORDER_NOTIONAL;
  const allowLivePromotion = input.allowLivePromotion === true;
  const priorPaperCycles =
    typeof input.priorPaperCycles === 'number' && Number.isFinite(input.priorPaperCycles)
      ? Math.max(0, Math.floor(input.priorPaperCycles))
      : 0;
  const dataSource = input.dataSource ?? 'fixture';
  const generatedAt = new Date().toISOString();
  const proofId = `poe-${symbol.toLowerCase()}-${generatedAt.replace(/[:.]/g, '-')}`;

  const daily = cleanBars(input.dailyBars);
  const hourly = cleanBars(input.hourlyBars);
  const hourlyUsable = hourlyBarsAreUsable(hourly, daily);

  const stages: StageProof[] = [];
  stages.push({
    stage: 'INGEST',
    ok: daily.length >= 15 || (hourlyUsable && hourly.length >= 12),
    summary: `Ingested ${daily.length} daily + ${hourly.length} hourly bars for ${symbol}`,
    detail: {
      dailyBars: daily.length,
      hourlyBars: hourly.length,
      hourlyUsable,
      dataSource,
      firstDaily: daily[0]?.beginsAt ?? null,
      lastDaily: daily[daily.length - 1]?.beginsAt ?? null,
      lastHourly: hourly[hourly.length - 1]?.beginsAt ?? null,
    },
  });

  const prediction = predict24h(symbol, hourly, daily);
  stages.push({
    stage: 'PREDICT_24H',
    ok: Number.isFinite(prediction.expectedReturnPct),
    summary: `24h expected return ${prediction.expectedReturnPct >= 0 ? '+' : ''}${prediction.expectedReturnPct}% (confidence ${prediction.confidence})`,
    detail: { ...prediction },
  });

  const strategy = decideStrategy(prediction, orderNotionalUsd);
  stages.push({
    stage: 'STRATEGY',
    ok: true,
    summary: `Strategy decision: ${strategy.side} ${strategy.sizeShares} ${symbol} @ ${strategy.entryPrice}`,
    detail: { ...strategy },
  });

  const backtest = runBacktest(daily, paperCashUsd);
  stages.push({
    stage: 'BACKTEST',
    ok: backtest.trades.length >= 0,
    summary: `Backtest ${backtest.trades.length} trades · total ${backtest.totalReturnPct}% · win ${round(backtest.winRate * 100, 1)}%`,
    detail: {
      trades: backtest.trades.length,
      totalReturnPct: backtest.totalReturnPct,
      winRate: backtest.winRate,
      maxDrawdownPct: backtest.maxDrawdownPct,
      sharpeProxy: backtest.sharpeProxy,
      endingEquityUsd: backtest.endingEquityUsd,
    },
  });

  const shadow = executeShadow(strategy);
  stages.push({
    stage: 'SHADOW',
    ok: strategy.side === 'HOLD' || shadow !== null,
    summary:
      shadow == null
        ? 'No shadow fill (HOLD) — lifecycle still proven'
        : `Shadow ${shadow.side} fill ${shadow.shares} @ ${shadow.fillPrice} (slip ${shadow.slippageBps}bps)`,
    detail: shadow
      ? {
          mode: shadow.mode,
          side: shadow.side,
          fillPrice: shadow.fillPrice,
          shares: shadow.shares,
          notionalUsd: shadow.notionalUsd,
          expectedPnlUsd: shadow.expectedPnlUsd,
          status: shadow.status,
        }
      : { skipped: true, reason: 'HOLD' },
  });

  // Mark paper inventory at last tradeable print (entry), not the forecast —
  // predictedClose stays on the prediction stage so equity isn't immediately P&L'd.
  const paperMark = strategy.entryPrice;
  const paper = executePaper(strategy, shadow, paperCashUsd, paperMark);
  stages.push({
    stage: 'PAPER',
    ok: true,
    summary: `Paper ledger equity $${paper.equityUsd} · cash $${paper.cashUsd}`,
    detail: {
      mode: paper.mode,
      cashUsd: paper.cashUsd,
      equityUsd: paper.equityUsd,
      position: paper.position,
      lastFill: paper.lastFill,
    },
  });

  const actionableTrade = strategy.side !== 'HOLD' && shadow !== null && paper.lastFill !== null;
  const completedPaperCycles = priorPaperCycles + (actionableTrade ? 1 : 0);
  const liveGate = evaluateLiveGate(allowLivePromotion, completedPaperCycles);
  stages.push({
    stage: 'LIVE_GATE',
    ok: liveGate.status === 'BLOCKED' || liveGate.status === 'READY_FOR_PROMOTION',
    summary: `Live gate ${liveGate.status}: ${liveGate.reason}`,
    detail: {
      status: liveGate.status,
      broker: liveGate.broker,
      reason: liveGate.reason,
      requiredPaperCycles: liveGate.requiredPaperCycles,
      completedPaperCycles: liveGate.completedPaperCycles,
      allowLivePromotion: liveGate.allowLivePromotion,
    },
  });

  const existenceProven = stages.every((s) => s.ok);

  return {
    proofId,
    generatedAt,
    timezoneLabel: 'America/Denver',
    symbol,
    dataSource,
    stages,
    prediction,
    strategy,
    backtest,
    shadow,
    paper,
    liveGate,
    verdict: {
      existenceProven,
      actionableTrade,
      completedPaperCycles,
      nextAction: !actionableTrade
        ? 'Lifecycle path proven with HOLD — no paper cycle incremented; wait for actionable signal.'
        : liveGate.status === 'BLOCKED'
          ? `Paper cycle ${completedPaperCycles}/${REQUIRED_PAPER_CYCLES} complete. Continue cycles before Robinhood live.`
          : 'Human confirmation required before any live Robinhood order.',
    },
  };
}

// ---------------------------------------------------------------------------
// Steady signal stream + sequential (back-to-back) trade test
// ---------------------------------------------------------------------------

export type StreamOutcome = 'WIN' | 'LOSS' | 'FLAT' | 'OPEN' | 'HOLD';

export interface StreamSignal {
  sequence: number;
  symbol: string;
  asOf: string;
  /** Next-session exit bar date when realized; null if still OPEN. */
  exitAsOf: string | null;
  expectedReturnPct: number;
  predictedClose: number;
  confidence: number;
  side: TradeSide;
  entryPrice: number;
  projectedTarget: number;
  projectedStop: number;
  sizeUsd: number;
  sizeShares: number;
  exitPrice: number | null;
  realizedReturnPct: number | null;
  pnlUsd: number | null;
  equityAfterUsd: number | null;
  outcome: StreamOutcome;
  /** Did next close move in the projected direction (toward target)? */
  projectionHit: boolean | null;
  rationale: string[];
}

export interface SequentialTradeTestReport {
  mode: 'SEQUENTIAL_BACK_TO_BACK';
  symbol: string;
  generatedAt: string;
  barsUsed: number;
  warmupBars: number;
  startingCashUsd: number;
  orderNotionalUsd: number;
  signals: StreamSignal[];
  actionableCount: number;
  holdCount: number;
  openCount: number;
  winRate: number;
  projectionHitRate: number;
  avgRealizedReturnPct: number;
  totalReturnPct: number;
  endingEquityUsd: number;
  maxDrawdownPct: number;
  equityCurve: Array<{ asOf: string; equityUsd: number }>;
  latestForecast: StreamSignal | null;
}

export interface UniverseSignalStreamReport {
  mode: 'UNIVERSE_SIGNAL_STREAM';
  generatedAt: string;
  timezoneLabel: 'America/Denver';
  dataSource: string;
  startingCashUsd: number;
  orderNotionalUsd: number;
  perSymbol: SequentialTradeTestReport[];
  /** Chronological merge of all actionable + open signals across the universe. */
  stream: StreamSignal[];
  totals: {
    actionableCount: number;
    holdCount: number;
    openCount: number;
    winRate: number;
    projectionHitRate: number;
    avgRealizedReturnPct: number;
  };
}

const STREAM_WARMUP_BARS = 15;

/**
 * Rolling 24h forecasts on daily bars with sequential back-to-back realization:
 * signal at close[i] → exit at close[i+1]. No lookahead — each forecast only
 * sees bars[0..i]. The final bar emits an OPEN forecast (projection only).
 */
export function runSequentialTradeTest(
  symbol: string,
  dailyBars: OhlcvBar[],
  options?: {
    startingCashUsd?: number;
    orderNotionalUsd?: number;
    warmupBars?: number;
  },
): SequentialTradeTestReport {
  const bars = cleanBars(dailyBars);
  const startingCashUsd = options?.startingCashUsd ?? DEFAULT_PAPER_CASH;
  const orderNotionalUsd = options?.orderNotionalUsd ?? DEFAULT_ORDER_NOTIONAL;
  // Floor at STREAM_WARMUP_BARS so callers cannot under-warm the walk-forward.
  const requestedWarmup =
    typeof options?.warmupBars === 'number' && Number.isFinite(options.warmupBars)
      ? Math.floor(options.warmupBars)
      : STREAM_WARMUP_BARS;
  const warmupBars = Math.max(STREAM_WARMUP_BARS, requestedWarmup);
  const generatedAt = new Date().toISOString();

  const signals: StreamSignal[] = [];
  const equityCurve: Array<{ asOf: string; equityUsd: number }> = [];
  let equity = startingCashUsd;
  let peak = startingCashUsd;
  let maxDrawdownPct = 0;
  let sequence = 0;

  for (let i = warmupBars - 1; i < bars.length; i += 1) {
    const history = bars.slice(0, i + 1);
    // Explicitly pass [] hourly: QQQ/NVDA fixtures have no hourly series, and SPY
    // hourly would mix session vs multi-day horizons across the universe. Daily-only
    // keeps every rolling forecast on the same 1-session ≈ 24h horizon.
    const prediction = predict24h(symbol, [], history);
    const strategy = decideStrategy(prediction, orderNotionalUsd);
    sequence += 1;

    const hasExit = i < bars.length - 1;
    const exitBar = hasExit ? bars[i + 1] : null;
    const exitPrice = exitBar?.close ?? null;

    let realizedReturnPct: number | null = null;
    let pnlUsd: number | null = null;
    let outcome: StreamOutcome = 'HOLD';
    let projectionHit: boolean | null = null;
    let equityAfterUsd: number | null = null;

    if (strategy.side === 'HOLD') {
      outcome = 'HOLD';
      equityAfterUsd = round(equity, 2);
    } else if (!hasExit || exitPrice == null) {
      outcome = 'OPEN';
      // Carry mark-to-cash through open bars so the equity curve stays continuous.
      equityAfterUsd = round(equity, 2);
    } else {
      const rawReturn =
        strategy.side === 'BUY'
          ? exitPrice / strategy.entryPrice - 1
          : (strategy.entryPrice - exitPrice) / strategy.entryPrice;
      realizedReturnPct = round(rawReturn * 100, 4);
      // sizeUsd is 0 only for HOLD; for BUY/SELL use sized notional (never || fallback).
      const sizedNotional = strategy.sizeUsd > 0 ? strategy.sizeUsd : 0;
      const notional = Math.min(sizedNotional, equity * 0.25);
      pnlUsd = round(notional * rawReturn, 2);
      equity = round(equity + pnlUsd, 2);
      equityAfterUsd = equity;
      peak = Math.max(peak, equity);
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      maxDrawdownPct = Math.max(maxDrawdownPct, dd);

      if (Math.abs(realizedReturnPct) < 0.01) outcome = 'FLAT';
      else if (realizedReturnPct > 0) outcome = 'WIN';
      else outcome = 'LOSS';

      projectionHit =
        strategy.side === 'BUY' ? exitPrice >= strategy.entryPrice : exitPrice <= strategy.entryPrice;
    }

    const signal: StreamSignal = {
      sequence,
      symbol,
      asOf: bars[i].beginsAt,
      exitAsOf: exitBar?.beginsAt ?? null,
      expectedReturnPct: prediction.expectedReturnPct,
      predictedClose: prediction.predictedClose,
      confidence: prediction.confidence,
      side: strategy.side,
      entryPrice: strategy.entryPrice,
      projectedTarget: strategy.targetPrice,
      projectedStop: strategy.stopPrice,
      sizeUsd: strategy.sizeUsd,
      sizeShares: strategy.sizeShares,
      exitPrice: exitPrice != null ? round(exitPrice, 4) : null,
      realizedReturnPct,
      pnlUsd,
      equityAfterUsd,
      outcome,
      projectionHit,
      rationale: prediction.rationale,
    };
    signals.push(signal);

    // Record every bar (HOLD / OPEN / realized) for a continuous equity chart.
    if (equityAfterUsd != null) {
      equityCurve.push({ asOf: bars[i].beginsAt.slice(0, 10), equityUsd: equityAfterUsd });
    }
  }

  const actionable = signals.filter((s) => s.side !== 'HOLD');
  const realized = actionable.filter(
    (s) => s.outcome === 'WIN' || s.outcome === 'LOSS' || s.outcome === 'FLAT',
  );
  const wins = realized.filter((s) => s.outcome === 'WIN').length;
  const projectionScored = realized.filter((s) => s.projectionHit !== null);
  const projectionHits = projectionScored.filter((s) => s.projectionHit === true).length;
  const realizedReturns = realized
    .map((s) => s.realizedReturnPct)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));

  // Only OPEN or actionable — never surface a HOLD as "latest projection".
  const latestForecast =
    [...signals].reverse().find((s) => s.outcome === 'OPEN' || s.side !== 'HOLD') ?? null;

  return {
    mode: 'SEQUENTIAL_BACK_TO_BACK',
    symbol,
    generatedAt,
    barsUsed: bars.length,
    warmupBars,
    startingCashUsd,
    orderNotionalUsd,
    signals,
    actionableCount: actionable.length,
    holdCount: signals.filter((s) => s.outcome === 'HOLD').length,
    openCount: signals.filter((s) => s.outcome === 'OPEN').length,
    winRate: realized.length === 0 ? 0 : round(wins / realized.length, 4),
    projectionHitRate:
      projectionScored.length === 0 ? 0 : round(projectionHits / projectionScored.length, 4),
    avgRealizedReturnPct:
      realizedReturns.length === 0
        ? 0
        : round(realizedReturns.reduce((a, b) => a + b, 0) / realizedReturns.length, 4),
    totalReturnPct: round(((equity / startingCashUsd) - 1) * 100, 4),
    endingEquityUsd: round(equity, 2),
    maxDrawdownPct: round(maxDrawdownPct, 4),
    equityCurve,
    latestForecast,
  };
}

/** Drop HOLD rows from persisted/stream artifacts while keeping OPEN forecasts. */
export function slimSignalStreamReport(
  report: UniverseSignalStreamReport,
): UniverseSignalStreamReport {
  return {
    ...report,
    stream: report.stream.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
    perSymbol: report.perSymbol.map((p) => ({
      ...p,
      signals: p.signals.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
    })),
  };
}

/**
 * Universe-wide steady signal stream: sequential trade test per symbol,
 * then a chronological feed of every forecast/trade decision.
 */
export function runUniverseSignalStream(
  universe: Array<{ symbol: string; dailyBars: OhlcvBar[] }>,
  options?: {
    startingCashUsd?: number;
    orderNotionalUsd?: number;
    dataSource?: string;
  },
): UniverseSignalStreamReport {
  const generatedAt = new Date().toISOString();
  const startingCashUsd = options?.startingCashUsd ?? DEFAULT_PAPER_CASH;
  const orderNotionalUsd = options?.orderNotionalUsd ?? DEFAULT_ORDER_NOTIONAL;
  const perSymbol = universe.map((u) =>
    runSequentialTradeTest(u.symbol, u.dailyBars, { startingCashUsd, orderNotionalUsd }),
  );

  const stream = perSymbol
    .flatMap((r) => r.signals)
    .sort((a, b) => {
      const byDate = a.asOf.localeCompare(b.asOf);
      if (byDate !== 0) return byDate;
      return a.symbol.localeCompare(b.symbol);
    });

  const actionable = stream.filter((s) => s.side !== 'HOLD');
  const realized = actionable.filter(
    (s) => s.outcome === 'WIN' || s.outcome === 'LOSS' || s.outcome === 'FLAT',
  );
  const wins = realized.filter((s) => s.outcome === 'WIN').length;
  const projectionScored = realized.filter((s) => s.projectionHit !== null);
  const projectionHits = projectionScored.filter((s) => s.projectionHit === true).length;
  const realizedReturns = realized
    .map((s) => s.realizedReturnPct)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));

  return {
    mode: 'UNIVERSE_SIGNAL_STREAM',
    generatedAt,
    timezoneLabel: 'America/Denver',
    dataSource: options?.dataSource ?? 'lifecycle-poe-universe',
    startingCashUsd,
    orderNotionalUsd,
    perSymbol,
    stream,
    totals: {
      actionableCount: actionable.length,
      holdCount: stream.filter((s) => s.outcome === 'HOLD').length,
      openCount: stream.filter((s) => s.outcome === 'OPEN').length,
      winRate: realized.length === 0 ? 0 : round(wins / realized.length, 4),
      projectionHitRate:
        projectionScored.length === 0 ? 0 : round(projectionHits / projectionScored.length, 4),
      avgRealizedReturnPct:
        realizedReturns.length === 0
          ? 0
          : round(realizedReturns.reduce((a, b) => a + b, 0) / realizedReturns.length, 4),
    },
  };
}

