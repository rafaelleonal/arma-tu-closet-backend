/** Runs before each test file. Points the app at the disposable test database. */
export const TEST_DIRECT_URL =
  process.env.TEST_DIRECT_URL ??
  'postgresql://outfit_owner:outfit_owner@127.0.0.1:55432/outfit_test';
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://outfit_app:outfit_app@127.0.0.1:55432/outfit_test';

export const TEST_AUTH = {
  issuer: 'http://127.0.0.1:54321/auth/v1',
  audience: 'authenticated',
};
export const TEST_TASKS = {
  audience: 'https://api.test',
  serviceAccountEmail: 'scheduler@project.iam.gserviceaccount.com',
};

Object.assign(process.env, {
  NODE_ENV: 'test',
  APP_VERSION: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SECRET_KEY: '',
  CORS_ORIGINS: 'http://localhost:8081',
  TASKS_OIDC_AUDIENCE: TEST_TASKS.audience,
  TASKS_SERVICE_ACCOUNT_EMAIL: TEST_TASKS.serviceAccountEmail,
  FEATURE_GARMENT_ANALYSIS: 'false',
  FEATURE_OUTFIT_CHOICE: 'false',
  FEATURE_TRY_ON: 'false',
});
