import { sourceUri } from '@boshi/fhir-model';
import type { Patient } from '@medplum/fhirtypes';

/** A family member as typed into the setup or "add member" form. */
export interface MemberInput {
  firstName: string;
  lastName: string;
  /** YYYY-MM-DD, or empty if not known. */
  birthDate: string;
}

export const emptyMember = (lastName = ''): MemberInput => ({
  firstName: '',
  lastName,
  birthDate: '',
});

/** Medplum requires project names of 4 to 72 characters. Returns an error message, or undefined if valid. */
export function validateHouseholdName(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed.length < 4) {
    return 'Use at least 4 characters, e.g. "The Shen family".';
  }
  if (trimmed.length > 72) {
    return 'Use 72 characters or fewer.';
  }
  return undefined;
}

/** Returns an error message for a member, or undefined if valid. */
export function validateMember(member: MemberInput, today = new Date()): string | undefined {
  if (!member.firstName.trim()) {
    return 'Add a first name.';
  }
  if (member.birthDate) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(member.birthDate) ||
      Number.isNaN(Date.parse(member.birthDate))
    ) {
      return 'Birth date should look like 04/30/2018.';
    }
    if (new Date(member.birthDate) > today) {
      return 'Birth date cannot be in the future.';
    }
  }
  return undefined;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Reads a birth date typed by hand, US style: 3/14/1985, 03-14-1985, 3.14.85, 03141985 or 031485
 * (handy on a phone's number pad), as well as 1985-03-14. Returns YYYY-MM-DD, or null if the
 * text is not a real date. A two-digit year means the most recent such year, not the future.
 */
export function parseTypedDate(text: string, today = new Date()): string | null {
  const input = text.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match =
      /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4}|\d{2})$/.exec(input) ??
      /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(input);
    if (!match) {
      return null;
    }
    [m, d, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (match[3]?.length === 2) {
      const century = Math.floor(today.getFullYear() / 100) * 100;
      y += y + century > today.getFullYear() ? century - 100 : century;
    }
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;
}

/** "Mar 14, 1985" for a YYYY-MM-DD birth date. */
export function formatBirthDate(birthDate: string): string {
  const [y, m, d] = birthDate.split('-').map(Number);
  if (!y || !m || !d) {
    return birthDate;
  }
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Builds the FHIR Patient for a family member, marked as entered by hand. */
export function buildMemberPatient(member: MemberInput): Patient {
  const family = member.lastName.trim();
  return {
    resourceType: 'Patient',
    meta: { source: sourceUri('manual') },
    active: true,
    name: [
      {
        use: 'official',
        given: [member.firstName.trim()],
        ...(family ? { family } : {}),
      },
    ],
    ...(member.birthDate ? { birthDate: member.birthDate } : {}),
  };
}

/** "Mei Shen", falling back to whatever name text exists. */
export function memberDisplayName(patient: Patient): string {
  const name = patient.name?.[0];
  if (!name) {
    return 'Unnamed member';
  }
  const parts = [...(name.given ?? []), name.family].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : (name.text ?? 'Unnamed member');
}

/** Age in whole years, or undefined if the birth date is unknown. */
export function ageInYears(birthDate: string | undefined, today = new Date()): number | undefined {
  if (!birthDate) {
    return undefined;
  }
  const [y, m, d] = birthDate.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return undefined;
  }
  let age = today.getFullYear() - y;
  const beforeBirthday =
    today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d);
  if (beforeBirthday) {
    age -= 1;
  }
  return age;
}

/** A member's name and birth date, for editing them. */
export function memberInputOf(patient: Patient): MemberInput {
  const name = patient.name?.[0];
  return {
    firstName: name?.given?.join(' ') ?? name?.text ?? '',
    lastName: name?.family ?? '',
    birthDate: patient.birthDate ?? '',
  };
}

/**
 * The member with an edited name and birth date. The first name (written as given names) and the
 * last name replace those of their main name; anything else on the record is kept.
 */
export function applyMemberInput(patient: Patient, input: MemberInput): Patient {
  const [first, ...others] = patient.name ?? [];
  const family = input.lastName.trim();
  const given = input.firstName.trim().split(/\s+/).filter(Boolean);
  // The old family name and text go; given and family are set from the input.
  const kept = { ...first };
  delete kept.family;
  delete kept.text;
  const name = { use: 'official' as const, ...kept, given, ...(family ? { family } : {}) };
  const updated: Patient = { ...patient, name: [name, ...others] };
  if (input.birthDate) {
    updated.birthDate = input.birthDate;
  } else {
    delete updated.birthDate;
  }
  return updated;
}
