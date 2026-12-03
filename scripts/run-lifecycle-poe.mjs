#!/usr/bin/env node
/**
 * Headless 24h prediction lifecycle proof runner (dev/PoE).
 * Requires tsx: `npm run lifecycle-poe`
 *
 * Scans SPY/QQQ/NVDA Robinhood fixture universe, promotes strongest actionable
 * signal through predict → strategy → backtest → shadow → paper → live-gate.
 * Persists paper-cycle counter so the 1000-cycle live gate is real.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = path.join(root, 'artifacts', 'lifecycle-poe-proof.json');
const cyclesPath = path.join(root, 'artifacts', 'lifecycle-poe-paper-cycles.json');

function readPaperCycles() {
  try {
    if (!fs.existsSync(cyclesPath)) return 0;
    const raw = JSON.parse(fs.readFileSync(cyclesPath, 'utf8'));
    const n = Number(raw.completedPaperCycles ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function writePaperCycles(completedPaperCycles) {
  fs.mkdirSync(path.dirname(cyclesPath), { recursive: true });
  fs.writeFileSync(
    cyclesPath,
    `${JSON.stringify({ completedPaperCycles, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  );
}

async function main() {
  const engineUrl = pathToFileURL(path.join(root, 'src/lib/lifecyclePoeEngine.ts')).href;
  const fixtureUrl = pathToFileURL(path.join(root, 'src/data/lifecyclePoeFixture.ts')).href;
  const [{ runLifecycleProof, predict24h, decideStrategy }, { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE }] =
    await Promise.all([import(engineUrl), import(fixtureUrl)]);

  const orderNotionalUsd = 10_000;
  const scan = [];
  let best = null;

  for (const candidate of LIFECYCLE_POE_UNIVERSE) {
    // Daily-only ranking keeps horizon comparable across symbols.
    const prediction = predict24h(candidate.symbol, [], [...candidate.dailyBars]);
    const strategy = decideStrategy(prediction, orderNotionalUsd);
    const score = Math.abs(prediction.expectedReturnPct) * prediction.confidence;
    scan.push({
      symbol: candidate.symbol,
      expectedReturnPct: prediction.expectedReturnPct,
      confidence: prediction.confidence,
      side: strategy.side,
      score,
    });
    if (strategy.side === 'HOLD') continue;
    if (!best || score > best.score) {
      best = { ...candidate, score, side: strategy.side, expectedReturnPct: prediction.expectedReturnPct };
    }
  }

  if (!best) {
    console.log(
      JSON.stringify(
        {
          existenceProven: true,
          actionableTrade: false,
          message: 'Universe scan produced only HOLD — lifecycle path exists, no paper fill this run.',
          universeScan: scan,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  const priorPaperCycles = readPaperCycles();
  const proof = runLifecycleProof({
    symbol: best.symbol,
    dailyBars: [...best.dailyBars],
    hourlyBars: [...best.hourlyBars],
    paperCashUsd: 100_000,
    orderNotionalUsd,
    allowLivePromotion: false,
    priorPaperCycles,
    dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:universe-best=${best.symbol}`,
  });

  writePaperCycles(proof.verdict.completedPaperCycles);

  const payload = { ...proof, universeScan: scan };
  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        proofId: proof.proofId,
        selectedSymbol: proof.symbol,
        existenceProven: proof.verdict.existenceProven,
        actionableTrade: proof.verdict.actionableTrade,
        predictionPct: proof.prediction.expectedReturnPct,
        strategy: proof.strategy.side,
        backtestTrades: proof.backtest.trades.length,
        backtestTotalReturnPct: proof.backtest.totalReturnPct,
        shadow: proof.shadow?.status ?? 'SKIPPED_HOLD',
        paperEquityUsd: proof.paper.equityUsd,
        liveGate: proof.liveGate.status,
        completedPaperCycles: proof.verdict.completedPaperCycles,
        universeScan: scan,
        stages: proof.stages.map((s) => `${s.stage}:${s.ok ? 'OK' : 'FAIL'}`).join(' → '),
        artifact: artifactPath,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
