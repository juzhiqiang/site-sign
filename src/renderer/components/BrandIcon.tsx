interface BrandIconProps {
  size?: number
}

export function BrandIcon({ size = 28 }: BrandIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="sitesign-brand-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2997FF" />
          <stop offset="52%" stopColor="#0071E3" />
          <stop offset="100%" stopColor="#004999" />
        </linearGradient>
        <linearGradient id="sitesign-brand-rim" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#00234D" stopOpacity="0.32" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#sitesign-brand-bg)" />
      <rect x="3" y="3" width="58" height="58" rx="15" stroke="url(#sitesign-brand-rim)" strokeWidth="2" />
      <rect
        x="12"
        y="12"
        width="40"
        height="40"
        rx="10"
        fill="#FFFFFF"
        fillOpacity="0.16"
        stroke="#FFFFFF"
        strokeOpacity="0.32"
        strokeWidth="1.2"
      />
      <path
        d="M 18 35 L 27.5 44.5 L 45.5 25"
        stroke="#FFFFFF"
        strokeWidth="6.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 48.5 9.5 C 49 13 50.5 14.5 54 15 C 50.5 15.5 49 17 48.5 20.5 C 48 17 46.5 15.5 43 15 C 46.5 14.5 48 13 48.5 9.5 Z"
        fill="#E0F2FE"
      />
    </svg>
  )
}
