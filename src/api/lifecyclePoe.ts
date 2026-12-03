import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE } from '../data/lifecyclePoeFixture';
import {
  decideStrategy,
  predict24h,
  runLifecycleProof,
  type LifecycleProof,
  type OhlcvBar,
} from '../lib/lifecyclePoeEngine';

export const lifecyclePoeRouter = express.Router();

const ARTIFACT_PATH = path.resolve(process.cwd(), 'artifacts', 'lifecycle-poe-proof.json');

let latestProof: LifecycleProof | null = null;

function ensureArtifactDir(): void {
  const dir = path.dirname(ARTIFACT_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function persistProof(proof: LifecycleProof): { persisted: boolean; path: string } {
  try {
    ensureArtifactDir();
    fs.writeFileSync(ARTIFACT_PATH, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
    return { persisted: true, path: ARTIFACT_PATH };
  } catch {
    return { persisted: false, path: ARTIFACT_PATH };
  }
}

function parseBars(raw: unknown): OhlcvBar[] | null {
  if (!Array.isArray(raw)) return null;
  const bars: OhlcvBar[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const beginsAt = String(row.beginsAt ?? row.begins_at ?? '');
    const open = Number(row.open ?? row.open_price);
    const high = Number(row.high ?? row.high_price);
    const low = Number(row.low ?? row.low_price);
    const close = Number(row.close ?? row.close_price);
    const volume = Number(row.volume ?? 0);
    if (!beginsAt || !Number.isFinite(close)) continue;
    bars.push({
      beginsAt,
      open: Number.isFinite(open) ? open : close,
      high: Number.isFinite(high) ? high : close,
      low: Number.isFinite(low) ? low : close,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      interpolated: Boolean(row.interpolated),
    });
  }
  return bars;
}

/**
 * GET /api/lifecycle-poe/status
 */
lifecyclePoeRouter.get('/status', (_req: Request, res: Response) => {
  res.json({
    ready: true,
    defaultSymbol: LIFECYCLE_POE_FIXTURE.symbol,
    dataSource: LIFECYCLE_POE_FIXTURE.dataSource,
    capturedAt: LIFECYCLE_POE_FIXTURE.capturedAt,
    dailyBars: LIFECYCLE_POE_FIXTURE.dailyBars.length,
    hourlyBars: LIFECYCLE_POE_FIXTURE.hourlyBars.length,
    stages: [
      'INGEST',
      'PREDICT_24H',
      'STRATEGY',
      'BACKTEST',
      'SHADOW',
      'PAPER',
      'LIVE_GATE',
    ],
    liveExecution: 'BLOCKED_BY_DEFAULT',
    hasLatestProof: latestProof !== null,
    artifactPath: ARTIFACT_PATH,
  });
});

/**
 * GET /api/lifecycle-poe/latest
 */
lifecyclePoeRouter.get('/latest', (_req: Request, res: Response) => {
  if (!latestProof) {
    // Try disk artifact first
    try {
      if (fs.existsSync(ARTIFACT_PATH)) {
        const raw = fs.readFileSync(ARTIFACT_PATH, 'utf8');
        latestProof = JSON.parse(raw) as LifecycleProof;
      }
    } catch {
      // ignore
    }
  }

  if (!latestProof) {
    res.status(404).json({
      error: 'No lifecycle proof yet. POST /api/lifecycle-poe/run first.',
    });
    return;
  }

  res.json(latestProof);
});

/**
 * POST /api/lifecycle-poe/run
 * Body optional: { symbol, dailyBars, hourlyBars, paperCashUsd, orderNotionalUsd, allowLivePromotion }
 */
lifecyclePoeRouter.post('/run', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const paperCashUsd =
    typeof body.paperCashUsd === 'number' && Number.isFinite(body.paperCashUsd)
      ? body.paperCashUsd
      : 100_000;
  const orderNotionalUsd =
    typeof body.orderNotionalUsd === 'number' && Number.isFinite(body.orderNotionalUsd)
      ? body.orderNotionalUsd
      : 10_000;
  const allowLivePromotion = body.allowLivePromotion === true;
  const requestedSymbol =
    typeof body.symbol === 'string' && body.symbol.trim().length > 0
      ? body.symbol.trim().toUpperCase()
      : null;

  const customDaily = parseBars(body.dailyBars);
  const customHourly = parseBars(body.hourlyBars);

  let selected = {
    symbol: requestedSymbol ?? LIFECYCLE_POE_FIXTURE.symbol,
    dailyBars: customDaily ?? [...LIFECYCLE_POE_FIXTURE.dailyBars],
    hourlyBars: customHourly ?? [...LIFECYCLE_POE_FIXTURE.hourlyBars],
    dataSource:
      customDaily || customHourly ? 'request-body' : LIFECYCLE_POE_FIXTURE.dataSource,
  };

  const scanNotes: Array<Record<string, unknown>> = [];

  // If caller didn't supply custom bars/symbol, scan Robinhood fixture universe and
  // promote the strongest actionable 24h signal through the full lifecycle.
  if (!customDaily && !customHourly && !requestedSymbol) {
    let best:
      | {
          symbol: string;
          dailyBars: OhlcvBar[];
          hourlyBars: OhlcvBar[];
          score: number;
          side: string;
          expectedReturnPct: number;
        }
      | null = null;

    for (const candidate of LIFECYCLE_POE_UNIVERSE) {
      const prediction = predict24h(
        candidate.symbol,
        [...candidate.hourlyBars],
        [...candidate.dailyBars],
      );
      const strategy = decideStrategy(prediction, orderNotionalUsd);
      const score = Math.abs(prediction.expectedReturnPct) * prediction.confidence;
      scanNotes.push({
        symbol: candidate.symbol,
        expectedReturnPct: prediction.expectedReturnPct,
        confidence: prediction.confidence,
        side: strategy.side,
        score,
      });
      if (strategy.side === 'HOLD') continue;
      if (!best || score > best.score) {
        best = {
          symbol: candidate.symbol,
          dailyBars: [...candidate.dailyBars],
          hourlyBars: [...candidate.hourlyBars],
          score,
          side: strategy.side,
          expectedReturnPct: prediction.expectedReturnPct,
        };
      }
    }

    if (best) {
      selected = {
        symbol: best.symbol,
        dailyBars: best.dailyBars,
        hourlyBars: best.hourlyBars,
        dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:universe-best=${best.symbol}`,
      };
    }
  }

  const proof = runLifecycleProof({
    symbol: selected.symbol,
    dailyBars: selected.dailyBars,
    hourlyBars: selected.hourlyBars,
    paperCashUsd,
    orderNotionalUsd,
    allowLivePromotion,
    dataSource: selected.dataSource,
  });

  latestProof = proof;
  const persistence = persistProof(proof);

  res.json({
    ...proof,
    universeScan: scanNotes,
    persistence,
  });
});
