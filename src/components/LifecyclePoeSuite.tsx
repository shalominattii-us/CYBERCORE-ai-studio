import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Lock,
  Play,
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

export const LifecyclePoeSuite: React.FC = () => {
  const [proof, setProof] = useState<LifecycleProofPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [allowLivePromotion, setAllowLivePromotion] = useState(false);

  const loadLatest = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await fetch('/api/lifecycle-poe/latest');
      if (res.status === 404) {
        setProof(null);
        return;
      }
      if (!res.ok) throw new Error(`Failed to load proof (${res.status})`);
      const data = (await res.json()) as LifecycleProofPayload;
      setProof(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load lifecycle proof');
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
      const data = (await res.json()) as LifecycleProofPayload;
      setProof(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lifecycle run failed');
    } finally {
      setRunning(false);
    }
  };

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
              Predict → Strategy → Backtest → Shadow → Paper → Live Gate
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

      {loading && !proof ? (
        <div className="p-8 text-center text-slate-500">Loading lifecycle status…</div>
      ) : !proof ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-slate-400">No proof yet. Run the lifecycle against Robinhood SPY bars.</p>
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
              <div className="text-slate-400">
                {proof.prediction.lastClose.toFixed(2)} → {proof.prediction.predictedClose.toFixed(2)}
              </div>
              <div className="text-slate-500">
                Confidence {(proof.prediction.confidence * 100).toFixed(1)}% · {proof.prediction.horizonHours}h
              </div>
            </div>

            <div className={`p-3 rounded-xl border space-y-2 ${sideClass(proof.strategy.side)}`}>
              <div className="font-bold">Strategy · {proof.strategy.side}</div>
              <div className="text-lg font-black">
                {proof.strategy.sizeShares} sh · {fmtUsd(proof.strategy.sizeUsd)}
              </div>
              <div>
                Entry {proof.strategy.entryPrice.toFixed(2)} · Target {proof.strategy.targetPrice.toFixed(2)} · Stop{' '}
                {proof.strategy.stopPrice.toFixed(2)}
              </div>
              <div>Conviction {(proof.strategy.conviction * 100).toFixed(1)}%</div>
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
            <div className="text-slate-500 break-all">
              {proof.proofId} · {proof.dataSource} · {proof.generatedAt} ({proof.timezoneLabel})
            </div>
            {proof.persistence?.persisted && (
              <div className="text-slate-500">Artifact: {proof.persistence.path}</div>
            )}
          </div>

          <div className="p-3 rounded-xl border border-slate-800 bg-[#080B10] space-y-1">
            <div className="text-slate-400 font-bold uppercase tracking-wider mb-1">Prediction rationale</div>
            {proof.prediction.rationale.map((line) => (
              <div key={line} className="text-slate-300">
                • {line}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default LifecyclePoeSuite;
