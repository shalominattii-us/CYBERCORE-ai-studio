import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Lock,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Target,
  TrendingUp,
} from 'lucide-react';

interface StageProof {
  stage: string;
  ok: boolean;
  summary: string;
}

interface LifecycleProofPayload {
  proofId: string;
  generatedAt: string;
  timezoneLabel: string;
  symbol: string;
  dataSource: string;
  stages: StageProof[];
  prediction: {
    lastClose: number;
    predictedClose: number;
    expectedReturnPct: number;
    confidence: number;
    rationale: string[];
    horizonHours: number;
  };
  strategy: {
    side: 'BUY' | 'SELL' | 'HOLD';
    sizeShares: number;
    sizeUsd: number;
    entryPrice: number;
    targetPrice: number;
    stopPrice: number;
    conviction: number;
  };
  backtest: {
    trades: unknown[];
    winRate: number;
    totalReturnPct: number;
    maxDrawdownPct: number;
    sharpeProxy: number;
    endingEquityUsd: number;
  };
  shadow: {
    side: string;
    fillPrice: number;
    shares: number;
    notionalUsd: number;
    expectedPnlUsd: number;
    status: string;
  } | null;
  paper: {
    cashUsd: number;
    equityUsd: number;
    position: {
      symbol: string;
      shares: number;
      unrealizedPnlUsd: number;
    } | null;
  };
  liveGate: {
    status: string;
    reason: string;
    requiredPaperCycles: number;
    completedPaperCycles: number;
  };
  verdict: {
    existenceProven: boolean;
    actionableTrade?: boolean;
    completedPaperCycles?: number;
    nextAction: string;
  };
  persistence?: {
    persisted: boolean;
    path: string;
  };
}

interface StreamSignalRow {
  sequence: number;
  symbol: string;
  asOf: string;
  exitAsOf: string | null;
  expectedReturnPct: number;
  predictedClose: number;
  confidence: number;
  side: 'BUY' | 'SELL' | 'HOLD';
  entryPrice: number;
  projectedTarget: number;
  projectedStop: number;
  exitPrice: number | null;
  realizedReturnPct: number | null;
  pnlUsd: number | null;
  outcome: 'WIN' | 'LOSS' | 'FLAT' | 'OPEN' | 'HOLD';
  projectionHit: boolean | null;
}

interface SymbolStreamSummary {
  symbol: string;
  actionableCount: number;
  openCount: number;
  winRate: number;
  projectionHitRate: number;
  totalReturnPct: number;
  endingEquityUsd: number;
  maxDrawdownPct: number;
  latestForecast: StreamSignalRow | null;
}

interface SignalStreamPayload {
  mode: string;
  generatedAt: string;
  timezoneLabel: string;
  dataSource: string;
  perSymbol: SymbolStreamSummary[];
  stream: StreamSignalRow[];
  totals: {
    actionableCount: number;
    holdCount: number;
    openCount: number;
    winRate: number;
    projectionHitRate: number;
    avgRealizedReturnPct: number;
  };
  persistence?: {
    persisted: boolean;
    path: string;
  };
}

