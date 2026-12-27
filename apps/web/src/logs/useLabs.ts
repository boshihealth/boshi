import type { DiagnosticReport, Observation } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';
import { readAll } from '../member/read-all.ts';

export type LoadedLabs =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; reports: DiagnosticReport[]; observations: Observation[] };

const LOADING: LoadedLabs = { status: 'loading' };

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
      readAll(medplum, 'DiagnosticReport', { patient, _sort: '-date' }),
      readAll(medplum, 'Observation', { patient, category: 'laboratory', _sort: '-date' }),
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
