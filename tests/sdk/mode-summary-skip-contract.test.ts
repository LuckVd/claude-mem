import { afterAll, describe, expect, it } from 'bun:test';
import { readdirSync } from 'fs';
import { join } from 'path';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { buildObserverSystemPrompt, buildSummaryPrompt } from '../../src/sdk/prompts.js';

// #7400: the summary prompt offers a skip sentinel for a turn with nothing
// durable to record, so nothing else in the observer's instructions may rule
// that reply out. Mode files carry mandatory-summary wording of their own, and
// a new or edited mode could bring the conflict back, so every bundled mode is
// rendered through ModeManager's inheritance — the summary prompt and the
// observer system prompt, as the observer actually receives them — and checked.
const MODES_DIR = join(import.meta.dir, '..', '..', 'plugin', 'modes');
const modeIds = readdirSync(MODES_DIR)
  .filter(file => file.endsWith('.json'))
  .map(file => file.slice(0, -'.json'.length))
  .sort();

const session = {
  id: 1,
  memory_session_id: 'memory-session-summary-skip',
  project: '/repo',
  user_prompt: 'summarize',
  last_assistant_message: 'Hello! What would you like to work on?',
};

describe('every rendered summary prompt allows the skip reply (#7400)', () => {
  afterAll(() => {
    ModeManager.getInstance().loadMode('code');
  });

  it('covers every mode file', () => {
    expect(modeIds.length).toBeGreaterThan(30);
  });

  for (const modeId of modeIds) {
    it(`${modeId} keeps the skip sentinel available and never demands a summary unconditionally`, () => {
      const prompt = buildSummaryPrompt(session, ModeManager.getInstance().loadMode(modeId));

      // The skip rule is present, so a nothing-to-record turn has an answer.
      expect(prompt).toContain('reply with exactly <skip_summary reason="nothing durable" /> instead of an empty response or prose');

      // Every summary-requirement line carries its skip exception.
      expect(prompt).toContain('You MUST wrap your ENTIRE response in <summary>...</summary> tags, unless the skip rule at the end of this prompt applies.');
      expect(prompt).toContain('The ONLY accepted replies are one <summary> block or the <skip_summary /> sentinel.');
      expect(prompt).toContain('REMINDER: Unless you are skipping, your response MUST use <summary> as the root tag, NOT <observation>.');
      // The mode footer is scoped to replies that contain a summary.
      expect(prompt).toContain('When returning a <summary> block rather than the skip sentinel:');

      // Mandatory-summary mode wording that names no exception is the original
      // conflict (#7400); a new mode reintroducing it fails here.
      expect(prompt).not.toContain('Always write at least a minimal summary');
    });
  }

  for (const modeId of modeIds) {
    it(`${modeId} states the summary protocol with its skip exception in the system prompt`, () => {
      const systemPrompt = buildObserverSystemPrompt(ModeManager.getInstance().loadMode(modeId));

      // The fixed protocol line answers summary requests with <summary> XML or
      // the skip sentinel — never with <summary> XML alone.
      expect(systemPrompt).toContain('Answer a summary request with <summary>...</summary> XML only, or with the <skip_summary /> sentinel when that request allows it.');
      expect(systemPrompt).not.toContain('Answer a summary request with <summary>...</summary> XML only.');
    });
  }
});
