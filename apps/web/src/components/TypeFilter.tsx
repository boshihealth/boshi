import { CheckIcon, Combobox, Group, InputBase, Text, useCombobox } from '@mantine/core';

const ALL = 'all';

/** Which types to show, any number of them. None chosen means all. */
export function TypeFilter({
  types,
  value,
  onChange,
}: {
  types: string[];
  value: string[];
  onChange: (types: string[]) => void;
}) {
  const combobox = useCombobox({
    onDropdownClose: () => {
      combobox.resetSelectedOption();
    },
  });
  const [only] = value;
  const summary =
    only === undefined ? 'All types' : value.length === 1 ? only : `${String(value.length)} types`;
  const option = (key: string, label: string, chosen: boolean) => (
    <Combobox.Option key={key} value={key} active={chosen} aria-selected={chosen}>
      <Group gap="sm" wrap="nowrap">
        <CheckIcon size={12} style={{ flexShrink: 0, opacity: chosen ? 1 : 0 }} />
        <span>{label}</span>
      </Group>
    </Combobox.Option>
  );
  return (
    <Combobox
      store={combobox}
      width={280}
      position="bottom-start"
      onOptionSubmit={(type) => {
        if (type === ALL) {
          onChange([]);
          combobox.closeDropdown();
        } else {
          // Stays open, to choose more than one.
          onChange(value.includes(type) ? value.filter((t) => t !== type) : [...value, type]);
        }
      }}
    >
      <Combobox.Target targetType="button">
        <InputBase
          component="button"
          type="button"
          pointer
          radius="xl"
          size="md"
          aria-label={`Filter by type: ${summary}`}
          rightSection={<Combobox.Chevron />}
          rightSectionPointerEvents="none"
          onClick={() => {
            combobox.toggleDropdown();
          }}
        >
          <Text span inherit truncate display="block">
            {summary}
          </Text>
        </InputBase>
      </Combobox.Target>
      <Combobox.Dropdown>
        <Combobox.Options
          aria-label="Types"
          aria-multiselectable
          mah={320}
          style={{ overflowY: 'auto' }}
        >
          {option(ALL, 'All types', value.length === 0)}
          {types.map((t) => option(t, t, value.includes(t)))}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
