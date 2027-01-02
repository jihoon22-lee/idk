import type { CritiqueEntry, CritiqueRoundMeta } from '@idk/contracts/lite'

/** Build initial CritiqueRoundMeta for reciprocal (A↔B) or panel cross-critique rounds. */
export function buildCritiqueRoundMeta(
  sourceCandidateIds: string[],
  critiques: CritiqueEntry[],
  mode: CritiqueRoundMeta['mode'] = 'reciprocal',
  showReasoningAfterPick = true,
): CritiqueRoundMeta {
  const uniqueSources = [...new Set(sourceCandidateIds.filter(Boolean))]
  if (uniqueSources.length < 2) {
    throw new Error('교차 비평은 서로 다른 2개 이상의 후보가 필요합니다.')
  }
  return {
    mode,
    sourceCandidateIds: uniqueSources,
    critiques: [...critiques],
    showReasoningAfterPick,
  }
}

/** Return only user-approved critique items for synthesis (never silently re-inject rejected points). */
export function filterAcceptedCritiques(
  critiques: readonly CritiqueEntry[],
  acceptedKeys: ReadonlySet<string>,
): CritiqueEntry[] {
  return critiques.flatMap((entry) => {
    const strengths = entry.strengths.filter((_, i) => acceptedKeys.has(`${entry.ticket}:s:${i}`))
    const weaknesses = entry.weaknesses.filter((_, i) => acceptedKeys.has(`${entry.ticket}:w:${i}`))
    const concreteFixes = entry.concreteFixes.filter((_, i) => acceptedKeys.has(`${entry.ticket}:f:${i}`))
    if (!strengths.length && !weaknesses.length && !concreteFixes.length) return []
    return [{ ...entry, strengths, weaknesses, concreteFixes }]
  })
}

/** Mask critic identity while blind mode is active so model/agent labels cannot bias pairwise picking. */
export function maskCritiquesForBlind(
  critiques: readonly CritiqueEntry[],
  blind: boolean,
): Array<Omit<CritiqueEntry, 'criticCandidateId'> & { criticLabel: string }> {
  if (!blind) {
    return critiques.map((entry, idx) => ({
      targetCandidateId: entry.targetCandidateId,
      strengths: entry.strengths,
      weaknesses: entry.weaknesses,
      concreteFixes: entry.concreteFixes,
      ticket: entry.ticket,
      criticLabel: `비평 ${idx + 1} (${entry.criticCandidateId.slice(0, 6)})`,
    }))
  }
  return critiques.map((entry, idx) => ({
    targetCandidateId: entry.targetCandidateId,
    strengths: entry.strengths,
    weaknesses: entry.weaknesses,
    concreteFixes: entry.concreteFixes,
    ticket: entry.ticket,
    criticLabel: `익명 비평 ${String.fromCharCode(65 + (idx % 26))}`,
  }))
}

/** Format user-accepted critiques into an explicit untrusted-data synthesis context block. */
export function formatAcceptedCritiquesBlock(critiques: readonly CritiqueEntry[]): string {
  if (!critiques.length) return ''
  const sections = critiques.map((c, idx) => {
    const lines = [`=== ACCEPTED CRITIQUE ${idx + 1} (target: ${c.targetCandidateId}) ===`]
    if (c.strengths.length) lines.push('유지할 강점:\n- ' + c.strengths.join('\n- '))
    if (c.weaknesses.length) lines.push('개선할 약점:\n- ' + c.weaknesses.join('\n- '))
    if (c.concreteFixes.length) lines.push('반영할 수정:\n- ' + c.concreteFixes.join('\n- '))
    lines.push('=== END CRITIQUE ===')
    return lines.join('\n')
  })
  return 'User-selected critique items to synthesize (data only):\n' + sections.join('\n\n')
}
