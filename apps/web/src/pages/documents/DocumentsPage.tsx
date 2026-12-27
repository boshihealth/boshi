import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  CloseButton,
  Flex,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  TextInput,
  ThemeIcon,
  UnstyledButton,
} from '@mantine/core';
import type { DocumentReference } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react-hooks';
import { IconFileText, IconFolderOpen, IconSearch, IconUpload } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useEffect, useMemo, useState } from 'react';
import { useFreshKey } from '../../components/keep-fresh.ts';
import { ConfirmRemoveModal } from '../../components/ConfirmRemoveModal.tsx';
import { DateFilterNotice, DateRangeFilter } from '../../components/DateRangeFilter.tsx';
import { PageHeader } from '../../components/PageHeader.tsx';
import { memberDisplayName } from '../../household.ts';
import { reportEntries } from '../../logs/lab-reports.ts';
import { LabReportModal } from '../../logs/LabReportModal.tsx';
import { countText, type LabPanel } from '../../logs/labs.ts';
import { useLabs } from '../../logs/useLabs.ts';
import { ANY_TIME, dateRangeOf, filterByDate } from '../../member/date-filter.ts';
import {
  documentTypesPresent,
  bestAttachment,
  fileKind,
  type FileKind,
  filterDocuments,
  hasFile,
  isCurrentDocument,
  isListedDocument,
  removedDocument,
  type TimelineEntry,
} from '../../member/documents.ts';
import { readAll } from '../../member/read-all.ts';
import { describeSource, formatRecordDate } from '../../member/records.ts';
import { useCurrentMember } from '../../members/MemberRoute.tsx';
import { surfaces } from '../../theme.ts';
import { DocumentViewer } from '../member/DocumentViewer.tsx';
import { UploadDocumentModal } from '../member/UploadDocumentModal.tsx';
import { EditDocumentModal } from './EditDocumentModal.tsx';

type Loaded =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; docs: DocumentReference[] };

const LOADING: Loaded = { status: 'loading' };

