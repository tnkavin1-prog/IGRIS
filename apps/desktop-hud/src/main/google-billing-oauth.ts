import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readBoundedJson } from './bounded-http.js';
import { awaitWithSignal } from './live-transport.js';

export const GOOGLE_BILLING_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform.read-only',
  'https://www.googleapis.com/auth/cloud-billing.readonly',
] as const;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
type DesktopClient = { clientId: string; clientSecret: string };
type StoredGrant = DesktopClient & { refreshToken: string };
type GrantStore = { load(): StoredGrant | null; save(grant: StoredGrant): void; clear(): void };
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonEmpty = (value: unknown, max = 8192): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;

export function parseDesktopOAuthClient(value: unknown): DesktopClient {
  const installed = record(record(value).installed);
  if (
    !nonEmpty(installed.client_id, 256) ||
    !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(installed.client_id) ||
    !nonEmpty(installed.client_secret, 512)
  ) {
    throw new Error('Select a Google OAuth client JSON created for a Desktop app.');
  }
  return { clientId: installed.client_id, clientSecret: installed.client_secret };
}
function validStoredGrant(value: unknown): value is StoredGrant {
  const grant = record(value);
  return (
    nonEmpty(grant.clientId, 256) &&
    /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(grant.clientId) &&
    nonEmpty(grant.clientSecret, 512) &&
    nonEmpty(grant.refreshToken)
  );
}
function scopesAreReadOnly(scope: unknown): boolean {
  if (typeof scope !== 'string') return false;
  const actual = new Set(scope.split(/\s+/).filter(Boolean));
  return (
    actual.size === GOOGLE_BILLING_SCOPES.length &&
    GOOGLE_BILLING_SCOPES.every((s) => actual.has(s))
  );
}

/** Main-process-only OAuth broker. Never expose tokens, authorization codes, or client secrets to the renderer. */
export class GoogleBillingOAuth {
  private grant: StoredGrant | null = null;
  private access = '';
  private expiresAt = 0;
  private refresh: Promise<string> | undefined;
  private consent: AbortController | undefined;
  private epoch = 0;

  constructor(
    private readonly storage: GrantStore,
    private readonly fetcher: typeof fetch = fetch,
    private readonly clock = Date.now,
  ) {
    try {
      const saved = storage.load();
      if (validStoredGrant(saved)) this.grant = saved;
    } catch {
      /* encrypted storage unavailable or invalid; require new consent */
    }
  }
  get configured(): boolean {
    return this.grant !== null;
  }
  get authorizing(): boolean {
    return this.consent !== undefined;
  }

