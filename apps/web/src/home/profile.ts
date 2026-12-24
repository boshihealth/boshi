import { createReference } from '@medplum/core';
import type { Patient, Practitioner, Reference, RelatedPerson } from '@medplum/fhirtypes';

export type PersonReference = Reference<Patient | Practitioner | RelatedPerson>;

/** The signed-in person as the author of something they log, when their profile is a person. */
export function profileReference(
  profile: { resourceType: string; id?: string | undefined } | undefined,
): PersonReference | undefined {
  if (
    profile?.resourceType === 'Patient' ||
    profile?.resourceType === 'Practitioner' ||
    profile?.resourceType === 'RelatedPerson'
  ) {
    return createReference(profile as Patient | Practitioner | RelatedPerson);
  }
  return undefined;
}
