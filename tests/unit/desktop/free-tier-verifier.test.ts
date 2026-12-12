import { describe, it, expect, vi } from 'vitest';
import {
  verifyFreeTierProject,
  enableStrictFreeTier,
  requireFreeTierProject,
} from '../../../apps/desktop-hud/src/main/free-tier-verifier.js';
const reply = (x: unknown) =>
  new Response(JSON.stringify(x), { status: 200, headers: { 'Content-Type': 'application/json' } });
describe('non-generating free tier project verification', () => {
  it('blocks generation in strict mode when read-only authorization is missing', async () => {
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', '');
    try {
      enableStrictFreeTier();
      await expect(requireFreeTierProject('fixture-key')).rejects.toThrow(
        'Read-only Google Cloud authorization',
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('permits API-key-only mode only with an explicit operator setting and retains strict verification otherwise', async () => {
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', '');
    vi.stubEnv('IGRIS_STRICT_FREE_LIVE', '0');
    try {
      enableStrictFreeTier();
      await expect(requireFreeTierProject('fixture-key')).resolves.toBeUndefined();
      vi.stubEnv('IGRIS_STRICT_FREE_LIVE', '1');
      await expect(requireFreeTierProject('fixture-key')).rejects.toThrow(
        'Read-only Google Cloud authorization',
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('checks the project owning the key and requires an explicitly unlinked billing account', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ parent: 'projects/123/locations/global' }))
      .mockResolvedValueOnce(reply({ billingEnabled: false, billingAccountName: '' }));
    const result = await verifyFreeTierProject('fixture-key', 'fixture-oauth', f);
    expect(result).toEqual({ status: 'billing-disabled' });
    expect(String(f.mock.calls[0]?.[0])).toContain(
      'https://apikeys.googleapis.com/v2/keys:lookupKey?',
    );
    expect(String(f.mock.calls[1]?.[0])).toBe(
      'https://cloudbilling.googleapis.com/v1/projects/123/billingInfo',
    );
    expect(
      f.mock.calls.every(
        ([, options]) => options?.method === 'GET' && options.redirect === 'error',
      ),
    ).toBe(true);
  });
  it('rejects paid projects and fails closed on incomplete evidence', async () => {
    for (const billing of [
      { billingEnabled: true },
      { billingEnabled: false, billingAccountName: 'billingAccounts/123' },
      {},
    ]) {
      const f = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(reply({ parent: 'projects/123/locations/global' }))
        .mockResolvedValueOnce(reply(billing));
      expect((await verifyFreeTierProject('fixture-key', 'fixture-oauth', f)).status).not.toBe(
        'billing-disabled',
      );
    }
  });
  it('does not make a request with an API key alone, and suppresses credential-bearing errors', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(new Error('fixture-key fixture-oauth'));
    expect((await verifyFreeTierProject('fixture-key', '', f)).status).toBe('unverified');
    expect(f).not.toHaveBeenCalled();
    const result = await verifyFreeTierProject('fixture-key', 'fixture-oauth', f);
    expect(result.status).toBe('unverified');
    expect(JSON.stringify(result)).not.toMatch(/fixture-key|fixture-oauth/);
  });
});