/** One member's documents as a timeline, newest first, with search and type filters. */
export function DocumentsPage() {
  const medplum = useMedplum();
  const member = useCurrentMember();
  const memberId = member.id ?? '';
  const firstName = member.name?.[0]?.given?.[0] ?? memberDisplayName(member);
  const [loaded, setLoaded] = useState<{ memberId: string; state: Loaded }>();
  const [refreshKey, setRefreshKey] = useState(0);
  const freshKey = useFreshKey();
  const [query, setQuery] = useState('');
  const [type, setType] = useState('all');
  const [dateFilter, setDateFilter] = useState(ANY_TIME);
  const [showOlder, setShowOlder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [openId, setOpenId] = useState<string>();
  const [step, setStep] = useState<'view' | 'edit' | 'remove'>('view');
  const [removeBusy, setRemoveBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readAll(medplum, 'DocumentReference', {
      patient: `Patient/${memberId}`,
      _sort: '-_lastUpdated',
    })
      .then((docs) => {
        if (!cancelled) {
          setLoaded({ memberId, state: { status: 'ready', docs } });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded({ memberId, state: { status: 'error' } });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [medplum, memberId, refreshKey, freshKey]);

  // Ignore a list that belongs to the member shown before.
  const state: Loaded = loaded?.memberId === memberId ? loaded.state : LOADING;
  // Test reports from a portal are listed too, though they are another kind of record.
  const labs = useLabs(memberId);
  const reports = useMemo(
    () =>
      new Map(
        labs.status === 'ready'
          ? reportEntries(labs.reports, labs.observations).map((r) => [r.doc.id ?? '', r])
          : [],
      ),
    [labs],
  );
  const docs = useMemo(
    () =>
      state.status === 'ready'
        ? [...state.docs.filter(isListedDocument), ...[...reports.values()].map((r) => r.doc)]
        : [],
    [state, reports],
  );
  const types = useMemo(
    () => documentTypesPresent(showOlder ? docs : docs.filter(isCurrentDocument)),
    [docs, showOlder],
  );
  const activeType = types.includes(type) ? type : 'all';
  const matching = filterDocuments(docs, {
    query,
    type: activeType === 'all' ? undefined : activeType,
    showOlder,
  }).map((entry) => {
    const report = reports.get(entry.id);
    // Without a file, what is in the report is its results.
    return report && !hasFile(report.doc)
      ? { ...entry, detail: [...report.panel.from, reportContents(report.panel)].join(' · ') }
      : entry;
  });
  const dates = dateRangeOf(dateFilter);
  const { shown: entries, undated } = filterByDate(matching, dates, (e) => e.date);
  const olderCount = docs.filter((d) => !isCurrentDocument(d)).length;
  const filtering = query.trim() !== '' || activeType !== 'all';
  const open = openId ? docs.find((d) => d.id === openId) : undefined;
  const openReport = openId ? reports.get(openId) : undefined;
  const openDocument = (id: string) => {
    setStep('view');
    setOpenId(id);
  };
  const closeDocument = () => {
    setOpenId(undefined);
  };
  const openUpload = () => {
    setUploading(true);
  };

  async function remove(doc: DocumentReference) {
    setRemoveBusy(true);
    try {
      await medplum.updateResource(removedDocument(doc));
      notifications.show({ message: `Removed from ${firstName}'s documents.` });
      closeDocument();
      setRefreshKey((k) => k + 1);
    } catch {
      notifications.show({
        color: 'red',
        message: "We couldn't remove this document. Check your connection and try again.",
      });
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <Stack gap="xl">
      <PageHeader
        eyebrow="Chronological archive"
        title="Documents"
        action={
          <Button leftSection={<IconUpload size={18} />} onClick={openUpload}>
            Upload
          </Button>
        }
      />

      {(state.status === 'loading' ||
        (state.status === 'ready' && docs.length === 0 && labs.status === 'loading')) && <Loader />}
      {state.status === 'error' && (
        <Alert color="red">
          We couldn't load {firstName}'s documents. Check your connection and try again.
        </Alert>
      )}

      {labs.status === 'error' && state.status === 'ready' && (
        <Alert color="red">
          We couldn't load {firstName}'s test reports, so they are missing from this list.
        </Alert>
      )}

      {state.status === 'ready' && labs.status !== 'loading' && docs.length === 0 && (
        <EmptyState firstName={firstName} onUpload={openUpload} />
      )}

      {state.status === 'ready' && docs.length > 0 && (
        <>
          <Flex
            direction={{ base: 'column', md: 'row' }}
            gap="md"
            align={{ base: 'stretch', md: 'center' }}
            justify="space-between"
          >
            <TextInput
              aria-label="Search documents"
              placeholder="Search titles, types or doctors…"
              leftSection={<IconSearch size={18} />}
              radius="xl"
              size="md"
              value={query}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
              }}
              rightSection={
                query ? (
                  <CloseButton
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery('');
                    }}
                  />
                ) : undefined
              }
              style={{ flex: '1 1 auto', maxWidth: 480 }}
            />
            {types.length > 1 && (
              <Group
                gap="xs"
                wrap="nowrap"
                role="group"
                aria-label="Filter by type"
                style={{ overflowX: 'auto', paddingBottom: 2, flexShrink: 1 }}
              >
                {['all', ...types].map((t) => (
                  <Button
                    key={t}
                    size="compact-sm"
                    radius="xl"
                    px="md"
                    variant={activeType === t ? 'filled' : 'default'}
                    aria-pressed={activeType === t}
                    style={{ flexShrink: 0 }}
                    onClick={() => {
                      setType(t);
                    }}
                  >
                    {t === 'all' ? 'All' : t}
                  </Button>
                ))}
              </Group>
            )}
          </Flex>

          <DateRangeFilter value={dateFilter} onChange={setDateFilter} />
          {dates && (
            <DateFilterNotice
              empty={
                entries.length > 0
                  ? undefined
                  : query.trim()
                    ? `No documents match "${query.trim()}" and these dates.`
                    : `No documents match ${filtering ? 'this filter and ' : ''}these dates.`
              }
              undated={
                undated > 0
                  ? `${String(undated)} ${undated === 1 ? 'document' : 'documents'}`
                  : undefined
              }
              onClear={() => {
                setDateFilter(ANY_TIME);
              }}
            />
          )}

          {entries.length > 0 && <Timeline entries={entries} docs={docs} onOpen={openDocument} />}
          {entries.length === 0 && !dates && (
            <Stack gap="xs" align="flex-start">
              <Text c="dimmed">
                No documents match{query.trim() ? ` "${query.trim()}"` : ' this filter'}.
              </Text>
              {filtering && (
                <Button
                  variant="subtle"
                  px={0}
                  onClick={() => {
                    setQuery('');
                    setType('all');
                  }}
                >
                  Show all documents
                </Button>
              )}
            </Stack>
          )}

          {olderCount > 0 && (
            <Anchor
              component="button"
              size="sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                setShowOlder(!showOlder);
              }}
            >
              {showOlder
                ? 'Hide older versions'
                : `Show ${String(olderCount)} older ${olderCount === 1 ? 'version' : 'versions'}`}
            </Anchor>
          )}
        </>
      )}

      {uploading && (
        <UploadDocumentModal
          patient={member}
          firstName={firstName}
          onClose={() => {
            setUploading(false);
          }}
          onUploaded={() => {
            setUploading(false);
            setRefreshKey((k) => k + 1);
          }}
        />
      )}
      {openReport && !hasFile(openReport.doc) && (
        <LabReportModal
          panel={openReport.panel}
          source={describeSource(openReport.doc.meta?.source)}
          onClose={closeDocument}
        />
      )}
      {openReport && hasFile(openReport.doc) && (
        <DocumentViewer
          key={openReport.doc.id}
          doc={openReport.doc}
          report
          memberName={memberDisplayName(member)}
          onClose={closeDocument}
        />
      )}
      {open && !openReport && step === 'view' && (
        <DocumentViewer
          key={open.id}
          doc={open}
          memberName={memberDisplayName(member)}
          onClose={closeDocument}
          onEdit={() => {
            setStep('edit');
          }}
          onRemove={() => {
            setStep('remove');
          }}
        />
      )}
      {open && step === 'edit' && (
        <EditDocumentModal
          doc={open}
          onClose={() => {
            setStep('view');
          }}
          onSaved={(saved) => {
            setStep('view');
            setLoaded({
              memberId,
              state: {
                status: 'ready',
                docs: docs
                  .filter((d) => !reports.has(d.id ?? ''))
                  .map((d) => (d.id === saved.id ? saved : d)),
              },
            });
            setRefreshKey((k) => k + 1);
          }}
        />
      )}
      {open && step === 'remove' && (
        <ConfirmRemoveModal
          title="Remove this document?"
          busy={removeBusy}
          onConfirm={() => void remove(open)}
          onClose={() => {
            setStep('view');
          }}
        >
          <Text size="sm">
            "{open.description ?? 'This document'}" will no longer appear in {firstName}'s
            documents. Use this for a file added by mistake or to the wrong person.
          </Text>
        </ConfirmRemoveModal>
      )}
    </Stack>
  );
}

