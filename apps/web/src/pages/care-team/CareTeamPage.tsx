import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  Loader,
  Menu,
  Paper,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Patient, Reference } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import {
  IconDirections,
  IconDots,
  IconMapPin,
  IconPhone,
  IconStethoscope,
  IconUserPlus,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../../components/keep-fresh.ts';
import { recall, startKeeping } from '../../components/kept.ts';
import { Modal } from '../../components/Popup.tsx';
import {
  alsoSeesLabel,
  byName,
  careTeamPractitionerIds,
  everyProvider,
  familyCareTeam,
  hasFamilyDetails,
  isAmong,
  MANUAL_SOURCE,
  membersSeeing,
  phoneHref,
  practitionerIds,
  providersFromRecords,
  type Provider,
} from '../../care-team/providers.ts';
import {
  addToCareTeam,
  loadCareTeams,
  removeFromCareTeam,
  removeFromHousehold,
  type CareTeamData,
} from '../../care-team/save.ts';
import {
  canChooseMapApp,
  CHOOSABLE_MAP_APPS,
  currentMapsPlatform,
  directionsHref,
  MAP_APP_LABELS,
  mapAppFor,
  opensInNewTab,
  readMapApp,
  storeMapApp,
  type MapApp,
  type MapsPlatform,
} from '../../care-team/maps.ts';
import { ConfirmRemoveModal } from '../../components/ConfirmRemoveModal.tsx';
import { PageHeader } from '../../components/PageHeader.tsx';
import { describeSource } from '../../member/records.ts';
import { memberDisplayName } from '../../household.ts';
import { useCurrentMember } from '../../members/MemberRoute.tsx';
import { useMembers } from '../../members/MembersContext.tsx';
import { surfaces } from '../../theme.ts';
import { ProviderFormModal } from './ProviderFormModal.tsx';

const firstNameOf = (patient: Patient) =>
  patient.name?.[0]?.given?.[0] ?? memberDisplayName(patient);

const keptAs = (memberId: string) => `care team ${memberId}`;

interface PageData extends CareTeamData {
  memberId: string;
  /** Doctors named in this member's own records. */
  named: (Reference | undefined)[];
}

/** Everything about this member's doctors, plus the doctors their records mention. */
async function loadPage(
  medplum: ReturnType<typeof useMedplum>,
  memberId: string,
): Promise<PageData> {
  const byPatient = { patient: `Patient/${memberId}`, _count: '500' };
  const opts = { cache: 'no-cache' as const };
  const [data, vaccines, documents] = await Promise.all([
    loadCareTeams(medplum),
    medplum.searchResources('Immunization', byPatient, opts).catch(() => []),
    medplum.searchResources('DocumentReference', byPatient, opts).catch(() => []),
  ]);
  const portalTeams = data.careTeams.filter(
    (t) =>
      t.subject?.reference === `Patient/${memberId}` &&
      t !== familyCareTeam(data.careTeams, memberId),
  );
  const named = [
    ...vaccines.flatMap((v) => (v.performer ?? []).map((p) => p.actor)),
    ...documents.flatMap((d) => d.author ?? []),
    ...portalTeams.flatMap((t) => (t.participant ?? []).map((p) => p.member)),
  ];
  return { ...data, memberId, named };
}

type Dialog =
  | { kind: 'add' }
  | { kind: 'edit'; provider: Provider }
  | { kind: 'existing' }
  | { kind: 'remove'; provider: Provider }
  | { kind: 'removeHousehold'; provider: Provider };

/** One member's doctors, dentists and therapists, with ways to call them or get directions. */
export function CareTeamPage() {
  const medplum = useMedplum();
  const member = useCurrentMember();
  const { members = [] } = useMembers();
  const memberId = member.id ?? '';
  const firstName = firstNameOf(member);
  const [data, setData] = useState<PageData>();
  const [error, setError] = useState<string>();
  const [refreshKey, setRefreshKey] = useState(0);
  const freshKey = useFreshKey();
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [alsoFromHousehold, setAlsoFromHousehold] = useState(false);
  const [platform] = useState(currentMapsPlatform);
  const [savedMapApp, setSavedMapApp] = useState(readMapApp);
  // Set while asking which map app to use; `address` is set when Directions was tapped.
  const [choosingMaps, setChoosingMaps] = useState<{ address?: string | undefined }>();
  const mapApp = mapAppFor(platform, savedMapApp);
  const chooseMapApp = (app: MapApp) => {
    storeMapApp(app);
    setSavedMapApp(app);
    setChoosingMaps(undefined);
  };

  useEffect(() => {
    let cancelled = false;
    const keep = startKeeping<PageData>(medplum, keptAs(memberId));
    loadPage(medplum, memberId)
      .then((result) => {
        keep(result);
        if (!cancelled) {
          setData(result);
          setError(undefined);
        }
      })
      .catch(() => {
        if (!cancelled && !recall(medplum, keptAs(memberId))) {
          setError(
            `We couldn't load ${firstName}'s care team. Check your connection and try again.`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, memberId, firstName, refreshKey, freshKey]);

  const reload = () => {
    setDialog(undefined);
    setRefreshKey((k) => k + 1);
  };

  const ready = data?.memberId === memberId ? data : recall<PageData>(medplum, keptAs(memberId));
  const team = ready ? familyCareTeam(ready.careTeams, memberId) : undefined;
  const onTeam = careTeamPractitionerIds(team);
  const everyone = ready ? everyProvider(ready.directory).sort(byName) : [];
  const providers = everyone.filter((p) => isAmong(p, onTeam));
  const others = everyone.filter((p) => !isAmong(p, onTeam));
  const suggested = ready
    ? providersFromRecords(ready.named, ready.directory, onTeam, ready.records.roles)
    : [];
  const seenBy = (provider: Provider) =>
    ready
      ? [...membersSeeing(practitionerIds(provider), ready.careTeams, ready.records.roles)]
      : [];
  /** Whose care team the family put them on. A portal's own care teams aren't the family's to edit. */
  const chosenFor = (provider: Provider) =>
    ready
      ? [
          ...membersSeeing(
            practitionerIds(provider),
            ready.careTeams.filter((t) => t.meta?.source === MANUAL_SOURCE),
            ready.records.roles,
          ),
        ]
      : [];
  /** First names of the other members who still see this provider. */
  const othersSeeing = (provider: Provider) => {
    const ids = seenBy(provider).filter((id) => id !== memberId);
    const names = members.filter((m) => ids.includes(m.id ?? '')).map(firstNameOf);
    // Someone you can't see may still see them; say so without naming them.
    return names.length < ids.length ? [...names, 'someone else'] : names;
  };

  async function add(provider: Provider) {
    setBusy(true);
    try {
      await addToCareTeam(medplum, member, provider.practitioner, team);
      notifications.show({ message: `Added ${provider.name} to ${firstName}'s care team.` });
      reload();
    } catch {
      notifications.show({ color: 'red', message: "We couldn't add them. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function remove(provider: Provider) {
    if (!team || !ready) {
      return;
    }
    const fromHousehold = alsoFromHousehold && provider.manual;
    setBusy(true);
    try {
      if (fromHousehold) {
        await removeFromHousehold(medplum, provider, ready.careTeams, ready.records.roles);
      } else {
        await removeFromCareTeam(medplum, team, provider);
      }
      notifications.show({
        message: fromHousehold
          ? `Removed ${provider.name} from your family's list.`
          : `Removed ${provider.name} from ${firstName}'s care team.`,
      });
      reload();
    } catch {
      notifications.show({ color: 'red', message: "We couldn't remove them. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  async function removeEverywhere(provider: Provider) {
    if (!ready) {
      return;
    }
    setBusy(true);
    try {
      await removeFromHousehold(medplum, provider, ready.careTeams, ready.records.roles);
      notifications.show({ message: `Removed ${provider.name} from your family's list.` });
      reload();
    } catch {
      notifications.show({ color: 'red', message: "We couldn't remove them. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  const openRemove = (provider: Provider) => {
    setAlsoFromHousehold(false);
    setDialog({ kind: 'remove', provider });
  };

  return (
    <Stack gap="xl">
      <PageHeader
        eyebrow="Providers & clinics"
        title="Care team"
        action={
          <Button
            leftSection={<IconUserPlus size={18} />}
            onClick={() => {
              setDialog({ kind: 'add' });
            }}
            disabled={!ready}
          >
            Add provider
          </Button>
        }
      />

      {error && <Alert color="red">{error}</Alert>}
      {!error && !ready && <Loader />}

      {ready && providers.length === 0 && (
        <Paper withBorder p="xl" bg={surfaces.card}>
          <Stack align="center" gap="sm" ta="center" py="md">
            <ThemeIcon size={56} radius="xl" variant="light" color="plum">
              <IconStethoscope size={30} />
            </ThemeIcon>
            <Text fw={600} size="lg">
              No providers for {firstName} yet
            </Text>
            <Text c="dimmed" maw={440}>
              Add the doctors, dentists and therapists {firstName} sees, so their phone numbers and
              addresses are always close at hand.
            </Text>
          </Stack>
        </Paper>
      )}

      {ready && providers.length > 0 && (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="lg">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              alsoSees={alsoSeesLabel(
                members
                  .filter((m) => m.id !== memberId && seenBy(provider).includes(m.id ?? ''))
                  .map(firstNameOf),
              )}
              firstName={firstName}
              onEdit={() => {
                setDialog({ kind: 'edit', provider });
              }}
              mapsHref={mapApp ? directionsHref(provider.address, mapApp) : undefined}
              mapsNewTab={opensInNewTab(platform)}
              onChooseMaps={() => {
                setChoosingMaps({ address: provider.address });
              }}
              onRemove={() => {
                openRemove(provider);
              }}
              onRemoveHousehold={() => {
                setDialog({ kind: 'removeHousehold', provider });
              }}
            />
          ))}
        </SimpleGrid>
      )}

      {ready && others.length > 0 && (
        <Button
          variant="light"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            setDialog({ kind: 'existing' });
          }}
        >
          Add someone your family already sees
        </Button>
      )}

      {suggested.length > 0 && (
        <Stack gap="sm">
          <Title order={3}>From {firstName}'s records</Title>
          <Text size="sm" c="dimmed">
            These providers are named in {firstName}'s vaccines, documents or portal records.
          </Text>
          {suggested.map((provider) => (
            <Paper key={provider.id} withBorder p="md" bg={surfaces.card}>
              <Group justify="space-between" wrap="nowrap" gap="sm">
                <div style={{ minWidth: 0 }}>
                  <Text fw={600}>{provider.name}</Text>
                  {(provider.specialty ?? provider.clinic) && (
                    <Text size="sm" c="dimmed">
                      {[provider.specialty, provider.clinic].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                </div>
                <Button variant="light" size="xs" loading={busy} onClick={() => void add(provider)}>
                  Add to care team
                </Button>
              </Group>
            </Paper>
          ))}
        </Stack>
      )}

      {ready && providers.some((p) => p.address) && (
        <Text size="xs" c="dimmed">
          {mapApp
            ? `Directions open ${MAP_APP_LABELS[mapApp]}.`
            : 'The first time you tap Directions, choose which map app to use.'}{' '}
          Nothing is sent to a map service until you tap Directions.{' '}
          {canChooseMapApp(platform) && (
            <Anchor
              component="button"
              size="xs"
              onClick={() => {
                setChoosingMaps({});
              }}
            >
              Change map app
            </Anchor>
          )}
        </Text>
      )}
      {choosingMaps && (
        <MapAppChooser
          address={choosingMaps.address}
          platform={platform}
          current={mapApp}
          onChoose={chooseMapApp}
          onClose={() => {
            setChoosingMaps(undefined);
          }}
        />
      )}

      {ready && (dialog?.kind === 'add' || dialog?.kind === 'edit') && (
        <ProviderFormModal
          member={member}
          members={members}
          records={ready.records}
          careTeams={ready.careTeams}
          provider={dialog.kind === 'edit' ? dialog.provider : undefined}
          seenBy={dialog.kind === 'edit' ? chosenFor(dialog.provider) : undefined}
          onClose={() => {
            setDialog(undefined);
          }}
          onSaved={reload}
        />
      )}
      {dialog?.kind === 'existing' && (
        <AddExistingModal
          firstName={firstName}
          providers={others}
          busy={busy}
          onClose={() => {
            setDialog(undefined);
          }}
          onAdd={(p) => void add(p)}
        />
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmRemoveModal
          title={`Remove ${dialog.provider.name}?`}
          busy={busy}
          onConfirm={() => void remove(dialog.provider)}
          onClose={() => {
            setDialog(undefined);
          }}
        >
          <Text size="sm">
            They'll come off {firstName}'s care team.{' '}
            {alsoFromHousehold
              ? "Their details will be removed from your family's list too."
              : "Their details stay in your family's list, so you can add them back any time."}
          </Text>
          {dialog.provider.manual && othersSeeing(dialog.provider).length === 0 && (
            <Checkbox
              label="Also remove them from your family's list"
              description="No one else in your family sees them."
              checked={alsoFromHousehold}
              onChange={(e) => {
                setAlsoFromHousehold(e.currentTarget.checked);
              }}
            />
          )}
        </ConfirmRemoveModal>
      )}
      {dialog?.kind === 'removeHousehold' &&
        (othersSeeing(dialog.provider).length > 0 ? (
          <Modal
            opened
            centered
            onClose={() => {
              setDialog(undefined);
            }}
            title={`${dialog.provider.name} is still on a care team`}
          >
            <Stack>
              <Text size="sm">
                {listNames(othersSeeing(dialog.provider))} still{' '}
                {othersSeeing(dialog.provider).length === 1 ? 'sees' : 'see'} them. Take them off
                those care teams first (on each person's Care team tab), then you can remove them
                from your family's list.
              </Text>
              <Group justify="space-between">
                <Button
                  variant="subtle"
                  color="red"
                  onClick={() => {
                    openRemove(dialog.provider);
                  }}
                >
                  Remove from {firstName}'s care team
                </Button>
                <Button
                  variant="default"
                  onClick={() => {
                    setDialog(undefined);
                  }}
                >
                  OK
                </Button>
              </Group>
            </Stack>
          </Modal>
        ) : (
          <ConfirmRemoveModal
            title={`Remove ${dialog.provider.name} from your family's list?`}
            busy={busy}
            onConfirm={() => void removeEverywhere(dialog.provider)}
            onClose={() => {
              setDialog(undefined);
            }}
          >
            {`They'll come off ${firstName}'s care team and out of your family's list of providers. Appointments and documents that name them keep the name.`}
          </ConfirmRemoveModal>
        ))}
    </Stack>
  );
}

function ProviderCard({
  provider,
  alsoSees,
  firstName,
  mapsHref: maps,
  mapsNewTab,
  onChooseMaps,
  onEdit,
  onRemove,
  onRemoveHousehold,
}: {
  provider: Provider;
  alsoSees: string | undefined;
  firstName: string;
  mapsHref: string | undefined;
  /** A web map opens in a new tab; a phone's map app is opened by the link itself. */
  mapsNewTab: boolean;
  /** Ask which map app to use (when none is chosen yet). */
  onChooseMaps: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onRemoveHousehold: () => void;
}) {
  const tel = phoneHref(provider.phone);
  const source = provider.manual ? undefined : describeSource(provider.practitioner.meta?.source);
  return (
    <Card bg={surfaces.card}>
      <Stack gap="sm" h="100%">
        <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
          <div style={{ minWidth: 0 }}>
            <Text fw={700} size="lg" lh={1.3} style={{ overflowWrap: 'anywhere' }}>
              {provider.name}
            </Text>
            {(provider.specialty ?? provider.clinic) && (
              <Text size="sm" c="dimmed">
                {[provider.specialty, provider.clinic].filter(Boolean).join(' · ')}
              </Text>
            )}
          </div>
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" aria-label={`More for ${provider.name}`}>
                <IconDots size={18} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={onEdit}>Edit details</Menu.Item>
              <Menu.Item color="red" onClick={onRemove}>
                Remove from {firstName}'s care team
              </Menu.Item>
              {provider.manual && (
                <Menu.Item color="red" onClick={onRemoveHousehold}>
                  Remove from your family's list
                </Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        </Group>
        {alsoSees && (
          <Badge color="shiso" tt="none" size="md" style={{ alignSelf: 'flex-start' }}>
            {alsoSees}
          </Badge>
        )}
        <Stack gap={6}>
          {provider.address && (
            <Group gap="xs" wrap="nowrap" align="flex-start">
              <IconMapPin size={16} style={{ flexShrink: 0, marginTop: 3 }} />
              <Text size="sm">{provider.address}</Text>
            </Group>
          )}
          {provider.phone && (
            <Group gap="xs" wrap="nowrap">
              <IconPhone size={16} style={{ flexShrink: 0 }} />
              <Text size="sm">{provider.phone}</Text>
            </Group>
          )}
          {source && (
            <Text size="xs" c="dimmed">
              {source}
              {hasFamilyDetails(provider) && ', with details from your family'}
            </Text>
          )}
        </Stack>
        {(tel ?? provider.address) && (
          <>
            <Divider mt="auto" />
            <Group gap="xs">
              {tel && (
                <Button
                  component="a"
                  href={tel}
                  variant="light"
                  size="xs"
                  radius="xl"
                  leftSection={<IconPhone size={14} />}
                  aria-label={`Call ${provider.name}`}
                >
                  Call
                </Button>
              )}
              {maps && (
                <Button
                  component="a"
                  href={maps}
                  {...(mapsNewTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  variant="light"
                  size="xs"
                  radius="xl"
                  leftSection={<IconDirections size={14} />}
                  aria-label={`Directions to ${provider.name}`}
                >
                  Directions
                </Button>
              )}
              {!maps && provider.address && (
                <Button
                  variant="light"
                  size="xs"
                  radius="xl"
                  leftSection={<IconDirections size={14} />}
                  aria-label={`Directions to ${provider.name}`}
                  onClick={onChooseMaps}
                >
                  Directions
                </Button>
              )}
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
}

/** "Open directions in…": Apple Maps or Google Maps, remembered on this device. */
function MapAppChooser({
  address,
  platform,
  current,
  onChoose,
  onClose,
}: {
  /** Set when Directions was tapped: each choice then opens the directions too. */
  address: string | undefined;
  platform: MapsPlatform;
  current: MapApp | undefined;
  onChoose: (app: MapApp) => void;
  onClose: () => void;
}) {
  const newTab = opensInNewTab(platform);
  return (
    <Modal opened onClose={onClose} title="Open directions in…" centered>
      <Stack gap="sm">
        {CHOOSABLE_MAP_APPS.map((app) => {
          const href = directionsHref(address, app);
          const label = MAP_APP_LABELS[app];
          const variant = app === current ? 'filled' : 'light';
          return href ? (
            <Button
              key={app}
              component="a"
              href={href}
              {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              variant={variant}
              onClick={() => {
                onChoose(app);
              }}
            >
              {label}
            </Button>
          ) : (
            <Button
              key={app}
              variant={variant}
              onClick={() => {
                onChoose(app);
              }}
            >
              {label}
            </Button>
          );
        })}
        <Text size="xs" c="dimmed">
          This device will remember your choice. You can change it with "Change map app" under the
          providers.
        </Text>
      </Stack>
    </Modal>
  );
}

function AddExistingModal({
  firstName,
  providers,
  busy,
  onClose,
  onAdd,
}: {
  firstName: string;
  providers: Provider[];
  busy: boolean;
  onClose: () => void;
  onAdd: (provider: Provider) => void;
}) {
  const [picked, setPicked] = useState('');
  const provider = providers.find((p) => p.id === picked);
  return (
    <Modal opened onClose={onClose} title={`Add to ${firstName}'s care team`}>
      <Stack>
        <NativeSelect
          label="Provider"
          data={[
            { value: '', label: 'Choose someone…', disabled: true },
            ...providers.map((p) => ({
              value: p.id,
              label: [p.name, p.specialty].filter(Boolean).join(' · '),
            })),
          ]}
          value={picked}
          onChange={(e) => {
            setPicked(e.currentTarget.value);
          }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!provider}
            loading={busy}
            onClick={() => {
              if (provider) {
                onAdd(provider);
              }
            }}
          >
            Add
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** "Kenji", "Kenji and Mei", "Kenji, Mei and someone else" */
function listNames(names: string[]): string {
  if (names.length <= 1) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}
