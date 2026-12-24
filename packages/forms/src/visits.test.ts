import { CLINICAL_NOTE_CATEGORY, formQuestionnaireUrl, sourceUri } from '@boshi/fhir-model';
import type {
  Bundle,
  DocumentReference,
  Encounter,
  Procedure,
  Provenance,
  QuestionnaireResponse,
  Resource,
} from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import { removalTransaction } from './remove.ts';
import {
  base64ToText,
  buildDentalVisitResponse,
  buildMedicalVisitResponse,
  buildTherapyVisitResponse,
  dentalProcedureNames,
  dentalVisitFromResponse,
  dentalVisitInput,
  dentalVisitQuestionnaire,
  emptyDentalVisit,
  emptyMedicalVisit,
  emptyTherapyVisit,
  isVisitNote,
  medicalVisitFromResponse,
  medicalVisitInput,
  medicalVisitQuestionnaire,
  noteText,
  textToBase64,
  therapyVisitFromResponse,
  therapyVisitInput,
  validateDentalVisit,
  validateMedicalVisit,
  validateTherapyVisit,
  visitKind,
  type DentalVisitInput,
  type SavedVisit,
} from './visits.ts';

const patient = { reference: 'Patient/jane' };
const parent = { reference: 'Practitioner/john' };
const NOW = '2026-12-23T10:00:00.000Z';
const TODAY = new Date(NOW);
const MANUAL = sourceUri('manual');
const VISIT_TYPES = 'https://boshihealth.com/fhir/CodeSystem/visit-type';

function sequentialIds() {
  let n = 0;
  return () => `id-${String(++n)}`;
}

const all = <T extends Resource>(bundle: Bundle, type: T['resourceType']) =>
  (bundle.entry ?? []).filter((e) => e.resource?.resourceType === type).map((e) => e.resource as T);
function one<T extends Resource>(bundle: Bundle, type: T['resourceType']): T {
  const [first] = all<T>(bundle, type);
  if (!first) {
    throw new Error(`No ${type} in the bundle`);
  }
  return first;
}

const checkup: DentalVisitInput = {
  ...emptyDentalVisit(),
  date: '2026-11-03',
  provider: ' Dr. Mira Sato ',
  providerReference: 'Practitioner/sato',
  done: ['Cleaning', 'X-rays'],
  other: 'Fluoride varnish',
  notes: 'No cavities. Floss more on the left — ñandú ✓',
};

/** A saved copy of a converted bundle: each record gets an id and version, as the server would. */
function saved(bundle: Bundle): SavedVisit & { responseId: string } {
  let n = 0;
  const withId = <T extends Resource>(r: T, prefix: string): T => ({
    ...r,
    id: `${prefix}${String(++n)}`,
    meta: { ...r.meta, versionId: '1' },
  });
  const encounter = withId(one<Encounter>(bundle, 'Encounter'), 'enc');
  const ref = { reference: `Encounter/${encounter.id ?? ''}` };
  const procedures = all<Procedure>(bundle, 'Procedure').map((p) => ({
    ...withId(p, 'proc'),
    encounter: ref,
  }));
  const doc = all<DocumentReference>(bundle, 'DocumentReference')[0];
  const note = doc && { ...withId(doc, 'doc'), context: { ...doc.context, encounter: [ref] } };
  return { encounter, procedures, note, responseId: 'qr1' };
}

