import type { MedplumClient } from '@medplum/core';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import {
  clientForHousehold,
  currentHousehold,
  knownHouseholds,
  type HouseholdOption,
} from './households.ts';

export interface AdminHousehold {
  household: HouseholdOption;
  /** Signed in to that household, without changing the one that is open. */
  client: MedplumClient;
}

/**
 * The other households the signed-in person is an admin of and has opened on this device, so an
 * invite can add someone to them too. Medplum only lets an admin invite into the household their
 * session is in, so each comes with its own client (see clientForHousehold). Households not
 * opened here yet are left out: open them once with Switch household.
 */
export function useOtherAdminHouseholds(): AdminHousehold[] | undefined {
  const medplum = useMedplum();
  const [result, setResult] = useState<AdminHousehold[]>();

  useEffect(() => {
    let cancelled = false;
    const openId = currentHousehold(medplum)?.projectId;
    const others = knownHouseholds(medplum).filter((h) => h.projectId !== openId);
    void Promise.all(
      others.map(async (household) => {
        const client = await clientForHousehold(medplum, household).catch(() => undefined);
        return client?.isProjectAdmin() ? { household, client } : undefined;
      }),
    ).then((found) => {
      if (!cancelled) {
        setResult(found.filter((h) => h !== undefined));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [medplum]);

  return result;
}
