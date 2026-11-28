// Token Radar — scoring model, second revision.
//
// A sealed snapshot goes in; a ranked board comes out. Every protocol the
// snapshot lists as pre-token and rankable is scored, watchlist or not, so
// the board is the whole field instead of a capped slice. Protocols that
// already have a token are kept apart: the dashboard shows them with the
// market's own figures, never folded into the ranking.
//
// The score is a pure function of the snapshot's own numbers:
//
//   base     = tvl_usd * 0.25
//   growth   = clamp(change_7d, -60, 120)   (percent)
//   growth×  = 1 + growth / 100 * 0.65
//   maturity = 0.6 + min(age_days, 1095) / 1095 * 0.4   (age unknown: 365)
//   chain×   = 1 + 0.02 * min(chains - 1, 5)
//   implied  = max(1, round(base * growth× * maturity * chain×))
//
// Why these weights: a pre-token protocol whose TVL compounds week after
// week is the one whose launch would land on a rising base, so growth earns
// the most weight. Maturity pays for time spent running without a token —
// the longer the runway, the bigger the audience a launch meets. Chain
// breadth is only a small bonus for distribution. No name is ever given
// special treatment: one function scores every row.

/** One protocol entry from the sealed snapshot: the ten fields it carries. */
export interface SnapshotProtocol {
  name: string;
  slug: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  mcap_usd: number | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document the scorer reads. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's tunable numbers, exactly as the dashboard states them. */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_cap: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25, growth_weight: 0.65,
  growth_floor: -60, growth_cap: 120,
  maturity_floor: 0.6, maturity_range: 0.4,
  maturity_days: 1095, unknown_age_days: 365,
  chain_step: 0.02, chain_cap: 5,
};

/** The model's version label, which the dashboard names. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the dashboard's Live token view carries. */
export const LIVE_ROWS = 24;

/** One step of a farm plan: the action, what it costs, how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: a ranked board row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row; the page builds farm plans itself. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model behind them. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  watchlist: string[];
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Raised when the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/** The value when it is a finite number, `fallback` otherwise. */
function asFinite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, never below zero; null when either date is missing or unparsable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / MS_PER_DAY));
}

/** The multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): { implied: number; growthPct: number; growthMult: number; maturityMult: number; chainMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = asFinite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const cappedAge = Math.min(Math.max(ageForModel, 0), model.maturity_days);
  const maturityMult = model.maturity_floor + (cappedAge / model.maturity_days) * model.maturity_range;
  const extraChains = Math.min(Math.max(protocol.chains.length - 1, 0), model.chain_cap);
  const chainMult = 1 + extraChains * model.chain_step;
  const base = protocol.tvl_usd * model.base_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult));
  return { implied, growthPct, growthMult, maturityMult, chainMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED_NAME = new RegExp('\\s(V\\d+(\\.\\d+)?|v\\d+(\\.\\d+)?|\\d+\\.\\d+)$');

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Categories the watchlist rule leaves out: a wrapped, staked or bridged
 * product of a protocol whose token already trades is not a launch
 * candidate, whatever its TVL. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Names that begin with an exchange's name are that exchange's product. */
const EXCHANGE_PREFIX = new RegExp('^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\\b', 'i');

/** A whole word wrapped, staked or staking anywhere in the name. */
const WRAPPED_WORD = new RegExp('\\bwrapped\\b|\\bstaked\\b|\\bstaking\\b', 'i');

/**
 * Whether a protocol is one the board may rank: pre-token, and not a wrapped,
 * staked or bridged product of a token that already trades, by the same rule
 * the snapshot's watchlist uses, minus its TVL floor (the early rows below
 * the floor are the point of the radar). A name ending in a version marker is
 * a pool of another protocol, not a launch of its own.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED_NAME.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** The snapshot's protocols indexed by slug. */
function indexBySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const index = new Map<string, SnapshotProtocol>();
  for (const protocol of protocols) index.set(protocol.slug, protocol);
  return index;
}

/** Strongest implied value first; ties break on slug so the order is stable. */
function byScoreDesc(a: ScoredProtocol, b: ScoredProtocol): number {
  if (b.implied !== a.implied) return b.implied - a.implied;
  if (a.protocol.slug < b.protocol.slug) return -1;
  if (a.protocol.slug > b.protocol.slug) return 1;
  return 0;
}

