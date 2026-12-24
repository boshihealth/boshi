import { DocumentTypes } from '@boshi/fhir-model';
import { Autocomplete, NativeSelect, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { parseTypedDate } from '../../household.ts';
import type { DocumentDetails } from '../../member/documents.ts';

interface DocumentDetailsFieldsProps {
  value: DocumentDetails;
  onChange: (value: DocumentDetails) => void;
  /** Doctor and clinic names to suggest. */
  providerNames: string[];
  /** Shown as the title's placeholder: the file name. */
  fileName?: string | undefined;
  /** Show the "choose a type" error. */
  showErrors: boolean;
}

/**
 * What a document is, as the upload and edit forms ask it: the type (required), then a title,
 * the doctor or clinic and the date, all optional.
 */
export function DocumentDetailsFields({
  value,
  onChange,
  providerNames,
  fileName,
  showErrors,
}: DocumentDetailsFieldsProps) {
  const set = (patch: Partial<DocumentDetails>) => {
    onChange({ ...value, ...patch });
  };
  const known = DocumentTypes.some((t) => t.code === value.typeCode);
  return (
    <>
      <NativeSelect
        label="What kind of document is it?"
        withAsterisk
        value={known ? value.typeCode : ''}
        onChange={(e) => {
          set({ typeCode: e.currentTarget.value });
        }}
        data={[
          { value: '', label: 'Choose one…', disabled: true },
          ...DocumentTypes.map((t) => ({ value: t.code, label: t.label })),
        ]}
        error={showErrors && !known ? 'Choose what kind of document this is.' : undefined}
      />
      <TextInput
        label="Title (optional)"
        placeholder={fileName ?? 'e.g. Allergy test results'}
        value={value.title}
        onChange={(e) => {
          set({ title: e.currentTarget.value });
        }}
      />
      <Autocomplete
        label="Doctor or clinic (optional)"
        placeholder="e.g. Dr. Elena Lin"
        data={[...new Set(providerNames)]}
        value={value.from}
        onChange={(from) => {
          set({ from });
        }}
      />
      <DateInput
        label="Date of the visit or report (optional)"
        placeholder="MM/DD/YYYY"
        valueFormat="MM/DD/YYYY"
        dateParser={parseTypedDate}
        maxDate={new Date()}
        clearable
        value={value.date || null}
        onChange={(d) => {
          set({ date: d ?? '' });
        }}
      />
    </>
  );
}
