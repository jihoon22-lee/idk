import { useDark } from '../Appearance.tsx'
import { loader, Editor } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import worker from 'monaco-editor/editor/editor.worker.js?worker'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import { language } from './shared.ts'

// Monaco's default AMD loader contacts a CDN. Use only the ESM bundle and
// its locally served worker. No language server can upload project text.
const scope = globalThis as typeof globalThis & { MonacoEnvironment?: { getWorker: () => Worker } }
scope.MonacoEnvironment = { getWorker: () => new worker() }
loader.config({ monaco: monaco as unknown as typeof import('monaco-editor') })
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
    { token: 'key', foreground: '7846BD' },
    { token: 'string', foreground: '177665' },
  ],
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#292634',
    'editor.lineHighlightBackground': '#f7f6ff',
    'editorLineNumber.foreground': '#96939E',
    'editorLineNumber.activeForeground': '#603AC4',
    'editor.selectionBackground': '#e6e0ff',
  },
})

export default function MonacoPane({
  file,
  value,
  change,
  identity,
}: {
  file: string
  value: string
  change: (v: string) => void
  identity: string
}) {
  const dark = useDark()
  return (
    <Editor
      key={identity + file}
      path={
        'file:///idk/' +
        encodeURIComponent(identity) +
        '/' +
        file.split('/').map(encodeURIComponent).join('/')
      }
      language={language(file)}
      value={value}
      theme={dark ? 'vs-dark' : 'idk-light'}
      onChange={(next) => change(next ?? '')}
      loading={<div className="bld-empty">편집기를 여는 중…</div>}
      options={{
        ariaLabel: file + ' 코드 편집기',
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
        tabFocusMode: true,
      }}
      saveViewState={false}
    />
  )
}
