import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { exitWorkerProcess } from '../../src/shared/exit-worker-process.js';

// #7404: on Windows, worker exit paths must terminate via SIGKILL
// (TerminateProcess) because leaked reader threads parked in a SQLite
// statement survive process.exit. The helper is the one choke point.
describe('exitWorkerProcess', () => {
  // Both members are mocked for every case: a real SIGKILL would end the
  // test runner itself, and a real process.exit would stop it silently.
  let exitCalls: number[];
  let killCalls: Array<{ pid: number; signal: string }>;
  let exitSpy: ReturnType<typeof spyOn>;
  let killSpy: ReturnType<typeof spyOn>;
  const realPlatform = process.platform;
  const realPid = process.pid;

  const install = (platform: string, killThrows = false) => {
    exitCalls = [];
    killCalls = [];
    exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCalls.push(code ?? 0);
      return undefined as never;
    }) as typeof process.exit);
    killSpy = spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string) => {
      if (killThrows) throw new Error('kill refused');
      killCalls.push({ pid, signal: signal ?? '' });
      return true;
    }) as typeof process.kill);
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    Object.defineProperty(process, 'pid', { value: 4242, configurable: true });
  };

  afterEach(() => {
    exitSpy.mockRestore();
    killSpy.mockRestore();
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    Object.defineProperty(process, 'pid', { value: realPid, configurable: true });
  });

  it('on win32 it SIGKILLs its own PID first, then falls back to process.exit', () => {
    install('win32');
    exitWorkerProcess(0);
    expect(killCalls).toEqual([{ pid: 4242, signal: 'SIGKILL' }]);
    expect(exitCalls).toEqual([0]);
  });

  it('passes the exit code through on win32', () => {
    install('win32');
    exitWorkerProcess(7);
    expect(exitCalls).toEqual([7]);
  });

  it('on other platforms it is a plain process.exit — no signal to anything', () => {
    install('linux');
    exitWorkerProcess(0);
    expect(killCalls).toEqual([]);
    expect(exitCalls).toEqual([0]);
  });

  it('still exits when the self-kill throws', () => {
    install('win32', true);
    expect(() => exitWorkerProcess(0)).not.toThrow();
    expect(killCalls).toEqual([]);
    expect(exitCalls).toEqual([0]);
  });
});
