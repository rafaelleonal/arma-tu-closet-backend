import type { AiFunction } from '../shared/ai/ai-function';

export type NodeEnv = 'development' | 'test' | 'production';

export interface AiFunctionConfig {
  /** The switch the app reads in /api/status. Off keeps the manual path. */
  enabled: boolean;
  provider: string;
  model: string;
  dailyLimit: number;
  monthlyLimit: number;
  /** Upper bound reserved against the budget before each provider call. */
  reserveMicroUsd: number;
  inputMicroUsdPerToken: number;
  outputMicroUsdPerToken: number;
}

export interface AiConfig {
  /** Calls per person and minute, across every function. */
  ratePerMinute: number;
  providerTimeoutMs: number;
  budget: { dailyMicroUsd: number; monthlyMicroUsd: number };
  functions: Record<AiFunction, AiFunctionConfig>;
  /** Secrets. Read by the provider adapters only; never logged or returned. */
  providerKeys: { openai: string | null; anthropic: string | null };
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
export const OPENAI_PROVIDER = 'openai';
export const ANTHROPIC_PROVIDER = 'anthropic';

/** A photo goes to OpenAI and outfit attributes to Anthropic; never crossed. */
const PROVIDERS_BY_PREFIX: Record<string, string[]> = {
  AI_GARMENT: [SIMULATED_PROVIDER, OPENAI_PROVIDER],
  AI_OUTFIT: [SIMULATED_PROVIDER, ANTHROPIC_PROVIDER],
};
const PROVIDER_KEY_VARIABLES: Record<string, string> = {
  [OPENAI_PROVIDER]: 'OPENAI_API_KEY',
  [ANTHROPIC_PROVIDER]: 'ANTHROPIC_API_KEY',
};

/**
 * USD per million tokens is the same number as micro-dollars per token.
 * Reserves come from the backend plan and are estimates until the first
 * measured calls replace them, as is the price of the OpenAI model.
 */
const MODEL_CATALOG: Record<
  string,
  { provider: string; input: number; output: number; reserveMicroUsd: number }
> = {
  'gpt-6-luna': {
    provider: OPENAI_PROVIDER,
    input: 0.1,
    output: 0.5,
    reserveMicroUsd: 2_000,
  },
  'claude-sonnet-5-5': {
    provider: ANTHROPIC_PROVIDER,
    input: 2,
    output: 10,
    reserveMicroUsd: 17_000,
  },
  'claude-opus-5-5': {
    provider: ANTHROPIC_PROVIDER,
    input: 4,
    output: 20,
    reserveMicroUsd: 34_000,
  },
};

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
        model: 'gpt-6-luna',
        dailyLimit: 30,
        monthlyLimit: 150,
      }),
      'outfit-choice': readAiFunction(env, problems, isProduction, {
        prefix: 'AI_OUTFIT',
        flag: 'FEATURE_OUTFIT_CHOICE',
        model: 'claude-sonnet-5-5',
        dailyLimit: 10,
        monthlyLimit: 100,
      }),
    },
    providerKeys: {
      openai: read('OPENAI_API_KEY') ?? null,
      anthropic: read('ANTHROPIC_API_KEY') ?? null,
    },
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
    dailyLimit: number;
    monthlyLimit: number;
  },
): AiFunctionConfig {
  const { prefix, flag } = defaults;
  const enabled = readFlag(env, flag, problems);
  const provider = env[`${prefix}_PROVIDER`]?.trim() || SIMULATED_PROVIDER;
  const model = env[`${prefix}_MODEL`]?.trim() || defaults.model;
  const pricing = MODEL_CATALOG[model];

  const keyVariable = PROVIDER_KEY_VARIABLES[provider];

  if (!PROVIDERS_BY_PREFIX[prefix].includes(provider))
    problems.push(`${prefix}_PROVIDER is not a provider of this function`);
  else if (keyVariable && !env[keyVariable]?.trim())
    problems.push(`${keyVariable} is required by ${prefix}_PROVIDER`);
  if (!pricing) problems.push(`${prefix}_MODEL has no known price`);
  else if (provider !== SIMULATED_PROVIDER && pricing.provider !== provider)
    problems.push(`${prefix}_MODEL is not a model of ${prefix}_PROVIDER`);
  if (isProduction && enabled && provider === SIMULATED_PROVIDER)
    problems.push(`${flag} cannot use the simulated provider in production`);

  return {
    enabled,
    provider,
    model,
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
    reserveMicroUsd: pricing?.reserveMicroUsd ?? 0,
    inputMicroUsdPerToken: pricing?.input ?? 0,
    outputMicroUsdPerToken: pricing?.output ?? 0,
  };
}
