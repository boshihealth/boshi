import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Loader,
  Modal,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useMedplum } from '@medplum/react-hooks';
import type { Patient } from '@medplum/fhirtypes';
import { useEffect, useState } from 'react';
import { InviteForm } from '../../people/InviteForm.tsx';
import { InviteLinkPanel } from '../../people/InviteLinkPanel.tsx';
import {
  describeSharing,
  firstNameOf,
  getPasswordLink,
  loadPeople,
  removeAccess,
  saveAccess,
  whyCannotChangeAdmin,
  whyCannotRemove,
  type InviteLink,
  type PeopleData,
  type Person,
} from '../../people/people.ts';
import { SharingFields } from '../../people/SharingFields.tsx';
import type { Sharing } from '../../people/sharing.ts';

type Dialog =
  | { kind: 'invite' }
  | { kind: 'link'; link: InviteLink; name: string; purpose: 'invite' | 'reset' }
  | { kind: 'manage'; person: Person }
  | { kind: 'remove'; person: Person };

/** Who can sign in to the household, and which members each person sees (PRD Key Logic 3). */
export function PeopleSettings() {
  const medplum = useMedplum();
  const isAdmin = medplum.isProjectAdmin();
  const [data, setData] = useState<PeopleData>();
  const [loadError, setLoadError] = useState<string>();
  const [dialog, setDialog] = useState<Dialog>();
  const [refreshKey, setRefreshKey] = useState(0);
  const phone = useMediaQuery('(max-width: 36em)');

  useEffect(() => {
    if (!isAdmin) {
      return;
    }
    let cancelled = false;
    loadPeople(medplum)
      .then((loaded) => {
        if (!cancelled) {
          setData(loaded);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Could not load the people list.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, isAdmin, refreshKey]);

  const close = () => {
    setDialog(undefined);
  };
  const reload = () => {
    setRefreshKey((k) => k + 1);
  };

  if (!isAdmin) {
    return (
      <Stack gap="xs">
        <Title order={3}>People</Title>
        <Text c="dimmed">Only household admins can invite people or choose who sees what.</Text>
      </Stack>
    );
  }

  return (
    <Stack>
      <div>
        <Title order={3}>People</Title>
        <Text c="dimmed">Who can sign in, and which family members they see.</Text>
      </div>
      {loadError && <Alert color="red">{loadError}</Alert>}
      {!data && !loadError && <Loader />}
      {data && (
        <>
          <Stack gap="sm">
            {data.people.map((person) => (
              <PersonCard
                key={person.membership.id}
                person={person}
                patients={data.patients}
                canManage={canManage(person, data.people)}
                onManage={() => {
                  setDialog({ kind: 'manage', person });
                }}
                onLink={(link) => {
                  setDialog({ kind: 'link', link, name: firstNameOf(person), purpose: 'invite' });
                }}
              />
            ))}
          </Stack>
          <Group>
            <Button
              onClick={() => {
                setDialog({ kind: 'invite' });
              }}
            >
              Invite someone
            </Button>
          </Group>
        </>
      )}

      <Modal opened={!!dialog} onClose={close} fullScreen={phone} title={dialogTitle(dialog)}>
        {data && dialog?.kind === 'invite' && (
          <InviteForm
            patients={data.patients}
            takenPatientIds={data.people.flatMap((p) => (p.patientId ? [p.patientId] : []))}
            policies={data.policies}
            onCancel={close}
            onInvited={(link, name) => {
              reload();
              setDialog({ kind: 'link', link, name, purpose: 'invite' });
            }}
          />
        )}
        {dialog?.kind === 'link' && (
          <InviteLinkPanel
            link={dialog.link}
            name={dialog.name}
            purpose={dialog.purpose}
            onDone={close}
          />
        )}
        {data && dialog?.kind === 'manage' && (
          <ManagePerson
            person={dialog.person}
            data={data}
            onSaved={() => {
              reload();
              close();
            }}
            onLink={(link) => {
              setDialog({
                kind: 'link',
                link,
                name: firstNameOf(dialog.person),
                purpose: dialog.person.pending ? 'invite' : 'reset',
              });
            }}
            onRemove={() => {
              setDialog({ kind: 'remove', person: dialog.person });
            }}
          />
        )}
        {dialog?.kind === 'remove' && (
          <ConfirmRemove
            person={dialog.person}
            householdName={medplum.getProject()?.name ?? 'this household'}
            onCancel={close}
            onRemoved={() => {
              reload();
              close();
            }}
          />
        )}
      </Modal>
    </Stack>
  );
}

function dialogTitle(dialog: Dialog | undefined): string {
  switch (dialog?.kind) {
    case 'invite':
      return 'Invite someone';
    case 'link':
      return `Send ${dialog.name} this link`;
    case 'manage':
      return dialog.person.name;
    case 'remove':
      return `Remove ${firstNameOf(dialog.person)}’s access?`;
    default:
      return '';
  }
}

/** Whether there is anything an admin can change for this person. */
function canManage(person: Person, people: readonly Person[]): boolean {
  return (
    !whyCannotRemove(person, people) ||
    !whyCannotChangeAdmin(person, people) ||
    person.householdLogin ||
    !person.admin
  );
}

/** Runs an action that ends in a link, showing failures as a notification. */
function useLinkAction(person: Person, onLink: (link: InviteLink) => void) {
  const medplum = useMedplum();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      onLink(await getPasswordLink(medplum, person.membership, person.email));
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : "Couldn't make a link.",
      });
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

interface PersonCardProps {
  person: Person;
  patients: readonly Patient[];
  canManage: boolean;
  onManage: () => void;
  onLink: (link: InviteLink) => void;
}

function PersonCard({ person, patients, canManage, onManage, onLink }: PersonCardProps) {
  const link = useLinkAction(person, onLink);
  return (
    <Card withBorder>
      <Stack gap="xs">
        <Group wrap="nowrap" align="flex-start">
          <Avatar color="grape" radius="xl">
            {person.name.charAt(0)}
          </Avatar>
          <div style={{ minWidth: 0, flex: 1 }}>
            <Text fw={600} truncate>
              {person.name}
              {person.isYou && (
                <Text span c="dimmed" fw={400}>
                  {' '}
                  (you)
                </Text>
              )}
            </Text>
            {person.email && (
              <Text size="sm" c="dimmed" truncate>
                {person.email}
              </Text>
            )}
          </div>
        </Group>
        <Group gap="xs">
          {person.admin && <Badge variant="light">Admin</Badge>}
          {person.pending && (
            <Badge variant="light" color="yellow">
              Hasn’t joined yet
            </Badge>
          )}
          <Text size="sm">{describeSharing(person, patients)}</Text>
        </Group>
        {(person.pending || canManage) && (
          <Group gap="xs">
            {person.pending && (
              <Button size="xs" loading={link.busy} onClick={() => void link.run()}>
                Get invite link
              </Button>
            )}
            {canManage && (
              <Button size="xs" variant="default" onClick={onManage}>
                Manage
              </Button>
            )}
          </Group>
        )}
      </Stack>
    </Card>
  );
}

interface ManagePersonProps {
  person: Person;
  data: PeopleData;
  onSaved: () => void;
  onLink: (link: InviteLink) => void;
  onRemove: () => void;
}

function ManagePerson({ person, data, onSaved, onLink, onRemove }: ManagePersonProps) {
  const medplum = useMedplum();
  const firstName = firstNameOf(person);
  const [admin, setAdmin] = useState(person.admin);
  const [sharing, setSharing] = useState<Sharing>(person.sharing ?? { kind: 'everyone' });
  const [saving, setSaving] = useState(false);
  const link = useLinkAction(person, onLink);
  const adminLocked = whyCannotChangeAdmin(person, data.people);
  const removeLocked = whyCannotRemove(person, data.people);
  const changed =
    admin !== person.admin || JSON.stringify(sharing) !== JSON.stringify(person.sharing);

  async function save() {
    setSaving(true);
    try {
      await saveAccess(medplum, person, sharing, admin, data.policies);
      notifications.show({
        message: `Saved. It applies from the next time ${firstName} opens Boshi.`,
      });
      onSaved();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : "Couldn't save.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack>
      <Switch
        label="Admin"
        description={adminLocked ?? 'Admins can invite people and choose who sees what.'}
        checked={admin}
        disabled={!!adminLocked}
        onChange={(e) => {
          setAdmin(e.currentTarget.checked);
        }}
      />
      {admin ? (
        <Text size="sm" c="dimmed">
          Admins see everyone in the family, because they can change who sees what.
        </Text>
      ) : (
        <>
          {!person.sharing && (
            <Alert color="yellow">
              {firstName}’s access was set up outside Boshi. Saving here replaces it.
            </Alert>
          )}
          <SharingFields
            patients={data.patients}
            value={sharing}
            onChange={setSharing}
            ownPatientId={person.patientId}
            name={firstName}
          />
        </>
      )}
      <Group justify="flex-end">
        <Button loading={saving} disabled={!changed} onClick={() => void save()}>
          Save
        </Button>
      </Group>

      {person.householdLogin && (
        <>
          <Divider />
          <Text size="sm">
            {person.pending
              ? `${firstName} hasn’t chosen a password yet. Get the invite link to send it again.`
              : `If ${firstName} forgot their password, make a link for choosing a new one. It works for 1 hour.`}
          </Text>
          <Group>
            <Button variant="light" loading={link.busy} onClick={() => void link.run()}>
              {person.pending ? 'Get invite link' : 'Make a new-password link'}
            </Button>
          </Group>
        </>
      )}

      <Divider />
      <Stack gap="xs">
        <Text size="sm" c="dimmed">
          {removeLocked ?? `${firstName} will no longer be able to sign in.`}
        </Text>
        <Group>
          <Button color="red" variant="light" disabled={!!removeLocked} onClick={onRemove}>
            Remove access
          </Button>
        </Group>
      </Stack>
    </Stack>
  );
}

interface ConfirmRemoveProps {
  person: Person;
  householdName: string;
  onCancel: () => void;
  onRemoved: () => void;
}

function ConfirmRemove({ person, householdName, onCancel, onRemoved }: ConfirmRemoveProps) {
  const medplum = useMedplum();
  const [busy, setBusy] = useState(false);

  async function remove() {
    setBusy(true);
    try {
      await removeAccess(medplum, person);
      notifications.show({ message: `${person.name} can no longer sign in.` });
      onRemoved();
    } catch (err) {
      notifications.show({
        color: 'red',
        message: err instanceof Error ? err.message : "Couldn't remove access.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack>
      <Text>
        {person.name} won’t be able to sign in to {householdName} any more. Their health records
        stay in the family, and you can invite them again later.
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button color="red" loading={busy} onClick={() => void remove()}>
          Remove access
        </Button>
      </Group>
    </Stack>
  );
}
