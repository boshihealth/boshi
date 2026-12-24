import { describe, expect, it } from 'vitest';
import {
  PERSON_ID_SYSTEM,
  personIdOf,
  withPersonId,
  DocumentTypes,
  parsePluginScope,
  parseSourceUri,
  questionnaireUrl,
  isSourceIdSystem,
  originHash,
  sourceIdSystem,
  sourceUri,
  visitKindOf,
  VisitTypes,
} from './index.ts';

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

describe('originHash', () => {
  it('is 64-bit FNV-1a, so saved identifiers never change', () => {
    // Published FNV-1a test vectors.
    expect(originHash('')).toBe('cbf29ce484222325');
    expect(originHash('a')).toBe('af63dc4c8601ec8c');
    expect(originHash('foobar')).toBe('85944171f73967e8');
    // Works on UTF-8 bytes and always gives a valid identifier part.
    expect(originHash('ñandú')).toMatch(/^[0-9a-f]{16}$/);
    expect(() => sourceIdSystem('file-import', originHash('x'), 'Observation')).not.toThrow();
  });

  it('recognises source-ID systems', () => {
    expect(isSourceIdSystem(sourceIdSystem('epic', 'abc', 'Condition'))).toBe(true);
    expect(isSourceIdSystem('http://hospital.example/mrn')).toBe(false);
    expect(isSourceIdSystem(undefined)).toBe(false);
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

describe('parseSourceUri', () => {
  it('reads back what sourceUri builds', () => {
    expect(parseSourceUri(sourceUri('manual'))).toEqual({ plugin: 'manual' });
    expect(parseSourceUri(sourceUri('epic', 'https://fhir.example.org/R4'))).toEqual({
      plugin: 'epic',
      origin: 'https://fhir.example.org/R4',
    });
  });

  it('ignores sources that are not Boshi plugins', () => {
    expect(parseSourceUri('https://example.org/something')).toBeUndefined();
    expect(parseSourceUri('https://boshihealth.com/fhir/source/Bad Name')).toBeUndefined();
  });
});

describe('questionnaireUrl', () => {
  it('names a form questionnaire under the Boshi namespace', () => {
    expect(questionnaireUrl('vision-prescription')).toBe(
      'https://boshihealth.com/fhir/Questionnaire/vision-prescription',
    );
  });
});

describe('person IDs', () => {
  it('reads and replaces the person ID, keeping other identifiers', () => {
    const mrn = { system: 'urn:mrn', value: '42' };
    expect(personIdOf({ identifier: [mrn] })).toBeUndefined();
    const identifiers = withPersonId([mrn, { system: PERSON_ID_SYSTEM, value: 'old' }], 'new');
    expect(identifiers).toEqual([mrn, { system: PERSON_ID_SYSTEM, value: 'new' }]);
    expect(personIdOf({ identifier: identifiers })).toBe('new');
    expect(withPersonId(undefined, 'a')).toEqual([{ system: PERSON_ID_SYSTEM, value: 'a' }]);
  });
});

describe('visit types', () => {
  it('file each visit kind under a Boshi code and its LOINC note type', () => {
    const system = 'https://boshihealth.com/fhir/CodeSystem/visit-type';
    expect(visitKindOf({ system, code: 'dental-visit' })).toBe('dental');
    expect(visitKindOf({ system, code: 'psychiatry-visit' })).toBe('psychiatry');
    expect(visitKindOf({ system, code: 'eye-exam' })).toBeUndefined();
    expect(visitKindOf({ system: 'http://snomed.info/sct', code: 'dental-visit' })).toBeUndefined();
    expect(visitKindOf(undefined)).toBeUndefined();
    // Every note type is one of the document types offered on upload, so both read the same.
    for (const type of Object.values(VisitTypes)) {
      expect(DocumentTypes.find((d) => d.code === type.note.code)?.loincName).toBe(
        type.note.display,
      );
    }
  });
});
