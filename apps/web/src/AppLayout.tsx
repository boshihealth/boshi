import {
  ActionIcon,
  Anchor,
  AppShell,
  Avatar,
  Box,
  Container,
  Group,
  Indicator,
  Menu,
  NavLink,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useMedplum } from '@medplum/react-hooks';
import {
  IconArrowsExchange,
  IconArrowsUpDown,
  IconChartLine,
  IconCheck,
  IconChevronDown,
  IconClipboardHeart,
  IconFolder,
  IconHome,
  IconLogout,
  IconRefresh,
  IconSettings,
  IconStethoscope,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useMatch, useNavigate } from 'react-router';
import { useKeepFresh } from './components/keep-fresh.ts';
import { forgetKept } from './components/kept.ts';
import { Logo } from './components/Logo.tsx';
import { UpdatedNotice } from './components/UpdatedNotice.tsx';
import { knownHouseholds } from './households/households.ts';
import { loadMyHouseholds } from './households/linked.ts';
import { SwitchHouseholdModal } from './households/SwitchHouseholdModal.tsx';
import { memberDisplayName } from './household.ts';
import {
  CURRENT_MEMBER,
  MEMBER_TABS,
  MembersProvider,
  memberTabPath,
  useMembers,
  type MemberTab,
} from './members/MembersContext.tsx';
import { BOSHI_WEB_VERSION } from './settings/serverInfo.ts';
import { useUpdateStatus } from './settings/updates.ts';
import { useUsageCounting } from './settings/usage.ts';
import { surfaces } from './theme.ts';

interface Section {
  label: string;
  icon: Icon;
  /** Home is family-wide; every other section is about one member. */
  tab: MemberTab | 'home';
}

const SECTIONS: readonly Section[] = [
  { label: 'Home', icon: IconHome, tab: 'home' },
  { label: 'Summary', icon: IconClipboardHeart, tab: 'summary' },
  { label: 'Documents', icon: IconFolder, tab: 'documents' },
  { label: 'Labs & Logs', icon: IconChartLine, tab: 'logs' },
  { label: 'Care Team', icon: IconStethoscope, tab: 'care-team' },
];

/** Where the app is: Home, a member tab (and which member), or elsewhere (e.g. Settings). */
function useWhere(): { tab: MemberTab | 'home' | undefined; memberId: string | undefined } {
  const { pathname } = useLocation();
  const match = useMatch('/members/:id/:tab/*');
  if (pathname === '/') {
    return { tab: 'home', memberId: undefined };
  }
  const tab = MEMBER_TABS.find((t) => t === match?.params.tab);
  const memberId = match?.params.id;
  return { tab, memberId: memberId === CURRENT_MEMBER ? undefined : memberId };
}

/** The frame around every signed-in page. */
export function AppLayout() {
  return (
    <MembersProvider>
      <Shell />
    </MembersProvider>
  );
}

/** The pages in the cog menu: about the household or the server, not a person. */
const COG_PAGES = ['/settings', '/import-export', '/updates'];

/** What a visit to this page counts as. Moving between family members isn't a new visit. */
const PAGE_FEATURES = {
  home: 'page.home',
  summary: 'page.summary',
  documents: 'page.documents',
  logs: 'page.labs-and-logs',
  'care-team': 'page.care-team',
} as const;

