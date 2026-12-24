import { Anchor, Box, Button, Container, Group } from '@mantine/core';
import type { ReactNode } from 'react';
import { useMedplum } from '@medplum/react-hooks';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';

/** The frame around every signed-in page: the household's name, the main sections and sign-out. */
export function AppLayout() {
  const medplum = useMedplum();
  const navigate = useNavigate();
  return (
    <>
      <Box component="header" style={{ borderBottom: '1px solid var(--mantine-color-gray-3)' }}>
        <Container size="md" py="sm">
          <Group justify="space-between" wrap="nowrap">
            <Anchor component={Link} to="/" underline="never" c="inherit" fw={700} truncate>
              {medplum.getProject()?.name ?? 'Boshi Health'}
            </Anchor>
            <Group gap="xs" wrap="nowrap">
              <SectionLink to="/" end>
                Family
              </SectionLink>
              <SectionLink to="/settings">Settings</SectionLink>
              <Button
                variant="subtle"
                size="compact-sm"
                onClick={() => {
                  void medplum.signOut();
                  void navigate('/');
                }}
              >
                Sign out
              </Button>
            </Group>
          </Group>
        </Container>
      </Box>
      <Container size="md" py="lg">
        <Outlet />
      </Container>
    </>
  );
}

/** A header link that shows in bold when its section is open. */
function SectionLink({ to, end, children }: { to: string; end?: boolean; children: ReactNode }) {
  return (
    <NavLink to={to} end={end} style={{ textDecoration: 'none' }}>
      {({ isActive }) => (
        <Anchor
          component="span"
          size="sm"
          c={isActive ? 'grape' : 'dimmed'}
          fw={isActive ? 700 : 500}
        >
          {children}
        </Anchor>
      )}
    </NavLink>
  );
}
