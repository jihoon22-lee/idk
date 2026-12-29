import {
  Children,
  cloneElement,
  isValidElement,
  memo,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import gfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'

type CodeToken = { kind: 'plain' | 'comment' | 'string' | 'keyword' | 'number'; text: string }

const CODE_KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'def',
  'default',
  'delete',
  'do',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'if',
  'impl',
  'import',
  'in',
  'interface',
  'let',
  'match',
  'new',
  'nil',
  'none',
  'null',
  'of',
  'package',
  'private',
  'pub',
  'public',
  'raise',
  'readonly',
  'return',
  'select',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'where',
  'while',
  'with',
  'yield',
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'INTO',
  'UPDATE',
  'DELETE',
  'CREATE',
  'TABLE',
  'JOIN',
  'ORDER',
  'GROUP',
  'BY',
  'AND',
  'OR',
  'NOT',
  'AS',
  'LIMIT',
])

const HASH_COMMENT_LANGS = new Set([
  'py',
  'python',
  'sh',
  'bash',
  'zsh',
  'shell',
  'yaml',
  'yml',
  'toml',
  'rb',
  'ruby',
  'r',
])

function tokenizeCode(code: string, lang?: string): CodeToken[] {
  const hashComments = !!lang && HASH_COMMENT_LANGS.has(lang.toLowerCase())
  const pattern = hashComments
    ? /(\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_]\w*\b)/g
    : /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|<!--[\s\S]*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_]\w*\b)/g

  const tokens: CodeToken[] = []
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) tokens.push({ kind: 'plain', text: code.slice(last, match.index) })
    const value = match[0]
    let kind: CodeToken['kind'] = 'plain'
    if (
      value.startsWith('//') ||
      value.startsWith('/*') ||
      value.startsWith('<!--') ||
      (hashComments && value.startsWith('#'))
    ) {
      kind = 'comment'
    } else if (value.startsWith('"') || value.startsWith("'") || value.startsWith('`')) {
      kind = 'string'
    } else if (/^(?:0x|\d)/.test(value)) {
      kind = 'number'
    } else if (CODE_KEYWORDS.has(value)) {
      kind = 'keyword'
    }
    tokens.push({ kind, text: value })
    last = match.index + value.length
  }
  if (last < code.length) tokens.push({ kind: 'plain', text: code.slice(last) })
  return tokens
}

function tokenClass(kind: CodeToken['kind']): string | undefined {
  if (kind === 'comment') return 'text-muted italic'
  if (kind === 'string') return 'text-good'
  if (kind === 'keyword') return 'text-link font-semibold'
  if (kind === 'number') return 'text-caution'
  return undefined
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children)
  return ''
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const child = Children.toArray(children).find((c) => isValidElement(c)) as
    ReactElement<{ className?: string; children?: ReactNode }> | undefined
  const className = child?.props.className ?? ''
  const langMatch = /language-([\w-]+)/.exec(className)
  const lang = langMatch?.[1]
  const raw = extractText(child ? child.props.children : children).replace(/\n$/, '')
  const tokens = useMemo(() => (raw.length <= 40000 ? tokenizeCode(raw, lang) : null), [raw, lang])

  function copyCode() {
    void navigator.clipboard
      .writeText(raw)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => {})
  }

  return (
    <div className="my-3 overflow-hidden rounded-[10px] border border-line bg-soft">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-panel/70 px-3 py-1.5 text-[11px] font-medium text-muted">
        <span className="font-mono uppercase tracking-wide">{lang || 'code'}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-[11px] font-semibold text-body transition-colors hover:bg-surface-hover hover:text-ink"
          onClick={copyCode}
        >
          {copied ? <Check size={12} className="text-good" /> : <Copy size={12} />}
          {copied ? '복사됨' : '복사'}
        </button>
      </div>
      <pre className="!m-0 !border-0 !rounded-none !bg-transparent overflow-x-auto !px-3.5 !py-3 font-mono text-xs leading-relaxed">
        <code>
          {tokens
            ? tokens.map((tok, i) => {
                const cls = tokenClass(tok.kind)
                return cls ? (
                  <span key={i} className={cls}>
                    {tok.text}
                  </span>
                ) : (
                  tok.text
                )
              })
            : raw}
        </code>
      </pre>
    </div>
  )
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildHighlightRegex(pins: string[]): RegExp | null {
  const unique = Array.from(new Set(pins.map((p) => p.trim()).filter((p) => p.length >= 2))).sort(
    (a, b) => b.length - a.length,
  )
  if (!unique.length) return null
  const pattern = unique.map((p) => escapeRegExp(p).replace(/\s+/g, '\\s+')).join('|')
  try {
    return new RegExp(`(${pattern})`, 'g')
  } catch {
    return null
  }
}

