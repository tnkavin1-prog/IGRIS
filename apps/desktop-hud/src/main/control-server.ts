import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { logger } from './errors.js';
import type { BrowserWindow } from 'electron';
import type { CDPClient } from './cdp-client.js';
import {
  classifyOrigin,
  isLoopbackHost,
  type ControlAuthService,
  type OriginDecision,
} from './control-auth.js';
import { SCRIPTS_DIR, REPO_ROOT } from './runtime-paths.js';

const CONTROL_ALLOW_HEADERS = 'Content-Type, Authorization, X-Gematron-Control-Token';
const MAX_CONTROL_BODY_BYTES = 1024 * 1024;

export interface ControlServerOptions {
  /** Shared-secret auth for native callers (extension uses origin allowlist). */
  auth?: ControlAuthService;
  /** Audit sink for rejected requests (wired to the persistent audit chain). */
  audit?: {
    logAudit(event: string, actor: string, details?: Record<string, unknown>): void;
  };
  onKimiDispatch?: (payload: {
    prompt?: string;
    files?: string[];
    dryRun?: boolean;
    maxChars?: number;
  }) => Promise<{
    ok: boolean;
    durationMs: number;
    filesModified: string[];
    backupPath?: string | null;
    manifest?: any;
    dryRun?: boolean;
    [key: string]: any;
  }>;
  onKimiStatus?: () => Promise<{
    ok: boolean;
    cdpConnected: boolean;
    arenaTabOpen: boolean;
    tab?: any;
    [key: string]: any;
  }>;
}

export class ControlServer {
  private server: Server | null = null;

  constructor(
    public port = 9228,
    public readonly host = '127.0.0.1',
    private readonly options: ControlServerOptions = {},
  ) {}

  /**
   * Start the control API.
   *
   * Resolves with `true` when the port was bound and `false` when the
   * address is already in use. A silent failure here is confusing: the HUD
   * looks healthy while a stale instance keeps serving the control API.
   */
  public start(getWindow: () => BrowserWindow | null, cdpClient: CDPClient): Promise<boolean> {
    return new Promise((resolve) => {
      const createAndListen = (retriesLeft = 3) => {
        this.server = createServer(async (req, res) => {
          const originDecision: OriginDecision = classifyOrigin(req.headers.origin);
          const allowedOrigin = originDecision === 'allow' ? String(req.headers.origin) : undefined;
          res.setHeader('Access-Control-Allow-Origin', allowedOrigin ?? 'null');
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', CONTROL_ALLOW_HEADERS);

          if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
          }

          // --- Host pin (DNS-rebinding defense) ---
          if (!isLoopbackHost(req.headers.host, this.port)) {
            this.reject(
              res,
              403,
              'Host header is not the loopback control endpoint.',
              'control:host-rejected',
              req,
            );
            return;
          }

          // --- Origin policy: web origins are never served ---
          if (originDecision === 'reject-web') {
            this.reject(
              res,
              403,
              'Web origins may not call the desktop control API.',
              'control:origin-rejected',
              req,
            );
            return;
          }

          const url = new URL(req.url ?? '/', `http://${this.host}:${this.port}`);
          const requiresIdentity =
            url.pathname === '/summon' ||
            url.pathname === '/focus' ||
            url.pathname === '/kimi/dispatch';

          // The bundled extension may summon/focus, but agent dispatch requires a secret.
          if (requiresIdentity && !this.isAuthorized(req, url.pathname === '/kimi/dispatch')) {
            this.reject(res, 401, 'Missing or invalid control token.', 'control:unauthorized', req);
            return;
          }

          // --- In-Chrome summon / focus endpoints ---
          if (url.pathname === '/summon' || url.pathname === '/focus') {
            let prompt: string | undefined = url.searchParams.get('prompt') || undefined;
            if (req.method === 'POST') {
              const parsed = await this.readControlBody(req, res);
              if (parsed === null) return;
              if (typeof parsed.prompt === 'string') prompt = parsed.prompt;
            }

            const win = getWindow();
            if (win && (!win.isDestroyed || !win.isDestroyed())) {
              if (typeof win.isMinimized === 'function' && win.isMinimized()) {
                win.restore?.();
              }
              win.show?.();
              win.focus?.();
              if (typeof win.moveTop === 'function') {
                win.moveTop();
              }
              win.setAlwaysOnTop?.(true, 'screen-saver');
              if (
                prompt &&
                win.webContents &&
                (!win.webContents.isDestroyed || !win.webContents.isDestroyed())
              ) {
                win.webContents.send?.('ask-gemini:prompt', { prompt });
              }
            }

            let activeTab = null;
            try {
              activeTab = await cdpClient?.getActiveTab?.();
            } catch {
              /* ignore CDP connection errors when retrieving active tab */
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: true,
                activeTab,
                ...(prompt !== undefined ? { prompt } : {}),
              }),
            );
            return;
          }

          // --- General HUD status endpoint ---
          if (url.pathname === '/status') {
            const status = await cdpClient.getStatus();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, status }));
            return;
          }