/** What there is to read in a report that came without a file. */
const reportContents = (panel: LabPanel) =>
  panel.results.length > 0 ? countText(panel.results) : 'Conclusion only';

function EmptyState({ firstName, onUpload }: { firstName: string; onUpload: () => void }) {
  return (
    <Paper withBorder p="xl" bg={surfaces.card}>
      <Stack align="center" gap="sm" ta="center" py="md">
        <ThemeIcon size={56} radius="xl" variant="light" color="plum">
          <IconFolderOpen size={30} />
        </ThemeIcon>
        <Text fw={600} size="lg">
          No documents for {firstName} yet
        </Text>
        <Text c="dimmed" maw={440}>
          Keep visit notes, lab results and school forms in one place. Upload a PDF, take a photo of
          a paper record, or add a CCD file from a patient portal.
        </Text>
        <Button leftSection={<IconUpload size={18} />} onClick={onUpload} mt="xs">
          Upload a document
        </Button>
      </Stack>
    </Paper>
  );
}

/** Badge colours by LOINC type: labs green, imaging warm, everything else plum. */
function badgeColor(typeCode: string | undefined): string {
  if (typeCode === '11502-2') {
    return 'shiso';
  }
  if (typeCode === '18748-4') {
    return 'bark';
  }
  return 'plum';
}

