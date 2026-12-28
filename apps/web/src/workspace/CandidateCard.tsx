import { memo, useMemo, type CSSProperties } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  ClipboardCheck,
  CodeXml,
  Columns2,
  FileText,
  GitBranch,
  Maximize2,
  MessageCircle,
  Minimize2,
  MoreHorizontal,
  PanelsTopLeft,
  Pencil,
  Pin,
  Sparkles,
  Undo2,
  Workflow,
} from 'lucide-react'
import {
  formats,
  type Artifact,
  type Candidate,
  type Constraint,
  type ElementPin,
  type Job,
  type Options,
  type Round,
  type Workspace,
} from '@idk/contracts'
import { classNames, clean, Empty, IconButton, Menu, routeName } from '../common.tsx'
import type { Request } from '../Composer.tsx'
import DocumentView, { ExportMenu } from '../Document.tsx'
import { letter } from '../Notes.tsx'
import Preview from '../Preview.tsx'
import { RunPlaceholder } from '../RunPanel.tsx'
import { useStreamForRun } from '../state/streams.tsx'
import type { CandidatePair } from './ConfirmModal.tsx'

const toneStyles: CSSProperties[] = ['#7255df', '#267e82', '#c96f39', '#7f69d8', '#a4517e', '#426cbe'].map(
  (tone) => ({ '--tone': tone }) as CSSProperties,
)

type Props = {
  c: Candidate
  index: number
  artifact?: Artifact
  job?: Job
  format: Round['format']
  state: Workspace
  options: Options
  blind: boolean
  checked: boolean
  display: boolean
  listLength: number
  dependsCount: number
  evaluationExists: boolean
  onFocus: (candidateId: string) => void
  onToggleEnlarge: (candidateId: string) => void
  onOpenInsight: () => void
  onNotify: (msg: string) => void
  onAccept: (pair: CandidatePair) => void
  onEvaluate: (c: Candidate) => void
  onTraceImpact: (c: Candidate) => void
  onCompare: (c: Candidate) => void
  onGenerate: (request: Request) => void
  onBuild: (c: Candidate) => void
  onEditDoc: (pair: CandidatePair) => void
  onReject: (c: Candidate) => void
  onRejectReason: (c: Candidate, why: string) => void
  onRetry: (c: Candidate, job: Job) => void
  onSelectPortion: (item: CandidatePair & { target: ElementPin }) => void
  onKeep: (c: Candidate, p: Omit<Constraint, 'id'>) => void
  onSaveVersion: (c: Candidate, a: Artifact) => void
  onChoose: (c: Candidate) => void
}

