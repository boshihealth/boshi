import { describe, expect, it } from 'vitest';
import { DocumentTypes, parsePluginScope, sourceIdSystem, sourceUri } from './index.ts';

describe('sourceUri', () => {
  it('builds the meta.source value for a plugin and origin', () => {
    expect(sourceUri('epic', 'https://fhir.example.org/api/FHIR/R4')).toBe(
      'https://boshihealth.com/fhir/source/epic|https://fhir.example.org/api/FHIR/R4',
    );
  });

  it('omits the origin for manual entry', () => {
    expect(sourceUri('manual')).toBe('https://boshihealth.com/fhir/source/manual');
  });

  it('rejects plugin names that would break the URL', () => {
    expect(() => sourceUri('Epic Portal')).toThrow();
  });
});

describe('sourceIdSystem', () => {
  it('builds a per-plugin, per-origin, per-type identifier system', () => {
    expect(sourceIdSystem('epic', 'a1b2c3', 'Observation')).toBe(
      'https://boshihealth.com/fhir/id/epic/a1b2c3/Observation',
    );
  });

  it('rejects something that is not a resource type', () => {
    expect(() => sourceIdSystem('epic', 'a1b2c3', 'observation')).toThrow();
  });
});

describe('parsePluginScope', () => {
  it('parses create and read scopes', () => {
    expect(parsePluginScope('create:Observation')).toEqual({
      action: 'create',
      resourceType: 'Observation',
    });
    expect(parsePluginScope('read:Immunization')).toEqual({
      action: 'read',
      resourceType: 'Immunization',
    });
  });

  it('rejects anything else, including wildcards', () => {
    expect(parsePluginScope('delete:Patient')).toBeUndefined();
    expect(parsePluginScope('read:*')).toBeUndefined();
    expect(parsePluginScope('create:observation')).toBeUndefined();
  });
});

describe('DocumentTypes', () => {
  it('has unique LOINC codes', () => {
    const codes = DocumentTypes.map((t) => t.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
