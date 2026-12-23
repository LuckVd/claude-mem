import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { nonInteractiveProviderLoginMessage, providerNeedsAccount } from '../../src/npx-cli/commands/install.js';

describe('provider account gate', () => {
  it('exempts the local Anthropic plan and host installs from the account requirement', () => {
    expect(providerNeedsAccount('claude')).toBe(false);
    expect(providerNeedsAccount('host')).toBe(false);
  });

  it('still requires an account when no provider was named', () => {
    expect(providerNeedsAccount(undefined)).toBe(true);
  });

  it('still treats openrouter, gemini and codex as account-backed providers', () => {
    expect(providerNeedsAccount('openrouter')).toBe(true);
    expect(providerNeedsAccount('gemini')).toBe(true);
    expect(providerNeedsAccount('codex')).toBe(true);
  });

  it('tells a non-interactive run how to proceed instead of waiting on the browser', () => {
    for (const provider of ['openrouter', 'gemini', 'codex'] as const) {
      const message = nonInteractiveProviderLoginMessage(provider);
      expect(message).toContain('`--provider ' + provider + '` needs a cmem.ai sign-in in a browser');
      expect(message).toContain('Run `npx claude-mem install --provider ' + provider + '` in an interactive terminal');
      expect(message).toContain('save the provider in ~/.claude-mem/settings.json');
      expect(message).toContain('--provider claude');
      expect(message).toContain('--provider host');
    }
    const cmem = nonInteractiveProviderLoginMessage('cmem');
    expect(cmem).toContain('CMEM Pro needs a cmem.ai sign-in in a browser');
    expect(cmem).toContain('npx claude-mem install --ide grok-bot');
  });
});

describe('install help text (#4131)', () => {
  const help = readFileSync(join(__dirname, '..', '..', 'src', 'npx-cli', 'index.ts'), 'utf-8');
  const providerLine = help.split('\n').find((line) => line.includes('install --provider'));

  // A headless `--runtime server --provider openrouter` install blocked on a
  // browser login the help never mentioned.
  it('says which providers need a cmem.ai sign-in, matching providerNeedsAccount', () => {
    expect(providerLine).toBeDefined();
    expect(providerLine).toContain('codex, gemini and openrouter need a cmem.ai sign-in');
    expect(providerLine).toContain('personal keys and Codex login do not skip it');
    expect(providerLine).toContain('claude and host need no claude-mem account');
    expect(providerLine).toContain('saved provider in settings is kept without signing in');
  });
});

describe('install sign-in documentation', () => {
  const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf-8');

  it('does not promise an account-free install for every explicit --provider', () => {
    expect(readme).not.toContain('Pass an explicit `--provider` flag, set `CLAUDE_MEM_ONLINE_OPTIN=false`');
    expect(readme).toContain('`--provider claude` (your Anthropic plan) or `--provider host` (local host observer) — both need no claude-mem account');
    expect(readme).toContain('Explicit `--provider codex`, `--provider gemini` and `--provider openrouter` need a cmem.ai sign-in in a browser');
    expect(readme).toContain('keeps a provider already saved in `~/.claude-mem/settings.json` without signing in');
    expect(readme).toContain('stops before starting it and prints instructions instead of waiting for a browser');
  });
});