export const CandidateCard = memo(function CandidateCard({
  c,
  index,
  artifact: a,
  job,
  format,
  state,
  options,
  blind,
  checked,
  display,
  listLength,
  dependsCount,
  evaluationExists,
  onFocus,
  onToggleEnlarge,
  onOpenInsight,
  onNotify,
  onAccept,
  onEvaluate,
  onTraceImpact,
  onCompare,
  onGenerate,
  onBuild,
  onEditDoc,
  onReject,
  onRejectReason,
  onRetry,
  onSelectPortion,
  onKeep,
  onSaveVersion,
  onChoose,
}: Props) {
  const stream = useStreamForRun(!a && job ? job.id : undefined)
  const html = ['prototype', 'code'].includes(format) && a?.files['index.html']
  const parts = useMemo(
    () =>
      a ? [...a.parts, { label: '전체 방향', value: clean(a.title + ' · ' + a.summary, 1500) }] : undefined,
    [a],
  )

  return (
    <section
      aria-label={letter(index) + ' 후보'}
      className={classNames('candidate', checked && 'chosen', c.rejected && 'rejected')}
      onPointerDown={() => onFocus(c.id)}
      style={toneStyles[index % 6]}
    >
      <div className="candidate-head">
        <b className="letter">{letter(index)}</b>
        <button
          className="candidate-name"
          title={a ? a.summary : c.angle}
          onClick={() => (listLength > 1 ? onToggleEnlarge(c.id) : onOpenInsight())}
        >
          <strong className="truncate">{a?.title ?? c.angle}</strong>
          {c.route && (
            <small className="truncate">{blind ? '블라인드 비교' : routeName(c.route, options)}</small>
          )}
        </button>
        {job?.result?.warnings?.length ? (
          <IconButton
            className="warn"
            label="확인이 필요한 내용"
            onClick={() => onNotify(job.result!.warnings!.join(' · '))}
          >
            <AlertTriangle />
          </IconButton>
        ) : null}
        {c.selected && <CheckCircle2 size={16} className="purple" aria-label="확정함" />}
        {listLength > 1 && (
          <IconButton label={display ? '모두 보기' : '크게 보기'} onClick={() => onToggleEnlarge(c.id)}>
            {display ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
        {a && (
          <Menu
            align="end"
            trigger={
              <button className="icon-btn" aria-label="후보 작업">
                <MoreHorizontal />
              </button>
            }
            options={[
              {
                label: '이 결과로 확정',
                icon: <ClipboardCheck />,
                disabled: c.rejected,
                run: () => onAccept({ c, a }),
              },
              {
                label: evaluationExists ? '평가 보기' : '사용 후기 남기기',
                icon: <CheckCircle2 />,
                run: () => onEvaluate(c),
              },
              ...(dependsCount
                ? [
                    {
                      label: '변경 영향',
                      icon: <Workflow />,
                      detail: dependsCount + '개 하위 탐색과 연결된 파일·검사',
                      run: () => onTraceImpact(c),
                    },
                  ]
                : []),
              {
                label: '버전 비교',
                icon: <Columns2 />,
                disabled: c.rejected,
                run: () => onCompare(c),
              },
              {
                label: '여기에서 분기',
                icon: <GitBranch />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', parentIds: [c.id] }),
              },
              {
                label: '제품 명세 만들기',
                icon: <FileText />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', format: 'plan', parentIds: [c.id] }),
              },
              {
                label: 'UI·UX 시안 만들기',
                icon: <PanelsTopLeft />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', format: 'prototype', parentIds: [c.id] }),
              },
              {
                label: 'AI로 구현',
                icon: <Sparkles />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'implement', format: 'code', parentIds: [c.id] }),
              },
              { label: '코드 열기', icon: <CodeXml />, run: () => onBuild(c) },
              {
                label: '문서 편집',
                icon: <Pencil />,
                detail: dependsCount ? '변경 검토 대상 ' + dependsCount + '개' : undefined,
                run: () => onEditDoc({ c, a }),
              },
              { label: '의견과 요구사항', icon: <MessageCircle />, run: onOpenInsight },
            ]}
          />
        )}
      </div>
      {c.rejected ? (
        <Empty
          icon={<Ban />}
          title="이 방향을 제외했습니다."
          description="다음 탐색에서 같은 방향을 피합니다."
        >
          <div className="row-center flex-wrap">
            <button className="secondary small" onClick={() => onReject(c)}>
              <Undo2 size={14} />
              제외 취소
            </button>
            <button
              className="ghost small"
              onClick={() => {
                const why = window.prompt(
                  '다음 탐색에서 피하고 싶은 점을 적어주세요. 입력하지 않아도 됩니다.',
                  c.notes ?? '',
                )
                if (why !== null) onRejectReason(c, why)
              }}
            >
              {c.notes ? '이유 수정' : '이유 추가'}
            </button>
          </div>
        </Empty>
      ) : !a ? (
        <RunPlaceholder job={job} c={c} stream={stream} onRetry={() => job && onRetry(c, job)} />
      ) : (
        <>
          {html ? (
            <Preview
              html={html}
              onEdit={(target) => onSelectPortion({ c, a, target })}
              onSelect={(el) => onKeep(c, { element: el, label: '화면 요소', value: el.selector })}
            />
          ) : (
            <DocumentView
              artifact={a}
              state={state}
              pin={(p) => onKeep(c, p)}
              onChange={(next) => onSaveVersion(c, next)}
            />
          )}
          {a.proposal && (
            <div className="recommended">
              <div>
                <strong>
                  {formats[a.proposal.format]} · {a.proposal.angles.length}개 방향
                </strong>
                {a.proposal.angles.map((angle, i) => (
                  <p key={i}>
                    <b>{letter(i)}</b> {clean(angle, 140)}
                  </p>
                ))}
              </div>
              <button
                className="primary small"
                onClick={() =>
                  onGenerate({
                    action: 'refine',
                    format: a.proposal!.format,
                    parentIds: [c.id],
                    proposal: a.proposal,
                  })
                }
              >
                제안 검토하기
                <ArrowRight size={15} />
              </button>
            </div>
          )}
          <div className="candidate-foot">
            <button
              aria-pressed={checked}
              className={classNames('small', checked ? 'primary' : 'secondary')}
              onClick={() => onChoose(c)}
            >
              <Check size={15} />
              {checked ? '선택됨' : '선택'}
            </button>
            <Menu
              trigger={
                <button className="ghost small">
                  <Pin size={15} />
                  고정
                </button>
              }
              label="다음 탐색에도 유지할 요소"
              options={parts!.map((p) => ({
                label: clean(p.label, 30),
                detail: clean(p.value, 70),
                selected: state.pins.some((k) => k.value === p.value),
                run: () => onKeep(c, p),
              }))}
            />
            <IconButton label="이 방향 제외" onClick={() => onReject(c)}>
              <Ban />
            </IconButton>
            <span className="grow" />
            {display && (
              <button
                className="secondary small single-next"
                onClick={() => (c.selected ? onEvaluate(c) : onAccept({ c, a }))}
              >
                {c.selected ? (evaluationExists ? '평가 보기' : '후기 남기기') : '결과 확정'}
              </button>
            )}
            {!html && (
              <IconButton label="문서 편집" onClick={() => onEditDoc({ c, a })}>
                <Pencil />
              </IconButton>
            )}
            <ExportMenu
              artifact={a}
              state={state}
              child={
                <button className="icon-btn" aria-label="내보내기">
                  <ArrowRight style={{ transform: 'rotate(-45deg)' }} />
                </button>
              }
            />
          </div>
        </>
      )}
    </section>
  )
})
