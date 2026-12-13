import { describe, expect, it, vi } from 'vitest';
import { PlannerLockManager, PlannerTabLock } from './fileStore';

describe('PlannerTabLock', () => {
  it('reutiliza a mesma aquisição na própria aba (StrictMode/HMR)', async () => {
    const request = vi.fn(async (
      _name: string,
      _options: { ifAvailable?: boolean },
      callback: (lock: unknown | null) => Promise<void>,
    ) => { void callback({ name: 'personal-ops-planner-file' }); });
    const lock = new PlannerTabLock({ request } as PlannerLockManager);

    await expect(Promise.all([lock.acquire(), lock.acquire()]))
      .resolves.toEqual([true, true]);
    await expect(lock.acquire()).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('informa bloqueio quando outra aba segura a trava', async () => {
    const request = vi.fn(async (
      _name: string,
      _options: { ifAvailable?: boolean },
      callback: (lock: unknown | null) => Promise<void>,
    ) => { await callback(null); });
    const lock = new PlannerTabLock({ request } as PlannerLockManager);

    await expect(lock.acquire()).resolves.toBe(false);
  });

  it('sem Web Locks, não bloqueia a abertura', async () => {
    const lock = new PlannerTabLock(undefined);
    await expect(lock.acquire()).resolves.toBe(true);
    await expect(lock.wait()).resolves.toBe(true);
  });
});
