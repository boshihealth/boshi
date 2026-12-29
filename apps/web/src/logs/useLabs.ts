import type { DiagnosticReport, Observation } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { useEffect, useState } from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';
import { recall, startKeeping } from '../components/kept.ts';
import { readAll } from '../member/read-all.ts';

export type LoadedLabs =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; reports: DiagnosticReport[]; observations: Observation[] };

const LOADING: LoadedLabs = { status: 'loading' };
const keptAs = (memberId: string) => `labs ${memberId}`;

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
    const keep = startKeeping<LoadedLabs>(medplum, keptAs(memberId));
    const patient = `Patient/${memberId}`;
    Promise.all([
      readAll(medplum, 'DiagnosticReport', { patient, _sort: '-date' }),
      readAll(medplum, 'Observation', { patient, category: 'laboratory', _sort: '-date' }),
    ])
      .then(([reports, observations]) => {
        const labs: LoadedLabs = { status: 'ready', reports, observations };
        keep(labs);
        show(labs);
      })
      .catch(() => {
        // What was read before stays, as when the server is out of reach (see keep-fresh.ts).
        show(recall<LoadedLabs>(medplum, keptAs(memberId)) ?? { status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, memberId, freshKey]);

  // Ignore results that belong to the member shown before.
  return loaded?.memberId === memberId
    ? loaded.labs
    : (recall<LoadedLabs>(medplum, keptAs(memberId)) ?? LOADING);
}
