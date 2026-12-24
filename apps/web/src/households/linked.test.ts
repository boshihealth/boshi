import { MockClient } from '@medplum/mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { householdNames, loadMyHouseholds, myPatientId, syncMyDetails } from './linked.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubAccounts(body: unknown) {
  const calls: { method: string; path: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', path: input as string });
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
  return calls;
}

describe('householdNames', () => {
  it('reads naturally for one, two or more', () => {
    expect(householdNames(['Lee'])).toBe('the Lee household');
    expect(householdNames(['Lee', 'Kim'])).toBe('the Lee and Kim households');
    expect(householdNames(['Lee', 'Kim', 'Ota'])).toBe('the Lee, Kim and Ota households');
  });
});

describe('accounts calls', () => {
  it('asks for the person’s own households and syncs their details', async () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'getAccessToken').mockReturnValue('token');
    const calls = stubAccounts({
      households: [{ householdId: 'h1', name: 'Doe', patientId: 'p1', admin: true, current: true }],
      updated: ['Lee'],
    });
    expect((await loadMyHouseholds(medplum)).map((h) => h.name)).toEqual(['Doe']);
    expect(await syncMyDetails(medplum)).toEqual(['Lee']);
    expect(calls).toEqual([
      { method: 'POST', path: '/api/accounts/me/households' },
      { method: 'POST', path: '/api/accounts/me/details-sync' },
    ]);
  });
});

describe('myPatientId', () => {
  it('is the signed-in person’s family member, if their profile is one', () => {
    const medplum = new MockClient();
    vi.spyOn(medplum, 'getProfile').mockReturnValue({ resourceType: 'Patient', id: 'p9' });
    expect(myPatientId(medplum)).toBe('p9');
    vi.spyOn(medplum, 'getProfile').mockReturnValue({ resourceType: 'Practitioner', id: 'x' });
    expect(myPatientId(medplum)).toBeUndefined();
  });
});
