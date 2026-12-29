import { Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { Modal } from '../components/Popup.tsx';
import { formatRecordDate } from '../member/records.ts';
import { LabRows } from './LabRows.tsx';
import type { LabPanel } from './labs.ts';

/** A test report that came without a file: its results and conclusion, on the Documents tab. */
export function LabReportModal({
  panel,
  source,
  onClose,
}: {
  panel: LabPanel;
  source?: string | undefined;
  onClose: () => void;
}) {
  const phone = useMediaQuery('(max-width: 36em)');
  const facts = [formatRecordDate(panel.date), ...panel.from, source].filter(Boolean);
  return (
    <Modal opened onClose={onClose} title={panel.title} fullScreen={phone} size="lg">
      <Stack>
        {facts.length > 0 && (
          <Text size="sm" c="dimmed">
            {facts.join(' · ')}
          </Text>
        )}
        {panel.results.length > 0 && <LabRows results={panel.results} />}
        {panel.conclusion && (
          <div>
            <Text size="sm" fw={600}>
              Conclusion
            </Text>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {panel.conclusion}
            </Text>
          </div>
        )}
        <Text size="xs" c="dimmed">
          This report came without a file, so these are the details that were sent.
          {panel.results.length > 0 && ' Tests with numbers are charted over time in Labs & Logs.'}
        </Text>
      </Stack>
    </Modal>
  );
}
