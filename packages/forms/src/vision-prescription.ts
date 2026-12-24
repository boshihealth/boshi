import { CodeSystems, questionnaireUrl, sourceUri } from '@boshi/fhir-model';
import type {
  Bundle,
  BundleEntry,
  Encounter,
  Patient,
  Provenance,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer,
  Reference,
  Resource,
  VisionPrescription,
  VisionPrescriptionLensSpecification,
} from '@medplum/fhirtypes';
import { newUuid } from './uuid.ts';

/** FHIR's example code system for VisionPrescription products: lens (glasses) or contact. */
const PRODUCT_SYSTEM = 'http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct';

/** Who can enter a form: a parent's login profile, or the member themself. */
export type Author = NonNullable<QuestionnaireResponse['author']>;

export type LensProduct = 'lens' | 'contact';
export type Eye = 'right' | 'left';
const EYES: readonly Eye[] = ['right', 'left'];
const VALUES = ['sphere', 'cylinder', 'axis', 'add'] as const;
type ValueName = (typeof VALUES)[number];

const decimalItem = (eye: Eye, name: ValueName, text: string): QuestionnaireItem => ({
  linkId: `${eye}-eye.${name}`,
  text,
  type: name === 'axis' ? 'integer' : 'decimal',
});

const eyeGroup = (eye: Eye): QuestionnaireItem => ({
  linkId: `${eye}-eye`,
  text: eye === 'right' ? 'Right eye (OD)' : 'Left eye (OS)',
  type: 'group',
  item: [
    decimalItem(eye, 'sphere', 'Sphere (SPH) or power (PWR)'),
    decimalItem(eye, 'cylinder', 'Cylinder (CYL)'),
    decimalItem(eye, 'axis', 'Axis'),
    decimalItem(eye, 'add', 'Add'),
  ],
});

/** The vision prescription form (ADR-008). Forms are data; this is the definition the app fills in. */
export const visionPrescriptionQuestionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  url: questionnaireUrl('vision-prescription'),
  name: 'VisionPrescription',
  title: 'Glasses or contact lens prescription',
  status: 'active',
  subjectType: ['Patient'],
  code: [{ system: CodeSystems.form, code: 'vision-prescription' }],
  item: [
    { linkId: 'date', text: 'Date of the prescription', type: 'date', required: true },
    { linkId: 'doctor', text: 'Eye doctor', type: 'string' },
    {
      linkId: 'product',
      text: 'Glasses or contact lenses',
      type: 'choice',
      required: true,
      answerOption: [
        { valueCoding: { system: PRODUCT_SYSTEM, code: 'lens', display: 'Glasses' } },
        { valueCoding: { system: PRODUCT_SYSTEM, code: 'contact', display: 'Contact lenses' } },
      ],
    },
    eyeGroup('right'),
    eyeGroup('left'),
    { linkId: 'notes', text: 'Notes', type: 'text' },
  ],
};

/** One eye's numbers, as typed. Empty strings mean "not on the prescription". */
export interface EyeInput {
  sphere: string;
  cylinder: string;
  axis: string;
  add: string;
}

/** The form as typed into the app. */
export interface VisionPrescriptionInput {
  /** YYYY-MM-DD. */
  date: string;
  doctor: string;
  product: LensProduct;
  right: EyeInput;
  left: EyeInput;
  notes: string;
}

export const emptyEye = (): EyeInput => ({ sphere: '', cylinder: '', axis: '', add: '' });

export const emptyVisionPrescription = (): VisionPrescriptionInput => ({
  date: '',
  doctor: '',
  product: 'lens',
  right: emptyEye(),
  left: emptyEye(),
  notes: '',
});

/**
 * Reads a lens number as written on a prescription: "-1.25", "+0.50", "−2" (a typographic minus),
 * "1,75" (a decimal comma), or "plano"/"pl"/"DS" for zero. Returns undefined for an empty field and
 * null for anything that is not a number.
 */
export function parseLensNumber(text: string): number | null | undefined {
  const input = text.trim().toLowerCase().replace(/−/g, '-').replace(',', '.');
  if (!input) {
    return undefined;
  }
  if (['pl', 'plano', 'ds', 'sph', 'infinity'].includes(input)) {
    return 0;
  }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(input)) {
    return null;
  }
  return Number(input);
}

const LIMITS: Record<ValueName, { min: number; max: number }> = {
  sphere: { min: -30, max: 30 },
  cylinder: { min: -10, max: 10 },
  axis: { min: 0, max: 180 },
  add: { min: 0, max: 5 },
};

const LABELS: Record<ValueName, string> = {
  sphere: 'Sphere',
  cylinder: 'Cylinder',
  axis: 'Axis',
  add: 'Add',
};

