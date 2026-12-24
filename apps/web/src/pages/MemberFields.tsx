import { Grid, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { parseTypedDate, type MemberInput } from '../household.ts';

interface MemberFieldsProps {
  value: MemberInput;
  onChange: (value: MemberInput) => void;
  error?: string | undefined;
  /** Logins need a last name (Medplum requires one), so invites mark it required. */
  lastNameRequired?: boolean;
}

/**
 * First name, last name and birth date for one family member.
 * On a phone the names share a row and the birth date gets its own; wider screens fit all three.
 */
export function MemberFields({ value, onChange, error, lastNameRequired }: MemberFieldsProps) {
  return (
    <Grid gutter="sm" style={{ flex: 1 }}>
      <Grid.Col span={{ base: 6, sm: 4 }}>
        <TextInput
          label="First name"
          withAsterisk
          autoComplete="off"
          value={value.firstName}
          error={error}
          onChange={(e) => {
            onChange({ ...value, firstName: e.currentTarget.value });
          }}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 6, sm: 4 }}>
        <TextInput
          label={lastNameRequired ? 'Last name' : 'Last name (optional)'}
          withAsterisk={!!lastNameRequired}
          autoComplete="off"
          value={value.lastName}
          onChange={(e) => {
            onChange({ ...value, lastName: e.currentTarget.value });
          }}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 4 }}>
        {/* Type the date (e.g. 3/14/1985) or pick it from the calendar. */}
        <DateInput
          label="Birth date (optional)"
          placeholder="MM/DD/YYYY"
          valueFormat="MM/DD/YYYY"
          dateParser={parseTypedDate}
          maxDate={new Date()}
          defaultLevel="decade"
          clearable
          value={value.birthDate || null}
          onChange={(date) => {
            onChange({ ...value, birthDate: date ?? '' });
          }}
        />
      </Grid.Col>
    </Grid>
  );
}
