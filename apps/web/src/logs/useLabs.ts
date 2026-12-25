import type { MedplumClient } from '@medplum/core';
import type { DiagnosticReport, Observation } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';

export type LoadedLabs =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; reports: DiagnosticReport[]; observations: Observation[] };

const LOADING: LoadedLabs = { status: 'loading' };

/** Years of lab results can be more than the 1,000 Medplum gives at once, so read every page. */
async function readAll<T extends 'DiagnosticReport' | 'Observation'>(
  medplum: MedplumClient,
  type: T,
  query: Record<string, string>,
) {
  const pages = medplum.searchResourcePages(
    type,
    { ...query, _sort: '-date', _count: '1000' },
    { cache: 'no-cache' },
  );
  const found = [];
  for await (const page of pages) {
    found.push(...page);
  }
  return found;
}

/** One member's test reports and lab results, kept up to date while on screen. */
export function useLabs(memberId: string): LoadedLabs {
  const medplum = useMedplum();
  const freshKey = useFreshKey();
  const [loaded, setLoaded] = useState<{ memberId: string; labs: LoadedLabs }>();

  useEffect(() => {
    let cancelled = false;
    const show = (labs: LoadedLabs) => {
      if (!cancelled) {
        setLoaded({ memberId, labs });
      }
    };
    const patient = `Patient/${memberId}`;
    Promise.all([
      readAll(medplum, 'DiagnosticReport', { patient }),
      readAll(medplum, 'Observation', { patient, category: 'laboratory' }),
    ])
      .then(([reports, observations]) => {
        show({ status: 'ready', reports, observations });
      })
      .catch(() => {
        show({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, memberId, freshKey]);

  // Ignore results that belong to the member shown before.
  return loaded?.memberId === memberId ? loaded.labs : LOADING;
}
