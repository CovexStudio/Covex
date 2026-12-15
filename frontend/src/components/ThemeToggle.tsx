import { Monitor, Moon, Sun } from '../lib/icons.js'
import { useTheme } from './useTheme'
import { Button } from './ui/Button'

export default function ThemeToggle({ showLabel = false }) {
  const { theme, preference, toggleTheme } = useTheme()
  const current = preference || theme
  const next = current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system'
  const Icon = current === 'system' ? Monitor : theme === 'dark' ? Moon : Sun

  return (
    <Button
      variant="ghost"
      size={showLabel ? 'sm' : 'icon'}
      onClick={toggleTheme}
      aria-label={`Theme: ${current}. Switch to ${next}`}
      title={`Theme: ${current}. Switch to ${next}`}
      className={showLabel ? 'h-11 w-full justify-start gap-3 px-3' : 'h-11 w-11 sm:h-9 sm:w-9'}
    >
      <Icon className="h-4 w-4" />
      {showLabel ? <span className="capitalize">Theme: {current}</span> : <span className="sr-only">Theme: {current}</span>}
    </Button>
  )
}
