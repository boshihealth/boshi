import { Button, Group } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { DeleteHouseholdModal } from '../../households/DeleteHouseholdModal.tsx';
import { HandOverModal } from '../../households/HandOverModal.tsx';
import { knownHouseholds } from '../../households/households.ts';
import { loadMyHouseholds } from '../../households/linked.ts';
import {
  loadHandOver,
  runsServer,
  type HandOverStatus,
} from '../../households/manage-household.ts';
import { NewHouseholdModal } from '../../households/NewHouseholdModal.tsx';
import { PendingHandOver } from '../../households/PendingHandOver.tsx';
import { SwitchHouseholdModal } from '../../households/SwitchHouseholdModal.tsx';

interface HouseholdLinksProps {
  /** Admins can also delete the household, and whoever set it up can hand it over. */
  isAdmin?: boolean;
  /** Who can sign in changed. */
  onUsersChanged?: () => void;
}

/**
 * Starting another household and moving between them: for everyone, admin or not, as it is about
 * themselves. Adding one is not offered if the accounts service can't be reached, or if their
 * login isn't linked to a family member yet.
 */
export function HouseholdLinks({ isAdmin = false, onUsersChanged }: HouseholdLinksProps) {
  const medplum = useMedplum();
  const [canAdd, setCanAdd] = useState(false);
  const [forOthers, setForOthers] = useState(false);
  const [handOver, setHandOver] = useState<HandOverStatus>();
  const [handOverKey, setHandOverKey] = useState(0);
  const [open, setOpen] = useState<'add' | 'switch' | 'hand-over' | 'delete'>();
  // Like the settings menu: households this device knows about.
  const several = knownHouseholds(medplum).length > 1;

  useEffect(() => {
    let cancelled = false;
    // Asking also links the person's records in all their households, if that was still to do.
    loadMyHouseholds(medplum)
      .then((households) => {
        if (!cancelled) {
          setCanAdd(households.length > 0);
        }
      })
      .catch(() => undefined);
    runsServer(medplum)
      .then((runs) => {
        if (!cancelled) {
          setForOthers(runs);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  useEffect(() => {
    if (!isAdmin) {
      return;
    }
    let cancelled = false;
    loadHandOver(medplum)
      .then((status) => {
        if (!cancelled) {
          setHandOver(status);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [medplum, isAdmin, handOverKey]);

  const close = () => {
    setOpen(undefined);
  };
  const handOverChanged = () => {
    setHandOverKey((k) => k + 1);
    onUsersChanged?.();
  };
  const opens = (dialog: typeof open) => () => {
    setOpen(dialog);
  };
  if (!canAdd && !several && !isAdmin) {
    return null;
  }
  return (
    <>
      {handOver?.pending && <PendingHandOver to={handOver.pending} onCancelled={handOverChanged} />}
      <Group gap="xs">
        {canAdd && (
          <Button size="xs" variant="default" onClick={opens('add')}>
            Add new household
          </Button>
        )}
        {several && (
          <Button size="xs" variant="default" onClick={opens('switch')}>
            Switch household
          </Button>
        )}
        {handOver?.allowed && !handOver.pending && (
          <Button size="xs" variant="default" onClick={opens('hand-over')}>
            Hand over household
          </Button>
        )}
        {isAdmin && (
          <Button size="xs" variant="subtle" color="red" onClick={opens('delete')}>
            Delete household
          </Button>
        )}
      </Group>
      {open === 'add' && <NewHouseholdModal forOthers={forOthers} onClose={close} />}
      <SwitchHouseholdModal opened={open === 'switch'} onClose={close} />
      {open === 'hand-over' && <HandOverModal onClose={close} onStarted={handOverChanged} />}
      {open === 'delete' && <DeleteHouseholdModal onClose={close} />}
    </>
  );
}
