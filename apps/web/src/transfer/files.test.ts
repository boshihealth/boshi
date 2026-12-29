import { MockClient } from '@medplum/mock';
import { describe, expect, it } from 'vitest';
import { ownFileUrl } from './files.ts';

const id = '0b6c9f0e-1d2c-4a3b-8e5f-112233445566';
const signed = `/storage/${id}/${id}?Expires=1&Project=p&Signature=s%3D`;

describe('ownFileUrl', () => {
  const medplum = new MockClient({ baseUrl: 'http://192.168.1.20:8105/' });

  it('keeps links to the address Boshi is open at', () => {
    const here = `http://192.168.1.20:8105${signed}`;
    expect(ownFileUrl(medplum, here)).toBe(here);
  });

  it("asks this address for a file signed for the server's main one", () => {
    expect(ownFileUrl(medplum, `https://boshi.vpn.example${signed}`)).toBe(
      `http://192.168.1.20:8105${signed}`,
    );
  });

  it('never leads to another website', () => {
    for (const url of [
      'https://other.example/scan.pdf',
      `https://other.example/storage/${id}/${id}`,
      `https://other.example/files${signed}`,
      'http://[',
    ]) {
      expect(ownFileUrl(medplum, url)).toBeUndefined();
    }
  });
});
