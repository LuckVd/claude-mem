/**
 * Regression tests for issue #8229: the Stop hook's transcript fallback could
 * send the PREVIOUS request's answer when the current turn produced no text.
 *
 * The backward walk used to keep scanning past a newer user request and
 * return an older turn's text. The walk now treats a user request (Claude
 * Code / Cursor / Antigravity shapes) as the boundary of the current turn:
 * text from within the current turn still wins, a tool-only current turn
 * yields the existing tool description, and a turn with no assistant content
 * yields '' so the summary is skipped.
 */
import { describe, it, expect } from 'bun:test';
import { extractLastMessage, extractLastMessageFromJsonl, findLastMessageInJsonl } from '../../src/shared/transcript-parser.js';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const userText = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
const userToolResult = (toolUseId: string, content: string) => JSON.stringify({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] },
});
const assistantText = (text: string) => JSON.stringify({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});
const assistantToolUse = (toolUseId: string, name: string, input: Record<string, unknown>) => JSON.stringify({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name, input }] },
});

// The exact record sequence from issue #8229's reproduction.
const ISSUE_REPRO = [
  userText('Test login'),
  assistantText('Login tests passed.'),
  userText('Now test checkout'),
  assistantToolUse('t1', 'Bash', { command: 'bun test checkout' }),
  userToolResult('t1', '1 failed'),
].join('\n');

describe('transcript-parser turn boundary (#8229)', () => {
  it('does not resend the previous answer for a tool-only current turn', () => {
    expect(extractLastMessageFromJsonl(ISSUE_REPRO, 'assistant', true)).toBe(
      '[Session ended mid-task. Last tools used: Bash(bun test checkout)]',
    );
  });

  it('skips the summary when the newest request has no assistant reply yet', () => {
    const transcript = [
      userText('Test login'),
      assistantText('Login tests passed.'),
      userText('Now test checkout'),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('');
    expect(findLastMessageInJsonl(transcript, 'assistant', true)).toEqual({ kind: 'none', text: '' });
  });

  it('still prefers real text from within the current turn', () => {
    const transcript = [
      userText('Test login'),
      assistantText('Login tests passed.'),
      userText('Now test checkout'),
      assistantText('Running the checkout tests now.'),
      assistantToolUse('t1', 'Bash', { command: 'bun test checkout' }),
      userToolResult('t1', '1 failed'),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('Running the checkout tests now.');
  });

  it('treats user-role tool results as part of the same turn', () => {
    const transcript = [
      userText('fix the build'),
      assistantToolUse('t1', 'Read', { file_path: 'src/index.ts' }),
      userToolResult('t1', '...file contents...'),
      assistantToolUse('t2', 'Bash', { command: 'bun test' }),
      userToolResult('t2', '1 failed'),
    ].join('\n');

    // Every assistant record is tool-only, so the fallback describes the
    // newest one - reached across the tool-result user records.
    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe(
      '[Session ended mid-task. Last tools used: Bash(bun test)]',
    );
  });

  it('treats an isMeta user record as part of the turn, not a boundary', () => {
    const transcript = [
      userText('run the checks'),
      assistantText('Starting the checks.'),
      JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-stdout>done</local-command-stdout>' } }),
      assistantToolUse('t1', 'Bash', { command: 'bun lint' }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('Starting the checks.');
  });

  it('does not treat a system-reminder-only user record as a boundary', () => {
    const transcript = [
      userText('run the checks'),
      assistantText('Starting the checks.'),
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>Background change detected</system-reminder>' }],
        },
      }),
      assistantToolUse('t1', 'Bash', { command: 'bun lint' }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('Starting the checks.');
  });

  it('treats an image-only user record as a new request', () => {
    const transcript = [
      userText('what is this error'),
      assistantText('It is a type error.'),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'image', source: { type: 'base64' } }] },
      }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe('');
  });

  it('works for Cursor role-shaped transcripts too', () => {
    const transcript = [
      JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: 'Test login' }] } }),
      JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: 'Login tests passed.' }] } }),
      JSON.stringify({ role: 'user', message: { content: [{ type: 'text', text: 'Now test checkout' }] } }),
      JSON.stringify({ role: 'assistant', message: { content: [{ type: 'tool_use', name: 'Shell', input: { command: 'bun test checkout' } }] } }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe(
      '[Session ended mid-task. Last tools used: Shell(bun test checkout)]',
    );
  });

  it('works for Antigravity USER_INPUT boundaries', () => {
    const transcript = [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'first request' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'first answer' }),
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'second request' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"bun test"' } }],
      }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', false)).toBe(
      '[Session ended mid-task. Last tools used: run_command(bun test)]',
    );
  });

  it('keeps the boundary across backward chunk windows', () => {
    // Same #8229 records, but the walk starts with a 96-byte window, so the
    // newest request and the older answer land in different chunks. The older
    // chunk must not resurface the login answer.
    const dir = mkdtempSync(join(tmpdir(), 'turn-boundary-'));
    const file = join(dir, 'transcript.jsonl');
    writeFileSync(file, ISSUE_REPRO + '\n');
    try {
      expect(extractLastMessage(file, 'assistant', true, { initialBytes: 96, maxChunkBytes: 256 })).toBe(
        '[Session ended mid-task. Last tools used: Bash(bun test checkout)]',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
