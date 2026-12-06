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

  it('starts both functions on Claude Opus 5.5, with reserves that cover it', () => {
    const { functions } = parseEnvironment(development).ai;

    expect(functions['garment-analysis']).toMatchObject({
      provider: 'simulated',
      model: 'anthropic/claude-opus-5.5',
      reasoningEffort: 'low',
      reserveMicroUsd: 40_000,
    });
    expect(functions['outfit-choice']).toMatchObject({
      provider: 'simulated',
      model: 'anthropic/claude-opus-5.5',
      reasoningEffort: 'low',
      reserveMicroUsd: 34_000,
    });
  });

  it('lets any OpenRouter model be chosen, with its own reserve and reasoning', () => {
    const { ai } = parseEnvironment({
      ...production,
      FEATURE_OUTFIT_CHOICE: 'true',
      AI_OUTFIT_PROVIDER: 'openrouter',
      AI_OUTFIT_MODEL: 'google/gemini-3.5-flash',
      AI_OUTFIT_RESERVE_MICROUSD: '5000',
      AI_OUTFIT_REASONING_EFFORT: 'default',
      OPENROUTER_API_KEY: 'sk-or-key',
    });

    expect(ai.functions['outfit-choice']).toMatchObject({
      enabled: true,
      provider: 'openrouter',
      model: 'google/gemini-3.5-flash',
      reserveMicroUsd: 5_000,
      reasoningEffort: 'default',
    });
    expect(ai.openRouterApiKey).toBe('sk-or-key');
  });

  it.each([
    ['openrouter', 'anthropic/claude-sonnet-5.5', 'openrouter:anthropic'],
    ['openrouter', 'openai/gpt-6-luna:free', 'openrouter:openai'],
    ['simulated', 'anthropic/claude-sonnet-5.5', 'simulated'],
  ])(
    'names the recipient of %s with %s as %s',
    (provider, model, recipient) => {
      const { functions } = parseEnvironment({
        ...development,
        AI_OUTFIT_PROVIDER: provider,
        AI_OUTFIT_MODEL: model,
        OPENROUTER_API_KEY: 'key',
      }).ai;

      expect(functions['outfit-choice'].recipient).toBe(recipient);
    },
  );

  it.each(['openai', 'anthropic', 'somewhere-else'])(
    'refuses %s as a provider',
    (provider) => {
      expect(
        problemsOf({ ...development, AI_GARMENT_PROVIDER: provider }),
      ).toContain('AI_GARMENT_PROVIDER is not a known provider');
    },
  );

  it('refuses OpenRouter without its key', () => {
    const env = { ...development, AI_GARMENT_PROVIDER: 'openrouter' };

    expect(problemsOf(env)).toContain(
      'OPENROUTER_API_KEY is required by AI_GARMENT_PROVIDER',
    );
  });

  it.each(['gpt-6-luna', 'Anthropic/Claude', 'anthropic/claude/5', '/claude'])(
    'refuses %s as a model slug',
    (model) => {
      expect(problemsOf({ ...development, AI_OUTFIT_MODEL: model })).toContain(
        'AI_OUTFIT_MODEL must be an OpenRouter slug, author/model',
      );
    },
  );

  it('refuses an unknown reasoning effort', () => {
    const env = { ...development, AI_GARMENT_REASONING_EFFORT: 'extreme' };

    expect(problemsOf(env)).toContain(
      'AI_GARMENT_REASONING_EFFORT must be one of none, minimal, low, medium, high, default',
    );
  });

  it('refuses a reserve that is not a positive amount', () => {
    const env = { ...development, AI_OUTFIT_RESERVE_MICROUSD: '0' };

    expect(problemsOf(env)).toContain(
      'AI_OUTFIT_RESERVE_MICROUSD must be a positive integer',
    );
  });

  it('never includes the OpenRouter key in the error', () => {
    const env = {
      ...development,
      AI_OUTFIT_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-canary-4f1d',
      AI_OUTFIT_MODEL: 'not-a-slug',
    };

    expect(problemsOf(env).join(' ')).not.toContain('sk-or-canary-4f1d');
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

  describe('the fitting room', () => {
    const route = {
      TRY_ON_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-test',
      TRY_ON_MODEL: 'example/image-editor',
      TRY_ON_UPSTREAM_PROVIDER: 'example-cloud/global',
      TRY_ON_PROCESSORS: 'OpenRouter, Example Cloud',
      TRY_ON_RETENTION_DAYS: '30',
    };
    const without = (name: keyof typeof route) => {
      const { [name]: _removed, ...rest } = route;
      return { ...development, ...rest };
    };

    it('is off by default, simulated, with nobody to name', () => {
      const { tryOn } = parseEnvironment(development).ai;

      expect(tryOn.enabled).toBe(false);
      expect(tryOn.model).toBeNull();
      expect(tryOn.route).toEqual({
        simulated: true,
        processors: [],
        retentionDays: 0,
      });
    });

    it('has its own switch: turning it on turns nothing else on', () => {
      const { ai } = parseEnvironment({
        ...development,
        FEATURE_TRY_ON: 'true',
      });

      expect(ai.tryOn.enabled).toBe(true);
      expect(ai.functions['garment-analysis'].enabled).toBe(false);
      expect(ai.functions['outfit-choice'].enabled).toBe(false);
    });

    it('stays off when every other function is on', () => {
      const { ai } = parseEnvironment({
        ...development,
        FEATURE_GARMENT_ANALYSIS: 'true',
        FEATURE_OUTFIT_CHOICE: 'true',
      });

      expect(ai.tryOn.enabled).toBe(false);
    });

    it('describes a complete route as the app will show it', () => {
      const { tryOn } = parseEnvironment({
        ...development,
        ...route,
        FEATURE_TRY_ON: 'true',
      }).ai;

      expect(tryOn).toMatchObject({
        enabled: true,
        model: 'example/image-editor',
        upstreamProvider: 'example-cloud/global',
        zeroDataRetention: false,
        route: {
          simulated: false,
          processors: ['OpenRouter', 'Example Cloud'],
          retentionDays: 30,
        },
      });
    });

    it.each([
      [
        'OPENROUTER_API_KEY',
        'OPENROUTER_API_KEY is required by TRY_ON_PROVIDER',
      ],
      ['TRY_ON_MODEL', 'TRY_ON_MODEL is required by TRY_ON_PROVIDER'],
      [
        'TRY_ON_UPSTREAM_PROVIDER',
        'TRY_ON_UPSTREAM_PROVIDER is required by TRY_ON_PROVIDER',
      ],
      [
        'TRY_ON_RETENTION_DAYS',
        'TRY_ON_RETENTION_DAYS is required by TRY_ON_PROVIDER',
      ],
      [
        'TRY_ON_PROCESSORS',
        'TRY_ON_PROCESSORS must name OpenRouter first and then the final provider',
      ],
    ] as const)(
      'refuses to start with a real provider and no %s, whatever the switch says',
      (name, problem) => {
        expect(problemsOf(without(name))).toContain(problem);
        expect(
          problemsOf({ ...without(name), FEATURE_TRY_ON: 'true' }),
        ).toContain(problem);
      },
    );

    it.each(['Example Cloud', 'Example Cloud, OpenRouter', 'OpenRouter'])(
      'refuses a notice that does not start with OpenRouter and name who follows: %s',
      (processors) => {
        expect(
          problemsOf({
            ...development,
            ...route,
            TRY_ON_PROCESSORS: processors,
          }),
        ).toContain(
          'TRY_ON_PROCESSORS must name OpenRouter first and then the final provider',
        );
      },
    );

    it('refuses a promise of no retention that the request does not ask for', () => {
      const env = { ...development, ...route, TRY_ON_RETENTION_DAYS: '0' };

      expect(problemsOf(env)).toContain(
        'TRY_ON_RETENTION_DAYS of 0 requires TRY_ON_ZDR=true',
      );
      expect(problemsOf({ ...env, TRY_ON_ZDR: 'true' })).toEqual([]);
    });

    it.each(['-1', '1.5', 'never'])('refuses %s as a retention', (days) => {
      expect(
        problemsOf({ ...development, ...route, TRY_ON_RETENTION_DAYS: days }),
      ).toContain('TRY_ON_RETENTION_DAYS must be a whole number of days');
    });

    it('refuses to show a simulation to real people', () => {
      expect(problemsOf({ ...production, FEATURE_TRY_ON: 'true' })).toContain(
        'FEATURE_TRY_ON cannot use the simulated provider in production',
      );
    });

    it('waits two minutes for a picture unless told otherwise, within bounds', () => {
      expect(parseEnvironment(development).ai.tryOn.timeoutMs).toBe(120_000);
      expect(
        parseEnvironment({ ...development, TRY_ON_TIMEOUT_MS: '90000' }).ai
          .tryOn.timeoutMs,
      ).toBe(90_000);
      expect(
        problemsOf({ ...development, TRY_ON_TIMEOUT_MS: '600000' }),
      ).toContain('TRY_ON_TIMEOUT_MS must be between 5000 and 280000');
    });

    it('starts from a conservative reserve and its own caps, all configurable', () => {
      const { tryOn } = parseEnvironment(development).ai;

      expect(tryOn).toMatchObject({
        dailyLimit: 10,
        monthlyLimit: 40,
        reserveMicroUsd: 300_000,
        budget: { dailyMicroUsd: 1_500_000, monthlyMicroUsd: 6_000_000 },
      });
      expect(
        parseEnvironment({ ...development, TRY_ON_RESERVE_MICROUSD: '90000' })
          .ai.tryOn.reserveMicroUsd,
      ).toBe(90_000);
    });

    it('accepts only the size and quality options the image API documents', () => {
      expect(
        problemsOf({
          ...development,
          TRY_ON_RESOLUTION: 'huge',
          TRY_ON_QUALITY: 'best',
        }),
      ).toEqual([
        'TRY_ON_RESOLUTION must be one of 512, 768, 1K, 1.5K, 2K, 2.5K, 3.5K, 4K',
        'TRY_ON_QUALITY must be one of auto, low, medium, high',
      ]);
    });
  });
});
