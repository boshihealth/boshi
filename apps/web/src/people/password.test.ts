import { OperationOutcomeError, badRequest } from '@medplum/core';
import { describe, expect, it } from 'vitest';
import { friendlySetPasswordError, passwordProblem } from './password.ts';

describe('passwordProblem', () => {
  it('needs at least 8 characters', () => {
    expect(passwordProblem('short', 'short')).toBe('Use at least 8 characters.');
  });

  it('rejects passwords over 72 bytes, as Medplum does', () => {
    const long = 'é'.repeat(37); // 74 bytes
    expect(passwordProblem(long, long)).toMatch(/too long/);
  });

  it('needs the confirmation to match', () => {
    expect(passwordProblem('blue-kite-42', 'blue-kite-43')).toMatch(/don't match/);
  });

  it('accepts a good password', () => {
    expect(passwordProblem('blue-kite-42', 'blue-kite-42')).toBeUndefined();
  });
});

describe('friendlySetPasswordError', () => {
  const fail = (text: string) => new OperationOutcomeError(badRequest(text));

  it('explains expired and used links, which cannot be retried', () => {
    expect(friendlySetPasswordError(fail('Expired'))).toMatchObject({ linkDead: true });
    expect(friendlySetPasswordError(fail('Already used')).message).toMatch(/already been used/);
    expect(friendlySetPasswordError(fail('Incorrect secret')).linkDead).toBe(true);
    expect(friendlySetPasswordError(fail('Expired')).message).toMatch(
      /Ask your household admin for a new link/,
    );
  });

  it('asks for another password when it was found in a breach', () => {
    const problem = friendlySetPasswordError(fail('Password found in breach database'));
    expect(problem.linkDead).toBe(false);
    expect(problem.message).toMatch(/data leak/);
  });
});
