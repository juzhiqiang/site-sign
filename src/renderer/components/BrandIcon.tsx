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
      <rect x="2" y="2" width="60" height="60" rx="16" fill="#0066cc" />
      <path
        d="M 18 35 L 27.5 44.5 L 46 24"
        stroke="#ffffff"
        strokeWidth="6.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="48.5" cy="15.5" r="4" fill="#ffffff" fillOpacity="0.88" />
    </svg>
  )
}
