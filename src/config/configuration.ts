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
  dailyLimit: number;
  monthlyLimit: number;
  /**
   * Reserved against the budget before each call and booked when the real
   * cost is unknown. It must cover the most expensive call of the model.
   */
  reserveMicroUsd: number;
}

export interface AiConfig {
  /** Calls per person and minute, across every function. */
  ratePerMinute: number;
  providerTimeoutMs: number;
  budget: { dailyMicroUsd: number; monthlyMicroUsd: number };
  functions: Record<AiFunction, AiFunctionConfig>;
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
