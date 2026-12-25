import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeKilledWorkerPidFile } from '../../src/services/worker-service.js';

/**
 * The wedged-worker reclaim SIGKILLs a worker that can no longer run its own
 * cleanup, so its PID file always outlives it. The boot must remove that file
 * (guarded to the PIDs the reclaim just killed) or the PID-file gates read the
 * dying process as a live duplicate and refuse the replacement (#8128).
 */

function pidFileFor(pid: number, port = 37700): { path: string; content: string } {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-killed-pid-'));
  const path = join(dir, 'worker.pid');
  const content = JSON.stringify({
    pid,
    port,
    startedAt: new Date(Date.now() - 600_000).toISOString(),
    startToken: 'utc:2026-12-25T18:09:46.703Z',
  });
  return { path, content };
}

describe('removeKilledWorkerPidFile', () => {
  it('removes the PID file when it names one of the killed PIDs', () => {
    const { path, content } = pidFileFor(3326752);
    writeFileSync(path, content);
    expect(existsSync(path)).toBe(true);

    removeKilledWorkerPidFile([3326752], path);

    expect(existsSync(path)).toBe(false);
    rmSync(join(path, '..'), { recursive: true, force: true });
  });

  it('keeps the PID file when it names a PID the reclaim did not kill', () => {
    const { path, content } = pidFileFor(1111111);
    writeFileSync(path, content);

    removeKilledWorkerPidFile([3326752], path);

    expect(existsSync(path)).toBe(true);
    rmSync(join(path, '..'), { recursive: true, force: true });
  });

  it('does nothing for an empty killed-PID list', () => {
    const { path, content } = pidFileFor(3326752);
    writeFileSync(path, content);

    removeKilledWorkerPidFile([], path);

    expect(existsSync(path)).toBe(true);
    rmSync(join(path, '..'), { recursive: true, force: true });
  });

  it('tolerates a missing PID file', () => {
    const { path } = pidFileFor(3326752);
    expect(existsSync(path)).toBe(false);
    expect(() => removeKilledWorkerPidFile([3326752], path)).not.toThrow();
    rmSync(join(path, '..'), { recursive: true, force: true });
  });

  it('leaves an unparseable PID file for the gates to treat as ownerless', () => {
    const { path } = pidFileFor(3326752);
    writeFileSync(path, 'not json');

    removeKilledWorkerPidFile([3326752], path);

    expect(existsSync(path)).toBe(true);
    rmSync(join(path, '..'), { recursive: true, force: true });
  });

  it('leaves a PID file whose content is null', () => {
    const { path } = pidFileFor(3326752);
    writeFileSync(path, 'null');

    removeKilledWorkerPidFile([3326752], path);

    expect(existsSync(path)).toBe(true);
    rmSync(join(path, '..'), { recursive: true, force: true });
  });
});
