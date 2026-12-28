import { useSyncExternalStore } from 'react'
import { Sun, Moon, Monitor } from 'lucide-react'

function subscribe(listener: () => void) {
  document.addEventListener('idk:appearance-change', listener)
  return () => document.removeEventListener('idk:appearance-change', listener)
}

export function useDark() {
  return useSyncExternalStore(subscribe, () => document.documentElement.dataset.scheme === 'dark')
}

const themes = [
  ['system', '기기 설정', Monitor],
  ['light', '밝게', Sun],
  ['dark', '어둡게', Moon],
] as const

export default function Appearance() {
  const selected = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.appearance ?? 'system',
  )
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-[11px] border border-line/70 bg-inset p-[3px] dark:bg-backdrop"
      role="group"
      aria-label="화면 모드"
    >
      {themes.map(([id, name, Icon]) => (
        <button
          key={id}
          type="button"
          title={name}
          aria-label={name}
          aria-pressed={selected === id}
          className="grid h-8 w-8 place-items-center rounded-sm text-muted transition-colors hover:text-ink aria-pressed:bg-panel aria-pressed:text-link aria-pressed:shadow-card dark:aria-pressed:bg-inset"
          onClick={() => document.dispatchEvent(new CustomEvent('idk:appearance', { detail: id }))}
        >
          <Icon size={15} />
        </button>
      ))}
    </div>
  )
}
