import type { AiFunction } from '../shared/ai/ai-function';

export type NodeEnv = 'development' | 'test' | 'production';

export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'default',
] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface AiFunctionConfig {
  /** The switch the app reads in /api/status. Off keeps the manual path. */
  enabled: boolean;
  provider: string;
  /** OpenRouter model slug, `author/model`. Any model it serves can be chosen. */
  model: string;
  /**
   * Who receives the data, as the person's permission names it. It changes
   * when the model's author changes, so the person is asked again.
   */
  recipient: string;
  /** `default` sends nothing and leaves the model's own setting. */
  reasoningEffort: ReasoningEffort;
  /** Only endpoints that keep nothing after answering (`provider.zdr`). */
  zeroDataRetention: boolean;
  dailyLimit: number;
  monthlyLimit: number;
  /**
   * Reserved against the budget before each call and booked when the real
   * cost is unknown. It must cover the most expensive call of the model.
   */
  reserveMicroUsd: number;
}

/**
 * Where the fitting room's two photos go, as the app's confirmation shows it.
 * Mirrors `TryOnRoute` in the app: the notice is written from these values.
 */
export interface TryOnRoute {
  /** True when nothing leaves this process and no picture is generated. */
  simulated: boolean;
  /** Who receives both photos, in the order they travel. */
  processors: string[];
  /** Days a processor may keep the photos; 0 when dropped after answering. */
  retentionDays: number;
}

/**
 * The fitting room (ADR-014): the only function that receives a photo of a
 * person. Its switch is its own, and it is on only with a complete route.
 */
export interface TryOnConfig {
  enabled: boolean;
  provider: string;
  /** OpenRouter image model slug. Null with the simulated provider. */
  model: string | null;
  /** The one OpenRouter provider the request is pinned to, without fallback. */
  upstreamProvider: string | null;
  /** Asks OpenRouter to route to zero-data-retention endpoints only. */
  zeroDataRetention: boolean;
  /** Sent only when set: support and cost vary per model. */
  resolution: string | null;
  quality: string | null;
  route: TryOnRoute;
  /** Editing a picture takes far longer than a text answer. */
  timeoutMs: number;
  dailyLimit: number;
  monthlyLimit: number;
  /** Per picture. Unmeasured, so conservative; see the README. */
  reserveMicroUsd: number;
  /** Its own cap, inside the overall AI budget. */
  budget: { dailyMicroUsd: number; monthlyMicroUsd: number };
}

export interface AiConfig {
  /** Calls per person and minute, across every function. */
  ratePerMinute: number;
  providerTimeoutMs: number;
  budget: { dailyMicroUsd: number; monthlyMicroUsd: number };
  functions: Record<AiFunction, AiFunctionConfig>;
  tryOn: TryOnConfig;
  /** Secret. Read by the provider adapter only; never logged or returned. */
  openRouterApiKey: string | null;
}

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  appVersion: string;
  corsOrigins: string[];
  databaseUrl: string;
  auth: {
    issuer: string;
    jwksUrl: string;
    audience: string;
    reauthenticationMaxAgeSeconds: number;
  };
  identityAdmin: { baseUrl: string; secretKey: string | null };
  tasks: { audience: string; serviceAccountEmail: string } | null;
  ai: AiConfig;
}

type Environment = Record<string, string | undefined>;

const NODE_ENVS: readonly NodeEnv[] = ['development', 'test', 'production'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1'];
const REAUTHENTICATION_MAX_AGE_SECONDS = 10 * 60;
const PROVIDER_TIMEOUT_MS = 20_000;

/** Returns canned answers. It exists to exercise limits without spending. */
export const SIMULATED_PROVIDER = 'simulated';
/** One key, any model: the model is chosen by configuration, not by code. */
export const OPENROUTER_PROVIDER = 'openrouter';
const AI_PROVIDERS = [SIMULATED_PROVIDER, OPENROUTER_PROVIDER];

/**
 * Both functions start on Claude Opus 5.5, at 4 and 20 USD per million input
 * and output tokens. Its thinking cannot be turned off, so `low` is the floor.
 */
const DEFAULT_MODEL = 'anthropic/claude-opus-5.5';

/** `author/model`, with an optional variant such as `:free`. */
const MODEL_SLUG = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._:-]*$/;

/** OpenRouter provider slug: `provider[/variant][/region][/tier]`. */
const UPSTREAM_PROVIDER_SLUG =
  /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9.-]*){0,3}$/;
