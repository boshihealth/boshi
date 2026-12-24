import type { Practitioner } from '@medplum/fhirtypes';
import { describe, expect, it } from 'vitest';
import {
  appointmentPlace,
  appointmentProvider,
  appointmentToInput,
  buildAppointment,
  cancelAppointment,
  practitionerOptions,
  removeAppointment,
  upcoming,
  validateAppointment,
  type AppointmentInput,
} from './appointments.ts';

const lin: Practitioner = {
  resourceType: 'Practitioner',
  id: 'lin',
  name: [{ prefix: ['Dr.'], given: ['Elena'], family: 'Lin' }],
};

const input = (patch: Partial<AppointmentInput> = {}): AppointmentInput => ({
  patientId: 'hana',
  start: new Date('2026-12-28T15:30:00Z'),
  description: 'Pediatric checkup',
  provider: 'dr. elena lin',
  place: 'Cedar Grove Pediatrics',
  ...patch,
});

describe('appointments', () => {
  it('links a known provider and keeps typed text for the place', () => {
    const appt = buildAppointment(input(), [lin]);
    expect(appt).toMatchObject({
      resourceType: 'Appointment',
      status: 'booked',
      description: 'Pediatric checkup',
      start: '2026-12-28T15:30:00.000Z',
      end: '2026-12-28T16:00:00.000Z',
      minutesDuration: 30,
      meta: { source: 'https://boshihealth.com/fhir/source/manual' },
    });
    expect(appt.participant.map((p) => p.actor)).toEqual([
      { reference: 'Patient/hana' },
      { reference: 'Practitioner/lin', display: 'Dr. Elena Lin' },
      { type: 'Location', display: 'Cedar Grove Pediatrics' },
    ]);
  });

  it('keeps an unknown provider as typed, and reads everything back', () => {
    const appt = buildAppointment(input({ provider: 'Dr. Who', place: '' }), [lin]);
    expect(appointmentProvider(appt)).toBe('Dr. Who');
    expect(appointmentPlace(appt)).toBeUndefined();
    expect(appointmentToInput(appt)).toEqual(input({ provider: 'Dr. Who', place: '' }));
  });

  it('keeps the length and id when editing', () => {
    const existing = {
      ...buildAppointment(input(), []),
      id: 'a1',
      end: '2026-12-28T16:30:00.000Z',
    };
    const edited = buildAppointment(
      input({ start: new Date('2026-12-29T15:00:00Z') }),
      [],
      existing,
    );
    expect(edited.id).toBe('a1');
    expect(edited.end).toBe('2026-12-29T16:00:00.000Z');
  });

  it('needs who and what', () => {
    expect(validateAppointment(input({ patientId: '' }))).toMatch(/who/);
    expect(validateAppointment(input({ description: ' ' }))).toMatch(/for/);
    expect(validateAppointment(input())).toBeUndefined();
  });

  it('lists only booked appointments that have not ended, soonest first', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const a = buildAppointment(input({ start: new Date('2026-12-30T10:00:00Z') }), []);
    const b = buildAppointment(input({ start: new Date('2026-12-24T10:00:00Z') }), []);
    const past = buildAppointment(input({ start: new Date('2026-12-20T10:00:00Z') }), []);
    const cancelled = cancelAppointment(buildAppointment(input(), []));
    expect(upcoming([a, past, cancelled, b], now)).toEqual([b, a]);
  });
});

describe('removing an appointment', () => {
  it('keeps it, as cancelled or as added by mistake', () => {
    const appt = buildAppointment(input(), [lin]);
    expect(removeAppointment(appt, 'cancelled').status).toBe('cancelled');
    expect(removeAppointment(appt, 'mistake').status).toBe('entered-in-error');
    expect(removeAppointment(appt, 'mistake').description).toBe(appt.description);
  });

  it('does not offer providers removed from the household', () => {
    expect(
      practitionerOptions([lin, { ...lin, id: 'old', name: [{ text: 'Dr. Old' }], active: false }]),
    ).toEqual(['Dr. Elena Lin']);
  });
});
