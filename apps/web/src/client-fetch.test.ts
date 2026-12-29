import { MockClient } from '@medplum/mock';
import { describe, expect, it, vi } from 'vitest';
import { clientFetch } from './client-fetch.ts';
import { recall, startKeeping } from './components/kept.ts';

const TOKEN = 'https://boshi.example/oauth2/token';
const FHIR = 'https://boshi.example/fhir/R4/Patient/1';

const answering = (status: number) =>
  clientFetch(vi.fn(() => Promise.resolve(new Response(null, { status }))));

describe('clientFetch', () => {
  it("fails, so the client doesn't sign out, when the server can't renew a session now", async () => {
    for (const status of [429, 500, 502, 503]) {
      await expect(answering(status)(TOKEN, { method: 'POST' })).rejects.toThrow("isn't ready");
    }
  });

  it('passes on a real no, and every other answer', async () => {
    expect((await answering(400)(TOKEN, { method: 'POST' })).status).toBe(400);
    expect((await answering(200)(TOKEN, { method: 'POST' })).status).toBe(200);
    expect((await answering(502)(FHIR)).status).toBe(502);
  });

  it('makes pages forget what they kept once records are saved, but not when they are read', async () => {
    const medplum = new MockClient();
    startKeeping<string>(medplum, 'page')('before');
    await answering(200)(FHIR);
    expect(recall(medplum, 'page')).toBe('before');
    await answering(200)(FHIR, { method: 'PUT' });
    expect(recall(medplum, 'page')).toBeUndefined();
  });

  it('forgets even when the answer to a save was lost', async () => {
    const medplum = new MockClient();
    startKeeping<string>(medplum, 'page')('before');
    const send = clientFetch(() => Promise.reject(new Error('offline')));
    await expect(send(FHIR, { method: 'PUT' })).rejects.toThrow('offline');
    expect(recall(medplum, 'page')).toBeUndefined();
  });
});
