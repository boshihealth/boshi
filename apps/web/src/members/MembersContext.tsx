import type { MedplumClient } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useFreshKey } from '../components/keep-fresh.ts';
import { memberDisplayName } from '../household.ts';
import { myPatientId } from '../households/linked.ts';

/** The member tabs, in the order the navigation shows them. Home is family-wide and not one of them. */
export const MEMBER_TABS = ['summary', 'documents', 'logs', 'care-team'] as const;
export type MemberTab = (typeof MEMBER_TABS)[number];

interface MembersState {
  /** The household's members, sorted by name; undefined while loading. */
  members: Patient[] | undefined;
  error: string | undefined;
  /** Loads the list again, e.g. after adding a member. */
  refresh: () => void;
  /**
   * The member last looked at, so the member tabs open on them; falls back to the signed-in
   * person's own record, then the first member.
   */
  currentMemberId: string | undefined;
  setCurrentMemberId: (id: string) => void;
}

const MembersContext = createContext<MembersState | undefined>(undefined);

const storageKey = (projectId: string | undefined) => `boshi.member.${projectId ?? 'none'}`;

function readStored(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Remembers who is selected in a household, e.g. yourself there after switching to it. */
export function rememberMember(projectId: string, memberId: string): void {
  try {
    localStorage.setItem(storageKey(projectId), memberId);
  } catch {
    // Private browsing can refuse storage.
  }
}

/** Loads the household's members once for every page, and remembers who was last selected. */
export function MembersProvider({ children }: { children: ReactNode }) {
  const medplum = useMedplum();
  const key = storageKey(medplum.getProject()?.id);
  const [members, setMembers] = useState<Patient[]>();
  const [error, setError] = useState<string>();
  const [refreshKey, setRefreshKey] = useState(0);
  const freshKey = useFreshKey();
  const [stored, setStored] = useState(() => readStored(key));

  useEffect(() => {
    let cancelled = false;
    medplum
      .searchResources('Patient', { _count: '200' }, { cache: 'no-cache' })
      .then((results) => {
        if (!cancelled) {
          setError(undefined);
          setMembers(
            [...results].sort((a, b) => memberDisplayName(a).localeCompare(memberDisplayName(b))),
          );
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load your family.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, refreshKey, freshKey]);

  const refresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const setCurrentMemberId = useCallback(
    (id: string) => {
      setStored(id);
      try {
        localStorage.setItem(key, id);
      } catch {
        // Private browsing can refuse storage; the choice just won't survive a reload.
      }
    },
    [key],
  );

  const own = myPatientId(medplum);
  const find = (id: string | undefined) => members?.find((m) => m.id === id)?.id;
  const currentMemberId = members ? (find(stored) ?? find(own) ?? members[0]?.id) : stored;

  const value = useMemo(
    () => ({ members, error, refresh, currentMemberId, setCurrentMemberId }),
    [members, error, refresh, currentMemberId, setCurrentMemberId],
  );
  return <MembersContext.Provider value={value}>{children}</MembersContext.Provider>;
}

/** The household's members and the current selection. Must be used inside MembersProvider. */
export function useMembers(): MembersState {
  const state = useContext(MembersContext);
  if (!state) {
    throw new Error('useMembers must be used inside MembersProvider');
  }
  return state;
}

/** Where signing in leads: the person's own record, or Home for a login without one. */
export function landingPath(medplum: MedplumClient): string {
  const own = myPatientId(medplum);
  return own ? memberTabPath('summary', own) : '/';
}

/** Stands in for a member's ID in links made before the family has loaded. */
export const CURRENT_MEMBER = 'current';

/**
 * The link for a member tab. Without a member, because the family hasn't loaded yet, it still opens
 * the tab, and MemberRoute moves on to the current member once it knows who that is.
 */
export function memberTabPath(tab: MemberTab, memberId: string | undefined): string {
  return `/members/${memberId ?? CURRENT_MEMBER}/${tab}`;
}
