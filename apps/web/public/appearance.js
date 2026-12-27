// Runs before the stylesheet to avoid a white flash on a dark desktop.
;(() => {
  const root = document.documentElement
  const key = 'idk.appearance'
  const system = matchMedia('(prefers-color-scheme: dark)')
  function apply(value) {
    const mode = ['dark', 'light'].includes(value) ? value : 'system'
    const scheme = mode === 'system' ? (system.matches ? 'dark' : 'light') : mode
    root.dataset.appearance = mode
    root.dataset.scheme = scheme
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', scheme === 'dark' ? '#191920' : '#ffffff')
    document.dispatchEvent(new Event('idk:appearance-change'))
  }
  function read() {
    try {
      apply(localStorage.getItem(key))
    } catch {
      apply('system')
    }
  }
  system.addEventListener('change', () => apply(root.dataset.appearance))
  window.addEventListener('storage', (event) => {
    if (!event.key || event.key === key) read()
  })
  document.addEventListener('idk:appearance', (event) => {
    if (!['system', 'light', 'dark'].includes(event.detail)) return
    apply(event.detail)
    try {
      localStorage.setItem(key, event.detail)
    } catch {}
  })
  read()
})()
