import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { LIFECYCLE_POE_FIXTURE, LIFECYCLE_POE_UNIVERSE } from '../data/lifecyclePoeFixture';
import {
  decideStrategy,
  predict24h,
  runLifecycleProof,
  runUniverseSignalStream,
  type LifecycleProof,
  type OhlcvBar,
  type UniverseSignalStreamReport,
} from '../lib/lifecyclePoeEngine';

export const lifecyclePoeRouter = express.Router();

const ARTIFACT_PATH = path.resolve(process.cwd(), 'artifacts', 'lifecycle-poe-proof.json');
const STREAM_ARTIFACT_PATH = path.resolve(
  process.cwd(),
  'artifacts',
  'lifecycle-signal-stream.json',
);
const PAPER_CYCLES_PATH = path.resolve(process.cwd(), 'artifacts', 'lifecycle-poe-paper-cycles.json');

let latestProof: LifecycleProof | null = null;
let latestStream: UniverseSignalStreamReport | null = null;
let latestStreamAtMs = 0;
let streamLoadPromise: Promise<UniverseSignalStreamReport | null> | null = null;
const STREAM_CACHE_TTL_MS = 30 * 60 * 1000;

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

function readPaperCycles(): number {
  try {
    if (!fs.existsSync(PAPER_CYCLES_PATH)) return 0;
    const raw = JSON.parse(fs.readFileSync(PAPER_CYCLES_PATH, 'utf8')) as {
      completedPaperCycles?: number;
    };
    const n = Number(raw.completedPaperCycles ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function writePaperCycles(completedPaperCycles: number): void {
  ensureArtifactDir();
  fs.writeFileSync(
    PAPER_CYCLES_PATH,
    `${JSON.stringify(
      {
        completedPaperCycles,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

function parseBars(raw: unknown): { bars: OhlcvBar[]; skipped: number } | null {
  if (!Array.isArray(raw)) return null;
  const bars: OhlcvBar[] = [];
  let skipped = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      skipped += 1;
      continue;
    }
    const row = item as Record<string, unknown>;
    const beginsAt = String(row.beginsAt ?? row.begins_at ?? '');
    const open = Number(row.open ?? row.open_price);
    const high = Number(row.high ?? row.high_price);
    const low = Number(row.low ?? row.low_price);
    const close = Number(row.close ?? row.close_price);
    const volume = Number(row.volume ?? 0);
    if (!beginsAt || !Number.isFinite(close) || close <= 0) {
      skipped += 1;
      continue;
    }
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
  return { bars, skipped };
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
  if (
    body.allowLivePromotion !== undefined &&
    body.allowLivePromotion !== null &&
    typeof body.allowLivePromotion !== 'boolean'
  ) {
    res.status(400).json({
      error: 'allowLivePromotion must be a boolean when provided',
    });
    return;
  }
  const allowLivePromotion = body.allowLivePromotion === true;
  const requestedSymbol =
    typeof body.symbol === 'string' && body.symbol.trim().length > 0
      ? body.symbol.trim().toUpperCase()
      : null;

  const customDailyParsed = parseBars(body.dailyBars);
  const customHourlyParsed = parseBars(body.hourlyBars);
  if (body.dailyBars !== undefined && customDailyParsed && customDailyParsed.bars.length === 0) {
    res.status(400).json({
      error: 'dailyBars contained no valid bars',
      skipped: customDailyParsed.skipped,
    });
    return;
  }
  if (body.hourlyBars !== undefined && customHourlyParsed && customHourlyParsed.bars.length === 0) {
    res.status(400).json({
      error: 'hourlyBars contained no valid bars',
      skipped: customHourlyParsed.skipped,
    });
    return;
  }
  const customDaily = customDailyParsed?.bars ?? null;
  const customHourly = customHourlyParsed?.bars ?? null;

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
      // Rank on daily bars only so SPY (has hourly) and NVDA/QQQ (daily-only)
      // share the same 1-session / ~24h forecast horizon during selection.
      const prediction = predict24h(candidate.symbol, [], [...candidate.dailyBars]);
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

  const priorPaperCycles = readPaperCycles();
  const proof = runLifecycleProof({
    symbol: selected.symbol,
    dailyBars: selected.dailyBars,
    hourlyBars: selected.hourlyBars,
    paperCashUsd,
    orderNotionalUsd,
    allowLivePromotion,
    priorPaperCycles,
    dataSource: selected.dataSource,
  });

  writePaperCycles(proof.verdict.completedPaperCycles);
  latestProof = proof;
  const persistence = persistProof(proof);

  res.json({
    ...proof,
    universeScan: scanNotes,
    barParse:
      customDailyParsed || customHourlyParsed
        ? {
            dailySkipped: customDailyParsed?.skipped ?? 0,
            hourlySkipped: customHourlyParsed?.skipped ?? 0,
          }
        : undefined,
    persistence,
  });
});

function persistStream(report: UniverseSignalStreamReport): { persisted: boolean; path: string } {
  try {
    ensureArtifactDir();
    // Slim artifact: drop full HOLD rows from disk copy to keep size sane; API returns full.
    const slim = {
      ...report,
      stream: report.stream.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
      perSymbol: report.perSymbol.map((p) => ({
        ...p,
        signals: p.signals.filter((s) => s.side !== 'HOLD' || s.outcome === 'OPEN'),
      })),
    };
    fs.writeFileSync(STREAM_ARTIFACT_PATH, `${JSON.stringify(slim, null, 2)}\n`, 'utf8');
    return { persisted: true, path: STREAM_ARTIFACT_PATH };
  } catch (err) {
    console.error('Failed to persist stream artifact:', err);
    return { persisted: false, path: STREAM_ARTIFACT_PATH };
  }
}

function streamCacheFresh(): boolean {
  return latestStream != null && Date.now() - latestStreamAtMs < STREAM_CACHE_TTL_MS;
}

function loadStreamFromDisk(): Promise<UniverseSignalStreamReport | null> {
  if (streamCacheFresh()) return Promise.resolve(latestStream);
  if (streamLoadPromise) return streamLoadPromise;

  streamLoadPromise = Promise.resolve()
    .then(() => {
      if (!fs.existsSync(STREAM_ARTIFACT_PATH)) return null;
      const raw = fs.readFileSync(STREAM_ARTIFACT_PATH, 'utf8');
      return JSON.parse(raw) as UniverseSignalStreamReport;
    })
    .then((parsed) => {
      if (parsed) {
        latestStream = parsed;
        latestStreamAtMs = Date.now();
      }
      return parsed;
    })
    .catch((err) => {
      console.error('Failed to load stream artifact:', err);
      return null;
    })
    .finally(() => {
      streamLoadPromise = null;
    });

  return streamLoadPromise;
}

/**
 * GET /api/lifecycle-poe/stream
 */
lifecyclePoeRouter.get('/stream', async (_req: Request, res: Response) => {
  const report = await loadStreamFromDisk();
  if (!report) {
    res.status(404).json({
      error: 'No signal stream yet. POST /api/lifecycle-poe/stream first.',
    });
    return;
  }
  res.json(report);
});

/**
 * POST /api/lifecycle-poe/stream
 * Body optional: { paperCashUsd, orderNotionalUsd, symbol }
 * Runs sequential back-to-back trade test across the fixture universe
 * (or a single symbol) and returns the steady signal/forecast stream.
 */
lifecyclePoeRouter.post('/stream', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const paperCashUsd =
    typeof body.paperCashUsd === 'number' && Number.isFinite(body.paperCashUsd)
      ? body.paperCashUsd
      : 100_000;
  const orderNotionalUsd =
    typeof body.orderNotionalUsd === 'number' && Number.isFinite(body.orderNotionalUsd)
      ? body.orderNotionalUsd
      : 10_000;
  if (paperCashUsd <= 0) {
    res.status(400).json({ error: 'paperCashUsd must be positive' });
    return;
  }
  if (orderNotionalUsd <= 0) {
    res.status(400).json({ error: 'orderNotionalUsd must be positive' });
    return;
  }

  const knownSymbols: string[] = LIFECYCLE_POE_UNIVERSE.map((u) => u.symbol);
  const requestedSymbol =
    typeof body.symbol === 'string' && body.symbol.trim().length > 0
      ? body.symbol.trim().toUpperCase()
      : null;
  if (requestedSymbol && !knownSymbols.includes(requestedSymbol)) {
    res.status(400).json({
      error: `Unknown symbol ${requestedSymbol}. Use one of ${knownSymbols.join(', ')}`,
    });
    return;
  }

  const universe = requestedSymbol
    ? LIFECYCLE_POE_UNIVERSE.filter((u) => u.symbol === requestedSymbol)
    : LIFECYCLE_POE_UNIVERSE;

  const report = runUniverseSignalStream(
    universe.map((u) => ({ symbol: u.symbol, dailyBars: [...u.dailyBars] })),
    {
      startingCashUsd: paperCashUsd,
      orderNotionalUsd,
      dataSource: `${LIFECYCLE_POE_FIXTURE.dataSource}:sequential-stream`,
    },
  );

  latestStream = report;
  latestStreamAtMs = Date.now();
  const persistence = persistStream(report);
  res.json({ ...report, persistence });
});
