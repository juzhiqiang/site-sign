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
          <stop offset="0%" stopColor="#24C28E" />
          <stop offset="55%" stopColor="#137857" />
          <stop offset="100%" stopColor="#0A4333" />
        </linearGradient>
        <linearGradient id="sitesign-brand-rim" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#06281F" stopOpacity="0.32" />
        </linearGradient>
        <linearGradient id="sitesign-brand-spark" x1="42" y1="8" x2="56" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="100%" stopColor="#6EE7B7" />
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
        fillOpacity="0.14"
        stroke="#FFFFFF"
        strokeOpacity="0.28"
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
        fill="url(#sitesign-brand-spark)"
      />
    </svg>
  )
}