describe('dental visit form', () => {
  it('asks only for the date; everything else is optional', () => {
    expect(validateDentalVisit(emptyDentalVisit(), TODAY)).toEqual({
      date: 'Add the date of the visit.',
    });
    expect(validateDentalVisit({ ...emptyDentalVisit(), date: '2026-12-01' }, TODAY)).toEqual({});
    expect(validateDentalVisit({ ...checkup, date: '2027-01-01' }, TODAY)).toEqual({
      date: 'The date cannot be in the future.',
    });
    expect(validateDentalVisit({ ...checkup, other: 'x'.repeat(201) }, TODAY)).toEqual({
      other: 'Keep this under 200 characters.',
    });
  });

  it('lists what was done once each: the choices, then what was typed', () => {
    expect(
      dentalProcedureNames({ done: ['Cleaning'], other: 'cleaning, Crown; Night guard\n' }),
    ).toEqual(['Cleaning', 'Crown', 'Night guard']);
    expect(dentalProcedureNames({ done: [], other: '  ' })).toEqual([]);
  });

  it('saves the visit, what was done and the notes, linked together', () => {
    const response = buildDentalVisitResponse(checkup, patient, NOW, parent);
    expect(response.questionnaire).toBe(formQuestionnaireUrl('dental-visit'));
    expect(response.item?.find((i) => i.linkId === 'done')?.answer).toEqual([
      { valueString: 'Cleaning' },
      { valueString: 'X-rays' },
      { valueString: 'Fluoride varnish' },
    ]);
    const bundle = dentalVisitFromResponse(response, { now: NOW, newId: sequentialIds() });
    expect(bundle.type).toBe('transaction');
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'Procedure',
      'Procedure',
      'Procedure',
      'DocumentReference',
      'Provenance',
    ]);

    const qr = one<QuestionnaireResponse>(bundle, 'QuestionnaireResponse');
    const encounterUrl = bundle.entry?.[1]?.fullUrl ?? '';
    expect(qr.encounter).toEqual({ reference: encounterUrl });
    expect(qr.meta?.source).toBe(MANUAL);

    const encounter = one<Encounter>(bundle, 'Encounter');
    expect(encounter).toEqual({
      resourceType: 'Encounter',
      meta: { source: MANUAL },
      status: 'finished',
      class: {
        system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
        code: 'AMB',
        display: 'ambulatory',
      },
      type: [
        {
          coding: [{ system: VISIT_TYPES, code: 'dental-visit', display: 'Dental visit' }],
          text: 'Dental visit',
        },
      ],
      subject: patient,
      period: { start: '2026-11-03', end: '2026-11-03' },
      participant: [
        {
          type: [
            {
              coding: [
                {
                  system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType',
                  code: 'PPRF',
                  display: 'primary performer',
                },
              ],
            },
          ],
          individual: { display: 'Dr. Mira Sato', reference: 'Practitioner/sato' },
        },
      ],
    });
    expect(visitKind(encounter)).toBe('dental');

    const procedures = all<Procedure>(bundle, 'Procedure');
    expect(procedures.map((p) => p.code?.text)).toEqual(['Cleaning', 'X-rays', 'Fluoride varnish']);
    expect(procedures[0]).toMatchObject({
      meta: { source: MANUAL },
      status: 'completed',
      subject: patient,
      encounter: { reference: encounterUrl },
      performedDateTime: '2026-11-03',
      recorder: parent,
      performer: [{ actor: { display: 'Dr. Mira Sato', reference: 'Practitioner/sato' } }],
    });

    const note = one<DocumentReference>(bundle, 'DocumentReference');
    expect(note).toMatchObject({
      meta: { source: MANUAL },
      status: 'current',
      type: {
        coding: [{ system: 'http://loinc.org', code: '28618-7', display: 'Dentistry Note' }],
      },
      category: [{ coding: [CLINICAL_NOTE_CATEGORY] }],
      subject: patient,
      date: NOW,
      author: [parent],
      context: {
        encounter: [{ reference: encounterUrl }],
        period: { start: '2026-11-03', end: '2026-11-03' },
      },
    });
    const attachment = note.content[0]?.attachment;
    expect(attachment?.contentType).toMatch(/^text\/plain/);
    expect(base64ToText(attachment?.data ?? '')).toBe(checkup.notes);
    expect(noteText(note)).toBe(checkup.notes);
    expect(isVisitNote(note)).toBe(true);

    const provenance = one<Provenance>(bundle, 'Provenance');
    expect(provenance.activity?.coding?.[0]?.code).toBe('CREATE');
    expect(provenance.agent[0]?.who).toEqual(parent);
    expect(provenance.target).toEqual([
      { reference: encounterUrl },
      ...(bundle.entry ?? []).slice(2, 6).map((e) => ({ reference: e.fullUrl })),
      { reference: bundle.entry?.[0]?.fullUrl },
    ]);
    expect(provenance.entity?.[0]?.what).toEqual({ reference: bundle.entry?.[0]?.fullUrl });
  });

  it('leaves out what was not typed: just a date makes just a visit', () => {
    const response = buildDentalVisitResponse(
      {
        ...emptyDentalVisit(),
        date: '2026-11-03',
        provider: '  ',
        providerReference: 'Practitioner/x',
      },
      patient,
      NOW,
    );
    expect(response.item).toEqual([{ linkId: 'date', answer: [{ valueDate: '2026-11-03' }] }]);
    const bundle = dentalVisitFromResponse(response, { now: NOW, newId: sequentialIds() });
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'Provenance',
    ]);
    const encounter = one<Encounter>(bundle, 'Encounter');
    expect(encounter.participant).toBeUndefined();
    // With no parent given, the member is the author.
    expect(one<Provenance>(bundle, 'Provenance').agent[0]?.who).toEqual(patient);
  });

  it('names a typed dentist or clinic without pointing at a record', () => {
    const bundle = dentalVisitFromResponse(
      buildDentalVisitResponse(
        { ...checkup, provider: 'Bright Smiles Dental', providerReference: '' },
        patient,
        NOW,
      ),
      { now: NOW, newId: sequentialIds() },
    );
    expect(one<Encounter>(bundle, 'Encounter').participant?.[0]?.individual).toEqual({
      display: 'Bright Smiles Dental',
    });
    expect(one<Procedure>(bundle, 'Procedure').performer).toEqual([
      { actor: { display: 'Bright Smiles Dental' } },
    ]);
  });

  it('rejects responses for another form or without a date', () => {
    const response = buildDentalVisitResponse(checkup, patient, NOW);
    expect(() => therapyVisitFromResponse(response)).toThrow(/Not a/);
    expect(() =>
      dentalVisitFromResponse({
        ...response,
        item: response.item?.filter((i) => i.linkId !== 'date'),
      }),
    ).toThrow('The response has no visit date.');
    expect(() => dentalVisitFromResponse({ ...response, subject: undefined })).toThrow(/Patient/);
  });

  it('fills the form from a saved visit', () => {
    const visit = saved(
      dentalVisitFromResponse(buildDentalVisitResponse(checkup, patient, NOW), { now: NOW }),
    );
    expect(dentalVisitInput(visit)).toEqual({
      ...checkup,
      provider: 'Dr. Mira Sato',
    });
  });

  it('edits in place: keeps matching procedures, retires dropped ones, updates the notes', () => {
    const visit = saved(
      dentalVisitFromResponse(buildDentalVisitResponse(checkup, patient, NOW), { now: NOW }),
    );
    const input = {
      ...dentalVisitInput(visit),
      date: '2026-11-04',
      done: ['X-rays', 'Filling'],
      other: '',
      notes: 'One small filling.',
    };
    const bundle = dentalVisitFromResponse(buildDentalVisitResponse(input, patient, NOW, parent), {
      now: '2026-12-24T09:00:00.000Z',
      newId: sequentialIds(),
      existing: {
        records: [visit.encounter, ...visit.procedures, ...(visit.note ? [visit.note] : [])],
        responseId: visit.responseId,
      },
    });
    const requests = bundle.entry?.map((e) => `${e.request?.method ?? ''} ${e.request?.url ?? ''}`);
    expect(requests).toEqual([
      'PUT QuestionnaireResponse/qr1',
      'PUT Encounter/enc1',
      // X-rays keeps its record; Filling is new.
      'PUT Procedure/proc3',
      'POST Procedure',
      // Cleaning and Fluoride varnish were dropped.
      'PUT Procedure/proc2',
      'PUT Procedure/proc4',
      'PUT DocumentReference/doc5',
      'POST Provenance',
    ]);
    expect(bundle.entry?.[1]?.request?.ifMatch).toBe('W/"1"');
    const procedures = all<Procedure>(bundle, 'Procedure');
    expect(procedures.map((p) => [p.code?.text, p.status, p.performedDateTime])).toEqual([
      ['X-rays', 'completed', '2026-11-04'],
      ['Filling', 'completed', '2026-11-04'],
      ['Cleaning', 'entered-in-error', '2026-11-03'],
      ['Fluoride varnish', 'entered-in-error', '2026-11-03'],
    ]);
    expect(procedures[1]?.encounter).toEqual({ reference: 'Encounter/enc1' });
    const note = one<DocumentReference>(bundle, 'DocumentReference');
    expect(noteText(note)).toBe('One small filling.');
    // The note keeps when it was first written.
    expect(note.date).toBe(NOW);
    expect(one<QuestionnaireResponse>(bundle, 'QuestionnaireResponse').encounter).toEqual({
      reference: 'Encounter/enc1',
    });
    const provenance = one<Provenance>(bundle, 'Provenance');
    expect(provenance.activity?.coding?.[0]?.code).toBe('UPDATE');
    expect(provenance.target).toContainEqual({ reference: 'Procedure/proc2' });
    expect(provenance.target).toContainEqual({ reference: 'QuestionnaireResponse/qr1' });
  });

  it('retires the notes when they are emptied on edit', () => {
    const visit = saved(
      dentalVisitFromResponse(buildDentalVisitResponse(checkup, patient, NOW), { now: NOW }),
    );
    const bundle = dentalVisitFromResponse(
      buildDentalVisitResponse({ ...dentalVisitInput(visit), notes: '' }, patient, NOW),
      {
        now: NOW,
        newId: sequentialIds(),
        existing: {
          records: [visit.encounter, ...visit.procedures, ...(visit.note ? [visit.note] : [])],
        },
      },
    );
    expect(one<DocumentReference>(bundle, 'DocumentReference')).toMatchObject({
      id: 'doc5',
      status: 'entered-in-error',
    });
    // Unknown original response: a new one is saved.
    expect(bundle.entry?.[0]?.request).toEqual({ method: 'POST', url: 'QuestionnaireResponse' });
  });

  it('removes the whole visit, keeping its history', () => {
    const visit = saved(
      dentalVisitFromResponse(buildDentalVisitResponse(checkup, patient, NOW), { now: NOW }),
    );
    const bundle = removalTransaction(
      [visit.encounter, ...visit.procedures, ...(visit.note ? [visit.note] : [])],
      { author: parent, now: NOW, newId: sequentialIds() },
    );
    const statuses = (bundle.entry ?? [])
      .filter((e) => e.resource?.resourceType !== 'Provenance')
      .map((e) => [e.request?.method, (e.resource as { status?: string }).status]);
    expect(statuses).toHaveLength(5);
    expect(statuses.every(([m, s]) => m === 'PUT' && s === 'entered-in-error')).toBe(true);
    expect(one<Provenance>(bundle, 'Provenance').activity?.coding?.[0]?.code).toBe('NULLIFY');
  });

  it('a saved response (as a bot gets it) is referenced, not saved again', () => {
    const response = { ...buildDentalVisitResponse(checkup, patient, NOW), id: 'qr9' };
    const bundle = dentalVisitFromResponse(response, { now: NOW, newId: sequentialIds() });
    expect(bundle.entry?.[0]?.resource?.resourceType).toBe('Encounter');
    expect(one<Provenance>(bundle, 'Provenance').entity?.[0]?.what).toEqual({
      reference: 'QuestionnaireResponse/qr9',
    });
  });
});

