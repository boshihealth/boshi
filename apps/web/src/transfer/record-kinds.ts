/** Plain names for the kinds of health records. */
const KINDS: Record<string, string> = {
  AllergyIntolerance: 'allergies',
  CarePlan: 'care plans',
  CareTeam: 'care teams',
  Condition: 'conditions',
  Coverage: 'insurance',
  Device: 'implants and devices',
  DiagnosticReport: 'test reports',
  DocumentReference: 'documents',
  Encounter: 'visits',
  Goal: 'goals',
  Immunization: 'vaccines',
  Location: 'places',
  Medication: 'medicines',
  MedicationDispense: 'pharmacy fills',
  MedicationRequest: 'medicines',
  Observation: 'test results and measurements',
  Organization: 'clinics',
  Practitioner: 'doctors',
  PractitionerRole: 'doctors',
  Procedure: 'procedures',
  ServiceRequest: 'orders and referrals',
  Specimen: 'lab samples',
};

/** "conditions, visits": the kinds these record types are, each once. */
export const kindsOf = (types: string[]) =>
  [...new Set(types.map((type) => KINDS[type] ?? 'other records'))].join(', ');
