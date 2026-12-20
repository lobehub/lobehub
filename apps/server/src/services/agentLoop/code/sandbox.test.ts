import { describe, expect, it, vi } from 'vitest';

import { runSandbox } from './sandbox';

const signal = () => AbortSignal.timeout(5000);
describe('isolated Code Mode executor', () => {
  it('exposes only the authorized proxies and excludes the environment, files and network', async () => {
    const invoke = vi.fn(async () => ({ content: 'ok', success: true, private: 'hidden' }));
    const output = await runSandbox(
      'const result=await tools.read({q:1}); return [typeof process,typeof fetch,typeof require,typeof dispatch,Object.isFrozen(tools),result]',
      ['read'],
      invoke,
      signal(),
    );
    expect(JSON.parse(output)).toEqual([
      'undefined',
      'undefined',
      'undefined',
      'undefined',
      true,
      { success: true, content: 'ok' },
    ]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('read', '{"q":1}', 1, expect.any(AbortSignal));
  });
  it('refuses unbound tools and enforces the per-script call limit', async () => {
    const call = vi.fn(async () => ({ success: true, content: 'ok' }));
    await expect(runSandbox('return tools.delete({})', ['read'], call, signal())).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    await expect(
      runSandbox('for(let i=0;i<9;i++)await tools.read({})', ['read'], call, signal()),
    ).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(8);
  });
  it('terminates CPU-bound and oversized outputs before the guest can hang the host', async () => {
    const start = Date.now();
    await expect(runSandbox('while(true){}', ['read'], vi.fn(), signal())).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(4800);
    await expect(
      runSandbox('return "a".repeat(33000)', ['read'], vi.fn(), signal()),
    ).rejects.toThrow();
  });
  it('terminates immediately when an approval transfers ownership to the host', async () => {
    const pending = new Error('pending approval');
    const call = vi.fn(async () => {
      throw pending;
    });
    await expect(
      runSandbox('try{await tools.read({})}catch{};await tools.read({})', ['read'], call, signal()),
    ).rejects.toBe(pending);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
