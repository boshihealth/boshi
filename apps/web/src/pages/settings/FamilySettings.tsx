import { Alert, Button, Divider, Group, Loader, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { Fragment, useEffect, useState } from 'react';
import { Modal } from '../../components/Popup.tsx';
import { MemberAvatar } from '../../home/MemberAvatar.tsx';
import { formatBirthDate, memberDisplayName, memberInputOf } from '../../household.ts';
import { useMembers } from '../../members/MembersContext.tsx';
import { deleteMember, whyCannotDelete } from '../../people/delete-member.ts';
import { AddMemberModal } from '../AddMemberModal.tsx';
import { SettingsSection } from './SettingsSection.tsx';

/** Who the household keeps records for: add someone, or delete them for good. Admins only. */
export function FamilySettings({ onChanged }: { onChanged: () => void }) {
  const { members, error, refresh } = useMembers();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Patient>();
  const changed = () => {
    refresh();
    onChanged();
  };
  return (
    <SettingsSection title="Family" description="Who this household keeps health records for.">
      {error && <Alert color="red">{error}</Alert>}
      {!members && !error && <Loader size="sm" />}
      <Stack gap="sm">
        {members?.map((m, i) => (
          <Fragment key={m.id}>
            {i > 0 && <Divider />}
            <Group gap="sm" wrap="nowrap">
              <MemberAvatar patient={m} size={40} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <Text fw={600} truncate>
                  {memberDisplayName(m)}
                </Text>
                {m.birthDate && (
                  <Text size="sm" c="dimmed">
                    Born {formatBirthDate(m.birthDate)}
                  </Text>
                )}
              </div>
              <Button
                variant="subtle"
                color="red"
                aria-label={`Delete ${memberDisplayName(m)}`}
                onClick={() => {
                  setDeleting(m);
                }}
              >
                Delete
              </Button>
            </Group>
          </Fragment>
        ))}
      </Stack>
      <Group>
        <Button
          onClick={() => {
            setAdding(true);
          }}
        >
          Add a family member
        </Button>
      </Group>
      <AddMemberModal
        opened={adding}
        onClose={() => {
          setAdding(false);
        }}
        onAdded={() => {
          setAdding(false);
          changed();
        }}
      />
      {deleting && (
        <DeleteMemberModal
          member={deleting}
          onClose={() => {
            setDeleting(undefined);
          }}
          onDeleted={() => {
            setDeleting(undefined);
            changed();
          }}
        />
      )}
    </SettingsSection>
  );
}

interface DeleteMemberModalProps {
  member: Patient;
  onClose: () => void;
  onDeleted: () => void;
}

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : 'Something went wrong. Please try again.';

/** Asks for their first name to be typed, because this can't be undone. */
function DeleteMemberModal({ member, onClose, onDeleted }: DeleteMemberModalProps) {
  const medplum = useMedplum();
  const memberId = member.id ?? '';
  const name = memberDisplayName(member);
  const word = memberInputOf(member).firstName || name;
  // Whether they can be deleted at all: undefined until that is known.
  const [check, setCheck] = useState<{ reason: string | undefined }>();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    void whyCannotDelete(medplum, memberId)
      .catch(errorText)
      .then((reason) => {
        if (!cancelled) {
          setCheck({ reason });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, memberId]);

  const matches = typed.trim().toLowerCase() === word.trim().toLowerCase();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      await deleteMember(medplum, memberId);
      notifications.show({ message: `${name} was deleted.` });
      onDeleted();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      opened
      // Stays open while it runs, so the result is always seen.
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      title={`Delete ${name}?`}
      centered
    >
      {!check && <Loader size="sm" />}
      {check?.reason && (
        <Stack>
          <Text size="sm">{check.reason}</Text>
          <Group justify="flex-end">
            <Button onClick={onClose}>OK</Button>
          </Group>
        </Stack>
      )}
      {check && !check.reason && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (matches && !busy) {
              void run();
            }
          }}
        >
          <Stack>
            <Text size="sm">
              This deletes {word} and all of their records from Boshi for good: health records,
              documents, logs, care team, appointments and reminders, including what came from a
              patient portal. Any portal connected for them is disconnected. Nothing changes at the
              hospital or clinic.
            </Text>
            <Text size="sm">
              <b>It can’t be undone.</b> Backups and exports you made earlier still have these
              records.
            </Text>
            <TextInput
              label={`Type ${word} to confirm`}
              autoComplete="off"
              value={typed}
              disabled={busy}
              onChange={(e) => {
                setTyped(e.currentTarget.value);
              }}
            />
            {error && <Alert color="red">{error}</Alert>}
            <Group justify="flex-end">
              <Button variant="default" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" color="red" disabled={!matches} loading={busy}>
                Delete for good
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Modal>
  );
}
