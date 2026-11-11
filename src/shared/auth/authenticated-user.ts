export interface AuthenticatedUser {
  /** UUID issued by the identity provider; the key of every owned row. */
  id: string;
  /** When the person last proved who they are, not when the token was refreshed. */
  authenticatedAt: Date | null;
}
