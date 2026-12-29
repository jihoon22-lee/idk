import { useEffect, useId, useState } from 'react'
import { Check, FileCode2, Folder, GitBranch, LoaderCircle, Search, Unplug } from 'lucide-react'
import { isActive, type Job, type Source, type Via } from '@idk/contracts'
import { baseJob, uid } from '@idk/engine'
import type { SourceProps } from '../buildProps.ts'
import { failText } from '../common.tsx'
import { btn, ui } from '../ui/primitives.tsx'
import { channel, messages, sameSource, sourceOf } from './shared.ts'

function resultFor(jobs: Job[], source: Source, via: Via, request?: Job) {
  if (request) return jobs.find((job) => job.id === request.id) ?? request
  return jobs.find(
    (job) => job.payload.kind === 'inspect' && job.payload.via === via && sameSource(sourceOf(job), source),
  )
}

export default function SourcePicker({
  state,
  jobs,
  options,
  patch,
  submit,
  signedIn,
  openLogin,
  openSettings,
  onToast,
  onDone,
}: SourceProps & { onDone?: () => void }) {
  const previous = state.sourceContext
  const attached = state.settings.source ?? previous?.source
  const [kind, setKind] = useState<Source['kind']>(attached?.kind ?? 'github')
  const [via, setVia] = useState<Via>(state.settings.via)
  const [ref, setRef] = useState(attached?.ref ?? '')
  const [request, setRequest] = useState<Job>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [paths, setPaths] = useState<string[]>(previous?.paths ?? [])
  const [filter, setFilter] = useState('')
  const [count, setCount] = useState(50)
  const label = useId()
  const mode = channel(via, options)
  const blocked = !mode || (kind === 'local' && !mode.local)
  const source = { kind, ref: ref.trim() }
  const job = resultFor(jobs, source, via, request)
  const busy = pending || !!(job && isActive(job))
  const info = job?.status === 'succeeded' ? job.result?.inspect : undefined
  const allowed = paths.filter((name) => info?.paths.includes(name))
  const matches = info?.paths.filter((name) => name.toLowerCase().includes(filter.trim().toLowerCase())) ?? []

  const infoDigest = info?.digest
  const prevDigest = previous?.digest
  const prevSourceKind = previous?.source.kind
  const prevSourceRef = previous?.source.ref
  useEffect(() => {
    if (
      infoDigest &&
      (kind !== prevSourceKind || ref.trim() !== prevSourceRef || infoDigest !== prevDigest)
    ) {
      setPaths([])
    }
  }, [infoDigest, kind, ref, prevSourceKind, prevSourceRef, prevDigest])
  function clear() {
    setRequest(undefined)
    setError('')
    setFilter('')
    setCount(50)
    setPaths([])
  }
  function changeKind(k: Source['kind']) {
    clear()
    setKind(k)
    setRef(attached?.kind === k ? attached.ref : '')
    if (k === 'local' && !mode?.local) {
      if (options.remote?.local && options.runner.connected) setVia('runner')
      else if (options.server.local) setVia('server')
    }
  }
  async function inspect() {
    if (!signedIn) return openLogin()
    if (blocked || busy || !source.ref) return
    if (kind === 'local' && !source.ref.startsWith('/')) {
      setError('개인 실행기에 등록한 절대 경로를 입력해 주세요.')
      return
    }
    setPending(true)
    setError('')
    try {
      setRequest(
        await submit({
          ...baseJob(state.settings, state.active || 'source', uid(), via),
          kind: 'inspect',
          source,
        }),
      )
    } catch (err) {
      setError(failText(err))
    } finally {
      setPending(false)
    }
  }
  async function apply(remove = false) {
    if (busy || (!remove && (!info || blocked))) return
    setError('')
    setPending(true)
    try {
      const context = remove || !info ? undefined : { source, paths: allowed, digest: info.digest }
      await patch({
        settings: {
          ...state.settings,
          source: context?.source,
          ...(remove ? {} : { via, location: kind === 'local' ? 'local' : state.settings.location }),
        },
        sourceContext: context,
      })
      onToast(
        remove ? '프로젝트 연결을 해제했습니다.' : '연결했습니다. 모델에 보낼 파일은 실행 전에 확인하세요.',
      )
      onDone?.()
    } catch (err) {
      setError(failText(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 min-w-0 text-[13px] text-ink">
      <div className={ui.segTrack + ' w-full'} role="group" aria-label="프로젝트 유형">
        <button
          type="button"
          className={ui.segItem + ' flex-1 min-h-9'}
          disabled={busy}
          aria-pressed={kind === 'github'}
          onClick={() => changeKind('github')}
        >
          <GitBranch size={15} />
          공개 GitHub
        </button>
        <button
          type="button"
          className={ui.segItem + ' flex-1 min-h-9'}
          disabled={busy}
          aria-pressed={kind === 'local'}
          onClick={() => changeKind('local')}
        >
          <Folder size={15} />
          로컬 폴더
        </button>
      </div>
      <div className="flex flex-col gap-2 min-w-0">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <label className="text-sm font-semibold text-ink" htmlFor={label}>
            {kind === 'github' ? '저장소 주소' : '등록된 프로젝트 경로'}
          </label>
          <select
            className={ui.select + ' min-h-8 text-[13px]'}
            aria-label="파일 확인 위치"
            disabled={busy}
            value={via}
            onChange={(event) => {
              clear()
              setVia(event.target.value as Via)
            }}
          >
            <option value="server">서버</option>
            <option value="runner">개인 실행기</option>
          </select>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <input
            type="text"
            className={ui.input + ' flex-1 min-w-0'}
            autoComplete="off"
            id={label}
            disabled={busy}
            spellCheck={false}
            placeholder={kind === 'github' ? 'https://github.com/owner/project' : '/home/me/projects/my-app'}
            value={ref}
            onChange={(e) => {
              clear()
              setRef(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void inspect()
              }
            }}
          />
          <button
            type="button"
            className={btn('secondary', 'md', 'shrink-0')}
            disabled={busy || blocked || !source.ref}
            onClick={() => void inspect()}
          >
            {busy ? <LoaderCircle size={15} className="spin" /> : <Search size={15} />}파일 확인
          </button>
        </div>
        <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
          {kind === 'github'
            ? '공개 저장소의 기본 브랜치를 읽습니다. 주소 끝에 #브랜치명을 붙일 수 있어요.'
            : '실행기의 IDK_LOCAL_ROOTS에 등록한 경로만 사용할 수 있습니다.'}
        </p>
        {kind === 'local' && via === 'runner' && (
          <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
            파일 확인을 누르면 경로 목록과 원본 지문이 idk 서버로 전송됩니다. 실행기 터미널에서 승인 요청을
            확인하세요.
          </p>
        )}
      </div>
      {blocked && (
        <div className={ui.noticeError}>
          <span>
            이 위치에서 프로젝트를 열 수 없습니다.{' '}
            <button
              type="button"
              className="bg-transparent border-0 p-0 text-inherit underline font-semibold"
              onClick={openSettings}
            >
              실행기 설정
            </button>
          </span>
        </div>
      )}
      {busy && (
        <p role="status" className="m-0 text-xs text-muted">
          {job && isActive(job) ? messages[job.status] : '요청 중'}…
        </p>
      )}
      {(error || job?.error) && (
        <p role="alert" className={ui.noticeError}>
          {error || job?.error}
        </p>
      )}
      {info && (
        <div className="flex flex-col gap-2 min-w-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <strong className="text-sm font-semibold text-ink">참고할 파일 · {allowed.length}개 선택</strong>
            <button
              type="button"
              className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
              disabled={!allowed.length || busy}
              onClick={() => setPaths([])}
            >
              선택 해제
            </button>
          </div>
          <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
            선택한 파일만 모델 입력 후보가 됩니다. 파일 선택 없이 연결하면 빌드에만 사용할 수 있습니다.
          </p>
          {info.paths.length > 8 && (
            <input
              className={ui.input}
              placeholder="파일 검색"
              aria-label="파일 검색"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value)
                setCount(50)
              }}
            />
          )}
          <div className="flex flex-col max-h-[min(230px,28dvh)] overflow-auto rounded-md border border-line p-1.5">
            {matches.slice(0, count).map((path) => {
              const checked = allowed.includes(path)
              return (
                <label
                  key={path}
                  className="flex items-center gap-2 cursor-pointer min-h-9 px-2.5 py-1.5 rounded-xs font-mono text-xs text-ink shrink-0 hover:bg-surface-hover has-[:checked]:bg-accent-soft"
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-accent cursor-pointer"
                    checked={checked}
                    disabled={busy || (!checked && allowed.length >= 180)}
                    onChange={() =>
                      setPaths((list) => (checked ? list.filter((p) => p !== path) : [...list, path]))
                    }
                  />
                  <FileCode2 size={15} className="text-muted shrink-0" aria-hidden="true" />
                  <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{path}</span>
                </label>
              )
            })}
            {matches.length === 0 && (
              <p className="p-2.5 m-0 text-xs text-muted">표시할 텍스트 파일이 없습니다.</p>
            )}
            {matches.length > count && (
              <button
                type="button"
                className={btn('ghost', 'sm', 'text-link hover:text-link self-start mt-1')}
                onClick={() => setCount((n) => n + 50)}
              >
                더 보기 · {matches.length - count}개 남음
              </button>
            )}
          </div>
          <p className="m-0 text-xs text-muted break-keep [overflow-wrap:anywhere]">
            기준 {info.digest.slice(0, 10)} · 텍스트 {info.paths.length}개
            {info.truncated ? ' · 파일 크기와 형식에 따라 일부 내용은 제외됩니다.' : ''}
          </p>
          {info.digest !== previous?.digest && sameSource(previous?.source, source) && (
            <p className={ui.noticeError}>원본이 달라졌습니다. 참고할 파일을 다시 선택해 주세요.</p>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        {attached ? (
          <button
            type="button"
            className={btn('ghost', 'sm', 'text-link hover:text-link px-2')}
            disabled={busy}
            onClick={() => void apply(true)}
          >
            <Unplug size={15} />
            연결 해제
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className={btn('primary', 'md')}
          disabled={busy || !info || blocked}
          onClick={() => void apply()}
        >
          <Check size={15} />
          {allowed.length ? allowed.length + '개 선택하고 연결' : '빌드용으로 연결'}
        </button>
      </div>
    </div>
  )
}