function highlightNode(node: ReactNode, regex: RegExp | null, keyPrefix = 'hl'): ReactNode {
  if (!regex || node === null || node === undefined || typeof node === 'boolean') return node
  if (typeof node === 'string') {
    if (!regex.test(node)) return node
    regex.lastIndex = 0
    const parts: ReactNode[] = []
    let last = 0
    let match: RegExpExecArray | null
    let idx = 0
    while ((match = regex.exec(node)) !== null) {
      if (match.index > last) parts.push(node.slice(last, match.index))
      parts.push(
        <mark key={`${keyPrefix}-${idx++}`} className="bg-accent-soft text-ink rounded-xs px-0.5">
          {match[0]}
        </mark>,
      )
      last = match.index + match[0].length
      if (!match[0].length) break
    }
    if (last < node.length) parts.push(node.slice(last))
    return parts.length ? parts : node
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => highlightNode(child, regex, `${keyPrefix}-${i}`))
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (
      typeof node.type === 'string' &&
      (node.type === 'code' || node.type === 'pre' || node.type === 'mark')
    ) {
      return node
    }
    if (node.props.children === undefined) return node
    return cloneElement(node, undefined, highlightNode(node.props.children, regex, keyPrefix))
  }
  return node
}

const REMARK_PLUGINS = [gfm]
const EMPTY_PINS: string[] = []

/** Memoized Markdown renderer detached from global AppContext so streaming or unrelated UI updates
 * never re-parse large Markdown documents. */
export const Prose = memo(function Prose({ text, pins = EMPTY_PINS }: { text: string; pins?: string[] }) {
  const pinKey = pins.join('\0')
  const regex = useMemo(() => buildHighlightRegex(pinKey ? pinKey.split('\0') : []), [pinKey])
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) =>
        href?.startsWith('https://') ? (
          <a href={href} rel="noopener noreferrer" target="_blank">
            {highlightNode(children, regex, 'a')}
          </a>
        ) : (
          <span>{highlightNode(children, regex, 'span')}</span>
        ),
      img: ({ alt }) => <span>{alt}</span>,
      pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
      p: ({ children }) => <p>{highlightNode(children, regex, 'p')}</p>,
      li: ({ children }) => <li>{highlightNode(children, regex, 'li')}</li>,
      blockquote: ({ children }) => <blockquote>{highlightNode(children, regex, 'bq')}</blockquote>,
      td: ({ children }) => <td>{highlightNode(children, regex, 'td')}</td>,
      th: ({ children }) => <th>{highlightNode(children, regex, 'th')}</th>,
      h1: ({ children }) => <h1>{highlightNode(children, regex, 'h1')}</h1>,
      h2: ({ children }) => <h2>{highlightNode(children, regex, 'h2')}</h2>,
      h3: ({ children }) => <h3>{highlightNode(children, regex, 'h3')}</h3>,
      h4: ({ children }) => <h4>{highlightNode(children, regex, 'h4')}</h4>,
    }),
    [regex],
  )

  return (
    <ReactMarkdown remarkPlugins={REMARK_PLUGINS} skipHtml components={components}>
      {text}
    </ReactMarkdown>
  )
})