/** A name the app shows to the person: plain text, nothing to interpret. */
const PROCESSOR_NAME = /^[A-Za-z0-9][A-Za-z0-9 .&-]{0,39}$/;
/** Every photo of the fitting room passes through OpenRouter first. */
const OPENROUTER_PROCESSOR = 'OpenRouter';
const MAX_RETENTION_DAYS = 3_650;
/** Values OpenRouter's image API documents; which apply depends on the model. */
export const TRY_ON_RESOLUTIONS = [
  '512',
  '768',
  '1K',
  '1.5K',
  '2K',
  '2.5K',
  '3.5K',
  '4K',
] as const;
export const TRY_ON_QUALITIES = ['auto', 'low', 'medium', 'high'] as const;
const TRY_ON_TIMEOUT_MS = { fallback: 120_000, min: 5_000, max: 280_000 };

/** Names the offending variables only; a value never reaches a log. */
export class ConfigurationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration: ${problems.join('; ')}`);
    this.name = 'ConfigurationError';
  }
}

export function loadConfiguration(): AppConfig {
  return parseEnvironment(process.env);
}

/** Startup fails on missing or insecure configuration instead of serving with it. */
export function parseEnvironment(env: Environment): AppConfig {
  const problems: string[] = [];
  const read = (name: string) => env[name]?.trim() || undefined;

  const nodeEnv = (read('NODE_ENV') ?? 'development') as NodeEnv;
  if (!NODE_ENVS.includes(nodeEnv))
    problems.push('NODE_ENV must be development, test or production');
  const isProduction = nodeEnv === 'production';

  const port = Number(read('PORT') ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    problems.push('PORT must be a valid port');

  const databaseUrl = read('DATABASE_URL') ?? '';
  problems.push(...databaseUrlProblems(databaseUrl));

  const supabaseUrl = parseUrl(read('SUPABASE_URL'));
  if (!supabaseUrl) problems.push('SUPABASE_URL must be a valid URL');
  else if (!isSecureOrigin(supabaseUrl, isProduction))
    problems.push('SUPABASE_URL must use https');
  const authBaseUrl = `${supabaseUrl?.origin ?? ''}/auth/v1`;

  const secretKey = read('SUPABASE_SECRET_KEY') ?? null;
  if (isProduction && !secretKey)
    problems.push('SUPABASE_SECRET_KEY is required in production');

  const corsOrigins = (read('CORS_ORIGINS') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.some((origin) => !isExplicitOrigin(origin)))
    problems.push('CORS_ORIGINS must list explicit origins');

  const tasksAudience = read('TASKS_OIDC_AUDIENCE');
  const tasksEmail = read('TASKS_SERVICE_ACCOUNT_EMAIL');
  if (!!tasksAudience !== !!tasksEmail)
    problems.push(
      'TASKS_OIDC_AUDIENCE and TASKS_SERVICE_ACCOUNT_EMAIL go together',
    );
  else if (isProduction && !tasksAudience)
    problems.push('TASKS_OIDC_AUDIENCE is required in production');

  const ai: AiConfig = {
    ratePerMinute: readCount(env, 'AI_RATE_PER_MINUTE', 6, problems),
    providerTimeoutMs: PROVIDER_TIMEOUT_MS,
    budget: {
      dailyMicroUsd: readCount(
        env,
        'AI_BUDGET_DAILY_MICROUSD',
        2_000_000,
        problems,
      ),
      monthlyMicroUsd: readCount(
        env,
        'AI_BUDGET_MONTHLY_MICROUSD',
        20_000_000,
        problems,
      ),
    },
    functions: {
      'garment-analysis': readAiFunction(env, problems, isProduction, {
        prefix: 'AI_GARMENT',
        flag: 'FEATURE_GARMENT_ANALYSIS',
        model: DEFAULT_MODEL,
        reasoningEffort: 'low',
        // ~3,000 input tokens with the reduced photo plus the output ceiling.
        reserveMicroUsd: 40_000,
        dailyLimit: 30,
        monthlyLimit: 150,
      }),
      'outfit-choice': readAiFunction(env, problems, isProduction, {
        prefix: 'AI_OUTFIT',
        flag: 'FEATURE_OUTFIT_CHOICE',
        model: DEFAULT_MODEL,
        reasoningEffort: 'low',
        // The plan's ceiling for a choice: ~1,450 input tokens plus the output.
        reserveMicroUsd: 34_000,
        dailyLimit: 10,
        monthlyLimit: 100,
      }),
    },
    tryOn: readTryOn(env, problems, isProduction),
    openRouterApiKey: read('OPENROUTER_API_KEY') ?? null,
  };

  if (problems.length > 0) throw new ConfigurationError(problems);

  return {
    nodeEnv,
    port,
    appVersion: read('APP_VERSION') ?? 'dev',
    corsOrigins,
    databaseUrl,
    auth: {
      issuer: authBaseUrl,
      jwksUrl: `${authBaseUrl}/.well-known/jwks.json`,
      audience: read('AUTH_AUDIENCE') ?? 'authenticated',
      reauthenticationMaxAgeSeconds: REAUTHENTICATION_MAX_AGE_SECONDS,
    },
    identityAdmin: { baseUrl: authBaseUrl, secretKey },
    tasks:
      tasksAudience && tasksEmail
        ? { audience: tasksAudience, serviceAccountEmail: tasksEmail }
        : null,
    ai,
  };
}

function parseUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isSecureOrigin(url: URL, isProduction: boolean): boolean {
  if (url.protocol === 'https:') return true;
  return !isProduction && LOOPBACK_HOSTS.includes(url.hostname);
}

function isExplicitOrigin(origin: string): boolean {
  const url = parseUrl(origin);
  return !!url && url.origin === origin;
}

/** The superuser is reserved for DIRECT_URL: the runtime role has no DELETE. */
function databaseUrlProblems(databaseUrl: string): string[] {
  const url = parseUrl(databaseUrl);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol))
    return ['DATABASE_URL must be a postgres URL'];
  const isSuperuser =
    url.username === 'postgres' || url.username.startsWith('postgres.');
  return isSuperuser
    ? ['DATABASE_URL must use the limited runtime role, not postgres']
    : [];
}

function readFlag(env: Environment, name: string, problems: string[]): boolean {
  const value = env[name]?.trim() || 'false';
  if (value !== 'true' && value !== 'false')
    problems.push(`${name} must be true or false`);
  return value === 'true';
}

function readCount(
  env: Environment,
  name: string,
  fallback: number,
  problems: string[],
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1)
    problems.push(`${name} must be a positive integer`);
  return value;
}

function readAiFunction(
  env: Environment,
  problems: string[],
  isProduction: boolean,
  defaults: {
    prefix: string;
    flag: string;
    model: string;
    reasoningEffort: ReasoningEffort;
    reserveMicroUsd: number;
    dailyLimit: number;
    monthlyLimit: number;
  },
): AiFunctionConfig {
  const { prefix, flag } = defaults;
  const enabled = readFlag(env, flag, problems);
  const provider = env[`${prefix}_PROVIDER`]?.trim() || SIMULATED_PROVIDER;
  const model = env[`${prefix}_MODEL`]?.trim() || defaults.model;
  const reasoningEffort = (env[`${prefix}_REASONING_EFFORT`]?.trim() ||
    defaults.reasoningEffort) as ReasoningEffort;

  if (!AI_PROVIDERS.includes(provider))
    problems.push(`${prefix}_PROVIDER is not a known provider`);
  else if (provider === OPENROUTER_PROVIDER && !env.OPENROUTER_API_KEY?.trim())
    problems.push(`OPENROUTER_API_KEY is required by ${prefix}_PROVIDER`);
  if (!MODEL_SLUG.test(model))
    problems.push(`${prefix}_MODEL must be an OpenRouter slug, author/model`);
  if (!REASONING_EFFORTS.includes(reasoningEffort))
    problems.push(
      `${prefix}_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(', ')}`,
    );
  if (isProduction && enabled && provider === SIMULATED_PROVIDER)
    problems.push(`${flag} cannot use the simulated provider in production`);

  return {
    enabled,
    provider,
    model,
    recipient:
      provider === OPENROUTER_PROVIDER
        ? `${OPENROUTER_PROVIDER}:${model.split('/')[0]}`
        : provider,
    reasoningEffort,
    zeroDataRetention: readFlag(env, `${prefix}_ZDR`, problems),
    dailyLimit: readCount(
      env,
      `${prefix}_DAILY_LIMIT`,
      defaults.dailyLimit,
      problems,
    ),
    monthlyLimit: readCount(
      env,
      `${prefix}_MONTHLY_LIMIT`,
      defaults.monthlyLimit,
      problems,
    ),
    reserveMicroUsd: readCount(
      env,
      `${prefix}_RESERVE_MICROUSD`,
      defaults.reserveMicroUsd,
      problems,
    ),
  };
}

/**
 * The fitting room never runs half-configured: with a real provider every
 * part of the route is required, whatever the switch says, and the notice
 * the app shows cannot leave OpenRouter out.
 */
function readTryOn(
  env: Environment,
  problems: string[],
  isProduction: boolean,
): TryOnConfig {
  const read = (name: string) => env[name]?.trim() || undefined;
  const enabled = readFlag(env, 'FEATURE_TRY_ON', problems);
  const provider = read('TRY_ON_PROVIDER') ?? SIMULATED_PROVIDER;
  const isReal = provider === OPENROUTER_PROVIDER;
  const model = read('TRY_ON_MODEL') ?? null;
  const upstreamProvider = read('TRY_ON_UPSTREAM_PROVIDER') ?? null;
  const zeroDataRetention = readFlag(env, 'TRY_ON_ZDR', problems);
  const resolution = read('TRY_ON_RESOLUTION') ?? null;
  const quality = read('TRY_ON_QUALITY') ?? null;
  const processors = (read('TRY_ON_PROCESSORS') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const rawRetention = read('TRY_ON_RETENTION_DAYS');
  const retentionDays = Number(rawRetention ?? Number.NaN);
  const rawTimeout = read('TRY_ON_TIMEOUT_MS');
  const timeoutMs = rawTimeout
    ? Number(rawTimeout)
    : TRY_ON_TIMEOUT_MS.fallback;

  if (!AI_PROVIDERS.includes(provider))
    problems.push('TRY_ON_PROVIDER is not a known provider');
  if (isProduction && enabled && provider === SIMULATED_PROVIDER)
    problems.push(
      'FEATURE_TRY_ON cannot use the simulated provider in production',
    );
  if (model !== null && !MODEL_SLUG.test(model))
    problems.push('TRY_ON_MODEL must be an OpenRouter slug, author/model');
  if (
    upstreamProvider !== null &&
    !UPSTREAM_PROVIDER_SLUG.test(upstreamProvider)
  )
    problems.push(
      'TRY_ON_UPSTREAM_PROVIDER must be an OpenRouter provider slug',
    );
  if (processors.some((name) => !PROCESSOR_NAME.test(name)))
    problems.push('TRY_ON_PROCESSORS must list plain names, comma separated');
  if (
    rawRetention !== undefined &&
    !(
      Number.isInteger(retentionDays) &&
      retentionDays >= 0 &&
      retentionDays <= MAX_RETENTION_DAYS
    )
  )
    problems.push('TRY_ON_RETENTION_DAYS must be a whole number of days');
  if (
    resolution !== null &&
    !(TRY_ON_RESOLUTIONS as readonly string[]).includes(resolution)
  )
    problems.push(
      `TRY_ON_RESOLUTION must be one of ${TRY_ON_RESOLUTIONS.join(', ')}`,
    );
  if (
    quality !== null &&
    !(TRY_ON_QUALITIES as readonly string[]).includes(quality)
  )
    problems.push(
      `TRY_ON_QUALITY must be one of ${TRY_ON_QUALITIES.join(', ')}`,
    );
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < TRY_ON_TIMEOUT_MS.min ||
    timeoutMs > TRY_ON_TIMEOUT_MS.max
  )
    problems.push(
      `TRY_ON_TIMEOUT_MS must be between ${TRY_ON_TIMEOUT_MS.min} and ${TRY_ON_TIMEOUT_MS.max}`,
    );

  if (isReal) {
    if (!read('OPENROUTER_API_KEY'))
      problems.push('OPENROUTER_API_KEY is required by TRY_ON_PROVIDER');
    if (model === null)
      problems.push('TRY_ON_MODEL is required by TRY_ON_PROVIDER');
    if (upstreamProvider === null)
      problems.push('TRY_ON_UPSTREAM_PROVIDER is required by TRY_ON_PROVIDER');
    if (rawRetention === undefined)
      problems.push('TRY_ON_RETENTION_DAYS is required by TRY_ON_PROVIDER');
    else if (retentionDays === 0 && !zeroDataRetention)
      problems.push('TRY_ON_RETENTION_DAYS of 0 requires TRY_ON_ZDR=true');
    if (processors[0] !== OPENROUTER_PROCESSOR || processors.length < 2)
      problems.push(
        'TRY_ON_PROCESSORS must name OpenRouter first and then the final provider',
      );
  }

  return {
    enabled,
    provider,
    model,
    upstreamProvider,
    zeroDataRetention,
    resolution,
    quality,
    // The simulation sends nothing, so it has nobody to name.
    route: isReal
      ? { simulated: false, processors, retentionDays }
      : { simulated: true, processors: [], retentionDays: 0 },
    timeoutMs,
    dailyLimit: readCount(env, 'TRY_ON_DAILY_LIMIT', 10, problems),
    monthlyLimit: readCount(env, 'TRY_ON_MONTHLY_LIMIT', 40, problems),
    // Unmeasured. Covers ~10,000 output image tokens at 30 USD per million.
    reserveMicroUsd: readCount(
      env,
      'TRY_ON_RESERVE_MICROUSD',
      300_000,
      problems,
    ),
    budget: {
      dailyMicroUsd: readCount(
        env,
        'TRY_ON_BUDGET_DAILY_MICROUSD',
        1_500_000,
        problems,
      ),
      monthlyMicroUsd: readCount(
        env,
        'TRY_ON_BUDGET_MONTHLY_MICROUSD',
        6_000_000,
        problems,
      ),
    },
  };
}