function fmtPct(n: number): string {
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(3)}%`;
}

function fmtUsd(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(n);
}

function sideClass(side: string): string {
  if (side === 'BUY') return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  if (side === 'SELL') return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
  return 'text-slate-300 border-slate-600/50 bg-slate-800/60';
}

function outcomeClass(outcome: StreamSignalRow['outcome'] | string): string {
  if (outcome === 'WIN') return 'text-emerald-300';
  if (outcome === 'LOSS') return 'text-rose-300';
  if (outcome === 'OPEN') return 'text-cyan-300';
  if (outcome === 'FLAT') return 'text-amber-300';
  return 'text-slate-500';
}

export const LifecyclePoeSuite: React.FC = () => {
  const [proof, setProof] = useState<LifecycleProofPayload | null>(null);
  const [stream, setStream] = useState<SignalStreamPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [allowLivePromotion, setAllowLivePromotion] = useState(false);

  const loadLatest = useCallback(async () => {
    try {
      setErrorMsg(null);
      const [proofRes, streamRes] = await Promise.all([
        fetch('/api/lifecycle-poe/latest'),
        fetch('/api/lifecycle-poe/stream'),
      ]);
      if (proofRes.status !== 404) {
        if (!proofRes.ok) throw new Error(`Failed to load proof (${proofRes.status})`);
        setProof((await proofRes.json()) as LifecycleProofPayload);
      } else {
        setProof(null);
      }
      if (streamRes.status !== 404) {
        if (!streamRes.ok) throw new Error(`Failed to load stream (${streamRes.status})`);
        setStream((await streamRes.json()) as SignalStreamPayload);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load lifecycle data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLatest();
  }, [loadLatest]);

  const runProof = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/lifecycle-poe/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowLivePromotion }),
      });
      if (!res.ok) throw new Error(`Lifecycle run failed (${res.status})`);
      setProof((await res.json()) as LifecycleProofPayload);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lifecycle run failed');
    } finally {
      setRunning(false);
    }
  };

  const runStream = async () => {
    setStreaming(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/lifecycle-poe/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error(`Signal stream failed (${res.status})`);
      setStream((await res.json()) as SignalStreamPayload);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Signal stream failed');
    } finally {
      setStreaming(false);
    }
  };

  const openForecasts =
    stream?.stream.filter((s) => s.outcome === 'OPEN' && s.side !== 'HOLD') ?? [];
  const recentRealized =
    stream?.stream
      .filter((s) => s.side !== 'HOLD' && s.outcome !== 'OPEN')
      .slice(-12)
      .reverse() ?? [];

  return (
    <div className="bg-[#0B0F17] border border-slate-800 rounded-xl overflow-hidden shadow-2xl space-y-4 font-mono text-xs">
      <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-cyan-500 to-emerald-600 flex items-center justify-center shadow-lg shadow-cyan-500/20 shrink-0">
            <Target className="w-5 h-5 text-slate-950" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white tracking-wide">24h Prediction Lifecycle PoE</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Predict → Strategy → Backtest → Shadow → Paper → Live Gate · Signal stream + sequential trade test
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={allowLivePromotion}
              onChange={(e) => setAllowLivePromotion(e.target.checked)}
              className="rounded border-slate-600"
            />
            Request live promotion (still needs 1000 paper cycles)
          </label>
          <button
            type="button"
            onClick={() => void loadLatest()}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void runStream()}
            disabled={streaming}
            className="px-3.5 py-1.5 rounded-lg border border-cyan-500/50 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-100 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {streaming ? <Activity className="w-3.5 h-3.5 animate-pulse" /> : <Radio className="w-3.5 h-3.5" />}
            Run Signal Stream
          </button>
          <button
            type="button"
            onClick={() => void runProof()}
            disabled={running}
            className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-cyan-600 to-emerald-600 hover:from-cyan-500 hover:to-emerald-500 text-slate-950 font-bold flex items-center gap-1.5 shadow-md shadow-cyan-600/20 cursor-pointer disabled:opacity-50"
          >
            {running ? <Activity className="w-3.5 h-3.5 animate-pulse" /> : <Play className="w-3.5 h-3.5" />}
            Run Full Lifecycle
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="mx-4 sm:mx-5 p-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Steady signal stream + sequential trade test */}
      <div className="px-4 sm:px-5 pb-2 space-y-3">
        <div className="flex items-center gap-2 text-cyan-200 font-bold">
          <Radio className="w-4 h-4" />
          Steady Signal Stream · Sequential (back-to-back) trade test
        </div>
        {!stream ? (
          <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/40 text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span>
              {loading
                ? 'Loading stream…'
                : 'No stream yet. Runs a rolling 24h forecast on every session and realizes the next bar back-to-back.'}
            </span>
            <button
              type="button"
              onClick={() => void runStream()}
              disabled={streaming}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white font-bold cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Radio className="w-3.5 h-3.5" />
              Generate Stream
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/50">
                <div className="text-slate-500 uppercase tracking-wider">Actionable</div>
                <div className="text-white font-bold text-sm">{stream.totals.actionableCount}</div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/50">
                <div className="text-slate-500 uppercase tracking-wider">Win rate</div>
                <div className="text-white font-bold text-sm">
                  {(stream.totals.winRate * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/50">
                <div className="text-slate-500 uppercase tracking-wider">Projection hit</div>
                <div className="text-white font-bold text-sm">
                  {(stream.totals.projectionHitRate * 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/50">
                <div className="text-slate-500 uppercase tracking-wider">Avg realized</div>
                <div className="text-white font-bold text-sm">
                  {fmtPct(stream.totals.avgRealizedReturnPct)}
                </div>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/50">
                <div className="text-slate-500 uppercase tracking-wider">Open forecasts</div>
                <div className="text-white font-bold text-sm">{stream.totals.openCount}</div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              {stream.perSymbol.map((sym) => (
                <div
                  key={sym.symbol}
                  className="p-3 rounded-xl border border-slate-800 bg-slate-950/50 space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-white font-bold">{sym.symbol}</span>
                    <span className="text-slate-500">
                      {sym.actionableCount} trades · DD {sym.maxDrawdownPct.toFixed(1)}%
                    </span>
                  </div>
                  <div>
                    Equity {fmtUsd(sym.endingEquityUsd)} · {fmtPct(sym.totalReturnPct)}
                  </div>
                  <div>
                    Win {(sym.winRate * 100).toFixed(0)}% · Proj hit{' '}
                    {(sym.projectionHitRate * 100).toFixed(0)}%
                  </div>
                  {sym.latestForecast && (
                    <div className="pt-1 border-t border-slate-800 space-y-0.5">
                      <div className="text-slate-400">Latest projection</div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-1.5 py-0.5 rounded border ${sideClass(sym.latestForecast.side)}`}
                        >
                          {sym.latestForecast.side}
                        </span>
                        <span>{fmtPct(sym.latestForecast.expectedReturnPct)}</span>
                        <span className="text-slate-500">
                          tgt {sym.latestForecast.projectedTarget.toFixed(2)} · stop{' '}
                          {sym.latestForecast.projectedStop.toFixed(2)}
                        </span>
                        <span className={outcomeClass(sym.latestForecast.outcome)}>
                          {sym.latestForecast.outcome}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {openForecasts.length > 0 && (
              <div className="p-3 rounded-xl border border-cyan-500/30 bg-cyan-950/20 space-y-2">
                <div className="text-cyan-300 font-bold">Open 24h forecasts (awaiting next bar)</div>
                {openForecasts.map((s) => (
                  <div
                    key={`${s.symbol}-${s.asOf}`}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-200"
                  >
                    <span className="font-bold">{s.symbol}</span>
                    <span className={`px-1.5 py-0.5 rounded border ${sideClass(s.side)}`}>
                      {s.side}
                    </span>
                    <span>{fmtPct(s.expectedReturnPct)}</span>
                    <span>→ {s.predictedClose.toFixed(2)}</span>
                    <span className="text-slate-500">
                      tgt {s.projectedTarget.toFixed(2)} / stop {s.projectedStop.toFixed(2)}
                    </span>
                    <span className="text-slate-500">
                      conf {(s.confidence * 100).toFixed(0)}%
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-slate-800 overflow-hidden">
              <div className="px-3 py-2 bg-slate-950/80 text-slate-400 font-bold uppercase tracking-wider">
                Recent realized (back-to-back: signal day → next session exit)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="text-slate-500 border-b border-slate-800">
                    <tr>
                      <th className="px-3 py-1.5 font-medium">Date</th>
                      <th className="px-3 py-1.5 font-medium">Sym</th>
                      <th className="px-3 py-1.5 font-medium">Side</th>
                      <th className="px-3 py-1.5 font-medium">Forecast</th>
                      <th className="px-3 py-1.5 font-medium">Realized</th>
                      <th className="px-3 py-1.5 font-medium">PnL</th>
                      <th className="px-3 py-1.5 font-medium">Hit</th>
                      <th className="px-3 py-1.5 font-medium">Out</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentRealized.map((s) => (
                      <tr key={`${s.symbol}-${s.asOf}-${s.sequence}`} className="border-b border-slate-900">
                        <td className="px-3 py-1.5 text-slate-400">{s.asOf.slice(0, 10)}</td>
                        <td className="px-3 py-1.5 text-white font-bold">{s.symbol}</td>
                        <td className="px-3 py-1.5">
                          <span className={`px-1.5 py-0.5 rounded border ${sideClass(s.side)}`}>
                            {s.side}
                          </span>
                        </td>
                        <td className="px-3 py-1.5">{fmtPct(s.expectedReturnPct)}</td>
                        <td className="px-3 py-1.5">
                          {s.realizedReturnPct != null ? fmtPct(s.realizedReturnPct) : '—'}
                        </td>
                        <td className="px-3 py-1.5">
                          {s.pnlUsd != null ? fmtUsd(s.pnlUsd) : '—'}
                        </td>
                        <td className="px-3 py-1.5">
                          {s.projectionHit == null ? '—' : s.projectionHit ? '✓' : '✗'}
                        </td>
                        <td className={`px-3 py-1.5 font-bold ${outcomeClass(s.outcome)}`}>
                          {s.outcome}
                        </td>
                      </tr>
                    ))}
                    {recentRealized.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-3 py-3 text-slate-500">
                          No realized actionable trades in stream.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="px-3 py-2 text-slate-500 border-t border-slate-800">
                {stream.generatedAt} ({stream.timezoneLabel}) · {stream.dataSource}
                {stream.persistence?.persisted ? ` · ${stream.persistence.path}` : ''}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="border-t border-slate-800" />

      {/* Single-shot lifecycle PoE */}
      {loading && !proof ? (
        <div className="p-8 text-center text-slate-500">Loading lifecycle status…</div>
      ) : !proof ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-slate-400">No single-shot proof yet. Run the lifecycle against Robinhood bars.</p>
          <button
            type="button"
            onClick={() => void runProof()}
            disabled={running}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            Prove Existence
          </button>
        </div>
      ) : (
        <div className="px-4 sm:px-5 pb-5 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl border border-cyan-500/30 bg-cyan-950/20 space-y-2">
              <div className="flex items-center gap-1.5 text-cyan-300 font-bold">
                <TrendingUp className="w-3.5 h-3.5" />
                24h Prediction · {proof.symbol}
              </div>
              <div className="text-2xl font-black text-white">
                {fmtPct(proof.prediction.expectedReturnPct)}
              </div>
              <div className="text-slate-300">
                {proof.prediction.lastClose.toFixed(2)} → {proof.prediction.predictedClose.toFixed(2)} · conf{' '}
                {proof.prediction.confidence.toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-700 bg-slate-900/40 space-y-2">
              <div className="text-slate-300 font-bold">Strategy</div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded border font-bold ${sideClass(proof.strategy.side)}`}>
                  {proof.strategy.side}
                </span>
                <span className="text-white">
                  {proof.strategy.sizeShares} @ {proof.strategy.entryPrice.toFixed(2)}
                </span>
              </div>
              <div className="text-slate-400">
                tgt {proof.strategy.targetPrice.toFixed(2)} · stop {proof.strategy.stopPrice.toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-950/20 space-y-2">
              <div className="flex items-center gap-1.5 text-amber-300 font-bold">
                <Lock className="w-3.5 h-3.5" />
                Live Gate · {proof.liveGate.status}
              </div>
              <div className="text-slate-300 leading-relaxed">{proof.liveGate.reason}</div>
              <div className="text-slate-500">
                Paper cycles {proof.liveGate.completedPaperCycles}/{proof.liveGate.requiredPaperCycles}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {proof.stages.map((stage, idx) => (
              <React.Fragment key={stage.stage}>
                <div
                  className={`px-2.5 py-1.5 rounded-lg border ${
                    stage.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  }`}
                  title={stage.summary}
                >
                  <span className="inline-flex items-center gap-1">
                    {stage.ok ? <CheckCircle2 className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                    {stage.stage}
                  </span>
                </div>
                {idx < proof.stages.length - 1 && <ArrowRight className="w-3 h-3 text-slate-600" />}
              </React.Fragment>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/50 space-y-1.5">
              <div className="text-slate-400 font-bold uppercase tracking-wider">Backtest</div>
              <div>
                Trades:{' '}
                {Array.isArray(proof.backtest.trades) ? proof.backtest.trades.length : 0}
              </div>
              <div>Total: {fmtPct(proof.backtest.totalReturnPct)}</div>
              <div>Win rate: {(proof.backtest.winRate * 100).toFixed(1)}%</div>
              <div>Max DD: {proof.backtest.maxDrawdownPct.toFixed(2)}%</div>
              <div>Sharpe proxy: {proof.backtest.sharpeProxy.toFixed(2)}</div>
            </div>
            <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/50 space-y-1.5">
              <div className="text-slate-400 font-bold uppercase tracking-wider">Shadow</div>
              {proof.shadow ? (
                <>
                  <div>
                    {proof.shadow.side} {proof.shadow.shares} @ {proof.shadow.fillPrice.toFixed(2)}
                  </div>
                  <div>Notional {fmtUsd(proof.shadow.notionalUsd)}</div>
                  <div>Expected PnL {fmtUsd(proof.shadow.expectedPnlUsd)}</div>
                  <div className="text-emerald-300">{proof.shadow.status}</div>
                </>
              ) : (
                <div className="text-slate-500">No fill (HOLD) — stage still proven</div>
              )}
            </div>
            <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/50 space-y-1.5">
              <div className="text-slate-400 font-bold uppercase tracking-wider">Paper</div>
              <div>Cash {fmtUsd(proof.paper.cashUsd)}</div>
              <div>Equity {fmtUsd(proof.paper.equityUsd)}</div>
              {proof.paper.position ? (
                <div>
                  Pos {proof.paper.position.shares} {proof.paper.position.symbol} · uPnL{' '}
                  {fmtUsd(proof.paper.position.unrealizedPnlUsd)}
                </div>
              ) : (
                <div className="text-slate-500">Flat</div>
              )}
            </div>
          </div>

          <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-950/20 space-y-2">
            <div className="flex items-center gap-2 text-emerald-300 font-bold">
              <CheckCircle2 className="w-4 h-4" />
              Verdict: {proof.verdict.existenceProven ? 'EXISTENCE PROVEN' : 'INCOMPLETE'}
              {proof.verdict.actionableTrade ? ' · ACTIONABLE' : ' · HOLD / NO FILL'}
            </div>
            <div className="text-slate-300">{proof.verdict.nextAction}</div>
            {typeof proof.verdict.completedPaperCycles === 'number' && (
              <div className="text-slate-500">
                Paper cycles {proof.verdict.completedPaperCycles}/{proof.liveGate.requiredPaperCycles}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LifecyclePoeSuite;
