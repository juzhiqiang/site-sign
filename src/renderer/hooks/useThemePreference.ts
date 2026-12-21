import { useCallback, useEffect, useState } from 'react'
import type { ThemePreference } from '../components/TopBar'

const THEME_STORAGE_KEY = 'sitesign-theme'

function readInitialTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // ignore storage errors
  }
  return 'system'
}

export function useThemePreference(): {
  effectiveTheme: 'light' | 'dark'
  cycleTheme: () => void
} {
  const [theme, setTheme] = useState<ThemePreference>(readInitialTheme)
  const [systemDark, setSystemDark] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  )

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent): void => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') {
      delete root.dataset.theme
      try {
        localStorage.removeItem(THEME_STORAGE_KEY)
      } catch {
        // ignore storage errors
      }
    } else {
      root.dataset.theme = theme
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme)
      } catch {
        // ignore storage errors
      }
    }
  }, [theme])

  const effectiveTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

  const cycleTheme = useCallback((): void => {
    setTheme((prev) => {
      if (prev === 'system') return systemDark ? 'light' : 'dark'
      if (prev === 'light') return 'dark'
      return 'light'
    })
  }, [systemDark])

  return { effectiveTheme, cycleTheme }
}
