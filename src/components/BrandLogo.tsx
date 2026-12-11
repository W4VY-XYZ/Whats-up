export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="4"
        y="4"
        width="56"
        height="56"
        rx="14"
        fill="var(--accent)"
        stroke="var(--border-ink)"
        strokeWidth="3"
      />
      <path
        d="M17 20C17 17.7909 18.7909 16 21 16H43C45.2091 16 47 17.7909 47 20V36C47 38.2091 45.2091 40 43 40H29L21 47V40H21C18.7909 40 17 38.2091 17 36V20Z"
        fill="var(--surface)"
        stroke="var(--border-ink)"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <path
        d="M32 22L36.5 31L32 34L27.5 31L32 22Z"
        fill="var(--accent)"
        stroke="var(--border-ink)"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <line x1="22" y1="26" x2="22" y2="31" stroke="var(--border-ink)" strokeWidth="2.2" strokeLinecap="round" />
      <line x1="42" y1="25" x2="42" y2="32" stroke="var(--border-ink)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
