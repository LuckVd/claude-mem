// The scheduled My Work check runs every ten minutes for the life of the worker, and a refresh job's reads run
// between its agent questions. Each of those reads used to start a fresh reader thread and terminate it after the
// reply; on Bun the terminated threads' native memory and OS threads stayed in the worker process, so private
// bytes and thread count grew with uptime (#7121; measured on Windows at ~750 threads and 48 GB of commit within
// a day, #7143). The reader thread must be reused across reads: one per role and database folder, opened per read
// inside the thread and closed before the reply, retired only when a read misses its deadline.
import { describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as workerClient from '../../src/services/work-view/WorkViewReadWorkerClient.js';

const workerClientPath = join(import.meta.dir, '../../src/services/work-view/WorkViewReadWorkerClient.js');
const realCreateWorker = workerClient.createWorkViewReadWorker;
let created = 0;
mock.module(workerClientPath, () => ({
  ...workerClient,
  createWorkViewReadWorker: (workerData: object) => { created += 1; return realCreateWorker(workerData); },
}));
const { readNeedsOffThread, readRefreshOffThread } = await import('../../src/services/work-view/refresh-needs-reader.mjs');

const DAY = 86400000, NOW = 100 * DAY;
const SCHEMA = `CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, platform_source TEXT, content_session_id TEXT, memory_session_id TEXT, project TEXT, user_prompt TEXT, started_at_epoch INTEGER);
  CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, prompt_text TEXT, created_at_epoch INTEGER);
  CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, session_db_id INTEGER, tool_name TEXT, tool_input TEXT, created_at_epoch INTEGER);
  CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, type TEXT, title TEXT, subtitle TEXT, created_at_epoch INTEGER);
  CREATE TABLE work_state_entries (id INTEGER PRIMARY KEY, project TEXT, list_name TEXT, fields TEXT, created_at_epoch INTEGER);`;
const seedSession = (database: Database, id: number, contentSessionId: string, startedAt: number) => {
  database.prepare('INSERT INTO sdk_sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'claude', contentSessionId, `m${id}`, 'repo/tree', 'Build the release cards', startedAt);
  database.prepare('INSERT INTO user_prompts (session_db_id, prompt_number, prompt_text, created_at_epoch) VALUES (?, ?, ?, ?)').run(id, 1, 'Build the release cards', startedAt);
};

/** One fixture database and ledger folder; the reader key covers both, so every test gets its own reader. */
function fixture(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `refresh-reader-${name}-`));
  const databasePath = join(dir, 'claude-mem.db');
  const database = new Database(databasePath);
  database.exec(SCHEMA);
  seedSession(database, 1, 'a', NOW - 3 * DAY);
  database.close();
  const ledgerDir = join(dir, 'work-view');
  mkdirSync(ledgerDir, { recursive: true });
  return {
    dir, databasePath, ledgerDir,
    readNeeds: (timeoutMs = 60000) => readNeedsOffThread({ databasePath, dir: ledgerDir, localDeviceId: '', now: NOW, timeoutMs }),
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('the refresh reader threads are reused across reads (#7121, #7143)', () => {
  it('reuses one refresh-needs thread across sequential checks and sees fresh data each read', async () => {
    created = 0;
    const fixtureOne = fixture('sequential');
    try {
      expect(await fixtureOne.readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
      expect(await fixtureOne.readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
      // The per-read connection is what makes the reused thread see data written between checks.
      const database = new Database(fixtureOne.databasePath);
      seedSession(database, 2, 'b', NOW - 2 * DAY);
      database.close();
      expect(await fixtureOne.readNeeds()).toMatchObject({ needed: true, ungrouped: 2 });
      expect(created).toBe(1);
    } finally { fixtureOne.dispose(); }
  });

  it('answers two overlapping checks correctly from the one refresh-needs thread', async () => {
    created = 0;
    const fixtureOne = fixture('overlapping');
    try {
      const [first, second] = await Promise.all([fixtureOne.readNeeds(), fixtureOne.readNeeds()]);
      expect(first).toMatchObject({ needed: true, ungrouped: 1 });
      expect(second).toMatchObject({ needed: true, ungrouped: 1 });
      expect(created).toBe(1);
    } finally { fixtureOne.dispose(); }
  });

  it('retires a timed-out refresh-needs thread and opens a replacement for the next check', async () => {
    created = 0;
    const fixtureOne = fixture('timeout');
    try {
      const lock = new Database(fixtureOne.databasePath);
      lock.exec('BEGIN EXCLUSIVE');
      let rejection: unknown = null;
      try { await fixtureOne.readNeeds(150); }
      catch (error) { rejection = error; }
      expect(String((rejection as Error)?.message)).toContain('timed out');
      if (lock.inTransaction) lock.exec('ROLLBACK');
      lock.close();
      expect(await fixtureOne.readNeeds()).toMatchObject({ needed: true, ungrouped: 1 });
      expect(created).toBe(2);
    } finally { fixtureOne.dispose(); }
  });

  it('reuses one refresh-cli thread for the refresh job\'s reads, and a failed read keeps the thread', async () => {
    created = 0;
    const fixtureOne = fixture('refresh-cli');
    try {
      const groupingInput = await readRefreshOffThread({
        databasePath: fixtureOne.databasePath, dir: fixtureOne.ledgerDir, localDeviceId: '',
        request: { kind: 'grouping-input', ledger: { groups: { conversations: {}, ignored: {}, groups: {} }, progress: {}, agentWrittenPromptIds: new Set<string>() }, sinceEpoch: NOW - 14 * DAY, skip: [] },
      });
      expect(groupingInput).toMatchObject({ root: 'repo', remaining: 0, conversations: [{ conversationKey: '["conversation","claude","a"]' }] });
      const pending = await readRefreshOffThread({
        databasePath: fixtureOne.databasePath, dir: fixtureOne.ledgerDir, localDeviceId: '',
        request: { kind: 'cli', argv: ['pending'], now: NOW },
      });
      expect(pending).toBeDefined();
      expect(created).toBe(1);
      // A failed read (a database that cannot open) rejects that read without retiring the reader: the next read
      // on the same role reuses it.
      let failure: unknown = null;
      try {
        await readRefreshOffThread({
          databasePath: join(fixtureOne.dir, 'missing', 'claude-mem.db'), dir: fixtureOne.ledgerDir, localDeviceId: '',
          request: { kind: 'cli', argv: ['pending'], now: NOW },
        });
      } catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(Error);
      const pendingAfter = await readRefreshOffThread({
        databasePath: fixtureOne.databasePath, dir: fixtureOne.ledgerDir, localDeviceId: '',
        request: { kind: 'cli', argv: ['pending'], now: NOW },
      });
      expect(pendingAfter).toBeDefined();
      expect(created).toBe(2);
    } finally { fixtureOne.dispose(); }
  });
});
