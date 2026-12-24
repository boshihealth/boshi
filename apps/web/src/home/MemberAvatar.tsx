import { Avatar, type AvatarProps } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { memberDisplayName } from '../household.ts';
import { useMembers } from '../members/MembersContext.tsx';

const COLORS = ['plum', 'shiso', 'bark'] as const;

/** Initials for a name: "Jane Doe" → "JD". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.charAt(0) ?? '';
  const last = parts.length > 1 ? (parts.at(-1)?.charAt(0) ?? '') : '';
  return (first + last).toUpperCase() || '?';
}

/** A member's initials in a circle, in a colour that stays the same for them across Home. */
export function MemberAvatar({
  patient,
  ...props
}: { patient: Patient | undefined } & AvatarProps) {
  const { members } = useMembers();
  const index = Math.max(members?.findIndex((m) => m.id === patient?.id) ?? 0, 0);
  const name = patient ? memberDisplayName(patient) : '';
  return (
    <Avatar radius="xl" color={COLORS[index % COLORS.length]} variant="light" {...props}>
      {initials(name)}
    </Avatar>
  );
}