          // --- Kimi K3 Arena Bridge Status endpoint ---
          if (url.pathname === '/kimi/status') {
            if (this.options.onKimiStatus) {
              try {
                const customStatus = await this.options.onKimiStatus();
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(customStatus));
                return;
              } catch (err: any) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
                return;
              }
            }

            let cdpConnected = false;
            let arenaTabOpen = false;
            let tab: any = null;

            try {
              let tabs: any[] | null = null;
              if (typeof cdpClient?.listTabs === 'function') {
                tabs = await cdpClient.listTabs().catch(() => null);
              }

              if (!Array.isArray(tabs)) {
                const resHttp = await fetch(`http://${this.host}:9222/json`, {
                  signal: AbortSignal.timeout(2000),
                }).catch(() => null);
                if (resHttp && resHttp.ok) {
                  tabs = (await resHttp.json().catch(() => null)) as any[];
                }
              }

              if (Array.isArray(tabs)) {
                cdpConnected = true;
                const found = tabs.find(
                  (t: any) =>
                    t.url &&
                    (t.url.includes('arena.ai') ||
                      t.url.includes('01a1c009-84f1-7542-be3f-6d258f0bb652')),
                );
                if (found) {
                  arenaTabOpen = true;
                  tab = {
                    id: String(found.id || ''),
                    title: String(found.title || ''),
                    url: String(found.url || ''),
                  };
                }
              } else {
                // Check if CDP version responds
                const vRes = await fetch(`http://${this.host}:9222/json/version`, {
                  signal: AbortSignal.timeout(1500),
                }).catch(() => null);
                if (vRes && vRes.ok) {
                  cdpConnected = true;
                }
              }
            } catch {
              cdpConnected = false;
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: true,
                cdpConnected,
                arenaTabOpen,
                tab,
              }),
            );
            return;
          }

          // --- Kimi K3 Arena Autonomous Dispatch endpoint ---
          if (url.pathname === '/kimi/dispatch' && req.method === 'POST') {
            const body = await this.readControlBody(req, res);
            if (body === null) return;

            const prompt =
              typeof body.prompt === 'string' ? body.prompt : url.searchParams.get('prompt') || '';
            const files = Array.isArray(body.files)
              ? body.files.filter((file): file is string => typeof file === 'string')
              : [];
            const dryRun = body.dryRun === true;
            const maxChars = typeof body.maxChars === 'number' ? body.maxChars : undefined;

            if (!prompt) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  error: 'A prompt string is required in request body.',
                }),
              );
              return;
            }

            if (this.options.onKimiDispatch) {
              try {
                const customResult = await this.options.onKimiDispatch({
                  prompt,
                  files,
                  dryRun,
                  maxChars,
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(customResult));
                return;
              } catch (err: any) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
                return;
              }
            }

            try {
              const { pathToFileURL } = await import('node:url');
              const path = await import('node:path');
              const scriptPath = path.resolve(join(SCRIPTS_DIR, 'kimi-bridge.mjs'));
              const bridgeUrl = pathToFileURL(scriptPath).href;
              const bridge = await import(bridgeUrl);

              const result = await bridge.runAutonomousLoop({
                prompt,
                files,
                dryRun,
                maxChars,
                projectRoot: REPO_ROOT,
              });

              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: true,
                  durationMs: result.durationMs,
                  filesModified: result.filesModified,
                  backupPath: result.backupPath,
                  manifest: result.manifest,
                  dryRun: result.dryRun,
                }),
              );
            } catch (err: any) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  error: err?.message || String(err),
                }),
              );
            }
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found' }));
        });

        this.server.on('error', (err: any) => {
          if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
            setTimeout(() => {
              createAndListen(retriesLeft - 1);
            }, 250);
            return;
          }
          console.warn(
            `[ControlServer] Failed to bind on port ${this.port}:`,
            err.message,
            err.code === 'EADDRINUSE'
              ? 'Another IGRIS instance is already serving the control API.'
              : '',
          );
          resolve(false);
        });

        this.server.listen(this.port, this.host, () => {
          // With port 0 the OS assigns a free port; expose it so tests and
          // callers can address the server and Host pinning stays accurate.
          const address = this.server?.address();
          if (address && typeof address === 'object') {
            this.port = address.port;
          }
          console.log(
            `[ControlServer] In-Chrome summon endpoint active at http://${this.host}:${this.port}/summon`,
          );
          resolve(true);
        });
      };

      createAndListen();
    });
  }

  public stop(): void {
    if (this.server) {
      try {
        if (typeof (this.server as any).closeAllConnections === 'function') {
          (this.server as any).closeAllConnections();
        }
        this.server.close();
      } catch (err) {
        logger.warn('Control server operation failed', { error: String(err) });
      }
      this.server = null;
    }
  }

  /** Bound decoded payloads before parsing or dispatching any application action. */
  private async readControlBody(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<Record<string, unknown> | null> {
    const tooLarge = () => {
      if (!req.complete) res.setHeader('Connection', 'close');
      this.reject(
        res,
        413,
        'Control request body exceeds the byte limit.',
        'control:body-too-large',
        req,
      );
      req.resume();
      return null;
    };
    // Discard a small, bounded excess so clients can receive a clean 413
    // instead of a TCP reset while their request is still being uploaded.
    const drainLimit = MAX_CONTROL_BODY_BYTES * 2;
    if (Number(req.headers['content-length'] ?? 0) > drainLimit) return tooLarge();
    const chunks: Buffer[] = [];
    let total = 0;
    const deadline = setTimeout(() => req.destroy(), 10_000);
    try {
      for await (const value of req.iterator({ destroyOnReturn: false })) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        total += chunk.length;
        if (total > drainLimit) return tooLarge();
        if (total <= MAX_CONTROL_BODY_BYTES) chunks.push(chunk);
        else chunks.length = 0;
      }
      if (total > MAX_CONTROL_BODY_BYTES) return tooLarge();
      const raw = Buffer.concat(chunks, total).toString('utf8').trim();
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Expected a JSON object.');
      return parsed as Record<string, unknown>;
    } catch {
      if (!res.headersSent && !res.destroyed) {
        this.reject(res, 400, 'Invalid control request body.', 'control:invalid-body', req);
      }
      return null;
    } finally {
      clearTimeout(deadline);
    }
  }

  private isAuthorized(req: IncomingMessage, requireToken = false): boolean {
    const candidate = this.options.auth
      ? this.options.auth.extract(req.headers as Record<string, string | string[] | undefined>)
      : null;
    if (this.options.auth?.validate(candidate)) {
      return true;
    }
    // First-party extension surface: a web page cannot present a
    // chrome-extension:// origin, so it doubles as an identity signal.
    return !requireToken && classifyOrigin(req.headers.origin) === 'allow';
  }

  private reject(
    res: ServerResponse,
    status: number,
    message: string,
    event: string,
    req: IncomingMessage,
  ): void {
    this.options.audit?.logAudit(event, 'control-server', {
      origin: this.firstHeader(req.headers.origin),
      path: req.url?.slice(0, 128),
      status,
    });
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: message }));
  }

  private firstHeader(value: string | string[] | undefined): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value[0];
    return undefined;
  }
}
