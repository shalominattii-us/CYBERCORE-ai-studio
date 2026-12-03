#!/usr/bin/env node
/**
 * Headless steady signal stream + sequential (back-to-back) trade test.
 * `npm run signal-stream`
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = path.join(root, 'artifacts', 'lifecycle-signal-stream.json');

async function main() {
  const engineUrl = pathToFileURL(path.join(root, 'src/lib/lifecyclePoeEngine.ts')).href;
  const fixtureUrl = pathToFileURL(path.join(root, 'src/data/lifecyclePoeFixture.ts')).href;
  const [{ runUniverseSignalStream }, { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE }] =
    await Promise.all([import(engineUrl), import(fixtureUrl)]);

  const report = runUniverseSignalStream(
    LIFECYCLE_POE_UNIVERSE.map((u) => ({ symbol: u.symbol, dailyBars: [...u.dailyBars] })),
    {
      startingCashUsd: 100_000,
      orderNotionalUsd: 10_000,
      dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:sequential-stream`,
    },
  );

  const slim = {
    ...report,
    stream: report.stream.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
    perSymbol: report.perSymbol.map((p) => ({
      ...p,
      signals: p.signals.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
      // Keep equity curve for charts.
    })),
  };

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, `${JSON.stringify(slim, null, 2)}\n`, 'utf8');

  const latestOpen = [...report.stream].reverse().filter((s) => s.outcome === 'OPEN');
  const recentActionable = report.stream
    .filter((s) => s.side !== 'HOLD' && s.outcome !== 'OPEN')
    .slice(-8);

  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        generatedAt: report.generatedAt,
        totals: report.totals,
        perSymbol: report.perSymbol.map((p) => ({
          symbol: p.symbol,
          actionableCount: p.actionableCount,
          openCount: p.openCount,
          winRate: p.winRate,
          projectionHitRate: p.projectionHitRate,
          totalReturnPct: p.totalReturnPct,
          endingEquityUsd: p.endingEquityUsd,
          maxDrawdownPct: p.maxDrawdownPct,
          latest: p.latestForecast
            ? {
                asOf: p.latestForecast.asOf,
                side: p.latestForecast.side,
                expectedReturnPct: p.latestForecast.expectedReturnPct,
                predictedClose: p.latestForecast.predictedClose,
                projectedTarget: p.latestForecast.projectedTarget,
                projectedStop: p.latestForecast.projectedStop,
                outcome: p.latestForecast.outcome,
              }
            : null,
        })),
        latestOpenForecasts: latestOpen.map((s) => ({
          symbol: s.symbol,
          asOf: s.asOf,
          side: s.side,
          expectedReturnPct: s.expectedReturnPct,
          predictedClose: s.predictedClose,
          projectedTarget: s.projectedTarget,
          projectedStop: s.projectedStop,
          confidence: s.confidence,
        })),
        recentRealized: recentActionable.map((s) => ({
          symbol: s.symbol,
          asOf: s.asOf.slice(0, 10),
          side: s.side,
          expectedReturnPct: s.expectedReturnPct,
          realizedReturnPct: s.realizedReturnPct,
          pnlUsd: s.pnlUsd,
          outcome: s.outcome,
          projectionHit: s.projectionHit,
        })),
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
