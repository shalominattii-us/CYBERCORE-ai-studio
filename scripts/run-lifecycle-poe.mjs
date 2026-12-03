#!/usr/bin/env node
/**
 * Headless 24h prediction lifecycle proof runner.
 * Scans SPY/QQQ/NVDA Robinhood fixture universe, promotes strongest actionable
 * signal through predict → strategy → backtest → shadow → paper → live-gate.
 * Writes artifacts/lifecycle-poe-proof.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const artifactPath = path.join(root, 'artifacts', 'lifecycle-poe-proof.json');

async function main() {
  const engineUrl = pathToFileURL(path.join(root, 'src/lib/lifecyclePoeEngine.ts')).href;
  const fixtureUrl = pathToFileURL(path.join(root, 'src/data/lifecyclePoeFixture.ts')).href;
  const [{ runLifecycleProof, predict24h, decideStrategy }, { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE }] =
    await Promise.all([import(engineUrl), import(fixtureUrl)]);

  const orderNotionalUsd = 10_000;
  const scan = [];
  let best = null;

  for (const candidate of LIFECYCLE_POE_UNIVERSE) {
    const prediction = predict24h(candidate.symbol, [...candidate.hourlyBars], [...candidate.dailyBars]);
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

  const selected = best ?? LIFECYCLE_POE_UNIVERSE[0];
  const proof = runLifecycleProof({
    symbol: selected.symbol,
    dailyBars: [...selected.dailyBars],
    hourlyBars: [...selected.hourlyBars],
    paperCashUsd: 100_000,
    orderNotionalUsd,
    allowLivePromotion: false,
    dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:universe-best=${selected.symbol}`,
  });

  const payload = { ...proof, universeScan: scan };
  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        proofId: proof.proofId,
        selectedSymbol: proof.symbol,
        existenceProven: proof.verdict.existenceProven,
        predictionPct: proof.prediction.expectedReturnPct,
        strategy: proof.strategy.side,
        backtestTrades: proof.backtest.trades.length,
        backtestTotalReturnPct: proof.backtest.totalReturnPct,
        shadow: proof.shadow?.status ?? 'SKIPPED_HOLD',
        paperEquityUsd: proof.paper.equityUsd,
        liveGate: proof.liveGate.status,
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
