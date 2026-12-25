import { Box, Stack, Text, Title, Typography } from '@mantine/core';
import { createElement, type ReactNode } from 'react';
import type { CdaDocument, CdaSection, NarrativeNode } from '../../member/ccda.ts';
import { formatRecordDate } from '../../member/records.ts';

/**
 * A CCD shown as plain sections: each section's title and its narrative text. The narrative was
 * already reduced to a short list of safe tags (see member/ccda.ts); here React renders those tags
 * with text children only, so nothing in the file can run code or load anything.
 */
export function CcdView({ doc }: { doc: CdaDocument }) {
  const facts = [
    doc.patient ? `For ${doc.patient}` : undefined,
    doc.author ? `From ${doc.author}` : undefined,
    formatRecordDate(doc.date),
  ].filter(Boolean);
  return (
    <Stack gap="md">
      <div>
        <Title order={3}>{doc.title}</Title>
        {facts.length > 0 && (
          <Text size="sm" c="dimmed">
            {facts.join(' · ')}
          </Text>
        )}
      </div>
      {doc.sections.length === 0 && (
        <Text c="dimmed">
          This document has no sections we can show. You can still download it.
        </Text>
      )}
      {doc.sections.map((section, i) => (
        <SectionView key={i} section={section} level={4} />
      ))}
    </Stack>
  );
}

function SectionView({ section, level }: { section: CdaSection; level: 4 | 5 | 6 }) {
  return (
    <Box component="section">
      <Title order={level} mb={4}>
        {section.title}
      </Title>
      {section.narrative.length > 0 ? (
        <Narrative nodes={section.narrative} />
      ) : (
        section.sections.length === 0 && (
          <Text size="sm" c="dimmed">
            Nothing recorded.
          </Text>
        )
      )}
      {section.sections.length > 0 && (
        <Stack gap="sm" mt="sm" pl="sm">
          {section.sections.map((sub, i) => (
            <SectionView key={i} section={sub} level={level === 4 ? 5 : 6} />
          ))}
        </Stack>
      )}
    </Box>
  );
}

/** Text from a file, as the short list of safe tags it was reduced to. */
export function Narrative({ nodes }: { nodes: NarrativeNode[] }) {
  return (
    // Wide tables scroll sideways inside it instead of stretching the page.
    <Typography style={{ overflowX: 'auto', fontSize: 'var(--mantine-font-size-sm)' }}>
      <div>{renderNodes(nodes)}</div>
    </Typography>
  );
}

function renderNodes(nodes: NarrativeNode[]): ReactNode[] {
  return nodes.map((node, i) => {
    if (typeof node === 'string') {
      return node;
    }
    const props: Record<string, unknown> = { key: i };
    if (node.colSpan) {
      props.colSpan = node.colSpan;
    }
    if (node.rowSpan) {
      props.rowSpan = node.rowSpan;
    }
    return node.tag === 'br'
      ? createElement('br', props)
      : createElement(node.tag, props, ...renderNodes(node.children));
  });
}
