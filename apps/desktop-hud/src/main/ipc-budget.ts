/** Bound the whole HUD IPC message before dispatching privileged handlers.
 * Only the JSON-like data used by the preload contract is accepted.
 * Undefined is budgeted conservatively as null for optional arguments.
 */
export function validateIpcPayloadBudget(args: readonly unknown[], maxBytes = 1024 * 1024): void {
  const maxDepth = 64;
  const maxNodes = 100_000;
  const active = new WeakSet<object>();
  let remaining = maxBytes;
  let nodes = 0;
  const charge = (bytes: number) => {
    remaining -= bytes;
    if (remaining < 0) throw new Error('IPC payload exceeds byte limit');
  };
  const chargeString = (value: string) => {
    // Avoid serializing arbitrarily large strings even temporarily.
    if (value.length > remaining) throw new Error('IPC payload exceeds byte limit');
    charge(Buffer.byteLength(JSON.stringify(value), 'utf8'));
  };
  const visit = (value: unknown, depth: number): void => {
    if (++nodes > maxNodes) throw new Error('IPC payload exceeds node limit');
    if (depth > maxDepth) throw new Error('IPC payload exceeds nesting limit');
    if (value === null || value === undefined) {
      charge(4);
    } else if (typeof value === 'string') {
      chargeString(value);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      charge(Buffer.byteLength(JSON.stringify(value), 'utf8'));
    } else if (typeof value === 'object') {
      if (active.has(value)) throw new Error('IPC payload contains a cycle');
      active.add(value);
      charge(2);
      if (Array.isArray(value)) {
        if (value.length > maxNodes - nodes) throw new Error('IPC payload exceeds node limit');
        // JSON ignores extra enumerable properties on arrays; reject them.
        const keys = Object.keys(value);
        if (keys.some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
          throw new Error('IPC payload contains unsupported array properties');
        }
        charge(Math.max(0, value.length - 1));
        for (const item of value) visit(item, depth + 1);
      } else {
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) {
          throw new Error('IPC payload contains unsupported object type');
        }
        const entries = Object.keys(value);
        charge(Math.max(0, entries.length - 1));
        for (const key of entries) {
          chargeString(key);
          charge(1);
          visit((value as Record<string, unknown>)[key], depth + 1);
        }
      }
      active.delete(value);
    } else {
      throw new Error('IPC payload contains unsupported value type');
    }
  };
  visit(args, 0);
}
