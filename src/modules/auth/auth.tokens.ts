/** Verifies the session JWT issued by the identity provider. */
export const USER_TOKEN_VERIFIER = Symbol('USER_TOKEN_VERIFIER');
/** Verifies the OIDC token Cloud Scheduler attaches to a scheduled call. */
export const TASK_TOKEN_VERIFIER = Symbol('TASK_TOKEN_VERIFIER');

export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
