import { IdentityAdminError } from './identity-admin';
import { SupabaseIdentityAdmin } from './supabase-identity-admin';

const baseUrl = 'https://project.supabase.co/auth/v1';
const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';

function adminAnswering(status: number) {
  const request = jest.fn().mockResolvedValue(new Response(null, { status }));
  return {
    request,
    admin: new SupabaseIdentityAdmin(baseUrl, 'secret-key', request),
  };
}

describe('SupabaseIdentityAdmin', () => {
  it('deletes the identity with the secret key', async () => {
    const { admin, request } = adminAnswering(200);

    await admin.deleteUser(userId);

    const [url, init] = request.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${baseUrl}/admin/users/${userId}`);
    expect(init.method).toBe('DELETE');
    expect(init.headers).toMatchObject({
      apikey: 'secret-key',
      Authorization: 'Bearer secret-key',
    });
  });

  it('treats an identity that is already gone as deleted', async () => {
    const { admin } = adminAnswering(404);

    await expect(admin.deleteUser(userId)).resolves.toBeUndefined();
  });

  it('fails with the status only when the provider refuses', async () => {
    const { admin } = adminAnswering(500);

    await expect(admin.deleteUser(userId)).rejects.toEqual(
      new IdentityAdminError('status 500'),
    );
  });

  it('fails without exposing the cause when the network does', async () => {
    const request = jest
      .fn()
      .mockRejectedValue(new Error(`connect failed for ${userId}`));
    const admin = new SupabaseIdentityAdmin(baseUrl, 'secret-key', request);

    await expect(admin.deleteUser(userId)).rejects.toEqual(
      new IdentityAdminError('network'),
    );
  });

  it('fails without calling the provider when no key is configured', async () => {
    const request = jest.fn();
    const admin = new SupabaseIdentityAdmin(baseUrl, null, request);

    await expect(admin.deleteUser(userId)).rejects.toBeInstanceOf(
      IdentityAdminError,
    );
    expect(request).not.toHaveBeenCalled();
  });
});
