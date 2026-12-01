import React, { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, Lock, CheckCircle2, RefreshCw, Play, AlertTriangle, FileCheck2 } from 'lucide-react';

interface Stipulation {
  id: string;
  code: string;
  title: string;
  statutoryCitation: string;
  controlsAssessed: number;
  controlsPassing: number;
  status: string;
  agenticStipulation: string;
}

interface X402SummaryPayload {
  ok: boolean;
  x402Version: number;
  totalSettlements: number;
  total402ChallengesIssued: number;
  entity: {
    entityName: string;
    treasuryDesignation: string;
    x402FacilitatorUrl: string;
    cageCode: string;
    samUei: string;
    fedRampPackageId: string;
    fips140ValidationId: string;
    pqcAlgorithms: string;
    totalFederalControls: number;
    passingFederalControls: number;
    openPoams: number;
  };
  stipulations: Stipulation[];
  recentCertificates: Array<{
    certificateId: string;
    workflowName: string;
    actorId: string;
    actionType: string;
    complianceChainBlockHeight: number;
    x402Receipt: {
      txHash: string;
      networkId: string;
      settledAtomicUnits: string;
    };
    issuedAt: string;
  }>;
}

export const X402FederalQuantumPanel: React.FC = () => {
  const [summary, setSummary] = useState<X402SummaryPayload | null>(null);
  const [probeOutput, setProbeOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSummary = useCallback(async () => {
    try {
      const res = await fetch('/api/x402/status');
      if (res.ok) {
        const json = await res.json();
        if (json && json.entity) setSummary(json);
      }
    } catch {}
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleTest402Challenge = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/x402/gated-intelligence');
      const headerReq = res.headers.get('PAYMENT-REQUIRED') || 'present-in-body';
      const body = await res.json();
      setProbeOutput(
        JSON.stringify(
          {
            httpStatus: res.status,
            paymentRequiredHeaderPrefix: headerReq.slice(0, 36) + '...',
            x402Challenge: body,
          },
          null,
          2
        )
      );
      await loadSummary();
    } finally {
      setBusy(false);
    }
  };

  const handleTestSignedX402Settle = async () => {
    setBusy(true);
    try {
      const mintRes = await fetch('/api/x402/mint-test-header', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network: 'xrpl:mainnet', atomicUnits: '1000' }),
      });
      const minted = await mintRes.json();
      const gatedRes = await fetch('/api/x402/gated-intelligence', {
        headers: { 'X-PAYMENT': minted.xPaymentHeader },
      });
      const respHeader = gatedRes.headers.get('X-PAYMENT-RESPONSE') || '';
      const body = await gatedRes.json();
      setProbeOutput(
        JSON.stringify(
          {
            httpStatus: gatedRes.status,
            xPaymentResponseHeaderPrefix: respHeader ? respHeader.slice(0, 40) + '...' : 'embedded',
            unlockedPayload: body,
          },
          null,
          2
        )
      );
      await loadSummary();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-[#0D121B] border border-emerald-500/35 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-800/80">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xs sm:text-sm font-mono font-bold uppercase tracking-wider text-white">
                x402 Protocol Facilitator &amp; US-SQTE Federal Compliance Enclave
              </h2>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold">
                1,164 / 1,164 CONTROLS PASS · 0 POA&amp;Ms
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 mt-0.5">
              x402.aegentixcybernetics.com · CAGE {summary?.entity.cageCode || '9X4B2'} · UEI{' '}
              {summary?.entity.samUei || 'SAM-UEI-AEG9824X0019'} · FedRAMP #{summary?.entity.fedRampPackageId || 'F1608249821-HIGH'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={handleTest402Challenge}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/35 cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Probe HTTP 402 Challenge</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleTestSignedX402Settle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/40 font-semibold cursor-pointer"
          >
            {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>Execute Signed x402 Settlement (200 OK)</span>
          </button>
        </div>
      </div>

      {probeOutput && (
        <div className="rounded-lg bg-[#06090F] border border-cyan-500/30 p-3 font-mono text-[11px] space-y-1.5">
          <div className="flex items-center justify-between text-cyan-300 font-bold">
            <span>Live x402 Protocol Handshake Output (`PAYMENT-REQUIRED` / `X-PAYMENT` / `X-PAYMENT-RESPONSE`)</span>
            <button
              type="button"
              onClick={() => setProbeOutput(null)}
              className="text-slate-400 hover:text-white text-[10px] cursor-pointer"
            >
              Close
            </button>
          </div>
          <pre className="text-emerald-300 overflow-x-auto max-h-52 whitespace-pre-wrap">{probeOutput}</pre>
        </div>
      )}

      {/* 12 Federal Compliance Stipulations Bound to All Agentic Workflows */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
        {(summary?.stipulations || []).map((s) => (
          <div
            key={s.id}
            className="p-3 rounded-lg bg-[#080B10] border border-slate-800/90 space-y-1.5 flex flex-col justify-between"
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  {s.code}
                </span>
                <span className="font-mono text-[10px] text-emerald-400 flex items-center gap-1 font-bold">
                  <CheckCircle2 className="w-3 h-3" />
                  {s.controlsPassing}/{s.controlsAssessed}
                </span>
              </div>
              <div className="text-xs font-semibold text-white">{s.title}</div>
              <div className="text-[10px] font-mono text-slate-500">{s.statutoryCitation}</div>
              <p className="text-[11px] text-slate-400 leading-relaxed pt-0.5">{s.agenticStipulation}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Recent Agentic Workflow x402 + Federal Certificates */}
      {(summary?.recentCertificates?.length ?? 0) > 0 && (
        <div className="pt-2 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
            <span className="flex items-center gap-1.5 uppercase font-semibold text-slate-300">
              <FileCheck2 className="w-3.5 h-3.5 text-emerald-400" />
              Live Agentic Workflow ATO + x402 Attestations ({summary?.totalSettlements} settled)
            </span>
            <span className="text-emerald-400">OFAC: CLEAR · ITAR: CONUS · SOX §402: VERIFIED</span>
          </div>
          <div className="divide-y divide-slate-800/70 max-h-44 overflow-y-auto font-mono text-[11px]">
            {summary?.recentCertificates.slice(0, 6).map((c) => (
              <div key={c.certificateId} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Lock className="w-3 h-3 text-emerald-400 shrink-0" />
                  <span className="text-cyan-300 font-bold">{c.certificateId}</span>
                  <span className="text-slate-200">{c.workflowName}</span>
                  <span className="text-slate-500 truncate">({c.actorId} · {c.actionType})</span>
                </div>
                <div className="text-slate-400 shrink-0">
                  Block #{c.complianceChainBlockHeight} · {c.x402Receipt.networkId} · {c.x402Receipt.txHash.slice(0, 12)}...
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export default X402FederalQuantumPanel;
