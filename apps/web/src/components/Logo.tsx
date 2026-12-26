/**
 * Boshi's logo: a plum whose crease is a turning page. Decorative, as the name is always beside it.
 * Medplum's logo is a plum too, so this one has no stem, its leaf points left, and it holds a
 * record, not a cross: keep it that way. The same drawing is in apps/web/public/favicon.svg,
 * apps/web/public/apple-touch-icon.png and website/logo.svg.
 */
export function Logo({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path d="M31 14C22 15 14 11 11 3C20 1 29 5 31 14Z" fill="var(--mantine-color-shiso-7)" />
      <g transform="translate(5 11) scale(.84)">
        <path
          d="M29.5 6.3C17 22 17 48 28.4 60.8C14 59 3 48.6 3 33C3 15 15 2.8 29.5 6.3Z"
          fill="var(--mantine-color-plum-7)"
        />
        <path
          d="M33.6 8C21 23 21 47 32.3 61C48 61 61 50 61 33C61 15 48.5 2 33.6 8Z"
          fill="var(--mantine-color-plum-4)"
        />
        <path
          d="M34.5 25H48M34.5 33H50M34.5 41H42.5"
          stroke="#fff"
          strokeWidth={3.8}
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
