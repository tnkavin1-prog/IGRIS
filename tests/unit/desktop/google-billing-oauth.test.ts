import { describe, expect, it, vi } from 'vitest';
import * as oauth from '../../../apps/desktop-hud/src/main/free-tier-verifier.js';
import {
  GoogleBillingOAuth,
  parseDesktopOAuthClient,
  GOOGLE_BILLING_SCOPES,
} from '../../../apps/desktop-hud/src/main/google-billing-oauth.js';

describe('billing authorization integration', () => {
  it('uses a locally authorized renewable credential without requiring an environment token', async () => {
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', '');
    vi.stubEnv('IGRIS_STRICT_FREE_LIVE', '1');
    const provider = vi.fn(async () => 'fixture-access');
    try {
      oauth.setBillingTokenProvider(provider);
      expect(await oauth.resolveBillingReadToken()).toBe('fixture-access');
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      oauth.setBillingTokenProvider(undefined);
      vi.unstubAllEnvs();
    }
  });
  it('fails closed when renewal fails rather than returning a stale token', async () => {
    vi.stubEnv('IGRIS_GOOGLE_BILLING_READ_TOKEN', '');
    try {
      oauth.setBillingTokenProvider(async () => {
        throw new Error('private detail');
      });
      expect(await oauth.resolveBillingReadToken()).toBe('');
    } finally {
      oauth.setBillingTokenProvider(undefined);
      vi.unstubAllEnvs();
    }
  });
});
const desktop = {
  installed: { client_id: 'fixture.apps.googleusercontent.com', client_secret: 'fixture-secret' },
};
const stored = {
  clientId: desktop.installed.client_id,
  clientSecret: desktop.installed.client_secret,
  refreshToken: 'fixture-refresh',
};
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('desktop OAuth credential lifecycle', () => {
  it('accepts only Desktop app clients and requests both read-only scopes', () => {
    expect(parseDesktopOAuthClient(desktop)).toEqual({
      clientId: stored.clientId,
      clientSecret: stored.clientSecret,
    });
    expect(() => parseDesktopOAuthClient({ web: desktop.installed })).toThrow();
    expect(GOOGLE_BILLING_SCOPES).toEqual([
      'https://www.googleapis.com/auth/cloud-platform.read-only',
      'https://www.googleapis.com/auth/cloud-billing.readonly',
    ]);
  });
  it('refreshes once for concurrent checks, reuses unexpired access and never returns refresh credentials', async () => {
    let now = 1000;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ access_token: 'access-one', expires_in: 3600, token_type: 'Bearer' }),
      );
    const broker = new GoogleBillingOAuth(
      { load: () => stored, save: vi.fn(), clear: vi.fn() },
      fetcher,
      () => now,
    );
    expect(await Promise.all([broker.token(), broker.token()])).toEqual([
      'access-one',
      'access-one',
    ]);
    expect(await broker.token()).toBe('access-one');
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 3600_000;
    fetcher.mockResolvedValueOnce(
      response({ access_token: 'access-two', expires_in: 3600, token_type: 'Bearer' }),
    );
    expect(await broker.token()).toBe('access-two');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('fails closed after refresh rejection and local forget', async () => {
    const storage = { load: () => stored, save: vi.fn(), clear: vi.fn() };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ error: 'invalid_grant' }, 400));
    const broker = new GoogleBillingOAuth(storage, fetcher);
    await expect(broker.token()).rejects.toThrow();
    broker.forget();
    expect(await broker.token()).toBe('');
    expect(storage.clear).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
describe('desktop consent callback', () => {
  it('rejects wrong state, accepts matching loopback callback, exchanges PKCE code and retains only a renewable grant', async () => {
    const save = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      response({
        access_token: 'fixture-access',
        refresh_token: 'fixture-renewable',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: GOOGLE_BILLING_SCOPES.join(' '),
      }),
    );
    const broker = new GoogleBillingOAuth({ load: () => null, save, clear: vi.fn() }, fetcher);
    await broker.authorize(desktop, async (address) => {
      const auth = new URL(address);
      expect(auth.origin).toBe('https://accounts.google.com');
      expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
      expect(auth.searchParams.get('access_type')).toBe('offline');
      const redirect = new URL(auth.searchParams.get('redirect_uri')!);
      expect(redirect.hostname).toBe('127.0.0.1');
      redirect.search = new URLSearchParams({
        state: 'wrong-state',
        code: 'wrong-code',
      }).toString();
      expect((await fetch(redirect)).status).toBe(400);
      redirect.search = new URLSearchParams({
        state: auth.searchParams.get('state')!,
        code: 'fixture-code',
      }).toString();
      expect((await fetch(redirect)).status).toBe(200);
    });
    expect(broker.configured).toBe(true);
    expect(await broker.token()).toBe('fixture-access');
    expect(save).toHaveBeenCalledWith({ ...stored, refreshToken: 'fixture-renewable' });
    const request = fetcher.mock.calls[0]!;
    expect(request[0]).toBe('https://oauth2.googleapis.com/token');
    const body = request[1]?.body as URLSearchParams;
    expect(body.get('code')).toBe('fixture-code');
    expect(body.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  }, 10000);
});