describe('therapy visit form', () => {
  const session = {
    ...emptyTherapyVisit(),
    date: '2026-12-01',
    provider: 'Dr. Ana Ruiz',
    providerReference: 'Practitioner/ruiz',
    notes: 'Worked on sleep routine.',
  };

  it('asks only for the date', () => {
    expect(validateTherapyVisit(emptyTherapyVisit(), TODAY)).toEqual({
      date: 'Add the date of the visit.',
    });
    expect(validateTherapyVisit({ ...emptyTherapyVisit(), date: '2026-12-01' }, TODAY)).toEqual({});
    expect(validateTherapyVisit({ ...session, notes: 'x'.repeat(10001) }, TODAY)).toEqual({
      notes: 'Keep this under 10000 characters.',
    });
  });

  it('files therapy notes as a Psychology Note, with no procedures', () => {
    const bundle = therapyVisitFromResponse(buildTherapyVisitResponse(session, patient, NOW), {
      now: NOW,
      newId: sequentialIds(),
    });
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'DocumentReference',
      'Provenance',
    ]);
    const encounter = one<Encounter>(bundle, 'Encounter');
    expect(encounter.type?.[0]?.coding?.[0]).toEqual({
      system: VISIT_TYPES,
      code: 'therapy-visit',
      display: 'Therapy visit',
    });
    expect(encounter.participant?.[0]?.individual).toEqual({
      display: 'Dr. Ana Ruiz',
      reference: 'Practitioner/ruiz',
    });
    const note = one<DocumentReference>(bundle, 'DocumentReference');
    expect(note.type?.coding?.[0]).toEqual({
      system: 'http://loinc.org',
      code: '34792-2',
      display: 'Psychology Note',
    });
    expect(noteText(note)).toBe('Worked on sleep routine.');
  });

  it('files a psychiatrist visit as such, with a Psychiatry Note', () => {
    const bundle = therapyVisitFromResponse(
      buildTherapyVisitResponse({ ...session, kind: 'psychiatry' }, patient, NOW),
      { now: NOW, newId: sequentialIds() },
    );
    const encounter = one<Encounter>(bundle, 'Encounter');
    expect(visitKind(encounter)).toBe('psychiatry');
    expect(one<DocumentReference>(bundle, 'DocumentReference').type?.coding?.[0]?.code).toBe(
      '28628-6',
    );
  });

  it('saves a visit without notes or provider', () => {
    const bundle = therapyVisitFromResponse(
      buildTherapyVisitResponse({ ...emptyTherapyVisit(), date: '2026-12-01' }, patient, NOW),
      { now: NOW, newId: sequentialIds() },
    );
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'Provenance',
    ]);
  });

  it('edits in place and adds notes later', () => {
    const first = therapyVisitFromResponse(
      buildTherapyVisitResponse({ ...session, notes: '' }, patient, NOW),
      { now: NOW },
    );
    const visit = saved(first);
    expect(therapyVisitInput(visit)).toEqual({ ...session, notes: '' });
    const bundle = therapyVisitFromResponse(
      buildTherapyVisitResponse(
        { ...therapyVisitInput(visit), kind: 'psychiatry', notes: 'Started a new plan.' },
        patient,
        NOW,
      ),
      { now: NOW, newId: sequentialIds(), existing: { records: [visit.encounter] } },
    );
    expect(bundle.entry?.map((e) => `${e.request?.method ?? ''} ${e.request?.url ?? ''}`)).toEqual([
      'POST QuestionnaireResponse',
      'PUT Encounter/enc1',
      'POST DocumentReference',
      'POST Provenance',
    ]);
    expect(visitKind(one<Encounter>(bundle, 'Encounter'))).toBe('psychiatry');
    expect(one<DocumentReference>(bundle, 'DocumentReference').context?.encounter).toEqual([
      { reference: 'Encounter/enc1' },
    ]);
  });
});

