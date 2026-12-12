import { describe, expect, it, vi } from 'vitest';
import { HudRuntimeRepair } from '../../../apps/desktop-hud/src/main/self-repair/runtime-repair.js';

function fixture() {
  let visible = false;
  const inspect = vi.fn(() => ({ alive: true, visible, minimized: !visible, opacity: 1 }));
  const approve = vi.fn(async () => true);
  const restore = vi.fn(() => {
    visible = true;
  });
  const controller = new HudRuntimeRepair({ inspect, approve, restore });
  return {
    controller,
    inspect,
    approve,
    restore,
    setVisible: (value: boolean) => {
      visible = value;
    },
  };
}

describe('Gematron approved HUD runtime recovery', () => {
  it('reproduces a hidden HUD, obtains consent, restores and independently verifies visibility', async () => {
    const f = fixture();
    const result = await f.controller.repair('floating window is invisible');
    expect(result.status).toBe('repaired');
    expect(f.approve).toHaveBeenCalledTimes(1);
    expect(f.restore).toHaveBeenCalledTimes(1);
    expect(f.inspect).toHaveBeenCalledTimes(3);
  });
  it('does not restore a healthy HUD', async () => {
    const f = fixture();
    f.setVisible(true);
    expect((await f.controller.repair('repair your HUD')).status).toBe('healthy');
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.restore).not.toHaveBeenCalled();
  });
  it('does not mutate after denial', async () => {
    const f = fixture();
    f.approve.mockResolvedValue(false);
    expect((await f.controller.repair('repair HUD')).status).toBe('declined');
    expect(f.restore).not.toHaveBeenCalled();
  });
  it('rechecks the fault after approval and avoids unnecessary mutation', async () => {
    const f = fixture();
    f.approve.mockImplementation(async () => {
      f.setVisible(true);
      return true;
    });
    expect((await f.controller.repair('repair HUD')).status).toBe('healthy');
    expect(f.restore).not.toHaveBeenCalled();
  });
  it('reports a failed repair rather than claiming success', async () => {
    const f = fixture();
    f.restore.mockImplementation(() => {});
    expect((await f.controller.repair('repair HUD')).status).toBe('failed');
  });
  it('does not treat a destroyed window as an approved restorable fault', async () => {
    const f = fixture();
    f.inspect.mockReturnValue({ alive: false, visible: false, minimized: false, opacity: 0 });
    expect((await f.controller.repair('repair HUD')).status).toBe('unsupported');
    expect(f.approve).not.toHaveBeenCalled();
  });
  it('does not treat arbitrary source or unrelated requests as a HUD recovery', async () => {
    const f = fixture();
    expect((await f.controller.repair('repair your source code')).status).toBe('unsupported');
    expect(f.approve).not.toHaveBeenCalled();
  });
  it('does not allow a second repair while confirmation is pending', async () => {
    const f = fixture();
    let release!: (value: boolean) => void;
    f.approve.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const first = f.controller.repair('repair HUD');
    expect((await f.controller.repair('repair HUD')).status).toBe('busy');
    release(false);
    expect((await first).status).toBe('declined');
  });
});
