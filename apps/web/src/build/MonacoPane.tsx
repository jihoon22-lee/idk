import { useEffect, useRef } from 'react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import worker from 'monaco-editor/editor/editor.worker.js?worker'
import { language } from './shared.ts'

const languageLoaders: Record<string, () => Promise<unknown>> = {
  javascript: () => import('monaco-editor/languages/definitions/javascript/register.js'),
  typescript: () => import('monaco-editor/languages/definitions/typescript/register.js'),
  html: () => import('monaco-editor/languages/definitions/html/register.js'),
  css: () => import('monaco-editor/languages/definitions/css/register.js'),
  xml: () => import('monaco-editor/languages/definitions/xml/register.js'),
  yaml: () => import('monaco-editor/languages/definitions/yaml/register.js'),
  markdown: () => import('monaco-editor/languages/definitions/markdown/register.js'),
  shell: () => import('monaco-editor/languages/definitions/shell/register.js'),
  python: () => import('monaco-editor/languages/definitions/python/register.js'),
  rust: () => import('monaco-editor/languages/definitions/rust/register.js'),
  go: () => import('monaco-editor/languages/definitions/go/register.js'),
  sql: () => import('monaco-editor/languages/definitions/sql/register.js'),
}
const loadedLanguages = new Map<string, Promise<void>>()

function ensureMonacoLanguage(lang: string): Promise<void> {
  const loader = languageLoaders[lang]
  if (!loader) return Promise.resolve()
  let pending = loadedLanguages.get(lang)
  if (!pending) {
    pending = loader().then(
      () => undefined,
      () => {
        loadedLanguages.delete(lang)
      },
    )
    loadedLanguages.set(lang, pending)
  }
  return pending
}

// Use only the local ESM bundle and worker. No CDN or external language server
// can upload project text.
const scope = globalThis as typeof globalThis & { MonacoEnvironment?: { getWorker: () => Worker } }
scope.MonacoEnvironment = { getWorker: () => new worker() }

monaco.languages.register({ id: 'json', extensions: ['.json'] })
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'key'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/\b(?:null|true|false)\b/, 'keyword'],
      [/-?[0-9]+(?:\.[0-9]+)?/, 'number'],
    ],
  },
})

monaco.editor.defineTheme('idk-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '8C899A', fontStyle: 'italic' },
    { token: 'keyword', foreground: '6947E9' },
    { token: 'key', foreground: '6947E9' },
    { token: 'string', foreground: '087564' },
    { token: 'number', foreground: 'B45309' },
    { token: 'type', foreground: '2563EB' },
    { token: 'tag', foreground: 'A3352C' },
    { token: 'attribute.name', foreground: '7846BD' },
    { token: 'attribute.value', foreground: '087564' },
  ],
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#1f1e29',
    'editorGutter.background': '#fbfbfd',
    'editor.lineHighlightBackground': '#f7f7fb',
    'editorLineNumber.foreground': '#96939e',
    'editorLineNumber.activeForeground': '#6947e9',
    'editor.selectionBackground': '#e6e0ff',
    'editor.inactiveSelectionBackground': '#f1edff',
    'editorCursor.foreground': '#6947e9',
    'editorIndentGuide.background1': '#eae9f0',
    'editorIndentGuide.activeBackground1': '#c9c5da',
    'editorWidget.background': '#ffffff',
    'editorWidget.border': '#dfdde8',
  },
})

monaco.editor.defineTheme('idk-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7B798C', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'C0AEFF' },
    { token: 'key', foreground: 'B6A3FF' },
    { token: 'string', foreground: '7DE0C8' },
    { token: 'number', foreground: 'FFCE88' },
    { token: 'type', foreground: '93C5FD' },
    { token: 'identifier', foreground: 'F2F1F8' },
    { token: 'tag', foreground: 'FFAAA6' },
    { token: 'attribute.name', foreground: 'FFCE88' },
    { token: 'attribute.value', foreground: '7DE0C8' },
    { token: 'delimiter', foreground: 'AEACC0' },
    { token: 'operator', foreground: 'C9BAFF' },
  ],
  colors: {
    'editor.background': '#191920',
    'editor.foreground': '#f2f1f8',
    'editorGutter.background': '#22222c',
    'editor.lineHighlightBackground': '#22222c',
    'editorLineNumber.foreground': '#7b798c',
    'editorLineNumber.activeForeground': '#b6a3ff',
    'editor.selectionBackground': '#2e264a',
    'editor.inactiveSelectionBackground': '#252531',
    'editorCursor.foreground': '#b6a3ff',
    'editorIndentGuide.background1': '#312f3f',
    'editorIndentGuide.activeBackground1': '#545168',
    'editorWidget.background': '#22222c',
    'editorWidget.border': '#3d3b4c',
    'scrollbarSlider.background': '#54516855',
    'scrollbarSlider.hoverBackground': '#54516888',
    'scrollbarSlider.activeBackground': '#b6a3ff66',
  },
})

function isDarkScheme() {
  return document.documentElement.dataset.scheme === 'dark'
}

function modelUri(identity: string, path: string) {
  const safePath = path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const prefix = identity ? encodeURIComponent(identity) + '/' : ''
  return monaco.Uri.parse('file:///' + prefix + safePath)
}

