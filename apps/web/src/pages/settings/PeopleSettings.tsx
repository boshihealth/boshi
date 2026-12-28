import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Loader,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { getDisplayString } from '@medplum/core';
import { useMedplum, useMedplumProfile } from '@medplum/react-hooks';
import type { Patient } from '@medplum/fhirtypes';
import { useEffect, useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { householdNames } from '../../households/linked.ts';
import { loadMyEmail } from '../../households/open-with-password.ts';
import { InviteForm, type InviteOutcome } from '../../people/InviteForm.tsx';
import { InviteLinkPanel } from '../../people/InviteLinkPanel.tsx';
import {
  describeInvite,
  describeSharing,
  firstNameOf,
  loadPeople,
  needsThisIsMe,
  removeAccess,
  resendInvite,
  resetPassword,
  saveAccess,
  whyCannotChangeAdmin,
  whyCannotRemove,
  type InviteLink,
  type PeopleData,
  type Person,
} from '../../people/people.ts';
import { SharingFields } from '../../people/SharingFields.tsx';
import type { Sharing } from '../../people/sharing.ts';
import { ChangeTheirEmail, MyLoginButtons } from './LoginForms.tsx';
import { ThisIsMe } from './ThisIsMe.tsx';
import { countUse } from '../../settings/usage.ts';

type Dialog =
  | { kind: 'invite' }
  | {
      kind: 'link';
      link: InviteLink;
      name: string;
      purpose: 'invite' | 'reset';
      replaced?: boolean;
      outcome?: InviteOutcome;
    }
  | { kind: 'existing'; outcome: InviteOutcome }
  | { kind: 'pending-elsewhere'; outcome: InviteOutcome }
  | { kind: 'reset'; person: Person }
  | { kind: 'manage'; person: Person }
  | { kind: 'email'; person: Person }
  | { kind: 'remove'; person: Person };

/**
 * Users: who can sign in to the household, and which members each sees (PRD Key Logic 3). Admins
 * manage everyone; anyone else sees only their own login here.
 */
export function PeopleSettings() {
  const medplum = useMedplum();
  const isAdmin = medplum.isProjectAdmin();
  const [data, setData] = useState<PeopleData>();
  const [loadError, setLoadError] = useState<string>();
  const [dialog, setDialog] = useState<Dialog>();
  const [refreshKey, setRefreshKey] = useState(0);
  const phone = useMediaQuery('(max-width: 36em)');
  // The dialog stays open while a change is being saved.
  const [busy, setBusy] = useState(false);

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
          setLoadError(err instanceof Error ? err.message : 'Could not load the list of users.');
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
    return <OnlyMe />;
  }

  return (
    <Stack>
      <div>
        <Title order={3}>Users</Title>
        <Text c="dimmed">Who can sign in, and which family members they see.</Text>
      </div>
      {loadError && <Alert color="red">{loadError}</Alert>}
      {data?.loginsError && (
        <Alert color="yellow" title="Can’t check invites right now">
          {data.loginsError}
        </Alert>
      )}
      {!data && !loadError && <Loader />}
      {data && (
        <>
          {needsThisIsMe(medplum) && (
            <ThisIsMe
              patients={data.patients.filter(
                (p) => !data.people.some((person) => person.patientId === p.id),
              )}
              onLinked={reload}
            />
          )}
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
                onLoginChanged={reload}
                onLink={(link) => {
                  reload();
                  setDialog({
                    kind: 'link',
                    link,
                    name: firstNameOf(person),
                    purpose: 'invite',
                    replaced: true,
                  });
                }}
                onReset={() => {
                  setDialog({ kind: 'reset', person });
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

      <Modal
        opened={!!dialog}
        onClose={() => {
          if (!busy) {
            close();
          }
        }}
        fullScreen={phone}
        title={dialogTitle(dialog)}
      >
        {data && dialog?.kind === 'invite' && (
          <InviteForm
            patients={data.patients}
            takenPatientIds={data.people.flatMap((p) => (p.patientId ? [p.patientId] : []))}
            policies={data.policies}
            onCancel={close}
            onInvited={(outcome) => {
              reload();
              setDialog(
                outcome.result.kind === 'link'
                  ? {
                      kind: 'link',
                      link: outcome.result.link,
                      name: outcome.firstName,
                      purpose: 'invite',
                      outcome,
                    }
                  : { kind: outcome.result.kind, outcome },
              );
            }}
          />
        )}
        {dialog?.kind === 'link' && (
          <Stack>
            {dialog.outcome && <OtherHouseholdsNote outcome={dialog.outcome} />}
            <InviteLinkPanel
              link={dialog.link}
              name={dialog.name}
              purpose={dialog.purpose}
              replaced={dialog.replaced}
              onDone={close}
            />
          </Stack>
        )}
        {dialog?.kind === 'existing' && (
          <Stack>
            <Text>
              {dialog.outcome.firstName} already has a Boshi Health login on this server, so there’s
              no new link to send. They can sign in with their existing password and they’ll find{' '}
              {medplum.getProject()?.name ?? 'this household'} there.
            </Text>
            <OtherHouseholdsNote outcome={dialog.outcome} />
            <Group justify="flex-end">
              <Button onClick={close}>Done</Button>
            </Group>
          </Stack>
        )}
        {dialog?.kind === 'pending-elsewhere' && (
          <Stack>
            <Text>
              {dialog.outcome.firstName} was already invited to another household and hasn’t chosen
              a password yet. The link from that invite works for{' '}
              {medplum.getProject()?.name ?? 'this household'} too.
            </Text>
            <OtherHouseholdsNote outcome={dialog.outcome} />
            <Text size="sm" c="dimmed">
              If they’ve lost it, an admin of the household that invited them can send a new one.
            </Text>
            <Group justify="flex-end">
              <Button onClick={close}>Done</Button>
            </Group>
          </Stack>
        )}
        {dialog?.kind === 'reset' && (
          <ConfirmReset
            person={dialog.person}
            onCancel={close}
            onLink={(link) => {
              setDialog({
                kind: 'link',
                link,
                name: firstNameOf(dialog.person),
                purpose: 'reset',
                replaced: true,
              });
            }}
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
              reload();
              setDialog({
                kind: 'link',
                link,
                name: firstNameOf(dialog.person),
                purpose: 'invite',
                replaced: true,
              });
            }}
            onReset={() => {
              setDialog({ kind: 'reset', person: dialog.person });
            }}
            onChangeEmail={() => {
              setDialog({ kind: 'email', person: dialog.person });
            }}
            onRemove={() => {
              setDialog({ kind: 'remove', person: dialog.person });
            }}
          />
        )}
        {dialog?.kind === 'email' && (
          <ChangeTheirEmail
            person={dialog.person}
            onBusy={setBusy}
            onCancel={close}
            onDone={(link) => {
              reload();
              setDialog(
                link && {
                  kind: 'link',
                  link,
                  name: firstNameOf(dialog.person),
                  purpose: 'invite',
                  replaced: true,
                },
              );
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
    case 'existing':
    case 'pending-elsewhere':
      return `${dialog.outcome.firstName} is in`;
    case 'reset':
      return `Reset ${firstNameOf(dialog.person)}’s password?`;
    case 'email':
      return `Change ${firstNameOf(dialog.person)}’s email`;
    case 'manage':
      return dialog.person.name;
    case 'remove':
      return `Remove ${firstNameOf(dialog.person)}’s access?`;
    default:
      return '';
  }
}

/** Says which other households the person was added to, and where that didn't work. */
function OtherHouseholdsNote({ outcome }: { outcome: InviteOutcome }) {
  const { alsoAdded, notAdded, firstName } = outcome;
  if (alsoAdded.length === 0 && notAdded.length === 0) {
    return null;
  }
  return (
    <>
      {alsoAdded.length > 0 && (
        <Text size="sm">
          {firstName} also joined {alsoAdded.join(', ')}.
        </Text>
      )}
      {notAdded.length > 0 && (
        <Alert color="yellow">
          {firstName} couldn’t be added to {notAdded.join(', ')}. Open it with Switch household and
          invite them there.
        </Alert>
      )}
    </>
  );
}

/**
 * Whether there is anything an admin can change for this person. Never for themselves: they can't
 * remove their own access or admin role, and their login has its own buttons.
 */
function canManage(person: Person, people: readonly Person[]): boolean {
  return (
    !person.isYou &&
    (!whyCannotRemove(person, people) ||
      !whyCannotChangeAdmin(person, people) ||
      person.canSendLink ||
      !person.admin)
  );
}

/** What someone who isn't an admin sees: their own login. */
function OnlyMe() {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const [email, setEmail] = useState<string>();
  const [refreshKey, setRefreshKey] = useState(0);
  const name = profile ? getDisplayString(profile) : '';

  useEffect(() => {
    let cancelled = false;
    loadMyEmail(medplum)
      .then((address) => {
        if (!cancelled) {
          setEmail(address);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, refreshKey]);

  return (
    <Stack>
      <div>
        <Title order={3}>Users</Title>
        <Text c="dimmed">Only household admins can invite people or choose who sees what.</Text>
      </div>
      {email && (
        <Card withBorder>
          <Stack gap="xs">
            <WhoItIs name={name} email={email} isYou />
            <MyLoginButtons
              email={email}
              onChanged={() => {
                setRefreshKey((k) => k + 1);
              }}
            />
          </Stack>
        </Card>
      )}
    </Stack>
  );
}

function WhoItIs({ name, email, isYou }: { name: string; email?: string; isYou: boolean }) {
  return (
    <Group wrap="nowrap" align="flex-start">
      <Avatar color="plum" radius="xl">
        {name.charAt(0)}
      </Avatar>
      <div style={{ minWidth: 0, flex: 1 }}>
        <Text fw={600} truncate>
          {name}
          {isYou && (
            <Text span c="dimmed" fw={400}>
              {' '}
              (you)
            </Text>
          )}
        </Text>
        {email && (
          <Text size="sm" c="dimmed" truncate>
            {email}
          </Text>
        )}
      </div>
    </Group>
  );
}

/** Runs an action that ends in a link, showing failures as a notification. */
function useLinkAction(make: () => Promise<InviteLink>, onLink: (link: InviteLink) => void) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      onLink(await make());
      countUse('settings.new-link');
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
  /** Their own email or password, when this is you. */
  onLoginChanged: () => void;
  onLink: (link: InviteLink) => void;
  onReset: () => void;
}

function PersonCard({
  person,
  patients,
  canManage,
  onManage,
  onLoginChanged,
  onLink,
  onReset,
}: PersonCardProps) {
  const medplum = useMedplum();
  const resend = useLinkAction(() => resendInvite(medplum, person), onLink);
  const invite = describeInvite(person);
  const expired = !!person.invite?.expired;
  const canResend = person.pending && person.canSendLink;
  const canReset = !person.pending && person.canSendLink && !person.isYou;
  return (
    <Card withBorder>
      <Stack gap="xs">
        <WhoItIs name={person.name} email={person.email} isYou={person.isYou} />
        <Group gap="xs">
          {person.admin && <Badge variant="light">Admin</Badge>}
          {person.pending && (
            <Badge variant="light" color={expired ? 'red' : 'yellow'}>
              {invite ?? 'Hasn’t joined yet'}
            </Badge>
          )}
          <Text size="sm">{describeSharing(person, patients)}</Text>
        </Group>
        {person.alsoIn.length > 0 && (
          <Text size="sm" c="dimmed">
            Also in {householdNames(person.alsoIn)}, as the same person.
          </Text>
        )}
        {person.isYou && <MyLoginButtons email={person.email ?? ''} onChanged={onLoginChanged} />}
        {(canResend || canReset || canManage) && (
          <Group gap="xs">
            {canResend && (
              <Button
                size="xs"
                variant={expired ? 'filled' : 'light'}
                loading={resend.busy}
                onClick={() => void resend.run()}
              >
                Send a new invite
              </Button>
            )}
            {canReset && (
              <Button size="xs" variant="default" onClick={onReset}>
                Reset password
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
  onReset: () => void;
  onChangeEmail: () => void;
  onRemove: () => void;
}

function ManagePerson({
  person,
  data,
  onSaved,
  onLink,
  onReset,
  onChangeEmail,
  onRemove,
}: ManagePersonProps) {
  const medplum = useMedplum();
  const firstName = firstNameOf(person);
  const [admin, setAdmin] = useState(person.admin);
  const [sharing, setSharing] = useState<Sharing>(person.sharing ?? { kind: 'everyone' });
  const [saving, setSaving] = useState(false);
  const resend = useLinkAction(() => resendInvite(medplum, person), onLink);
  const adminLocked = whyCannotChangeAdmin(person, data.people);
  const removeLocked = whyCannotRemove(person, data.people);
  const changed =
    admin !== person.admin || JSON.stringify(sharing) !== JSON.stringify(person.sharing);

  async function save() {
    setSaving(true);
    try {
      await saveAccess(medplum, person, sharing, admin, data.policies);
      countUse('settings.change-access');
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

      <Divider />
      <LoginSection
        person={person}
        loginsKnown={!data.loginsError}
        resend={resend}
        onReset={onReset}
        onChangeEmail={onChangeEmail}
      />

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

/** One person's email, and invite and password links, as far as this admin may change them. */
function LoginSection({
  person,
  loginsKnown,
  resend,
  onReset,
  onChangeEmail,
}: {
  person: Person;
  loginsKnown: boolean;
  resend: { busy: boolean; run: () => Promise<void> };
  onReset: () => void;
  onChangeEmail: () => void;
}) {
  const firstName = firstNameOf(person);
  if (!loginsKnown) {
    return (
      <Text size="sm" c="dimmed">
        Their email and password can’t be changed right now.
      </Text>
    );
  }
  if (!person.canSendLink) {
    return (
      <Text size="sm" c="dimmed">
        {firstName}’s login is also used in a household you don’t manage, so only an admin there can
        change their email or send them an invite or password link.
      </Text>
    );
  }
  const changeEmail = (
    <Button variant="light" onClick={onChangeEmail}>
      Change email
    </Button>
  );
  if (person.pending) {
    return (
      <Stack gap="xs">
        <Text size="sm">
          {firstName} hasn’t chosen a password yet.{' '}
          {describeInvite(person) === 'Invite expired'
            ? 'Their invite has expired.'
            : 'If they lost the link, send a new one.'}{' '}
          The old link stops working.
        </Text>
        <Group>
          <Button variant="light" loading={resend.busy} onClick={() => void resend.run()}>
            Send a new invite
          </Button>
          {changeEmail}
        </Group>
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      <Text size="sm">
        If {firstName} forgot their password, send them a link to choose a new one.
      </Text>
      <Group>
        <Button variant="light" onClick={onReset}>
          Reset password
        </Button>
        {changeEmail}
      </Group>
    </Stack>
  );
}

interface ConfirmResetProps {
  person: Person;
  onCancel: () => void;
  onLink: (link: InviteLink) => void;
}

function ConfirmReset({ person, onCancel, onLink }: ConfirmResetProps) {
  const medplum = useMedplum();
  const firstName = firstNameOf(person);
  const reset = useLinkAction(() => resetPassword(medplum, person), onLink);
  return (
    <Stack>
      <Text>
        You’ll get a link to send {firstName}. It works once, for 24 hours. {firstName}’s current
        password keeps working until they use it; then they’re signed out on their other devices.
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button loading={reset.busy} onClick={() => void reset.run()}>
          Make reset link
        </Button>
      </Group>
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
      countUse('settings.remove-access');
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
