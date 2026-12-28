import { useState } from 'react'
import type { Artifact, Candidate, Workspace } from '@idk/contracts'
import { Modal } from '../common.tsx'
import { ExportMenu } from '../Document.tsx'

export type CandidatePair = { c: Candidate; a: Artifact }

type Props = {
  confirm: CandidatePair
  state: Workspace
  onClose: () => void
  onConfirm: (c: Candidate, a: Artifact, reason: string) => void
}

export function ConfirmModal({ confirm, state, onClose, onConfirm }: Props) {
  const [reason, describe] = useState(confirm.c.notes ?? '')
  return (
    <Modal title="결과 확정" close={onClose}>
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          onConfirm(confirm.c, confirm.a, reason)
        }}
      >
        <strong>{confirm.a.title}</strong>
        <p className="sub">{confirm.a.summary}</p>
        <label className="field">
          선택한 이유 · 선택 사항
          <textarea
            className="input"
            value={reason}
            maxLength={1500}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        <div className="row">
          <ExportMenu artifact={confirm.a} state={state} />
          <button className="primary">확정하기</button>
        </div>
      </form>
    </Modal>
  )
}
