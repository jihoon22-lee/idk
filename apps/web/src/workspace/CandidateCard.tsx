import { lazy, memo, Suspense, useMemo, type CSSProperties } from 'react'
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
import { Busy, classNames, clean, Empty, Menu, routeName } from '../common.tsx'
import { askPrompt } from '../ConfirmDialog.tsx'
import type { Request } from '../Composer.tsx'
import DocumentView, { ExportMenu } from '../Document.tsx'
import { letter } from '../Notes.tsx'
import Preview from '../Preview.tsx'
import { RunPlaceholder } from '../RunPanel.tsx'
import { useStreamForRun } from '../state/streams.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import type { CandidatePair } from './FinalizeCandidateModal.tsx'
import { PinStatusBadge } from './PinStatusBadge.tsx'

const ImageView = lazy(() => import('../formats/ImageView.tsx'))
const DiagramView = lazy(() => import('../formats/DiagramView.tsx'))
const SlideView = lazy(() => import('../formats/SlideView.tsx'))
const AppView = lazy(() => import('../formats/AppView.tsx'))
const ElicitationCards = lazy(() => import('../ElicitationCards.tsx'))

// WCAG AA >= 5.4:1 contrast tones for candidate badges across light and dark modes.
const toneStyles: CSSProperties[] = ['#5a3ec8', '#15696d', '#9c4c1c', '#6149b8', '#8f3868', '#2c539e'].map(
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
  syncWidth?: number
  onSyncWidth?: (w: number) => void
  syncStage?: string
  onSyncStage?: (s: string) => void
  syncSlide?: number
  onSyncSlide?: (index: number) => void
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
  syncWidth,
  onSyncWidth,
  syncStage,
  onSyncStage,
  syncSlide,
  onSyncSlide,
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
  const html =
    format !== 'image' && ['prototype', 'code'].includes(format) ? a?.files['index.html'] : undefined
  const hasMedia = Boolean(a?.media?.length) && (format === 'image' || !a?.files['index.html'])
  const hasDiagram = !html && !hasMedia && Boolean(a?.diagram?.code.trim())
  const hasSlides = !html && !hasMedia && !hasDiagram && Boolean(a?.slides?.length)
  const hasApp = !html && !hasMedia && !hasDiagram && !hasSlides && Boolean(a?.app)
  const hasElicitation = Boolean(a?.elicitation)
  const parts = useMemo(
    () =>
      a ? [...a.parts, { label: '전체 방향', value: clean(a.title + ' · ' + a.summary, 1500) }] : undefined,
    [a],
  )

  return (
    <section
      aria-label={letter(index) + ' 후보'}
      className={classNames(
        'candidate @container relative isolate flex flex-col min-w-0 min-h-0 flex-[1_0_min(366px,96%)] max-[780px]:flex-[1_0_100%] overflow-hidden rounded-lg max-[780px]:rounded-md border bg-panel shadow-card snap-center transition-[border-color,box-shadow] duration-150',
        checked ? 'chosen border-accent ring-2 ring-accent/25' : 'border-line',
        c.rejected && 'rejected bg-soft border-dashed border-edge',
      )}
      onPointerDown={() => onFocus(c.id)}
      style={toneStyles[index % 6]}
    >
      <div className="candidate-head flex items-center flex-none min-w-0 min-h-[54px] max-[780px]:min-h-[48px] gap-2 max-[780px]:gap-1.5 px-3.5 py-2.5 max-[780px]:px-3 max-[780px]:py-2 border-b border-line">
        <b className="letter grid place-items-center shrink-0 h-7 w-7 max-[780px]:h-6.5 max-[780px]:w-6.5 rounded-sm text-[13px] font-bold leading-none">
          {letter(index)}
        </b>
        <button
          type="button"
          className="candidate-name flex flex-col text-left mr-auto ml-0.5 min-w-0 flex-1 rounded-xs"
          title={a ? a.summary : c.angle}
          onClick={() => (listLength > 1 ? onToggleEnlarge(c.id) : onOpenInsight())}
        >
          <strong className="truncate max-w-full text-sm font-semibold tracking-tight text-ink @max-[310px]:text-[13px]">
            {a?.title ?? c.angle}
          </strong>
          {c.route && (
            <small className="truncate max-w-full text-[11px] text-muted">
              {blind ? '블라인드 비교' : routeName(c.route, options)}
            </small>
          )}
        </button>
        {job?.result?.pinStatuses?.length ? (
          <PinStatusBadge compact statuses={job.result.pinStatuses} />
        ) : null}
        {job?.result?.warnings?.length ? (
          <button
            type="button"
            className={ui.iconBtnSm + ' text-caution hover:bg-caution-bg hover:text-caution'}
            aria-label="확인이 필요한 내용"
            title="확인이 필요한 내용"
            onClick={() => onNotify(job.result!.warnings!.join(' · '))}
          >
            <AlertTriangle size={16} />
          </button>
        ) : null}
        {c.selected && (
          <CheckCircle2 size={16} role="img" className="text-accent shrink-0" aria-label="확정함" />
        )}
        {listLength > 1 && (
          <button
            type="button"
            className={ui.iconBtnSm}
            aria-label={display ? '모두 보기' : '크게 보기'}
            title={display ? '모두 보기' : '크게 보기'}
            onClick={() => onToggleEnlarge(c.id)}
          >
            {display ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}
        {a && (
          <Menu
            align="end"
            trigger={
              <button type="button" className={ui.iconBtnSm} aria-label="후보 작업" title="후보 작업">
                <MoreHorizontal size={16} />
              </button>
            }
            options={[
              {
                label: '이 결과로 확정',
                icon: <ClipboardCheck size={16} />,
                disabled: c.rejected,
                run: () => onAccept({ c, a }),
              },
              {
                label: evaluationExists ? '평가 보기' : '사용 후기 남기기',
                icon: <CheckCircle2 size={16} />,
                run: () => onEvaluate(c),
              },
              ...(dependsCount
                ? [
                    {
                      label: '변경 영향',
                      icon: <Workflow size={16} />,
                      detail: dependsCount + '개 하위 탐색과 연결된 파일·검사',
                      run: () => onTraceImpact(c),
                    },
                  ]
                : []),
              {
                label: '버전 비교',
                icon: <Columns2 size={16} />,
                disabled: c.rejected,
                run: () => onCompare(c),
              },
              {
                label: '여기에서 분기',
                icon: <GitBranch size={16} />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', parentIds: [c.id] }),
              },
              {
                label: '제품 명세 만들기',
                icon: <FileText size={16} />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', format: 'plan', parentIds: [c.id] }),
              },
              {
                label: 'UI·UX 시안 만들기',
                icon: <PanelsTopLeft size={16} />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'branch', format: 'prototype', parentIds: [c.id] }),
              },
              {
                label: 'AI로 구현',
                icon: <Sparkles size={16} />,
                disabled: c.rejected,
                run: () => onGenerate({ action: 'implement', format: 'code', parentIds: [c.id] }),
              },
              { label: '코드 열기', icon: <CodeXml size={16} />, run: () => onBuild(c) },
              {
                label: '문서 편집',
                icon: <Pencil size={16} />,
                detail: dependsCount ? '변경 검토 대상 ' + dependsCount + '개' : undefined,
                run: () => onEditDoc({ c, a }),
              },
              { label: '의견과 요구사항', icon: <MessageCircle size={16} />, run: onOpenInsight },
            ]}
          />
        )}
      </div>
      {c.rejected ? (
        <Empty
          icon={<Ban size={22} />}
          title="이 방향을 제외했습니다."
          description="다음 탐색에서 같은 방향을 피합니다."
        >
          <div className="flex items-center justify-center flex-wrap gap-2 mt-2">
            <button type="button" className={btn('secondary', 'sm')} onClick={() => onReject(c)}>
              <Undo2 size={14} />
              제외 취소
            </button>
            <button
              type="button"
              className={btn('ghost', 'sm')}
              onClick={() => {
                void askPrompt({
                  title: c.notes ? '제외 이유 수정' : '제외 이유 추가',
                  message: '다음 탐색에서 피하고 싶은 점을 적어주세요. 입력하지 않아도 됩니다.',
                  label: '피하고 싶은 점',
                  defaultValue: c.notes ?? '',
                  placeholder: '예: 구성이 복잡하거나 톤이 맞지 않음',
                  confirmLabel: '저장',
                  maxLength: 2000,
                  multiline: true,
                }).then((why) => {
                  if (why !== null) onRejectReason(c, why)
                })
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
              syncWidth={syncWidth}
              onSyncWidth={onSyncWidth}
              syncStage={syncStage}
              onSyncStage={onSyncStage}
              onEdit={(target) => onSelectPortion({ c, a, target })}
              onSelect={(el) => onKeep(c, { element: el, label: '화면 요소', value: el.selector })}
            />
          ) : hasMedia ? (
            <Suspense fallback={<Busy text="이미지를 여는 중" />}>
              <ImageView artifact={a} state={state} pin={(p) => onKeep(c, p)} />
            </Suspense>
          ) : hasDiagram ? (
            <Suspense fallback={<Busy text="다이어그램을 여는 중" />}>
              <DiagramView
                artifact={a}
                state={state}
                pin={(p) => onKeep(c, p)}
                onChange={(next) => onSaveVersion(c, next)}
              />
            </Suspense>
          ) : hasSlides ? (
            <Suspense fallback={<Busy text="슬라이드를 여는 중" />}>
              <SlideView
                artifact={a}
                state={state}
                pin={(p) => onKeep(c, p)}
                onChange={(next) => onSaveVersion(c, next)}
                slideIndex={syncSlide}
                onSlideIndex={onSyncSlide}
              />
            </Suspense>
          ) : hasApp ? (
            <Suspense fallback={<Busy text="앱을 여는 중" />}>
              <AppView artifact={a} state={state} pin={(p) => onKeep(c, p)} />
            </Suspense>
          ) : hasElicitation && a.elicitation ? (
            <div className="flex flex-1 min-h-0 overflow-auto p-3">
              <Suspense fallback={<Busy text="질문 카드를 여는 중" />}>
                <ElicitationCards
                  form={a.elicitation}
                  onSkip={() => onNotify('사전 선택을 건너뛰었습니다. 바로 생성할 수 있습니다.')}
                  onSubmit={(selections) => {
                    const summary = a
                      .elicitation!.questions.flatMap((q) => {
                        const chosen = (selections[q.id] ?? []).flatMap((oid) => {
                          const opt = q.options.find((o) => o.id === oid)
                          return opt ? [opt.title] : []
                        })
                        return chosen.length ? [`${q.prompt}: ${chosen.join(', ')}`] : []
                      })
                      .join(' / ')
                    if (summary) onKeep(c, { label: '사전 선택', value: summary.slice(0, 400) })
                    onNotify('선택을 이번 회차 조건에만 반영했습니다.')
                  }}
                />
              </Suspense>
            </div>
          ) : (
            <DocumentView
              artifact={a}
              state={state}
              pin={(p) => onKeep(c, p)}
              onChange={(next) => onSaveVersion(c, next)}
            />
          )}
          {a.proposal && (
            <div className="flex items-center gap-3.5 px-4 py-3.5 bg-accent-soft border-t border-accent-edge/50 text-[13px] leading-relaxed shrink-0 @max-[510px]:flex-col @max-[510px]:items-stretch @max-[510px]:gap-2 @max-[510px]:p-3">
              <div className="flex-1 max-h-[19vh] @max-[510px]:max-h-[16dvh] overflow-auto [scrollbar-width:thin]">
                <strong className="text-link font-semibold">
                  {formats[a.proposal.format]} · {a.proposal.angles.length}개 방향
                </strong>
                {a.proposal.angles.map((angle, i) => (
                  <p key={i} className="mt-1.5 text-ink">
                    <b className="text-link mr-1">{letter(i)}</b> {clean(angle, 140)}
                  </p>
                ))}
              </div>
              <button
                type="button"
                className={btn('primary', 'sm', 'primary shrink-0')}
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
          <div className="candidate-foot flex items-center flex-none min-w-0 min-h-[54px] max-[780px]:min-h-[48px] gap-1.5 @max-[310px]:gap-1 px-3.5 py-2 max-[780px]:px-2.5 @max-[310px]:px-2 border-t border-line bg-panel">
            <button
              type="button"
              aria-pressed={checked}
              title={checked ? '선택 해제' : '이 후보 선택'}
              className={btn(checked ? 'primary' : 'secondary', 'sm', '@max-[310px]:px-2')}
              onClick={() => onChoose(c)}
            >
              <Check size={15} />
              {checked ? '선택됨' : '선택'}
            </button>
            <Menu
              trigger={
                <button
                  type="button"
                  title="다음 탐색에도 유지할 요소 고정"
                  className={btn('ghost', 'sm', '@max-[310px]:px-2')}
                >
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
            <button
              type="button"
              className={ui.iconBtnSm + ' hover:text-error hover:bg-error-bg'}
              aria-label="이 방향 제외"
              title="이 방향 제외"
              onClick={() => onReject(c)}
            >
              <Ban size={16} />
            </button>
            <span className="grow" />
            {!display && (
              <button
                type="button"
                title={c.selected ? '확정됨 · 평가 보기' : '이 결과로 확정'}
                className={btn(
                  c.selected ? 'secondary' : 'ghost',
                  'sm',
                  classNames(
                    '@max-[439px]:hidden px-2',
                    c.selected
                      ? 'border-accent-edge bg-accent-soft text-link hover:bg-accent-soft'
                      : 'text-body hover:text-link',
                  ),
                )}
                onClick={() => (c.selected ? onEvaluate(c) : onAccept({ c, a }))}
              >
                {c.selected ? <CheckCircle2 size={14} /> : <ClipboardCheck size={14} />}
                {c.selected ? '확정됨' : '확정'}
              </button>
            )}
            <button
              type="button"
              title="여기에서 분기"
              className={btn('ghost', 'sm', '@max-[519px]:hidden px-2')}
              onClick={() => onGenerate({ action: 'branch', parentIds: [c.id] })}
            >
              <GitBranch size={14} />
              분기
            </button>
            <button
              type="button"
              aria-label="버전 비교"
              title="버전 비교"
              className={btn('ghost', 'sm', '@max-[589px]:hidden px-2 @max-[649px]:px-1.5')}
              onClick={() => onCompare(c)}
            >
              <Columns2 size={14} />
              <span className="@max-[649px]:hidden">버전 비교</span>
            </button>
            {display && (
              <button
                type="button"
                title={c.selected ? (evaluationExists ? '평가 보기' : '후기 남기기') : '이 결과 확정'}
                className={btn(
                  'secondary',
                  'sm',
                  'single-next text-link border-accent-edge hover:bg-accent-soft hover:border-accent @max-[382px]:hidden',
                )}
                onClick={() => (c.selected ? onEvaluate(c) : onAccept({ c, a }))}
              >
                {c.selected ? (evaluationExists ? '평가 보기' : '후기 남기기') : '결과 확정'}
              </button>
            )}
            {!html && (
              <button
                type="button"
                className={ui.iconBtnSm}
                aria-label="문서 편집"
                title="문서 편집"
                onClick={() => onEditDoc({ c, a })}
              >
                <Pencil size={15} />
              </button>
            )}
            <ExportMenu
              artifact={a}
              state={state}
              child={
                <button type="button" className={ui.iconBtnSm} aria-label="내보내기" title="내보내기">
                  <ArrowRight size={16} className="-rotate-45" />
                </button>
              }
            />
          </div>
        </>
      )}
    </section>
  )
})