export interface VisionPrescriptionErrors {
  date?: string;
  right?: string;
  left?: string;
  /** A problem with the form as a whole. */
  form?: string;
}

function validateEye(eye: EyeInput): string | undefined {
  for (const name of VALUES) {
    const value = parseLensNumber(eye[name]);
    if (value === null) {
      return `${LABELS[name]} should be a number, like -1.25.`;
    }
    if (value === undefined) {
      continue;
    }
    const { min, max } = LIMITS[name];
    if (value < min || value > max) {
      return `${LABELS[name]} should be between ${String(min)} and ${String(max)}.`;
    }
    if (name === 'axis' && !Number.isInteger(value)) {
      return 'Axis should be a whole number, from 0 to 180.';
    }
  }
  const cylinder = parseLensNumber(eye.cylinder);
  if (cylinder && parseLensNumber(eye.axis) === undefined) {
    return 'Add the axis that goes with the cylinder.';
  }
  return undefined;
}

const eyeHasValues = (eye: EyeInput) => VALUES.some((name) => eye[name].trim() !== '');

/** Checks the form; returns an empty object when it can be saved. Messages are for parents. */
export function validateVisionPrescription(
  input: VisionPrescriptionInput,
  today = new Date(),
): VisionPrescriptionErrors {
  const errors: VisionPrescriptionErrors = {};
  if (!input.date) {
    errors.date = 'Add the date of the prescription.';
  } else if (new Date(input.date) > today) {
    errors.date = 'The date cannot be in the future.';
  }
  for (const eye of EYES) {
    const error = validateEye(input[eye]);
    if (error) {
      errors[eye] = error;
    }
  }
  if (!eyeHasValues(input.right) && !eyeHasValues(input.left)) {
    errors.form = 'Add the numbers for at least one eye.';
  }
  return errors;
}

/** Builds the QuestionnaireResponse for a filled-in form, as the app submits it. */
export function buildVisionPrescriptionResponse(
  input: VisionPrescriptionInput,
  subject: Reference<Patient>,
  authored: string,
  author?: Author,
): QuestionnaireResponse {
  const item: QuestionnaireResponseItem[] = [
    { linkId: 'date', answer: [{ valueDate: input.date }] },
  ];
  if (input.doctor.trim()) {
    item.push({ linkId: 'doctor', answer: [{ valueString: input.doctor.trim() }] });
  }
  const product = visionPrescriptionQuestionnaire.item
    ?.find((i) => i.linkId === 'product')
    ?.answerOption?.find((o) => o.valueCoding?.code === input.product)?.valueCoding;
  if (product) {
    item.push({ linkId: 'product', answer: [{ valueCoding: product }] });
  }
  for (const eye of EYES) {
    const values: QuestionnaireResponseItem[] = [];
    for (const name of VALUES) {
      const value = parseLensNumber(input[eye][name]);
      if (typeof value === 'number') {
        const answer: QuestionnaireResponseItemAnswer =
          name === 'axis' ? { valueInteger: value } : { valueDecimal: value };
        values.push({ linkId: `${eye}-eye.${name}`, answer: [answer] });
      }
    }
    if (values.length > 0) {
      item.push({ linkId: `${eye}-eye`, item: values });
    }
  }
  if (input.notes.trim()) {
    item.push({ linkId: 'notes', answer: [{ valueString: input.notes.trim() }] });
  }
  return {
    resourceType: 'QuestionnaireResponse',
    meta: { source: sourceUri('manual') },
    questionnaire: visionPrescriptionQuestionnaire.url,
    status: 'completed',
    subject,
    authored,
    ...(author ? { author } : {}),
    item,
  };
}

/** Every answer item in a response, nested groups included, by linkId. */
function answersByLinkId(items: QuestionnaireResponseItem[] | undefined) {
  const result = new Map<string, QuestionnaireResponseItemAnswer>();
  const walk = (list: QuestionnaireResponseItem[] | undefined) => {
    for (const item of list ?? []) {
      const first = item.answer?.[0];
      if (first) {
        result.set(item.linkId, first);
      }
      walk(item.item);
    }
  };
  walk(items);
  return result;
}

export interface ConvertOptions {
  /** Who entered it (the signed-in parent's profile). Defaults to the response's author, then subject. */
  author?: Author;
  /** When the records are written (an instant). Defaults to now. */
  now?: string;
  /** Makes the bundle's temporary ids; for tests. */
  newId?: () => string;
}

/**
 * Turns a vision prescription QuestionnaireResponse into a FHIR transaction: an `Encounter` for the
 * eye exam, the `VisionPrescription`, and a `Provenance` that links both to the response. A response
 * that is not saved yet (no id) is saved in the same transaction; a saved one (as a bot receives it)
 * is referenced. Every record is marked as manual entry. Pure: no I/O.
 */