export default function MonacoPane({
  file,
  value,
  change,
  identity,
  knownPaths,
  onSave,
}: {
  file: string
  value: string
  change: (v: string) => void
  identity: string
  knownPaths?: readonly string[]
  onSave?: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const modelsRef = useRef<Map<string, monaco.editor.ITextModel>>(new Map())
  const viewStatesRef = useRef<Map<string, monaco.editor.ICodeEditorViewState | null>>(new Map())
  const activePathRef = useRef<string | null>(null)
  const syncingRef = useRef(false)
  const changeRef = useRef(change)
  const onSaveRef = useRef(onSave)
  const initialFileRef = useRef(file)
  const initialValueRef = useRef(value)
  changeRef.current = change
  onSaveRef.current = onSave
  initialFileRef.current = file
  initialValueRef.current = value

  // Keep Monaco theme synchronized with `data-scheme="dark"` changes on <html>.
  useEffect(() => {
    const syncTheme = () => {
      monaco.editor.setTheme(isDarkScheme() ? 'idk-dark' : 'idk-light')
    }
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-scheme'],
    })
    document.addEventListener('idk:appearance-change', syncTheme)
    return () => {
      observer.disconnect()
      document.removeEventListener('idk:appearance-change', syncTheme)
    }
  }, [])

  // Mount editor once per candidate identity and dispose all cached models cleanly on unmount.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const models = modelsRef.current
    const viewStates = viewStatesRef.current

    const firstPath = initialFileRef.current
    const firstValue = initialValueRef.current
    const firstUri = modelUri(identity, firstPath)
    const stray = monaco.editor.getModel(firstUri)
    if (stray && !stray.isDisposed()) stray.dispose()
    const firstLang = language(firstPath)
    const firstModel = monaco.editor.createModel(firstValue, firstLang, firstUri)
    void ensureMonacoLanguage(firstLang).then(() => {
      if (!firstModel.isDisposed()) monaco.editor.setModelLanguage(firstModel, firstLang)
    })
    models.set(firstPath, firstModel)
    activePathRef.current = firstPath

    const editor = monaco.editor.create(container, {
      model: firstModel,
      theme: isDarkScheme() ? 'idk-dark' : 'idk-light',
      ariaLabel: firstPath + ' 코드 편집기',
      fontSize: 13,
      lineHeight: 21,
      fontFamily: "'SFMono-Regular',Consolas,'Liberation Mono',monospace",
      cursorBlinking: 'solid',
      lineNumbersMinChars: 3,
      glyphMargin: false,
      automaticLayout: true,
      wordWrap: 'on',
      wrappingIndent: 'indent',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      stickyScroll: { enabled: false },
      renderWhitespace: 'selection',
      tabSize: 2,
      padding: { top: 14, bottom: 18 },
      roundedSelection: true,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      quickSuggestions: false,
      accessibilitySupport: 'auto',
      // Restore standard Tab indentation by default (Ctrl+M toggles tab-focus mode).
      tabFocusMode: false,
    })
    editorRef.current = editor

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current?.()
    })

    const sub = editor.onDidChangeModelContent(() => {
      if (syncingRef.current) return
      const model = editor.getModel()
      if (!model) return
      changeRef.current(model.getValue())
    })

    return () => {
      sub.dispose()
      editor.setModel(null)
      editor.dispose()
      editorRef.current = null
      activePathRef.current = null
      for (const model of models.values()) {
        if (!model.isDisposed()) model.dispose()
      }
      models.clear()
      viewStates.clear()
    }
  }, [identity])

  // Switch between cached per-file models while preserving undo history & view states.
  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const models = modelsRef.current
    const viewStates = viewStatesRef.current
    const prevPath = activePathRef.current

    if (prevPath && prevPath !== file) {
      viewStates.set(prevPath, editor.saveViewState())
    }

    const lang = language(file)
    let model = models.get(file)
    if (!model || model.isDisposed()) {
      const uri = modelUri(identity, file)
      const stray = monaco.editor.getModel(uri)
      if (stray && !stray.isDisposed()) stray.dispose()
      model = monaco.editor.createModel(value, lang, uri)
      models.set(file, model)
    } else if (model.getLanguageId() !== lang) {
      monaco.editor.setModelLanguage(model, lang)
    }
    const targetModel = model
    void ensureMonacoLanguage(lang).then(() => {
      if (!targetModel.isDisposed() && targetModel.getLanguageId() !== lang) {
        monaco.editor.setModelLanguage(targetModel, lang)
      }
    })

    syncingRef.current = true
    try {
      // Only sync content if it changed externally (e.g., single-file revert) so per-file undo history stays intact.
      if (model.getValue() !== value) {
        model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: value }], () => null)
        model.pushStackElement()
      }
      if (editor.getModel() !== model) {
        editor.setModel(model)
      }
    } finally {
      syncingRef.current = false
    }

    if (prevPath !== file) {
      const savedState = viewStates.get(file)
      if (savedState) editor.restoreViewState(savedState)
      editor.updateOptions({ ariaLabel: file + ' 코드 편집기' })
      activePathRef.current = file
    }
  }, [file, value, identity])

  // Dispose models for files that were removed or renamed away.
  useEffect(() => {
    if (!knownPaths) return
    const known = new Set(knownPaths)
    const models = modelsRef.current
    const viewStates = viewStatesRef.current
    for (const [path, model] of Array.from(models.entries())) {
      if (path === file || known.has(path)) continue
      if (!model.isDisposed()) model.dispose()
      models.delete(path)
      viewStates.delete(path)
    }
  }, [knownPaths, file])

  return (
    <div className="relative h-full w-full min-h-0 min-w-0 bg-surface">
      <div ref={containerRef} className="h-full w-full" />
    </div>
  )
}
