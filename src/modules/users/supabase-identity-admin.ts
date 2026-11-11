import { IdentityAdmin, IdentityAdminError } from './identity-admin';

const REQUEST_TIMEOUT_MS = 10_000;

export class SupabaseIdentityAdmin implements IdentityAdmin {
  constructor(
    private readonly baseUrl: string,
    private readonly secretKey: string | null,
    private readonly request: typeof fetch = fetch,
  ) {}

  async deleteUser(userId: string): Promise<void> {
    if (!this.secretKey) throw new IdentityAdminError('not configured');
    const response = await this.request(
      `${this.baseUrl}/admin/users/${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        headers: {
          apikey: this.secretKey,
          Authorization: `Bearer ${this.secretKey}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    ).catch(() => {
      throw new IdentityAdminError('network');
    });
    if (response.ok || response.status === 404) return;
    throw new IdentityAdminError(`status ${response.status}`);
  }
}
