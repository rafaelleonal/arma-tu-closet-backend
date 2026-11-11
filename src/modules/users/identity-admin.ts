export const IDENTITY_ADMIN = Symbol('IDENTITY_ADMIN');

/** The identity provider's side of an account. Swappable without data changes. */
export interface IdentityAdmin {
  /**
   * Removes the identity and revokes its sessions. Resolves when the identity
   * is already gone, so a retry after a partial failure succeeds.
   */
  deleteUser(userId: string): Promise<void>;
}

/** Carries a status only: a provider response can echo personal data. */
export class IdentityAdminError extends Error {
  constructor(public readonly reason: string) {
    super(`Identity provider request failed: ${reason}`);
    this.name = 'IdentityAdminError';
  }
}
