import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanupGeneratedProjects, generateIn } from '../helpers/claude-md-generate.js';

afterEach(cleanupGeneratedProjects);

// A worktree's rows keep the worktree's project key; adopting the worktree
// stamps them merged_into_project = parent instead of re-keying them. Folder
// CLAUDE.md files must read them like every other project read does (#7822).
describe('CLAUDE.md generation reads observations merged from a worktree', () => {
  it('generate lists adopted worktree rows next to the project\'s own rows', () => {
    const project = generateIn({ files: ['src/a.ts', 'src/wt-only/note.md'], writer: 'generate',
      seed: `
      const seedRow = (memory, projectKey, title, file, epoch) => {
        const id = store.createSDKSession('content-' + memory, projectKey, 'prompt');
        store.ensureMemorySessionIdRegistered(id, memory);
        store.storeObservation(memory, projectKey, {
          type: 'discovery', title, subtitle: null,
          narrative: 'synthetic fixture', facts: [], concepts: [],
          files_read: [], files_modified: [file]
        }, 1, 0, epoch);
      };
      seedRow('own', project, 'Own row', 'src/a.ts', 100);
      seedRow('wt-a', project + '/feature-x', 'Adopted worktree row', 'src/a.ts', 101);
      seedRow('wt-only', project + '/feature-x', 'Worktree-only folder row', 'src/wt-only/note.md', 102);
      // Worktree adoption's stamp: the source keeps its project key, only
      // merged_into_project points at the parent.
      store.db.prepare('UPDATE observations SET merged_into_project = ? WHERE project = ?')
        .run(project, project + '/feature-x');
      `,
    });
    const src = readFileSync(join(project, 'src', 'CLAUDE.md'), 'utf8');
    expect(src).toContain('Own row');
    expect(src).toContain('Adopted worktree row');
    // A folder whose only activity came through the merged worktree still
    // gets its CLAUDE.md.
    expect(existsSync(join(project, 'src', 'wt-only', 'CLAUDE.md'))).toBe(true);
    expect(readFileSync(join(project, 'src', 'wt-only', 'CLAUDE.md'), 'utf8')).toContain('Worktree-only folder row');
  }, 30_000);
});
