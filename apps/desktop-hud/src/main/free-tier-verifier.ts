import { awaitWithSignal } from './live-transport.js';
import { readBoundedJson } from './bounded-http.js';
export type FreeTierProjectStatus = {
  status: 'billing-disabled' | 'billing-enabled' | 'unverified';
  reason?: string;
};
/** Non-generating Google read-only verification. No key/token or provider body is logged or returned. */
export async function verifyFreeTierProject(
  key: string,
  oauth: string,
  fetcher: typeof fetch = fetch,
  parent?: AbortSignal,
): Promise<FreeTierProjectStatus> {
  if (!key || !oauth)
    return {
      status: 'unverified',
      reason:
        'Read-only Google Cloud authorization is required to inspect the API key project. Open IGRIS Settings and choose Authorize Google.',
    };
  const signal = parent
    ? AbortSignal.any([parent, AbortSignal.timeout(10000)])
    : AbortSignal.timeout(10000);
  const get = async (url: string) => {
    signal.throwIfAborted();
    const response = await awaitWithSignal(
      fetcher(url, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + oauth, Accept: 'application/json' },
        signal,
        redirect: 'error',
      }),
      signal,
    );
    if (!response.ok) throw new Error('Verification unavailable');
    const data = await readBoundedJson(response, signal, 65536);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid verification response');
    return data as Record<string, unknown>;
  };
  try {
    const lookup = await get(
      'https://apikeys.googleapis.com/v2/keys:lookupKey?' + new URLSearchParams({ keyString: key }),
    );
    const project =
      typeof lookup.parent === 'string'
        ? lookup.parent.match(/^projects\/(\d+)\/locations\/global$/)?.[1]
        : undefined;
    if (!project)
      return {
        status: 'unverified',
        reason: 'Google did not return a valid key-project identity.',
      };
    const billing = await get(
      'https://cloudbilling.googleapis.com/v1/projects/' + project + '/billingInfo',
    );
    if (
      billing.billingEnabled === true ||
      (typeof billing.billingAccountName === 'string' && billing.billingAccountName !== '')
    )
      return {
        status: 'billing-enabled',
        reason:
          'Project is linked to billing; cloud generation is blocked in strict free-only mode.',
      };
    if (
      billing.billingEnabled === false &&
      (billing.billingAccountName === undefined || billing.billingAccountName === '')
    )
      return { status: 'billing-disabled' };
    return {
      status: 'unverified',
      reason: 'Google did not explicitly confirm billing is disabled.',
    };
  } catch {
    return {
      status: 'unverified',
      reason: 'Google read-only billing verification failed or timed out.',
    };
  }
}

/** Enforced by the production desktop entry; standalone unit fixtures inject mock providers. */
let strictRuntime = false;
export function enableStrictFreeTier(): void {
  strictRuntime = true;
}
export function strictFreeTierEnabled(): boolean {
  return strictRuntime;
}
let billingTokenProvider: (() => Promise<string>) | undefined;
export function setBillingTokenProvider(provider: (() => Promise<string>) | undefined): void {
  billingTokenProvider = provider;
}
export async function resolveBillingReadToken(): Promise<string> {
  if (billingTokenProvider) {
    try {
      const value = (await billingTokenProvider()).trim();
      if (value) return value;
    } catch {
      return '';
    }
  }
  return process.env.IGRIS_GOOGLE_BILLING_READ_TOKEN?.trim() || '';
}
export async function requireFreeTierProject(key: string, signal?: AbortSignal): Promise<void> {
  // Only the explicit operator launch configuration can disable mandatory billing lookup.
  // Provider-side quota and API-key checks still apply; no claim of verified free billing.
  if (!strictRuntime || process.env.IGRIS_STRICT_FREE_LIVE === '0') {
    signal?.throwIfAborted();
    return;
  }
  const oauth = await resolveBillingReadToken();
  signal?.throwIfAborted();
  const status = await verifyFreeTierProject(key, oauth, fetch, signal);
  if (status.status !== 'billing-disabled')
    throw new Error(status.reason || 'Free-only project verification failed.');
  signal?.throwIfAborted();
}

/** Explicit strict mode, a legacy token, or local OAuth authorization activates verification. */
export function liveBillingVerificationRequested(env = process.env): boolean {
  if (env.IGRIS_STRICT_FREE_LIVE === '0') return false;
  return (
    env.IGRIS_STRICT_FREE_LIVE === '1' ||
    Boolean(env.IGRIS_GOOGLE_BILLING_READ_TOKEN?.trim()) ||
    Boolean(billingTokenProvider)
  );
}
