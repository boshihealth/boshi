import { Alert, Button, Loader, Stack } from '@mantine/core';
import type { Patient } from '@medplum/fhirtypes';
import { useEffect } from 'react';
import { Link, Outlet, useOutletContext, useParams } from 'react-router';
import { useMembers } from './MembersContext.tsx';

/**
 * Wraps every member tab (/members/:id/...): finds the member, remembers them as the current
 * selection, and hands them to the page. Pages read the member with useCurrentMember().
 */
export function MemberRoute() {
  const { id } = useParams();
  const { members, error, setCurrentMemberId } = useMembers();
  const member = members?.find((m) => m.id === id);

  useEffect(() => {
    if (member?.id) {
      setCurrentMemberId(member.id);
    }
  }, [member?.id, setCurrentMemberId]);

  if (error) {
    return <Alert color="red">{error}</Alert>;
  }
  if (!members) {
    return <Loader />;
  }
  if (!member) {
    return (
      <Stack align="flex-start">
        <Alert color="bark">
          This family member isn't in your household, or you can't see them.
        </Alert>
        <Button component={Link} to="/" variant="light">
          Go to Home
        </Button>
      </Stack>
    );
  }
  return <Outlet context={member satisfies Patient} />;
}

/** The member the current tab is about. Only for pages rendered inside MemberRoute. */
export function useCurrentMember(): Patient {
  return useOutletContext<Patient>();
}