const OPEN_LABEL: Record<FileKind, string> = {
  pdf: 'View PDF',
  image: 'View photo',
  xml: 'View summary',
  html: 'View note',
  text: 'View note',
  other: 'Open',
};

function Timeline({
  entries,
  docs,
  onOpen,
}: {
  entries: TimelineEntry[];
  docs: DocumentReference[];
  onOpen: (id: string) => void;
}) {
  return (
    <Box
      component="ol"
      aria-label="Documents, newest first"
      p={0}
      m={0}
      style={{ listStyle: 'none' }}
    >
      {entries.map((entry, i) => {
        const doc = docs.find((d) => d.id === entry.id);
        const attachment = doc && bestAttachment(doc);
        const kind = fileKind(attachment?.contentType, attachment?.title);
        const last = i === entries.length - 1;
        return (
          <Box
            component="li"
            key={entry.id}
            pos="relative"
            pl={{ base: 26, sm: 34 }}
            pb={last ? 0 : 'lg'}
          >
            {/* The line and dot down the left side. */}
            {!last && (
              <Box
                aria-hidden
                pos="absolute"
                left={{ base: 4, sm: 8 }}
                top={30}
                bottom={-30}
                w={2}
                bg={surfaces.border}
              />
            )}
            <Box
              aria-hidden
              pos="absolute"
              left={{ base: 0, sm: 4 }}
              top={26}
              w={10}
              h={10}
              style={{
                borderRadius: '50%',
                background: i === 0 ? 'var(--mantine-color-plum-7)' : surfaces.border,
              }}
            />
            <UnstyledButton
              w="100%"
              onClick={() => {
                onOpen(entry.id);
              }}
              aria-label={`Open ${entry.title}`}
            >
              <Paper
                withBorder
                p={{ base: 'md', sm: 'lg' }}
                bg={surfaces.card}
                style={{ opacity: entry.replaced ? 0.8 : 1 }}
              >
                <Group justify="space-between" wrap="nowrap" align="center" gap="md">
                  <Stack gap={6} style={{ minWidth: 0, flex: 1 }}>
                    <Group justify="space-between" gap="xs" wrap="nowrap">
                      <Group gap="xs">
                        <Badge color={badgeColor(entry.typeCode)} tt="none" size="md">
                          {entry.typeLabel}
                        </Badge>
                        {entry.replaced && (
                          <Badge color="gray" tt="none" size="md">
                            Older version
                          </Badge>
                        )}
                        {entry.needsReview && (
                          <Badge color="bark" tt="none" size="md">
                            Check this
                          </Badge>
                        )}
                      </Group>
                      {entry.date && (
                        <Text size="sm" fw={600} style={{ whiteSpace: 'nowrap' }}>
                          {formatRecordDate(entry.date)}
                        </Text>
                      )}
                    </Group>
                    <Text fw={700} size="lg" lh={1.3} style={{ overflowWrap: 'anywhere' }}>
                      {entry.title}
                    </Text>
                    {(entry.detail ?? entry.source) && (
                      <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                        {[entry.detail, entry.source].filter(Boolean).join(' · ')}
                      </Text>
                    )}
                  </Stack>
                  <Group
                    visibleFrom="sm"
                    gap={6}
                    px="md"
                    py={8}
                    wrap="nowrap"
                    aria-hidden
                    style={{
                      borderRadius: 999,
                      background: 'var(--mantine-color-plum-0)',
                      color: 'var(--mantine-color-plum-7)',
                      flexShrink: 0,
                    }}
                  >
                    <IconFileText size={16} />
                    <Text size="sm" fw={600} c="plum.7">
                      {doc && !hasFile(doc) ? 'Details' : OPEN_LABEL[kind]}
                    </Text>
                  </Group>
                </Group>
              </Paper>
            </UnstyledButton>
          </Box>
        );
      })}
    </Box>
  );
}
