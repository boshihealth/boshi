import { Chip, Group, Input } from '@mantine/core';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';

interface MemberPickerProps {
  label?: string;
  value: string;
  onChange: (patientId: string) => void;
  error?: string | undefined;
}

/** "Who is this for?": one tap-sized chip per family member. */
export function MemberPicker({
  label = 'Who is this for?',
  value,
  onChange,
  error,
}: MemberPickerProps) {
  const { members } = useMembers();
  return (
    <Input.Wrapper label={label} withAsterisk error={error}>
      <Chip.Group
        multiple={false}
        value={value}
        onChange={(v) => {
          onChange(v);
        }}
      >
        <Group gap="xs" mt={6}>
          {members?.map((m) => (
            <Chip key={m.id} value={m.id ?? ''} radius="xl" variant="outline">
              {memberDisplayName(m)}
            </Chip>
          ))}
        </Group>
      </Chip.Group>
    </Input.Wrapper>
  );
}