interface ScoredProtocol {
  protocol: SnapshotProtocol;
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  age: number | null;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = indexBySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug is ranked, even one the snapshot
  // no longer carries (it cannot, but coverage is the gate's row and is never
  // gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const found = index.get(slug);
    if (found !== undefined) chosen.set(slug, found);
  }
  // The early radar is every other rankable pre-token protocol, not a capped
  // top slice by TVL: the radar exists to find the early ones, so it ranks
  // all of them and lets implied value order them.
  for (const protocol of snapshot.protocols) {
    if (!chosen.has(protocol.slug) && isRankable(protocol)) chosen.set(protocol.slug, protocol);
  }

  const scored: ScoredProtocol[] = [];
  for (const protocol of chosen.values()) {
    const outcome = impliedValue(protocol, snapshot.as_of, model);
    scored.push({
      protocol,
      implied: outcome.implied,
      growthPct: outcome.growthPct,
      growthMult: outcome.growthMult,
      maturityMult: outcome.maturityMult,
      chainMult: outcome.chainMult,
      age: outcome.age,
    });
  }
  scored.sort(byScoreDesc);
  return scored.map((entry, position) => ({
    rank: position + 1, slug: entry.protocol.slug, name: entry.protocol.name,
    category: entry.protocol.category, chains: entry.protocol.chains,
    tvl_usd: entry.protocol.tvl_usd, change_7d: entry.protocol.change_7d,
    mcap_usd: entry.protocol.mcap_usd, listed_at: entry.protocol.listed_at,
    gecko_id: entry.protocol.gecko_id, symbol: entry.protocol.symbol,
    token_status: 'pre-token', age_days: entry.age,
    implied_value_usd: entry.implied,
    model: { base_multiple: model.base_multiple, growth_pct: entry.growthPct,
      growth_multiplier: round4(entry.growthMult), maturity_multiplier: round4(entry.maturityMult),
      chain_multiplier: round4(entry.chainMult), age_days: entry.age },
    farm_steps: farmSteps(entry.protocol, entry.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One step as a single string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let joined = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (joined.length > 600) joined = `${joined.slice(0, 596)}...`;
  if (joined.length < 20) joined = `${joined} Hold the position and check the protocol's own page.`;
  return joined;
}

/** The first chain a protocol names, or a neutral phrase. */
function primaryChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function positionSize(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdWindowDays(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** One category rule: the keywords that select it, and the action it writes. */
interface CategoryRule {
  keys: string[];
  write: (name: string, capital: number, chain: string) => string;
}

/**
 * The category's one action, in the words a farmer can follow. The rules
 * run in order and the first match wins, so a category naming two things
 * takes the earlier rule's action.
 */
const CATEGORY_RULES: CategoryRule[] = [
  { keys: ['lend', 'cdp', 'collateral'],
    write: (nm, cap, ch) => `Supply $${cap} of USDC to ${nm} on ${ch} and keep the position open.` },
  { keys: ['dex', 'yield', 'leveraged farm'],
    write: (nm, cap, ch) => `Provide $${cap} of liquidity to ${nm}'s main pool on ${ch} and keep the position open.` },
  { keys: ['bridge'],
    write: (nm, cap, ch) => `Bridge $${cap} of USDC to ${ch} through ${nm} and use the bridged funds in its app.` },
  { keys: ['staking', 'restak'],
    write: (nm, cap, ch) => `Stake $${cap} of the chain's staking asset through ${nm} and keep the receipt.` },
  { keys: ['perpetual', 'derivative', 'options'],
    write: (nm, cap, ch) => `Deposit $${cap} of USDC as margin on ${nm} and open one small hedge.` },
  { keys: ['prediction'],
    write: (nm, cap, ch) => `Fund $${cap} and place one market position on ${nm}.` },
  { keys: ['curator', 'allocator', 'vault'],
    write: (nm, cap, ch) => `Deposit $${cap} into a ${nm} vault on ${ch} and keep the shares.` },
  { keys: ['stable'],
    write: (nm, cap, ch) => `Mint or deposit $${cap} of the stable asset through ${nm} on ${ch}.` },
  { keys: ['rwa'],
    write: (nm, cap, ch) => `Mint $${cap} of the protocol's yield asset on ${ch} and hold it.` },
  { keys: ['insurance'],
    write: (nm, cap, ch) => `Buy $${cap} of cover from ${nm} on ${ch} and keep the policy.` },
  { keys: ['gaming', 'game'],
    write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch}, play one session, and keep the in-game assets.` },
  { keys: ['ai', 'depin'],
    write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and run one qualifying job or node session.` },
  { keys: ['social'],
    write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and complete one social action it counts.` },
  { keys: ['farm', 'launchpad'],
    write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and join one live farm or sale.` },
];

/** The fallback action for a category no rule names. */
function defaultAction(name: string, capital: number, chain: string): string {
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's action for a protocol, by the first rule its category matches. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const category = (p.category ?? '').toLowerCase();
  for (const rule of CATEGORY_RULES) {
    if (rule.keys.some((key) => category.includes(key))) return rule.write(p.name, capital, chain);
  }
  return defaultAction(p.name, capital, chain);
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time.
 * The plan is derived from the protocol's own record (category, chains, TVL,
 * age), never from a hand-written list of names. The first step checks the
 * record still shows no token before any money moves, and the last step is a
 * plain risk note, because a farm plan that never says what can go wrong is
 * not a plan a reader should follow.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = primaryChain(p);
  const capital = positionSize(p);
  const hold = holdWindowDays(age);
  const action = actionFor(p, capital, chain);
  const gas = capital >= 150 ? 8 : 4;
  return [
    {
      text: 'Check that ' + p.name + ' still records no token on the protocol index ' +
        'before you spend anything, since a launch after this snapshot changes the plan.',
      cost: 'nothing to check',
      time: '5 minutes',
    },
    {
      text: 'Use a fresh wallet that holds only the funds you plan to farm, ' +
        'and keep its seed phrase offline.',
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: 'Make one qualifying action each week, such as a deposit, ' +
        'a borrow, a swap or a vote.',
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: 'Hold the position for at least ' + hold + ' days so the activity is counted ' +
        'in more than one snapshot.',
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: "Before you withdraw, open the protocol's own points or rewards page " +
        'and claim only from the link it publishes.',
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Only farm money you can afford to lose: the token may never launch, ' +
        'the position can fall in value, and a snapshot can miss a week of activity.',
      cost: `at most the $${capital} you put in`,
      time: 'read this before you start',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const trading = snapshot.protocols.filter((p) => !isPreToken(p) && p.category !== 'CEX');
  trading.sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd);
  return trading.slice(0, LIVE_ROWS).map((p) => ({
    slug: p.slug, name: p.name, category: p.category,
    chains: p.chains, tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd, change_7d: p.change_7d,
  }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank, slug: row.slug, name: row.name,
    category: row.category, chains: row.chains,
    tvl_usd: row.tvl_usd, change_7d: row.change_7d,
    mcap_usd: row.mcap_usd, listed_at: row.listed_at,
    age_days: row.age_days, implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((row) => !watchlist.has(row.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model, model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length, watchlist: [...snapshot.watchlist],
    board_size: board.length, early_size: early, live_size: live.length,
    rows: board.map(radarRow), live,
  };
  return { board, radar };
}

/** Throw a SnapshotError with `message`. */
function refuse(message: string): never {
  throw new SnapshotError(message);
}

/** `value` as a plain object, or refuse. */
function asObject(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) refuse(message);
  return value as Record<string, unknown>;
}

/** A string field of `record`, or null when it is absent or not a string. */
function optString(record: Record<string, unknown>, key: string): string | null {
  return typeof record[key] === 'string' ? (record[key] as string) : null;
}

/** A finite-number field of `record`, or null when it is absent or not finite. */
function optNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    refuse('snapshot.json is not JSON');
  }
  const doc = asObject(raw, 'snapshot.json is not a JSON object');
  if (typeof doc.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(doc.as_of)) refuse('snapshot.json has no as_of date');
  if (typeof doc.source !== 'string') refuse('snapshot.json has no source');
  if (typeof doc.floor_usd !== 'number' || !Number.isSafeInteger(doc.floor_usd) || doc.floor_usd <= 0) {
    refuse('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(doc.protocols)) refuse('snapshot.json has no protocols array');
  if (!Array.isArray(doc.watchlist) || doc.watchlist.some((slug) => typeof slug !== 'string')) {
    refuse('snapshot.json has no watchlist of slugs');
  }
  const protocols = doc.protocols.map((entry, i) => {
    const record = asObject(entry, `snapshot.json's protocol ${i} is not an object`);
    if (typeof record.slug !== 'string' || typeof record.name !== 'string' ||
        typeof record.tvl_usd !== 'number' || !Number.isFinite(record.tvl_usd)) {
      refuse(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: record.slug, name: record.name,
      category: optString(record, 'category'),
      chains: Array.isArray(record.chains)
        ? record.chains.filter((chain): chain is string => typeof chain === 'string')
        : [],
      tvl_usd: record.tvl_usd,
      change_7d: optNumber(record, 'change_7d'),
      mcap_usd: optNumber(record, 'mcap_usd'),
      listed_at: optString(record, 'listed_at'),
      gecko_id: optString(record, 'gecko_id'),
      symbol: optString(record, 'symbol'),
    };
  });
  return {
    as_of: doc.as_of,
    source: doc.source,
    floor_usd: doc.floor_usd,
    protocols,
    watchlist: doc.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const present = new Set(board.map((row) => row.slug));
  const missing = snapshot.watchlist.filter((slug) => !present.has(slug));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }
  const ranks = board.map((row) => row.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const row of board) {
    const steps = row.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${row.slug} has ${steps.length} farm steps`;
    for (const step of steps) {
      if (step.length < 20 || step.length > 600) return `${row.slug} has a farm step of ${step.length} characters`;
    }
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `${row.slug} has implied value ${row.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
