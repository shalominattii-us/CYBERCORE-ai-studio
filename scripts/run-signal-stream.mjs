#!/usr/bin/env node
/**
 * Headless steady signal stream + sequential (back-to-back) trade test.
 * `npm run signal-stream [-- --cash 100000 --notional 10000]`
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = path.join(root, 'artifacts', 'lifecycle-signal-stream.json');

function parseArgs(argv) {
  let cash = 100_000;
  let notional = 10_000;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--cash' || arg === '-c') && argv[i + 1] != null) {
      cash = Number(argv[++i]);
    } else if ((arg === '--notional' || arg === '-n') && argv[i + 1] != null) {
      notional = Number(argv[++i]);
    }
  }
  if (!Number.isFinite(cash) || cash <= 0) throw new Error('--cash must be a positive number');
  if (!Number.isFinite(notional) || notional <= 0) {
    throw new Error('--notional must be a positive number');
  }
  return { cash, notional };
}

async function main() {
  const { cash, notional } = parseArgs(process.argv.slice(2));
  const engineUrl = pathToFileURL(path.join(root, 'src/lib/lifecyclePoeEngine.ts')).href;
  const fixtureUrl = pathToFileURL(path.join(root, 'src/data/lifecyclePoeFixture.ts')).href;
  const [
    { runUniverseSignalStream, slimSignalStreamReport },
    { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE },
  ] = await Promise.all([import(engineUrl), import(fixtureUrl)]);

  const report = runUniverseSignalStream(
    LIFECYCLE_POE_UNIVERSE.map((u) => ({ symbol: u.symbol, dailyBars: [...u.dailyBars] })),
    {
      startingCashUsd: cash,
      orderNotionalUsd: notional,
      dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:sequential-stream`,
    },
  );

  const slim = slimSignalStreamReport(report);

  try {
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, `${JSON.stringify(slim, null, 2)}\n`, 'utf8');
  } catch (err) {
    console.error('Failed to write stream artifact:', err);
    process.exitCode = 1;
  }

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
