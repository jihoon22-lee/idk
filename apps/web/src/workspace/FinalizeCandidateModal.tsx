import { useState } from 'react'
import type { Artifact, Candidate, Workspace } from '@idk/contracts/lite'
import { Modal } from '../common.tsx'
import { ExportMenu } from '../Document.tsx'
import { btn, ui } from '../ui/primitives.tsx'

export type CandidatePair = { c: Candidate; a: Artifact }

type Props = {
  confirm: CandidatePair
  state: Workspace
  onClose: () => void
  onConfirm: (c: Candidate, a: Artifact, reason: string) => void
}

export function FinalizeCandidateModal({ confirm, state, onClose, onConfirm }: Props) {
  const [reason, describe] = useState(confirm.c.notes ?? '')
  return (
    <Modal title="결과 확정" close={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          onConfirm(confirm.c, confirm.a, reason)
        }}
      >
        <strong className="text-[15px] font-semibold text-ink">{confirm.a.title}</strong>
        <p className="text-[13px] text-muted leading-relaxed">{confirm.a.summary}</p>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-ink">
          선택한 이유 · 선택 사항
          <textarea
            className={ui.input + ' font-normal min-h-20 resize-y'}
            value={reason}
            maxLength={1500}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <div className="flex items-center justify-between gap-2">
          <ExportMenu artifact={confirm.a} state={state} />
          <button type="submit" className={btn('primary', 'md')}>
            확정하기
          </button>
        </div>
      </form>
    </Modal>
  )
}
