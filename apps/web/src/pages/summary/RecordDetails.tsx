import { Alert, Anchor, Badge, Button, Divider, Group, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useMedplum } from '@medplum/react-hooks';
import { IconEye, IconEyeOff, IconPencil, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { EarlierVersions } from '../../components/EarlierVersions.tsx';
import { Drawer } from '../../components/Popup.tsx';
import { formatRecordDate, type RecordItem } from '../../member/records.ts';
import { BADGE_COLORS } from './SummarySection.tsx';
import { loadEntryChanges } from './versions.ts';

/** What the parent can do with a record: change or remove one they entered, hide one they didn't. */
export interface RecordActions {
  onEdit?: (() => void) | undefined;
  onRemove?: (() => Promise<void>) | undefined;
  onHide?: (() => Promise<void>) | undefined;
  /** Hidden records: put back in the summary. Needs no confirmation. */
  onUnhide?: (() => Promise<void>) | undefined;
  /** An entry with copies from other sources: look at one, or say it isn't the same. */
  onOpenCopy?: ((copy: RecordItem) => void) | undefined;
  onSeparate?: ((copy: RecordItem) => Promise<void>) | undefined;
  /** A record the family listed on its own: let it be matched again. */
  onRejoin?: (() => Promise<void>) | undefined;
}

interface RecordDetailsProps extends RecordActions {
  item: RecordItem;
  /** Whose record it is, for the confirmation, e.g. "Jane". */
  firstName: string;
  onClose: () => void;
}

/** One record in plain words, where it came from, and what can be done with it. */
export function RecordDetails({
  item,
  firstName,
  onClose,
  onEdit,
  onRemove,
  onHide,
  onUnhide,
  onOpenCopy,
  onSeparate,
  onRejoin,
}: RecordDetailsProps) {
  const medplum = useMedplum();
  const phone = useMediaQuery('(max-width: 36em)');
  const updated = formatRecordDate(item.updated);
  const { resource } = item;
  return (
    <Drawer
      opened
      onClose={onClose}
      title={item.title}
      position={phone ? 'bottom' : 'right'}
      size={phone ? 'auto' : 'md'}
      radius={phone ? 'lg' : 0}
      styles={{ title: { fontWeight: 600, fontSize: 'var(--mantine-font-size-lg)' } }}
    >
      <Stack gap="md" pb="md">
        {item.badges && item.badges.length > 0 && (
          <Group gap="xs">
            {item.badges.map((b) => (
              <Badge key={b.label} color={BADGE_COLORS[b.tone]} tt="none">
                {b.label}
              </Badge>
            ))}
          </Group>
        )}
        {item.needsReview && (
          <Alert color="bark" title="Worth a check">
            This record didn't fully match the health record standard when it arrived. It's saved as
            it came; compare it with the original if something looks off.
          </Alert>
        )}
        <Stack gap="sm" component="dl" m={0}>
          {item.facts?.map((fact) => (
            <div key={fact.label}>
              <Text component="dt" size="xs" c="dimmed" fw={600}>
                {fact.label}
              </Text>
              <Text component="dd" m={0} style={{ whiteSpace: 'pre-line' }}>
                {fact.value}
              </Text>
            </div>
          ))}
        </Stack>
        <Divider />
        <Stack gap={4}>
          <Text size="xs" c="dimmed" fw={600}>
            Where it came from
          </Text>
          <Text>{item.source ?? 'Not recorded'}</Text>
          {updated && (
            <Text size="sm" c="dimmed">
              Last saved {updated}
            </Text>
          )}
        </Stack>
        {resource?.id && <EarlierVersions load={() => loadEntryChanges(medplum, resource)} />}
        {item.copies && item.copies.length > 0 && (
          <>
            <Copies
              title="Also reported by"
              copies={item.copies.filter((c) => c.source !== item.source)}
              nameOf={(copy) => copy.source ?? 'Another source'}
              onOpenCopy={onOpenCopy}
              onSeparate={onSeparate}
            />
            <Copies
              title="Listed again by the same source"
              copies={item.copies.filter((c) => c.source === item.source)}
              nameOf={(copy) => formatRecordDate(copy.date) ?? 'No date'}
              onOpenCopy={onOpenCopy}
              onSeparate={onSeparate}
            />
          </>
        )}
        {onRejoin && <Rejoin onRejoin={onRejoin} />}
        <DetailActions
          title={item.title}
          copies={item.copies ?? []}
          firstName={firstName}
          onEdit={onEdit}
          onRemove={onRemove}
          onHide={onHide}
          onUnhide={onUnhide}
        />
      </Stack>
    </Drawer>
  );
}

const SAVE_FAILED = "We couldn't save that. Check your connection and try again.";

/** Other records of the same thing. */
function Copies({
  title,
  copies,
  nameOf,
  onOpenCopy,
  onSeparate,
}: {
  title: string;
  copies: RecordItem[];
  /** What tells one copy from another. */
  nameOf: (copy: RecordItem) => string;
} & Pick<RecordActions, 'onOpenCopy' | 'onSeparate'>) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState(false);
  if (copies.length === 0) {
    return null;
  }
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed" fw={600}>
        {title}
      </Text>
      {copies.map((copy) => (
        <Group key={copy.id} justify="space-between" wrap="nowrap" gap="sm">
          <Stack gap={0} align="flex-start" style={{ minWidth: 0 }}>
            <Anchor
              component="button"
              type="button"
              ta="left"
              onClick={() => {
                onOpenCopy?.(copy);
              }}
            >
              {nameOf(copy)}
            </Anchor>
            <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              {[copy.title, copy.detail, copy.hidden && 'Hidden'].filter(Boolean).join(' · ')}
            </Text>
          </Stack>
          {onSeparate && (
            <Button
              variant="subtle"
              size="compact-sm"
              style={{ flexShrink: 0 }}
              loading={busy === copy.id}
              disabled={busy !== undefined && busy !== copy.id}
              onClick={() => {
                setBusy(copy.id);
                setError(false);
                onSeparate(copy).catch(() => {
                  setError(true);
                  setBusy(undefined);
                });
              }}
            >
              Not the same
            </Button>
          )}
        </Group>
      ))}
      {error && (
        <Text size="sm" c="red">
          {SAVE_FAILED}
        </Text>
      )}
    </Stack>
  );
}

