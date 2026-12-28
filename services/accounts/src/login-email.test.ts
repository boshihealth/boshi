import type { ProjectMembership, User } from '@medplum/fhirtypes';
import { describe, expect, it, vi } from 'vitest';
import {
  AccountsError,
  authorizeCaller,
  listLogins,
  resendInvite,
  type Context,
} from './accounts.ts';
import { FakeMedplum } from './fake-medplum.ts';
import { authorizeSelf } from './linked.ts';
import { MedplumError } from './medplum.ts';
import { changeMyEmail, changeTheirEmail, parseEmailChange } from './login-email.ts';

/** Dan, in the Doe and Lee households, and Ann, an admin of the Doe household. */
async function world() {
  const medplum = new FakeMedplum();
  const login = { userId: 'dan', email: 'dan@example.com', joined: true };
  const dan = medplum.addPerson({ household: 'doe', ...login });
  medplum.addPerson({ household: 'lee', ...login });
  const ann = medplum.addPerson({
    household: 'doe',
    userId: 'ann',
    email: 'ann@example.com',
    admin: true,
    joined: true,
  });
  medplum.signIn('dan-token', dan);
  medplum.signIn('ann-token', ann);
  medplum.passwords.set('dan@example.com', 'right');
  const ctx: Context = { api: medplum, webOrigin: 'https://boshi.example' };
  const self = await authorizeSelf(medplum, 'dan-token');
  const change = (email: string, password = 'right') =>
    changeMyEmail(ctx, self, { email, password });
  const emailOf = (id: string) => (medplum.resources.get(`User/${id}`) as User).email;
  return { medplum, ctx, dan, ann, change, emailOf };
}

describe('changeMyEmail', () => {
  it('changes it in every household, and signs the person out', async () => {
    const { medplum, change, emailOf } = await world();
    await expect(change('dan@new.example')).resolves.toEqual({ email: 'dan@new.example' });
    expect(emailOf('dan')).toBe('dan@new.example');
    expect(emailOf('ann')).toBe('ann@example.com');
    const shown = medplum
      .all<ProjectMembership>('ProjectMembership')
      .map((m) => m.user.display)
      .sort();
    expect(shown).toEqual(['ann@example.com', 'dan@new.example', 'dan@new.example']);
    await expect(authorizeSelf(medplum, 'dan-token')).rejects.toMatchObject({ status: 401 });
  });

  it('still shows them as joined, not as waiting for an invite', async () => {
    const { ctx, dan, ann, change } = await world();
    await change('dan@new.example');
    const logins = await listLogins(ctx, {
      householdId: 'doe',
      membershipId: ann.id,
      userRef: 'User/ann',
    });
    expect(logins.find((l) => l.membershipId === dan.id)?.joined).toBe(true);
  });

  it('needs the right password, and says nothing about other logins without it', async () => {
    const { change, emailOf } = await world();
    await expect(change('ann@example.com', 'wrong')).rejects.toMatchObject({
      code: 'wrong_password',
    });
    expect(emailOf('dan')).toBe('dan@example.com');
  });

  it('refuses an email someone else signs in with, or the same one', async () => {
    const { change, emailOf } = await world();
    await expect(change('ann@example.com')).rejects.toMatchObject({ status: 409 });
    await expect(change('dan@example.com')).rejects.toMatchObject({ status: 400 });
    expect(emailOf('dan')).toBe('dan@example.com');
  });

  it('asks for a pause when Medplum has had enough password checks', async () => {
    const { medplum, change } = await world();
    vi.spyOn(medplum, 'checkPassword').mockRejectedValue(new MedplumError(429, 'Too Many'));
    await expect(change('dan@new.example')).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
    });
  });

  it('succeeds even if tidying up afterwards does not', async () => {
    const { medplum, change } = await world();
    vi.spyOn(medplum, 'patch').mockRejectedValue(new Error('Medplum stopped'));
    await expect(change('dan@new.example')).resolves.toEqual({ email: 'dan@new.example' });
  });
});

describe('changeTheirEmail', () => {
  /** Eve is only in Ann's household, and hasn't joined yet. */
  async function withEve() {
    const w = await world();
    const eve = w.medplum.addPerson({
      household: 'doe',
      userId: 'eve',
      email: 'evee@example.com',
    });
    const caller = await authorizeCaller(w.medplum, 'ann-token');
    const changeFor = (id: string, email: string) => changeTheirEmail(w.ctx, caller, id, email);
    return { ...w, eve, caller, changeFor };
  }

  it('lets an admin fix the address of someone they invited, then invite them again', async () => {
    const { ctx, eve, caller, changeFor, emailOf } = await withEve();
    await changeFor(eve.id, 'eve@example.com');
    expect(emailOf('eve')).toBe('eve@example.com');
    const link = await resendInvite(ctx, caller, eve.id);
    expect(link.url).toContain('email=eve%40example.com');
  });

  it('refuses a login that is also in a household the admin doesn’t run', async () => {
    const { dan, changeFor, emailOf } = await withEve();
    await expect(changeFor(dan.id, 'dan@new.example')).rejects.toMatchObject({
      status: 403,
      code: 'other_household',
    });
    expect(emailOf('dan')).toBe('dan@example.com');
  });

  it('does not let an admin skip their own password', async () => {
    const { ann, changeFor, emailOf } = await withEve();
    await expect(changeFor(ann.id, 'ann@new.example')).rejects.toMatchObject({ status: 400 });
    expect(emailOf('ann')).toBe('ann@example.com');
  });

  it('refuses an address in use, and people in other households', async () => {
    const { medplum, eve, changeFor } = await withEve();
    await expect(changeFor(eve.id, 'dan@example.com')).rejects.toMatchObject({ status: 409 });
    const kim = medplum.addPerson({ household: 'lee', userId: 'kim', email: 'kim@example.com' });
    await expect(changeFor(kim.id, 'kim@new.example')).rejects.toMatchObject({ status: 404 });
  });
});

describe('parseEmailChange', () => {
  it('tidies the email and needs a password', () => {
    expect(parseEmailChange({ email: ' Dan.Doe+home@New.Example ', password: 'x' })).toEqual({
      email: 'dan.doe+home@new.example',
      password: 'x',
    });
    expect(() => parseEmailChange({ email: 'dan@new.example' })).toThrow(AccountsError);
  });

  it('refuses addresses Medplum would not let anyone sign in with', () => {
    for (const email of [
      undefined,
      'dan',
      'dan@home',
      '.dan@new.example',
      'dan..doe@new.example',
      'dan@-new.example',
      'dan@new_place.example',
      'a,b@new.example',
      `${'d'.repeat(65)}@new.example`,
    ]) {
      expect(() => parseEmailChange({ email, password: 'x' })).toThrow(AccountsError);
    }
  });
});