function Shell() {
  const medplum = useMedplum();
  useEffect(() => {
    // Links the person's records in all their households, and finishes a hand-over to them.
    loadMyHouseholds(medplum).catch(() => undefined);
  }, [medplum]);
  useEffect(
    () => () => {
      // Signed out, or another household was opened.
      forgetKept(medplum);
    },
    [medplum],
  );
  useKeepFresh();
  const { pathname } = useLocation();
  const { tab } = useWhere();
  useUsageCounting(
    tab ? PAGE_FEATURES[tab] : COG_PAGES.includes(pathname) ? 'page.settings' : undefined,
  );
  const mobile = useMediaQuery('(max-width: 48em)');
  return (
    <AppShell
      layout="alt"
      header={{ height: 64 }}
      navbar={{ width: 240, breakpoint: 'sm', collapsed: { mobile: true } }}
      footer={{ height: 72, collapsed: !mobile }}
      padding={{ base: 'lg', sm: 'xl' }}
    >
      <AppShell.Header bg={surfaces.page}>
        <Group h="100%" px={{ base: 'lg', sm: 'xl' }} justify="space-between" wrap="nowrap">
          {/* Settings is about the household, not a person. The box keeps the menu on the right. */}
          {tab ? <MemberSwitcher /> : <Box />}
          <SettingsMenu />
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="lg" bg={surfaces.page}>
        <Brand />
        <Stack gap={4} mt="xl">
          {SECTIONS.map((s) => (
            <SectionNavLink key={s.tab} section={s} />
          ))}
        </Stack>
      </AppShell.Navbar>
      <AppShell.Main>
        <Container size={1200} p={0}>
          <UpdatedNotice />
          <Outlet />
        </Container>
      </AppShell.Main>
      <AppShell.Footer bg={surfaces.card}>
        <Group h="100%" grow gap={0} wrap="nowrap">
          {SECTIONS.map((s) => (
            <TabBarButton key={s.tab} section={s} />
          ))}
        </Group>
      </AppShell.Footer>
    </AppShell>
  );
}

function Brand() {
  return (
    <Anchor component={Link} to="/" underline="never" aria-label="Boshi Health, Home">
      <Group gap="sm" wrap="nowrap">
        <Logo size={44} />
        <Text ff="heading" fw={600} fz="xl" c="plum.9" lh={1.1}>
          Boshi Health
        </Text>
      </Group>
    </Anchor>
  );
}

/** Where a section's link goes: Home, or that tab for the member being looked at. */
function useSectionLink(section: Section): { to: string; active: boolean } {
  const where = useWhere();
  const { currentMemberId } = useMembers();
  if (section.tab === 'home') {
    return { to: '/', active: where.tab === 'home' };
  }
  return {
    to: memberTabPath(section.tab, where.memberId ?? currentMemberId),
    active: where.tab === section.tab,
  };
}

function SectionNavLink({ section }: { section: Section }) {
  const { to, active } = useSectionLink(section);
  const Icon = section.icon;
  return (
    <NavLink
      component={Link}
      to={to}
      label={section.label}
      leftSection={<Icon size={20} stroke={1.75} />}
      active={active}
      variant="light"
      fw={600}
      style={{ borderRadius: 'var(--mantine-radius-xl)' }}
    />
  );
}

function TabBarButton({ section }: { section: Section }) {
  const { to, active } = useSectionLink(section);
  const Icon = section.icon;
  return (
    <UnstyledButton
      component={Link}
      to={to}
      aria-current={active ? 'page' : undefined}
      h="100%"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
      }}
      c={active ? 'plum.7' : 'dark.6'}
    >
      <Icon size={22} stroke={active ? 2.25 : 1.75} />
      {/* A little smaller on the narrowest phones, so the longest name stays on one line. */}
      <Text
        fz="clamp(0.625rem, 3.2vw, 0.75rem)"
        fw={600}
        c="inherit"
        style={{ whiteSpace: 'nowrap' }}
      >
        {section.label}
      </Text>
    </UnstyledButton>
  );
}

/**
 * Who the page is about. On Home it reads "All family"; picking someone opens their Summary.
 * On a member tab it lists members only, and switching keeps you on the same tab.
 */
