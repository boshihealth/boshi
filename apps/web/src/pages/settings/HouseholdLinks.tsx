import { Button, Group } from '@mantine/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { knownHouseholds } from '../../households/households.ts';
import { loadMyHouseholds } from '../../households/linked.ts';
import { NewHouseholdModal } from '../../households/NewHouseholdModal.tsx';
import { SwitchHouseholdModal } from '../../households/SwitchHouseholdModal.tsx';

/**
 * Starting another household and moving between them: for everyone, admin or not, as it is about
 * themselves. Adding one is not offered if the accounts service can't be reached, or if their
 * login isn't linked to a family member yet.
 */
export function HouseholdLinks() {
  const medplum = useMedplum();
  const [canAdd, setCanAdd] = useState(false);
  const [open, setOpen] = useState<'add' | 'switch'>();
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
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  const close = () => {
    setOpen(undefined);
  };
  if (!canAdd && !several) {
    return null;
  }
  return (
    <Group gap="xs">
      {canAdd && (
        <Button
          size="xs"
          variant="default"
          onClick={() => {
            setOpen('add');
          }}
        >
          Add new household
        </Button>
      )}
      {several && (
        <Button
          size="xs"
          variant="default"
          onClick={() => {
            setOpen('switch');
          }}
        >
          Switch household
        </Button>
      )}
      {open === 'add' && <NewHouseholdModal onClose={close} />}
      <SwitchHouseholdModal opened={open === 'switch'} onClose={close} />
    </Group>
  );
}