describe('visit notes', () => {
  it('round-trip any text through base64', () => {
    for (const text of ['', 'plain', 'Ünïcödé — 日本語 🦷']) {
      expect(base64ToText(textToBase64(text))).toBe(text);
    }
  });

  it('are recognised only when typed in a visit form', () => {
    const note: DocumentReference = {
      resourceType: 'DocumentReference',
      meta: { source: MANUAL },
      status: 'current',
      type: { coding: [{ system: 'http://loinc.org', code: '34792-2' }] },
      content: [{ attachment: { contentType: 'text/plain', data: textToBase64('hi') } }],
      context: { encounter: [{ reference: 'Encounter/1' }] },
    };
    expect(isVisitNote(note)).toBe(true);
    // An uploaded therapy note has no visit.
    expect(isVisitNote({ ...note, context: {} })).toBe(false);
    expect(isVisitNote({ ...note, meta: { source: sourceUri('epic') } })).toBe(false);
    expect(
      isVisitNote({ ...note, type: { coding: [{ system: 'http://loinc.org', code: '11502-2' }] } }),
    ).toBe(false);
    expect(
      noteText({ ...note, content: [{ attachment: { contentType: 'application/pdf' } }] }),
    ).toBe(undefined);
    expect(noteText(undefined)).toBeUndefined();
  });

  it('the questionnaire lists the usual dental work as choices', () => {
    const done = dentalVisitQuestionnaire.item?.find((i) => i.linkId === 'done');
    expect(done?.type).toBe('open-choice');
    expect(done?.repeats).toBe(true);
    expect(done?.answerOption?.map((o) => o.valueString)).toContain('Cleaning');
  });
});

