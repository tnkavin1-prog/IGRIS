import type { CDPClient } from './cdp-client.js';
import type { SemanticReceipt } from './semantic-desktop.js';

export type BrowserAction = {
  tabId: string;
  url: string;
  selector: string;
  action: 'click' | 'fill';
  oldValue: string;
  newValue?: string;
  postSelector: string;
  postValue: string;
};

const fail = (error: string): SemanticReceipt => ({ success: false, verified: false, error });

// Run in the existing tab. Reuse the identical checks during inspection and dispatch.
const checks = `
  const unique = selector => {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : null;
  };
  const visible = element => !!element && element.getClientRects().length > 0 &&
    element.checkVisibility({checkOpacity:true, checkVisibilityCSS:true});
  const value = element => element.matches('input,textarea,select')
    ? element.value : (element.innerText || element.textContent || '').trim();
  const samePage = () => location.href === p.url && document.visibilityState === 'visible';
  const sensitive = element => element.matches('input[type=password],input[type=file],input[type=hidden],[autocomplete*=password],[autocomplete^=cc-],[autocomplete=one-time-code]');
  const geometry = element => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!hit || !element.contains(hit)) return null;
    return JSON.stringify([performance.timeOrigin,rect.x,rect.y,rect.width,rect.height,element.tagName,element.id,element.getAttribute('href')]);
  };
  const ready = el => samePage() && visible(el) && !sensitive(el) &&
    !el.matches(':disabled') && !el.closest('[inert],[aria-disabled=true],[aria-hidden=true]') &&
    value(el) === p.oldValue && document.querySelectorAll(p.postSelector).length <= 1;
`;

export async function semanticBrowserAction(
  cdp: CDPClient,
  request: BrowserAction,
  signal?: AbortSignal,
): Promise<SemanticReceipt> {
  const { tabId, url, selector, action, oldValue, newValue, postSelector, postValue } = request;
  if (
    ![tabId, url, selector, oldValue, postSelector, postValue].every(
      (s) => typeof s === 'string' && s.length <= 2048,
    ) ||
    !tabId ||
    !selector ||
    !postSelector ||
    !/^https?:\/\//i.test(url) ||
    !['click', 'fill'].includes(action) ||
    (action === 'fill' &&
      (typeof newValue !== 'string' || newValue.length > 2048 || newValue === oldValue))
  )
    return fail('Invalid bounded semantic action.');
  try {
    signal?.throwIfAborted();
    const probe = JSON.stringify({ url, selector, oldValue, postSelector });
    // No mutation can run inside the frame wait. Recheck cancellation before committing.
    const token = await cdp.evaluate<string | null>(
      `(async () => {
      const p = ${probe};
      ${checks}
      const el = unique(p.selector);
      if (!ready(el)) return null;
      const initial = geometry(el);
      if (!initial) return null;
      const stable = await new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), 700);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve(true);
        }));
      });
      return stable && unique(p.selector) === el && ready(el) && geometry(el) === initial ? initial : null;
    })()`,
      tabId,
    );
    signal?.throwIfAborted();
    if (!token || typeof token !== 'string')
      return fail('Target is hidden, ambiguous, moving, covered or changed. No action taken.');
    const payload = JSON.stringify({
      url,
      selector,
      action,
      oldValue,
      newValue,
      postSelector,
      postValue,
      token,
    });
    const result = await cdp.evaluate<{ ok: boolean; error?: string }>(
      `(() => {
      const p = ${payload};
      ${checks}
      const el = unique(p.selector);
      if (!ready(el) || geometry(el) !== p.token) return {ok:false,error:'Target changed before dispatch'};
      const achieved = () => {
        const out = unique(p.postSelector);
        return samePage() && visible(out) && !sensitive(out) && value(out) === p.postValue;
      };
      if (achieved()) return {ok:false,error:'Postcondition already present'};
      if (p.action === 'click') {
        if (!el.matches('button,a[href],input[type=button],input[type=submit],[role=button],[role=menuitem],[role=tab]'))
          return {ok:false,error:'Unsupported clickable control'};
        el.click();
      } else {
        if (!el.matches('input,textarea') || el.readOnly || el.matches('[aria-readonly=true]') ||
            !['text','search','url','tel','email','number','textarea'].includes(el.type))
          return {ok:false,error:'Unsupported editable control'};
        const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(el,p.newValue);
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
      }
      return new Promise(resolve => {
        const finish = ok => {
          observer.disconnect();
          clearInterval(poll);
          clearTimeout(deadline);
          resolve({ok});
        };
        const check = () => {
          if (!samePage()) finish(false);
          else if (achieved()) finish(true);
        };
        const observer = new MutationObserver(check);
        observer.observe(document,{subtree:true,attributes:true,childList:true,characterData:true});
        const poll = setInterval(check,150);
        const deadline = setTimeout(() => finish(false),2200);
        check();
      });
    })()`,
      tabId,
    );
    signal?.throwIfAborted();
    if (result?.ok !== true)
      return fail(result?.error ?? 'The expected page change was not confirmed. No retry.');
    return {
      success: true,
      verified: true,
      method: 'browser_dom',
      scope: 'observed_dom_postcondition',
      tabId,
      postValue,
    };
  } catch {
    return fail('Browser action unconfirmed. Inspect the same page before any further action.');
  }
}
