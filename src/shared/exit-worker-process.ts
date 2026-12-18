/**
 * Exit the worker process, working around the Windows/Bun process.exit hang.
 *
 * Why not plain process.exit everywhere (#7404): context-reader threads that
 * timed out (#7399) can stay parked inside a SQLite statement. On Bun for
 * Windows (seen on 1.3.10), a process whose threads sit in a native SQLite
 * call survives process.exit(0): it keeps running with its DB handles open,
 * so after a restart handoff both the old and the new worker are alive at
 * once, and a `taskkill /T` on the leftover old PID takes the successor down
 * with it. process.kill(self, 'SIGKILL') maps to TerminateProcess, which ends
 * the process regardless of what its threads are doing and, unlike taskkill
 * /T, touches no other process — the successor keeps running.
 *
 * Call this only as the last statement of an exit path, once everything that
 * must reach disk has been written: SIGKILL runs no exit handlers and flushes
 * nothing. The worker's log writes are synchronous (writeSync in
 * src/utils/logger.ts), and the callers here exit after the shutdown sequence
 * has completed, so log lines and the PID-file cleanup are already on disk.
 *
 * On Windows the process reports exit code 1 (how Bun reports a terminated
 * process): the restart handoff verifies the successor by /api/health, not by
 * the old worker's exit code, and the next hook lazy-spawn is the safety net
 * for every other consumer of a stopped worker. Off Windows this is a plain
 * process.exit with no behavior change.
 */
export function exitWorkerProcess(exitCode = 0): void {
  if (process.platform === 'win32') {
    try {
      process.kill(process.pid, 'SIGKILL');
    } catch {
      // Self-kill refused (not seen in practice): fall through to
      // process.exit, the historical behavior, rather than throwing out of
      // an exit path.
    }
  }
  process.exit(exitCode);
}
