import { sourceUri } from '@boshi/fhir-model';
import type { Appointment, AppointmentParticipant, Practitioner } from '@medplum/fhirtypes';

/**
 * Appointments entered by hand on Home, as FHIR Appointments:
 * - the family member is a participant (actor = their Patient), which puts the appointment in
 *   their patient compartment, so per-member sharing (ADR-020) applies to it;
 * - the provider is a participant too: a reference to one of the household's Practitioners when
 *   the name matches one, otherwise just the typed name (a Reference with `type` and `display`);
 * - where it is, as typed, is a participant whose actor is a display-only Location reference;
 * - what it's for goes in `description`.
 * A booked Appointment must have an end (FHIR invariant app-3), so it gets a default length.
 */

export const DEFAULT_MINUTES = 30;

export interface AppointmentInput {
  patientId: string;
  /** When it starts. */
  start: Date;
  /** What it's for, e.g. "Pediatric checkup". */
  description: string;
  /** Doctor or provider as typed or picked; empty if not given. */
  provider: string;
  /** Where, e.g. "Cedar Grove Pediatrics"; empty if not given. */
  place: string;
}

export function emptyAppointment(patientId = ''): AppointmentInput {
  const start = new Date();
  start.setDate(start.getDate() + 1);
  start.setHours(9, 0, 0, 0);
  return { patientId, start, description: '', provider: '', place: '' };
}

export function validateAppointment(input: AppointmentInput): string | undefined {
  if (!input.patientId) {
    return 'Choose who the appointment is for.';
  }
  if (!input.description.trim()) {
    return "Add what it's for, e.g. Checkup.";
  }
  if (Number.isNaN(input.start.getTime())) {
    return 'Pick a date and time.';
  }
  return undefined;
}

function practitionerName(p: Practitioner): string {
  const name = p.name?.[0];
  if (!name) {
    return '';
  }
  if (name.text) {
    return name.text;
  }
  return [...(name.prefix ?? []), ...(name.given ?? []), name.family].filter(Boolean).join(' ');
}

/** The household's providers by display name, for the provider picker. */
export function practitionerOptions(practitioners: readonly Practitioner[]): string[] {
  // Providers removed from the household are kept inactive; don't offer them.
  return [
    ...new Set(
      practitioners
        .filter((p) => p.active !== false)
        .map(practitionerName)
        .filter(Boolean),
    ),
  ].sort();
}

/**
 * Builds the Appointment. Pass `existing` when editing, so its id and anything Boshi doesn't
 * show (e.g. other participants from a portal) are kept.
 */
export function buildAppointment(
  input: AppointmentInput,
  practitioners: readonly Practitioner[],
  existing?: Appointment,
): Appointment {
  const minutes =
    existing?.start && existing.end
      ? Math.max(1, Math.round((Date.parse(existing.end) - Date.parse(existing.start)) / 60000))
      : DEFAULT_MINUTES;
  const end = new Date(input.start.getTime() + minutes * 60000);
  const provider = input.provider.trim();
  const place = input.place.trim();
  const match = practitioners.find(
    (p) => p.active !== false && practitionerName(p).toLowerCase() === provider.toLowerCase(),
  );

  const kept = (existing?.participant ?? []).filter((p) => !isOurParticipant(p));
  const participant: AppointmentParticipant[] = [
    {
      actor: { reference: `Patient/${input.patientId}` },
      status: 'accepted',
    },
    ...(provider
      ? [
          {
            actor: match?.id
              ? { reference: `Practitioner/${match.id}`, display: practitionerName(match) }
              : { type: 'Practitioner' as const, display: provider },
            status: 'accepted' as const,
          },
        ]
      : []),
    ...(place
      ? [{ actor: { type: 'Location' as const, display: place }, status: 'accepted' as const }]
      : []),
    ...kept,
  ];

  return {
    ...existing,
    resourceType: 'Appointment',
    meta: existing?.meta ?? { source: sourceUri('manual') },
    status: 'booked',
    description: input.description.trim(),
    start: input.start.toISOString(),
    end: end.toISOString(),
    minutesDuration: minutes,
    participant,
  };
}

/** Participants this form manages: the patient, the provider and the place. */
function isOurParticipant(p: AppointmentParticipant): boolean {
  const ref = p.actor?.reference ?? '';
  const type = p.actor?.type ?? '';
  return (
    ref.startsWith('Patient/') ||
    ref.startsWith('Practitioner/') ||
    ref.startsWith('Location/') ||
    type === 'Practitioner' ||
    type === 'Location'
  );
}

/** Reads an Appointment back into the form's fields. */
export function appointmentToInput(appt: Appointment): AppointmentInput {
  return {
    patientId: appointmentPatientId(appt) ?? '',
    start: appt.start ? new Date(appt.start) : new Date(),
    description: appt.description ?? appointmentTitle(appt),
    provider: appointmentProvider(appt) ?? '',
    place: appointmentPlace(appt) ?? '',
  };
}

export function appointmentPatientId(appt: Appointment): string | undefined {
  const ref = appt.participant
    .map((p) => p.actor?.reference)
    .find((r) => r?.startsWith('Patient/'));
  return ref?.slice('Patient/'.length);
}

export function appointmentProvider(appt: Appointment): string | undefined {
  const actor = appt.participant
    .map((p) => p.actor)
    .find(
      (a) =>
        refStarts(a?.reference, 'Practitioner/') ||
        refStarts(a?.reference, 'PractitionerRole/') ||
        a?.type === 'Practitioner',
    );
  return actor?.display;
}

export function appointmentPlace(appt: Appointment): string | undefined {
  const actor = appt.participant
    .map((p) => p.actor)
    .find((a) => refStarts(a?.reference, 'Location/') || a?.type === 'Location');
  return actor?.display;
}

const refStarts = (ref: string | undefined, prefix: string) => ref?.startsWith(prefix) === true;

/** What to call it: the description, else its type from a portal, else "Appointment". */
export function appointmentTitle(appt: Appointment): string {
  return (
    appt.description ??
    appt.serviceType?.[0]?.text ??
    appt.serviceType?.[0]?.coding?.[0]?.display ??
    appt.appointmentType?.text ??
    'Appointment'
  );
}

/**
 * Takes an appointment off Home, keeping it (and its history) rather than deleting it:
 * - `cancelled` when it was really booked and then called off, so the record says so;
 * - `entered-in-error` when it was added by mistake (wrong person, wrong day, a duplicate).
 */
export function removeAppointment(appt: Appointment, reason: 'cancelled' | 'mistake'): Appointment {
  return { ...appt, status: reason === 'cancelled' ? 'cancelled' : 'entered-in-error' };
}

/** Marks an appointment as cancelled. */
export function cancelAppointment(appt: Appointment): Appointment {
  return removeAppointment(appt, 'cancelled');
}

/** Appointments that haven't ended yet, soonest first. */
export function upcoming(appts: readonly Appointment[], now = new Date()): Appointment[] {
  return appts
    .filter((a) => a.status === 'booked' && a.start)
    .filter((a) => Date.parse(a.end ?? a.start ?? '') >= now.getTime())
    .sort((a, b) => Date.parse(a.start ?? '') - Date.parse(b.start ?? ''));
}