/** Undoes "Not the same". */
function Rejoin({ onRejoin }: { onRejoin: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <Stack gap={4} align="flex-start">
      <Text size="sm" c="dimmed">
        You said this isn't the same as a similar record, so it's listed on its own.
      </Text>
      {error && (
        <Text size="sm" c="red">
          {SAVE_FAILED}
        </Text>
      )}
      <Button
        variant="subtle"
        size="compact-sm"
        loading={busy}
        onClick={() => {
          setBusy(true);
          setError(false);
          onRejoin().catch(() => {
            setError(true);
            setBusy(false);
          });
        }}
      >
        Match it again
      </Button>
    </Stack>
  );
}

/**
 * Edit and Remove for what the family entered; Hide for what a portal or file sent. Removing or
 * hiding asks first, in place, so the sheet never stacks another dialog on a phone.
 */
function DetailActions({
  title,
  copies,
  firstName,
  onEdit,
  onRemove,
  onHide,
  onUnhide,
}: RecordActions & { title: string; copies: RecordItem[]; firstName: string }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const action = onRemove ?? onHide;
  if (onUnhide) {
    return (
      <Stack gap="xs">
        <Text size="sm" c="dimmed">
          You hid this from {firstName}'s summary. It stays under "Hidden and past" until you show
          it again.
        </Text>
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        <Button
          variant="light"
          leftSection={<IconEye size={16} aria-hidden />}
          loading={busy}
          onClick={() => {
            setBusy(true);
            setError(undefined);
            onUnhide().catch(() => {
              setError("We couldn't show this again. Check your connection and try again.");
              setBusy(false);
            });
          }}
        >
          Show in summary again
        </Button>
      </Stack>
    );
  }
  if (!onEdit && !action) {
    return null;
  }
  const removing = !!onRemove;
  const gone = `It will no longer show in ${firstName}'s summary`;
  const history = 'Boshi keeps its history, in case you need it later.';
  const alone = removing ? `${gone}. ${history}` : `${gone}. The record stays as it was sent.`;
  const withCopies = removing
    ? `This removes only your family's own entry. What other sources reported stays in ${firstName}'s summary. ${history}`
    : `${gone}, whichever source it came from. The records themselves stay as they are.`;

  async function confirm() {
    if (!action) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch {
      setError(
        `We couldn't ${removing ? 'remove' : 'hide'} this. Check your connection and try again.`,
      );
      setBusy(false);
    }
  }

  if (confirming) {
    return (
      <Alert
        color={removing ? 'red' : 'gray'}
        title={removing ? `Remove ${title}?` : `Hide ${title}?`}
      >
        <Stack gap="sm">
          <Text size="sm">{copies.length > 0 ? withCopies : alone}</Text>
          {error && (
            <Text size="sm" c="red">
              {error}
            </Text>
          )}
          <Group justify="flex-end" gap="xs">
            <Button
              variant="default"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Cancel
            </Button>
            <Button color={removing ? 'red' : 'dark'} loading={busy} onClick={() => void confirm()}>
              {removing ? 'Remove' : 'Hide'}
            </Button>
          </Group>
        </Stack>
      </Alert>
    );
  }

  return (
    <Stack gap="xs">
      {!onEdit && onHide && (
        <Text size="sm" c="dimmed">
          This came from outside your family's entries, so it can't be changed here. If it's wrong,
          ask the clinic to fix it; you can hide it from the summary.
        </Text>
      )}
      <Group grow gap="sm">
        {onEdit && (
          <Button
            variant="light"
            leftSection={<IconPencil size={16} aria-hidden />}
            onClick={onEdit}
          >
            Edit
          </Button>
        )}
        {action && (
          <Button
            variant="subtle"
            color={removing ? 'red' : 'gray'}
            leftSection={
              removing ? <IconTrash size={16} aria-hidden /> : <IconEyeOff size={16} aria-hidden />
            }
            onClick={() => {
              setConfirming(true);
            }}
          >
            {removing ? 'Remove' : 'Hide from summary'}
          </Button>
        )}
      </Group>
    </Stack>
  );
}