describe('medical visit form', () => {
  const checkup = {
    ...emptyMedicalVisit(),
    date: '2026-11-03',
    provider: 'Dr. Lin',
    reason: ' Ear ache ',
    notes: 'Drops for a week.',
  };

  it('asks only for the date', () => {
    expect(validateMedicalVisit(emptyMedicalVisit(), TODAY)).toEqual({
      date: 'Add the date of the visit.',
    });
    expect(validateMedicalVisit({ ...emptyMedicalVisit(), date: '2026-12-01' }, TODAY)).toEqual({});
    expect(
      validateMedicalVisit({ ...checkup, reason: 'x'.repeat(201) }, TODAY).reason,
    ).toBeTruthy();
  });

  it('saves a doctor visit with its reason and a progress note', () => {
    const response = buildMedicalVisitResponse(checkup, patient, NOW, parent);
    expect(response.questionnaire).toBe(formQuestionnaireUrl('medical-visit'));
    expect(response.questionnaire).toBe(medicalVisitQuestionnaire.url);
    const bundle = medicalVisitFromResponse(response, { now: NOW, newId: sequentialIds() });
    expect(bundle.entry?.map((e) => e.resource?.resourceType)).toEqual([
      'QuestionnaireResponse',
      'Encounter',
      'DocumentReference',
      'Provenance',
    ]);
    const encounter = one<Encounter>(bundle, 'Encounter');
    expect(visitKind(encounter)).toBe('medical');
    expect(encounter).toMatchObject({
      status: 'finished',
      meta: { source: MANUAL },
      type: [{ coding: [{ system: VISIT_TYPES, code: 'medical-visit' }], text: 'Doctor visit' }],
      reasonCode: [{ text: 'Ear ache' }],
      period: { start: '2026-11-03', end: '2026-11-03' },
    });
    const note = one<DocumentReference>(bundle, 'DocumentReference');
    expect(note.type?.coding?.[0]?.code).toBe('11506-3');
    expect(noteText(note)).toBe('Drops for a week.');
  });

  it('leaves the reason out when none was typed, and fills the form back in', () => {
    const bundle = medicalVisitFromResponse(
      buildMedicalVisitResponse({ ...emptyMedicalVisit(), date: '2026-11-03' }, patient, NOW),
      { now: NOW },
    );
    expect(one<Encounter>(bundle, 'Encounter').reasonCode).toBeUndefined();
    expect(all(bundle, 'DocumentReference')).toHaveLength(0);

    const visit = saved(
      medicalVisitFromResponse(buildMedicalVisitResponse(checkup, patient, NOW), { now: NOW }),
    );
    expect(medicalVisitInput(visit)).toEqual({
      date: '2026-11-03',
      provider: 'Dr. Lin',
      providerReference: '',
      reason: 'Ear ache',
      notes: 'Drops for a week.',
    });
  });
});