export function visionPrescriptionFromResponse(
  response: QuestionnaireResponse,
  options: ConvertOptions = {},
): Bundle {
  if (response.questionnaire !== visionPrescriptionQuestionnaire.url) {
    throw new Error(`Not a vision prescription response: ${response.questionnaire ?? '(none)'}`);
  }
  if (!response.subject?.reference?.startsWith('Patient/')) {
    throw new Error('The response has no Patient subject.');
  }
  const patient = response.subject as Reference<Patient>;
  const answers = answersByLinkId(response.item);
  const date = answers.get('date')?.valueDate;
  if (!date) {
    throw new Error('The response has no prescription date.');
  }
  const newId = options.newId ?? newUuid;
  const now = options.now ?? new Date().toISOString();
  const meta = { source: sourceUri('manual') };
  const doctor = answers.get('doctor')?.valueString?.trim();
  const productCoding = answers.get('product')?.valueCoding;
  const product = productCoding?.code === 'contact' ? 'contact' : 'lens';
  const notes = answers.get('notes')?.valueString?.trim();

  const lensSpecification: VisionPrescriptionLensSpecification[] = [];
  for (const eye of EYES) {
    const num = (name: ValueName) => {
      const answer = answers.get(`${eye}-eye.${name}`);
      return answer?.valueDecimal ?? answer?.valueInteger;
    };
    const sphere = num('sphere');
    const cylinder = num('cylinder');
    const axis = num('axis');
    const add = num('add');
    if ([sphere, cylinder, axis, add].every((v) => v === undefined)) {
      continue;
    }
    lensSpecification.push({
      product: {
        coding: [productCoding ?? { system: PRODUCT_SYSTEM, code: product }],
        text: product === 'contact' ? 'Contact lenses' : 'Glasses',
      },
      eye,
      // Contact lens prescriptions call the spherical value "power".
      ...(sphere === undefined ? {} : product === 'contact' ? { power: sphere } : { sphere }),
      ...(cylinder === undefined ? {} : { cylinder }),
      ...(axis === undefined ? {} : { axis: Math.round(axis) }),
      ...(add === undefined ? {} : { add }),
      ...(notes ? { note: [{ text: notes }] } : {}),
    });
  }
  if (lensSpecification.length === 0) {
    throw new Error('The response has no lens values for either eye.');
  }

  const responseUrl = response.id ? undefined : `urn:uuid:${newId()}`;
  const responseRef: Reference<QuestionnaireResponse> = {
    reference: responseUrl ?? `QuestionnaireResponse/${response.id ?? ''}`,
  };
  const encounterUrl = `urn:uuid:${newId()}`;
  const prescriptionUrl = `urn:uuid:${newId()}`;
  const author = options.author ?? response.author ?? patient;

  const encounter: Encounter = {
    resourceType: 'Encounter',
    meta,
    status: 'finished',
    class: {
      system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
      code: 'AMB',
      display: 'ambulatory',
    },
    type: [{ text: 'Eye exam' }],
    subject: patient,
    period: { start: date, end: date },
    ...(doctor ? { participant: [{ individual: { display: doctor } }] } : {}),
  };

  const prescription: VisionPrescription = {
    resourceType: 'VisionPrescription',
    meta,
    status: 'active',
    created: now,
    patient,
    encounter: { reference: encounterUrl },
    dateWritten: date,
    // Required by FHIR; with no name typed we say it is unknown rather than leave it out.
    prescriber: doctor
      ? { display: doctor }
      : {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/data-absent-reason',
              valueCode: 'unknown',
            },
          ],
        },
    lensSpecification,
  };

  const provenance: Provenance = {
    resourceType: 'Provenance',
    meta,
    target: [
      { reference: encounterUrl },
      { reference: prescriptionUrl },
      ...(responseUrl ? [responseRef] : []),
    ],
    recorded: now,
    agent: [
      {
        type: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/provenance-participant-type',
              code: 'author',
              display: 'Author',
            },
          ],
        },
        who: author,
      },
    ],
    entity: [{ role: 'source', what: responseRef }],
  };

  const post = (fullUrl: string, resource: Resource): BundleEntry => ({
    fullUrl,
    resource,
    request: { method: 'POST', url: resource.resourceType },
  });
  const entry: BundleEntry[] = [];
  if (responseUrl) {
    entry.push(
      post(responseUrl, {
        ...response,
        meta: { ...response.meta, source: meta.source },
        encounter: { reference: encounterUrl },
      }),
    );
  }
  entry.push(
    post(encounterUrl, encounter),
    post(prescriptionUrl, prescription),
    post(`urn:uuid:${newId()}`, provenance),
  );
  return { resourceType: 'Bundle', type: 'transaction', entry };
}