function MemberSwitcher() {
  const navigate = useNavigate();
  const where = useWhere();
  const { members } = useMembers();
  const onMemberTab = where.tab !== undefined && where.tab !== 'home';
  const selected = onMemberTab ? members?.find((m) => m.id === where.memberId) : undefined;
  const label = selected
    ? memberDisplayName(selected)
    : where.tab === 'home'
      ? 'All family'
      : 'Choose someone';

  return (
    <Menu position="bottom-start" width={260} radius="lg" shadow="sm">
      <Menu.Target>
        <UnstyledButton
          aria-label={`Showing ${label}. Change who you're looking at`}
          px="sm"
          py={6}
          style={{
            border: `1px solid ${surfaces.border}`,
            borderRadius: 'var(--mantine-radius-xl)',
            background: surfaces.card,
            minWidth: 0,
          }}
        >
          <Group gap="sm" wrap="nowrap">
            <Avatar size={28} radius="xl" color="plum">
              {selected ? memberDisplayName(selected).charAt(0) : <IconUsers size={16} />}
            </Avatar>
            <Text size="sm" fw={600} truncate maw={180}>
              {label}
            </Text>
            <IconChevronDown size={16} />
          </Group>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Show health for</Menu.Label>
        {!onMemberTab && (
          <Menu.Item
            leftSection={<IconUsers size={16} />}
            rightSection={where.tab === 'home' ? <IconCheck size={16} /> : undefined}
            onClick={() => void navigate('/')}
          >
            All family
          </Menu.Item>
        )}
        {members?.map((m) => (
          <Menu.Item
            key={m.id}
            leftSection={
              <Avatar size={22} radius="xl" color="plum">
                {memberDisplayName(m).charAt(0)}
              </Avatar>
            }
            rightSection={m.id === selected?.id ? <IconCheck size={16} /> : undefined}
            onClick={() =>
              void navigate(
                memberTabPath(where.tab && where.tab !== 'home' ? where.tab : 'summary', m.id),
              )
            }
          >
            {memberDisplayName(m)}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

function SettingsMenu() {
  const medplum = useMedplum();
  const navigate = useNavigate();
  // Offered to anyone this device knows is in more than one household.
  const [switching, setSwitching] = useState(false);
  const several = knownHouseholds(medplum).length > 1;
  // Household admins only.
  const status = useUpdateStatus();
  const update = status?.newer !== undefined;
  const version = status?.current ?? BOSHI_WEB_VERSION;
  const updateText = status?.newer
    ? `Version ${status.newer.version} is available`
    : status?.enabled && status.checkedAt
      ? `Up to date (${version})`
      : `Version ${version}`;
  return (
    <>
      <Menu position="bottom-end" width={220} radius="lg" shadow="sm">
        {/* The dot sits on the round button's edge, for a newer Boshi (see Updates). */}
        <Indicator disabled={!update} size={12} offset={5} withBorder>
          <Menu.Target>
            <ActionIcon
              variant="default"
              size={40}
              radius="xl"
              aria-label={`Settings and sign out${update ? '. An update is available' : ''}`}
            >
              <IconSettings size={20} />
            </ActionIcon>
          </Menu.Target>
        </Indicator>
        <Menu.Dropdown>
          <Box px="sm" py={6}>
            <Text size="xs" c="dimmed" truncate>
              {medplum.getProject()?.name}
            </Text>
          </Box>
          {several && (
            <Menu.Item
              leftSection={<IconArrowsExchange size={16} />}
              onClick={() => {
                setSwitching(true);
              }}
            >
              Switch household
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<IconSettings size={16} />}
            onClick={() => void navigate('/settings')}
          >
            Settings
          </Menu.Item>
          <Menu.Item
            leftSection={<IconArrowsUpDown size={16} />}
            onClick={() => void navigate('/import-export')}
          >
            Import & Export
          </Menu.Item>
          <Menu.Item
            leftSection={<IconRefresh size={16} />}
            onClick={() => void navigate('/updates')}
          >
            Updates{' '}
            <Text size="xs" c={update ? 'plum.7' : 'dimmed'}>
              {updateText}
            </Text>
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item
            leftSection={<IconLogout size={16} />}
            onClick={() => {
              // Without an answer from the server, at least this device forgets the session.
              medplum.signOut().catch(() => {
                medplum.clear();
              });
              void navigate('/');
            }}
          >
            Sign out
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <SwitchHouseholdModal
        opened={switching}
        onClose={() => {
          setSwitching(false);
        }}
      />
    </>
  );
}
