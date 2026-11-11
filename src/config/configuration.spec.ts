import { ConfigurationError, parseEnvironment } from './configuration';

const development = {
  DATABASE_URL: 'postgresql://outfit_app:secret@127.0.0.1:55432/outfit_dev',
  SUPABASE_URL: 'http://127.0.0.1:54321',
};
const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://outfit_app:secret@db.example.com:6543/postgres',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SECRET_KEY: 'secret-key',
  TASKS_OIDC_AUDIENCE: 'https://api.example.com',
  TASKS_SERVICE_ACCOUNT_EMAIL: 'scheduler@project.iam.gserviceaccount.com',
};

function problemsOf(env: Record<string, string>): string[] {
  try {
    parseEnvironment(env);
    return [];
  } catch (error) {
    return (error as ConfigurationError).problems;
  }
}

describe('parseEnvironment', () => {
  it('derives the issuer and JWKS location from the Supabase project', () => {
    const config = parseEnvironment(production);

    expect(config.auth).toMatchObject({
      issuer: 'https://project.supabase.co/auth/v1',
      jwksUrl: 'https://project.supabase.co/auth/v1/.well-known/jwks.json',
      audience: 'authenticated',
    });
  });

  it('keeps every cloud function switched off unless enabled explicitly', () => {
    const { functions } = parseEnvironment(development).ai;

    expect(functions['garment-analysis'].enabled).toBe(false);
    expect(functions['outfit-choice'].enabled).toBe(false);
  });

  it('enables a function only for the literal value true', () => {
    const config = parseEnvironment({
      ...development,
      FEATURE_GARMENT_ANALYSIS: 'true',
    });

    expect(config.ai.functions['garment-analysis'].enabled).toBe(true);
    expect(
      problemsOf({ ...development, FEATURE_OUTFIT_CHOICE: 'yes' }),
    ).toContain('FEATURE_OUTFIT_CHOICE must be true or false');
  });

  it('starts from the limits and the spend cap agreed for the beta', () => {
    const { ai } = parseEnvironment(development);

    expect(ai.ratePerMinute).toBe(6);
    expect(ai.budget).toEqual({
      dailyMicroUsd: 2_000_000,
      monthlyMicroUsd: 20_000_000,
    });
    expect(ai.functions['garment-analysis']).toMatchObject({
      dailyLimit: 30,
      monthlyLimit: 150,
    });
    expect(ai.functions['outfit-choice']).toMatchObject({
      dailyLimit: 10,
      monthlyLimit: 100,
    });
  });

  it('prices and reserves each function by its model', () => {
    const { functions } = parseEnvironment({
      ...development,
      AI_OUTFIT_MODEL: 'claude-opus-5-5',
    }).ai;

    expect(functions['garment-analysis']).toMatchObject({
      model: 'gpt-6-luna',
      inputMicroUsdPerToken: 0.1,
      outputMicroUsdPerToken: 0.5,
    });
    expect(functions['outfit-choice']).toMatchObject({
      inputMicroUsdPerToken: 4,
      outputMicroUsdPerToken: 20,
      reserveMicroUsd: 34_000,
    });
  });

  it('refuses a model whose cost is unknown', () => {
    const env = { ...development, AI_GARMENT_MODEL: 'mystery-model' };

    expect(problemsOf(env)).toContain('AI_GARMENT_MODEL has no known price');
  });

  it.each([
    [
      'an unknown provider',
      { AI_OUTFIT_PROVIDER: 'somewhere-else' },
      'AI_OUTFIT',
    ],
    [
      'photos sent to the provider that only chooses outfits',
      { AI_GARMENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'key' },
      'AI_GARMENT',
    ],
    [
      'outfits sent to the provider that only reads photos',
      { AI_OUTFIT_PROVIDER: 'openai', OPENAI_API_KEY: 'key' },
      'AI_OUTFIT',
    ],
  ])('refuses %s', (_case, change, prefix) => {
    expect(problemsOf({ ...development, ...change })).toContain(
      `${prefix}_PROVIDER is not a provider of this function`,
    );
  });

  it('accepts the real providers with their keys and models', () => {
    const { ai } = parseEnvironment({
      ...production,
      FEATURE_GARMENT_ANALYSIS: 'true',
      FEATURE_OUTFIT_CHOICE: 'true',
      AI_GARMENT_PROVIDER: 'openai',
      OPENAI_API_KEY: 'openai-key',
      AI_OUTFIT_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'anthropic-key',
    });

    expect(ai.functions['garment-analysis']).toMatchObject({
      enabled: true,
      provider: 'openai',
      model: 'gpt-6-luna',
    });
    expect(ai.functions['outfit-choice']).toMatchObject({
      enabled: true,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
    });
    expect(ai.providerKeys).toEqual({
      openai: 'openai-key',
      anthropic: 'anthropic-key',
    });
  });

  it.each([
    [
      { AI_GARMENT_PROVIDER: 'openai' },
      'OPENAI_API_KEY is required by AI_GARMENT_PROVIDER',
    ],
    [
      { AI_OUTFIT_PROVIDER: 'anthropic' },
      'ANTHROPIC_API_KEY is required by AI_OUTFIT_PROVIDER',
    ],
  ])('refuses a real provider without its key', (change, problem) => {
    expect(problemsOf({ ...development, ...change })).toContain(problem);
  });

  it('refuses a model that belongs to another provider', () => {
    const env = {
      ...development,
      AI_OUTFIT_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'key',
      AI_OUTFIT_MODEL: 'gpt-6-luna',
    };

    expect(problemsOf(env)).toContain(
      'AI_OUTFIT_MODEL is not a model of AI_OUTFIT_PROVIDER',
    );
  });

  it('never includes a provider key in the error', () => {
    const env = {
      ...development,
      AI_OUTFIT_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: 'sk-canary-4f1d',
      AI_OUTFIT_MODEL: 'mystery-model',
    };

    expect(problemsOf(env).join(' ')).not.toContain('sk-canary-4f1d');
  });

  it('refuses to serve made-up answers to real people', () => {
    const env = { ...production, FEATURE_GARMENT_ANALYSIS: 'true' };

    expect(problemsOf(env)).toContain(
      'FEATURE_GARMENT_ANALYSIS cannot use the simulated provider in production',
    );
  });

  it.each(['0', '-5', '2.5', 'many'])('refuses %s as a limit', (value) => {
    const env = { ...development, AI_RATE_PER_MINUTE: value };

    expect(problemsOf(env)).toContain(
      'AI_RATE_PER_MINUTE must be a positive integer',
    );
  });

  it('leaves scheduled tasks disabled when they are not configured', () => {
    expect(parseEnvironment(development).tasks).toBeNull();
  });

  it.each(['postgres', 'postgres.projectref'])(
    'refuses to run as the %s superuser',
    (username) => {
      const env = {
        ...development,
        DATABASE_URL: `postgresql://${username}:secret@127.0.0.1:5432/postgres`,
      };

      expect(problemsOf(env)).toContain(
        'DATABASE_URL must use the limited runtime role, not postgres',
      );
    },
  );

  it('refuses an identity provider without TLS in production', () => {
    const env = { ...production, SUPABASE_URL: 'http://project.supabase.co' };

    expect(problemsOf(env)).toContain('SUPABASE_URL must use https');
  });

  it('refuses a plain-http identity provider outside loopback', () => {
    const env = { ...development, SUPABASE_URL: 'http://10.0.0.5:54321' };

    expect(problemsOf(env)).toContain('SUPABASE_URL must use https');
  });

  it('requires the secret key and the task identity in production', () => {
    const problems = problemsOf({
      NODE_ENV: 'production',
      DATABASE_URL: production.DATABASE_URL,
      SUPABASE_URL: production.SUPABASE_URL,
    });

    expect(problems).toEqual([
      'SUPABASE_SECRET_KEY is required in production',
      'TASKS_OIDC_AUDIENCE is required in production',
    ]);
  });

  it.each(['*', 'https://app.example.com/path', 'app.example.com'])(
    'refuses %s as a CORS origin',
    (origin) => {
      expect(problemsOf({ ...development, CORS_ORIGINS: origin })).toContain(
        'CORS_ORIGINS must list explicit origins',
      );
    },
  );

  it('reports a task audience without its service account', () => {
    const env = { ...development, TASKS_OIDC_AUDIENCE: 'https://api.test' };

    expect(problemsOf(env)).toContain(
      'TASKS_OIDC_AUDIENCE and TASKS_SERVICE_ACCOUNT_EMAIL go together',
    );
  });

  it('never includes a configured value in the error', () => {
    const env = {
      ...development,
      NODE_ENV: 'staging',
      PORT: '70000',
      DATABASE_URL: 'postgresql://postgres:hunter2-canary@127.0.0.1/postgres',
    };

    expect(() => parseEnvironment(env)).toThrow(ConfigurationError);
    expect(problemsOf(env).join(' ')).not.toContain('hunter2-canary');
  });
});
