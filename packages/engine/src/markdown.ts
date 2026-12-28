import { fromMarkdown } from 'mdast-util-from-markdown'

// A sentence is selected from rendered Markdown. Link URLs, definitions and
// comments are not visible text. Parse only once per document in this operation.
type Fragment = { type: string; children?: Fragment[]; value?: string; alt?: string | null }
function rendered(node: Fragment): string {
  if (node.type === 'html' || node.type === 'definition') return ''
  if (node.type === 'break') return '\n'
  if (node.children) {
    const block = ['root', 'list', 'listItem', 'blockquote'].includes(node.type)
    return node.children.map(rendered).join(block ? '\n' : '')
  }
  return node.value ?? node.alt ?? ''
}

export const visibleText = (markdown: string) => rendered(fromMarkdown(markdown))