  private async exchange(
    client: DesktopClient,
    params: Record<string, string>,
    parent?: AbortSignal,
  ) {
    const signal = parent
      ? AbortSignal.any([parent, AbortSignal.timeout(12000)])
      : AbortSignal.timeout(12000);
    try {
      const response = await awaitWithSignal(
        this.fetcher(TOKEN_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: new URLSearchParams({
            ...params,
            client_id: client.clientId,
            client_secret: client.clientSecret,
          }),
          redirect: 'error',
          signal,
        }),
        signal,
      );
      if (!response.ok) throw new Error('OAuth rejected');
      const data = record(await readBoundedJson(response, signal, 65536));
      if (
        !nonEmpty(data.access_token) ||
        typeof data.expires_in !== 'number' ||
        !Number.isFinite(data.expires_in) ||
        data.expires_in <= 0 ||
        data.expires_in > 86400 ||
        typeof data.token_type !== 'string' ||
        data.token_type.toLowerCase() !== 'bearer' ||
        (data.scope !== undefined && !scopesAreReadOnly(data.scope))
      )
        throw new Error('Invalid token response');
      return {
        access: data.access_token,
        expiresIn: data.expires_in,
        refresh: nonEmpty(data.refresh_token) ? data.refresh_token : null,
        scope: data.scope,
      };
    } catch {
      throw new Error(
        'Google read-only authorization failed or expired. Authorize again in IGRIS Settings.',
      );
    }
  }

  async token(): Promise<string> {
    if (!this.grant) return '';
    if (this.access && this.clock() + 60000 < this.expiresAt) return this.access;
    if (this.refresh) return this.refresh;
    const current = this.grant;
    const epoch = this.epoch;
    const operation = (async () => {
      const result = await this.exchange(current, {
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
      });
      if (this.epoch !== epoch) return '';
      if (result.refresh && result.refresh !== current.refreshToken) {
        const next = { ...current, refreshToken: result.refresh };
        this.storage.save(next);
        this.grant = next;
      }
      this.access = result.access;
      this.expiresAt = this.clock() + result.expiresIn * 1000;
      return this.access;
    })();
    this.refresh = operation;
    try {
      return await operation;
    } finally {
      if (this.refresh === operation) this.refresh = undefined;
    }
  }

  /** Open the system browser; only a matching state on a random IPv4 loopback port can complete consent. */
  async authorize(
    clientDocument: unknown,
    openBrowser: (url: string) => Promise<void>,
  ): Promise<void> {
    if (this.consent) throw new Error('Google authorization already in progress.');
    const client = parseDesktopOAuthClient(clientDocument);
    const controller = new AbortController();
    this.consent = controller;
    const epoch = this.epoch;
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    let redirect = '';
    let finish!: (code: string) => void;
    let fail!: (error: Error) => void;
    const codeResult = new Promise<string>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    // A browser or cancellation can settle this before openBrowser returns.
    void codeResult.catch(() => {});
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      try {
        const target = new URL(req.url || '/', redirect);
        const expected = new URL(redirect);
        if (
          req.method !== 'GET' ||
          req.headers.host !== expected.host ||
          target.origin !== expected.origin ||
          target.pathname !== expected.pathname ||
          target.searchParams.getAll('state').length !== 1 ||
          target.searchParams.get('state') !== state
        ) {
          res.writeHead(400);
          res.end('Invalid authorization callback.');
          return;
        }
        const code = target.searchParams.get('code');
        if (
          target.searchParams.has('error') ||
          !nonEmpty(code) ||
          target.searchParams.getAll('code').length !== 1
        ) {
          res.writeHead(400);
          res.end('Authorization was not granted. Return to IGRIS.');
          fail(new Error('Google authorization declined.'));
          return;
        }
        res.end('Authorization received. Return to IGRIS to see the verification result.');
        finish(code);
      } catch {
        res.writeHead(400);
        res.end('Invalid authorization callback.');
      }
    });
    const stop = () => fail(new Error('Google authorization cancelled or timed out.'));
    controller.signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => controller.abort(), 180000);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('OAuth callback unavailable.');
      redirect = 'http://127.0.0.1:' + address.port + '/oauth2/callback';
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: redirect,
        response_type: 'code',
        scope: GOOGLE_BILLING_SCOPES.join(' '),
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
      }).toString();
      controller.signal.throwIfAborted();
      await awaitWithSignal(openBrowser(url.toString()), controller.signal);
      const code = await codeResult;
      const result = await this.exchange(
        client,
        { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier },
        controller.signal,
      );
      if (
        this.epoch !== epoch ||
        controller.signal.aborted ||
        !result.refresh ||
        !scopesAreReadOnly(result.scope)
      )
        throw new Error('A renewable grant with both read-only scopes is required.');
      const grant = { ...client, refreshToken: result.refresh };
      this.storage.save(grant);
      this.epoch++;
      this.grant = grant;
      this.refresh = undefined;
      this.access = result.access;
      this.expiresAt = this.clock() + result.expiresIn * 1000;
    } catch {
      throw new Error(
        'Google authorization did not complete. Check your Desktop OAuth client and consent, then retry.',
      );
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', stop);
      server.close();
      server.closeAllConnections();
      this.consent = undefined;
    }
  }

  forget(): void {
    this.epoch++;
    this.consent?.abort();
    this.grant = null;
    this.access = '';
    this.expiresAt = 0;
    this.refresh = undefined;
    this.storage.clear();
  }
}
