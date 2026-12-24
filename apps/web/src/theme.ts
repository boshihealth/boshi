import { createTheme, type CSSVariablesResolver, type MantineColorsTuple } from '@mantine/core';

/*
 * Boshi's look, from the design direction in the Stitch mockups: warm umeboshi tones instead of
 * clinical blues. Plum for actions and the current page, shiso green for good news, warm bark for
 * "needs attention", and a washi-paper background with white cards and hairline borders.
 * Each palette runs light (0) to dark (9); shade 7 is the main colour.
 */

const plum: MantineColorsTuple = [
  '#FFECED',
  '#FFDADB',
  '#FFB2B9',
  '#E8818C',
  '#C9586A',
  '#B04656',
  '#9E3B4A',
  '#7F2334',
  '#620C20',
  '#40000F',
];

const shiso: MantineColorsTuple = [
  '#EEF8EA',
  '#DDF9D4',
  '#CCE7C4',
  '#A9C9A1',
  '#86AA7F',
  '#6A8A64',
  '#5A7655',
  '#4D6449',
  '#34492F',
  '#20361D',
];

const bark: MantineColorsTuple = [
  '#FFEDE6',
  '#FFDBCC',
  '#FFCBB3',
  '#E7A07A',
  '#C77750',
  '#A85E37',
  '#8F4A25',
  '#713410',
  '#562000',
  '#3A1400',
];

/** Named surface colours, for the few places that need them directly. */
export const surfaces = {
  page: '#FFF8F6',
  card: '#FFFFFF',
  recessed: '#FFF0EE',
  panel: '#FAEBE8',
  border: '#DCC0C1',
  text: '#211A19',
  mutedText: '#554243',
} as const;

const sans = 'Commissioner, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export const theme = createTheme({
  colors: { plum, shiso, bark },
  primaryColor: 'plum',
  primaryShade: 7,
  fontFamily: sans,
  fontFamilyMonospace: '"Source Code Pro", ui-monospace, monospace',
  headings: {
    fontFamily: '"Crimson Pro", Georgia, serif',
    fontWeight: '600',
    sizes: {
      h1: { fontSize: '2.5rem', lineHeight: '1.15' },
      h2: { fontSize: '1.875rem', lineHeight: '1.2' },
      h3: { fontSize: '1.375rem', lineHeight: '1.27' },
      h4: { fontSize: '1.125rem', lineHeight: '1.33' },
    },
  },
  radius: { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' },
  defaultRadius: 'md',
  spacing: { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' },
  components: {
    Card: { defaultProps: { withBorder: true, radius: 'lg', padding: 'lg' } },
    Paper: { defaultProps: { radius: 'lg' } },
    Modal: { defaultProps: { radius: 'lg' } },
    Badge: { defaultProps: { radius: 'xl', variant: 'light' } },
  },
});

/** Page background, text and border colours, so every Mantine component picks them up. */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-body': surfaces.page,
    '--mantine-color-text': surfaces.text,
    '--mantine-color-dimmed': surfaces.mutedText,
    '--mantine-color-default-border': surfaces.border,
  },
  dark: {},
});
