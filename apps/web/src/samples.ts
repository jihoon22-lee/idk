import { zlibSync } from 'fflate'
import { empty, now, uid } from '@idk/engine/lite'
import type { Artifact, Format, SlideItem, Workspace } from '@idk/contracts/lite'
import { samples, trend, type Sample } from './sample-catalog.ts'
export { samples, trend, type Sample }

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

/** Generate a crisp deterministic raster PNG data URL (no external requests, passes strict raster checks). */
function makePosterPng(
  bgTop: [number, number, number],
  bgBot: [number, number, number],
  accent: [number, number, number],
  stripe: [number, number, number],
  variant: number,
): string {
  const w = 240
  const h = 160
  const raw = new Uint8Array((1 + w * 3) * h)
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1)
    const rowOff = y * (1 + w * 3)
    raw[rowOff] = 0
    for (let x = 0; x < w; x++) {
      let r = Math.round(bgTop[0] + (bgBot[0] - bgTop[0]) * t)
      let g = Math.round(bgTop[1] + (bgBot[1] - bgTop[1]) * t)
      let b = Math.round(bgTop[2] + (bgBot[2] - bgTop[2]) * t)
      const dx = x - (variant === 0 ? 172 : variant === 1 ? 120 : 72)
      const dy = y - (variant === 0 ? 78 : variant === 1 ? 82 : 84)
      const dist = Math.hypot(dx, dy)
      if (variant === 0 && dist < 44) {
        ;[r, g, b] = accent
      } else if (variant === 1 && Math.abs(dx) < 52 && Math.abs(dy) < 36) {
        ;[r, g, b] = accent
      } else if (variant === 2 && dist < 48 && dist > 22) {
        ;[r, g, b] = accent
      }
      if (y >= 122 && y <= 134 && x >= 22 && x <= 218) {
        ;[r, g, b] = stripe
      }
      const p = rowOff + 1 + x * 3
      raw[p] = r
      raw[p + 1] = g
      raw[p + 2] = b
    }
  }
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)
  iv.setUint32(0, w, false)
  iv.setUint32(4, h, false)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = zlibSync(raw, { level: 6 })
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', idat)
  const c3 = pngChunk('IEND', new Uint8Array(0))
  const total = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let off = 0
  for (const part of [sig, c1, c2, c3]) {
    total.set(part, off)
    off += part.length
  }
  let bin = ''
  for (let i = 0; i < total.length; i++) bin += String.fromCharCode(total[i])
  return 'data:image/png;base64,' + btoa(bin)
}

const cards: Record<Sample['id'], [string, string, string, string][]> = {
  trip: [
    [
      '풍경부터 고르기',
      '원하는 풍경을 먼저 선택하고 그곳에서 보낼 하루를 계획합니다.',
      '사진 하나에 집중하는 첫 화면',
      '북마크로 코스를 담는 흐름',
    ],
    [
      '나의 하루 일정',
      '걷는 시간과 이동 경로가 보이는 일정표에서 바로 코스를 추가합니다.',
      '시간순으로 정리한 일정',
      '날짜가 다른 일정의 추가·삭제',
    ],
    [
      '테마별 추천',
      '호수와 산, 산책길 중 관심사에 따라 추천 코스를 찾습니다.',
      '테마에 맞춘 동적 추천',
      '장소를 바꾸어 비교하는 버튼',
    ],
  ],
  fund: [
    [
      '자산 흐름',
      '지금까지의 자산 변화를 큰 숫자와 추세선으로 살펴보세요.',
      '총 자산을 먼저 보여주는 요약',
      '기간별 추세 전환',
    ],
    [
      '오늘의 잔액',
      '이번 달 잔액과 변동액을 밝은 화면에서 함께 확인합니다.',
      '밝은 배경과 짙은 선',
      '기간별 수익 금액 표시',
    ],
    [
      '목표 달성률',
      '저축 목표까지 남은 금액을 확인하고 자유롭게 목표를 조정합니다.',
      '목표 달성률 강조',
      '목표 금액 직접 설정',
    ],
  ],
  sound: [
    [
      '소리의 색',
      '제품을 크게 보여주고 색상을 한 번에 비교하게 합니다.',
      '대담한 두 줄 헤드라인',
      '한 번에 색상을 바꾸는 버튼',
    ],
    [
      '제품 상세',
      '착용감과 배터리 성능을 비교하고 수량을 결정합니다.',
      '사진과 사양의 분리',
      '수량에 맞춘 금액 계산',
    ],
    [
      '나만의 조합',
      '제품을 원하는 색으로 바꾸면서 나만의 조합을 만듭니다.',
      '제품 중심의 세로형 구성',
      '확정한 조합을 요약',
    ],
  ],
  brief: [
    [
      '서점 주인의 편지',
      '책 한 권과 편지 한 장으로 매달 다시 찾을 이유를 만듭니다.',
      '책을 고르는 기준',
      '지난달 추천과 이어지는 짧은 편지',
    ],
    [
      '이웃의 책장',
      '다른 독자가 남긴 한 문장을 보고 다음 책을 고릅니다.',
      '동네 독자의 익명 추천',
      '읽고 난 뒤 한 줄 남기기',
    ],
    [
      '계절 책 산책',
      '동네의 산책길 한 곳과 그 길에 어울리는 책을 연결합니다.',
      '월별 테마 지도',
      '방문 스탬프와 다음 달 예고',
    ],
  ],
  essay: [
    ['천천히 가는 길', '짧은 에세이', '풍경으로 시작하는 문장', '작은 감각으로 돌아오는 결말'],
    ['현관 앞의 운동화', '친근한 편지', '가까운 사람에게 건네는 질문', '부담 없는 초대'],
    ['산책의 기술', '실용적인 매거진 원고', '쉽게 따라할 수 있는 세 단계', '오늘 시작하는 실험'],
  ],
  select: [
    ['이동 시간 우선', '가까운 곳에서 지키는 일상', '접근성 중심', '실제 이동 기록으로 확인'],
    ['집중 시간 우선', '방해받지 않는 공간에서 몰입', '소음과 환경 중심', '오전과 오후에 한 번씩 방문'],
    ['비용 우선', '고정비를 줄이는 조합', '유연한 단기 계약', '한 달간 사용 빈도를 확인'],
  ],
  arch: [
    [
      '동기 오케스트레이터',
      '단일 주문 서비스가 결제·재고·알림을 순서대로 조율합니다.',
      '흐름 추적이 단순한 직렬 오케스트레이션',
      '실패 시 보상 트랜잭션 즉시 실행',
    ],
    [
      '이벤트 기반 아웃박스',
      '주문 DB 트랜잭션과 Outbox 테이블로 비동기 메시지 유실을 막습니다.',
      '트랜잭션 아웃박스 패턴',
      '각 소비자의 멱등 처리 보장',
    ],
    [
      '상태 머신 사가',
      '주문의 수명 주기를 명시적 상태 전이와 타임아웃으로 제어합니다.',
      '상태 전이표 중심 설계',
      '지연 복구와 수동 재시도 경로 분리',
    ],
  ],
  deck: [
    [
      '지표 중심 리뷰',
      '핵심 성과 수치부터 보여주고 병목 해결 계획을 이어갑니다.',
      '큰 숫자 카드 우선 배치',
      '분기별 목표 대비 달성률 비교',
    ],
    [
      '고객 여정 스토리',
      '실제 사용자 흐름에서 발견한 마찰과 개선 전후를 나란히 봅니다.',
      '문제-실험-결과 3단 전개',
      '다음 분기 실험 가설 요약',
    ],
    [
      '의사결정 브리프',
      '선택지별 리소스와 리스크를 한눈에 비교해 결론에 도달합니다.',
      '2단 비교 레이아웃 활용',
      '즉시 승인 항목과 보류 항목 분리',
    ],
  ],
  poster: [
    [
      '웜 테라코타 로스트',
      '구운 원두의 온기를 짙은 에스프레소와 테라코타 원형 포인트로 강조합니다.',
      '따뜻한 어스 톤 그라데이션',
      '전면 원형 라벨 중심 구도',
    ],
    [
      '보태니컬 싱글오리진',
      '산지 농장의 산뜻한 산미를 깊은 포레스트 그린과 직선 프레임으로 표현합니다.',
      '깊은 녹색과 크림 대비',
      '중앙 사각 테이스팅 카드',
    ],
    [
      '미드나잇 디카페인',
      '저녁에도 가볍게 즐기는 디카페인을 인디고와 달빛 링 모티프로 담습니다.',
      '차분한 네이비와 골드 링',
      '야간 무드 타이포그래피',
    ],
  ],
  hook: [
    [
      '경량 지수 백오프',
      '외부 의존성 없이 fetch와 AbortSignal을 깔끔하게 감쌉니다.',
      '단일 함수형 API + Jitter',
      '429/5xx 상태 코드 선별 재시도',
    ],
    [
      'Retry-After 헤더 인식',
      '서버가 내려준 Retry-After 초·날짜 헤더를 우선 존중합니다.',
      '표준 HTTP 헤더 파싱 내장',
      '최대 지연 상한(capMs) 보호',
    ],
    [
      '구조화 이벤트 훅',
      '재시도 시도 횟수와 오류 원인을 onRetry 콜백으로 관측합니다.',
      '디버깅·로깅 훅 분리',
      '취소 시 타이머 즉시 해제',
    ],
  ],
}
const articles = [
  `건너편 빵집은 저녁 여덟 시에 불을 끈다. 몰랐던 일이다. 매일 그 앞을 지나 집으로 돌아오면서도.\n\n지난 수요일부터 한 정거장 먼저 내린다. 시간을 재 보니 십 분이 더 걸렸다. 신호등을 두 번 건너고, 고양이가 종종 앉아 있는 담벼락을 따라 걷는다. 집에 도착했을 때는 놀랍게도 회사에서 마지막으로 읽은 문장이 생각나지 않았다.\n\n오늘은 빵집 불이 꺼지기 전에 도착했다. 따뜻한 식빵을 한 봉지 샀다.`,
  `요즘은 어떻게 하루를 끝내? 나는 현관 앞에 운동화를 한 켤레 꺼내 놨어.\n\n집에 오자마자 한 바퀴만 돌고 들어오려고. 귀찮은 날엔 우편함까지만 가도 된다고 스스로에게 말해. 신기하게도 문을 열고 나면 조금만 더 가 보고 싶어져.\n\n이번 주에는 같이 걸을까? 십 분이면 충분해.`,
  `퇴근 직후의 십 분을 예약해 보자. 준비물은 편한 신발 한 켤레면 충분하다.\n\n## 익숙한 길에서 하나만 바꾸기\n늘 왼쪽으로 꺾던 모퉁이에서 오른쪽으로 가 보자.\n\n## 한 가지 소리 고르기\n나뭇잎 소리든, 열차 소리든 좋다. 오늘 처음 알아차린 소리를 찾아본다.\n\n## 돌아오면 한 줄 남기기\n내일 다시 들르고 싶은 곳을 적어 둔다. 오늘은 어느 길부터 걸을까?`,
]
function artifact(s: Sample, index: number, f = ''): Artifact {
  const [title, summary, a, b] = cards[s.id][index]
  const item: Artifact = {
    title,
    summary,
    parts: [
      { label: '표현', value: a },
      { label: '동작', value: b },
    ],
    markdown: '',
    sources: [],
    files: {},
  }
  if (s.id === 'essay') item.markdown = articles[index]
  else if (s.id === 'brief')
    item.markdown = `## 해결할 문제\n첫 방문 이후 새로 들어온 책을 발견하기 어렵다. ${a}에 집중한다.\n\n## 첫 경험\n주말에 방문한 독자는 입구의 작은 카드에서 이번 달 이야기를 발견한다. 관심이 생기면 책 일부를 읽고 다음 방문을 위한 실마리를 가져간다.\n\n## 반복할 이유\n${b}. 회원가입 없이도 참여할 수 있다.\n\n## 확인할 것\n- 한 달에 한 번 담당자가 내용을 바꿀 수 있어야 한다.\n- 첫 독자가 별도 설명 없이 다음 행동을 선택할 수 있어야 한다.\n- 다음 달에는 다시 찾아온 독자에게 직접 이유를 묻는다.`
  else if (s.id === 'select') {
    item.markdown =
      '### 이 선택을 확인하는 방법\n' + b + '. 숫자는 사용자가 직접 바꿀 수 있는 예시 점수입니다.'
    item.table = {
      columns: ['공간', '접근성', '조용함', '비용'],
      rows: [
        ['동네 공유 공간', '5', '2', '3'],
        ['작은 개인실', '2', '5', '2'],
        ['구립 열람실', '3', '3', '5'],
      ],
      weights: [
        [5, 2, 2],
        [2, 5, 2],
        [2, 2, 5],
      ][index],
    }
  } else if (s.id === 'arch') {
    const diagrams = [
      `flowchart LR
  %% 요청 진입
  Client[클라이언트] --> API[주문 API]
  subgraph Orchestrator[주문 오케스트레이터]
    API --> Pay[결제 승인]
    Pay --> Stock[재고 차감]
    Stock --> Notify[배송 알림]
  end
  %% 보상 경로
  Stock -. 실패 .-> Refund[결제 취소]`,
      `sequenceDiagram
  %% 트랜잭션 아웃박스
  participant C as 클라이언트
  participant O as 주문 서비스
  participant DB as PostgreSQL Outbox
  participant Q as 메시지 릴레이
  participant I as 재고·배송 워커
  C->>O: POST /orders (Idempotency-Key)
  O->>DB: 주문 저장 + Outbox 기록 (단일 트랜잭션)
  O-->>C: 202 Accepted
  Q->>DB: 미발행 이벤트 폴링
  Q->>I: order.created 전달
  I-->>DB: 멱등 키 확인 후 상태 갱신`,
      `stateDiagram-v2
  %% 주문 상태 전이
  [*] --> Created: 주문 접수
  Created --> PaymentPending: 결제 요청
  PaymentPending --> StockReserved: 결제 승인
  PaymentPending --> Cancelled: 결제 실패·타임아웃
  StockReserved --> Fulfilled: 출고 확정
  StockReserved --> Compensating: 재고 부족
  Compensating --> Cancelled: 환불 완료
  Fulfilled --> [*]`,
    ]
    const code = diagrams[index]
    item.diagram = { kind: 'mermaid', code }
    item.markdown = `### 설계 요점\n${a} 구조로 주문 경합과 부분 실패를 다룹니다.\n\n\`\`\`mermaid\n${code}\n\`\`\``
  } else if (s.id === 'deck') {
    const svgChart =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 130"><rect width="240" height="130" rx="10" fill="#f4f2fc"/><rect x="26" y="72" width="32" height="38" rx="4" fill="#a894f9"/><rect x="76" y="54" width="32" height="56" rx="4" fill="#8b6df7"/><rect x="126" y="38" width="32" height="72" rx="4" fill="#6f4bf0"/><rect x="176" y="22" width="32" height="88" rx="4" fill="#4f2fd6"/></svg>'
    const deckSets: SlideItem[][] = [
      [
        {
          id: 's1',
          title: 'Q3 제품 성과 리뷰',
          body: '핵심 활성 지표와 전환 병목 개선 결과를 정리했습니다.',
          layout: 'cover',
        },
        {
          id: 's2',
          title: '주간 활성 사용자 +34%',
          body: '- 온보딩 완료율 **61% → 78%**\n- 첫 비교 완료 시간 **4.2분 → 1.9분**\n- 7일 재방문율 **44%** 달성',
          layout: 'metric',
          visual: svgChart,
        },
        {
          id: 's3',
          title: '핵심 실험 비교',
          body: '- **실행한 것**: 무계정 예시 체험, 단축키 일괄 선택\n- **남은 병목**: 모바일 편집기 세로 공간, 대용량 파일 응답',
          layout: 'two-column',
        },
        {
          id: 's4',
          title: '다음 분기 우선순위',
          body: '1. 실시간 스트리밍 구조화 미리보기\n2. 상태별 자동 브라우저 캡처\n3. 탐색 지도 멀티선택 워크플로',
          layout: 'content',
          notes: '팀 합의 후 마일스톤 확정 예정',
        },
      ],
      [
        {
          id: 's1',
          title: '사용자 여정에서 찾은 전환점',
          body: '첫 방문 3분 안에 가치를 느끼게 만든 변화를 돌아봅니다.',
          layout: 'cover',
        },
        {
          id: 's2',
          title: '“직접 비교해 보니 바로 결정됐어요”',
          body: '블라인드 둘씩 고르기 도입 이후 최종 확정까지 걸린 라운드 수가 32% 줄었습니다.',
          layout: 'quote',
        },
        {
          id: 's3',
          title: '여정별 개선 전·후',
          body: '- **탐색 시작**: 빈 입력창 → 멀티모달 예시 10종\n- **후보 조합**: 수동 복사 → 결정론적 6종 믹서',
          layout: 'two-column',
        },
        {
          id: 's4',
          title: '다음 실험 가설',
          body: '- 프리셋 재사용이 반복 탐색 준비 시간을 절반으로 줄일 것이다.\n- 빌드 시각 회귀 비교가 수정 라운드를 줄일 것이다.',
          layout: 'content',
        },
      ],
      [
        {
          id: 's1',
          title: 'Q4 로드맵 의사결정 브리프',
          body: '두 가지 투자 옵션의 효과와 비용을 비교합니다.',
          layout: 'cover',
        },
        {
          id: 's2',
          title: '옵션 A vs 옵션 B',
          body: '- **옵션 A (성능·안정 집중)**: DB 인덱스·스트리밍·보안 격리 우선\n- **옵션 B (신규 포맷 확장)**: 오디오·영상 편집기 신규 구축',
          layout: 'two-column',
          visual: svgChart,
        },
        {
          id: 's3',
          title: '권장 실행 순서',
          body: '1단계 안정성 차단선 → 2단계 성능·접근성 → 3단계 핵심 확장 순으로 리스크를 최소화합니다.',
          layout: 'content',
        },
        {
          id: 's4',
          title: '오늘 결정할 항목',
          body: '- P2 포함 범위 확정\n- CI 성능 예산 기준 승인',
          layout: 'metric',
        },
      ],
    ]
    item.slides = deckSets[index]
    item.markdown = item.slides.map((sl, k) => `## ${k + 1}. ${sl.title}\n\n${sl.body}`).join('\n\n---\n\n')
  } else if (s.id === 'poster') {
    const configs: [
      [number, number, number],
      [number, number, number],
      [number, number, number],
      [number, number, number],
      string,
    ][] = [
      [
        [54, 31, 24],
        [102, 54, 38],
        [224, 114, 70],
        [246, 228, 208],
        'Warm espresso gradient with terracotta circle stamp and cream tasting bar',
      ],
      [
        [20, 56, 42],
        [44, 92, 68],
        [232, 238, 212],
        [164, 212, 168],
        'Deep botanical forest green package with centered cream tasting card',
      ],
      [
        [22, 27, 54],
        [46, 54, 98],
        [238, 198, 116],
        [192, 200, 238],
        'Midnight indigo decaf blend with gold lunar ring motif',
      ],
    ]
    const [top, bot, acc, bar, prompt] = configs[index]
    const src = makePosterPng(top, bot, acc, bar, index)
    item.media = [{ src, alt: `${title} 패키지 비주얼 시안`, width: 240, height: 160, prompt }]
    item.markdown = `### 비주얼 콘셉트\n${summary}\n\n- **주요 요소**: ${a}\n- **구도 포인트**: ${b}\n- 이미지 와이프 비교 버튼으로 두 시안을 겹쳐서 비교해 보세요.`
  } else if (s.id === 'hook') {
    const retryCode = [
      `export type RetryOptions = {
  attempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  signal?: AbortSignal
}

export async function fetchWithRetry(url: string, opts: RetryOptions = {}): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 3)
  const baseDelayMs = opts.baseDelayMs ?? 250
  const maxDelayMs = opts.maxDelayMs ?? 5000
  for (let i = 0; i < attempts; i++) {
    opts.signal?.throwIfAborted()
    const res = await fetch(url, { signal: opts.signal })
    if (res.ok || (res.status < 500 && res.status !== 429) || i === attempts - 1) return res
    const jitter = Math.random() * 100
    const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** i + jitter)
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, delay)
      opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(opts.signal?.reason) }, { once: true })
    })
  }
  throw new Error('Unreachable retry state')
}
`,
      `export function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const sec = Number(header)
  if (Number.isFinite(sec) && sec >= 0) return sec * 1000
  const dateMs = Date.parse(header)
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - Date.now()) : undefined
}

export async function fetchWithRetry(
  url: string,
  opts: { attempts?: number; capMs?: number; signal?: AbortSignal } = {},
): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 3)
  const capMs = opts.capMs ?? 10_000
  for (let i = 0; i < attempts; i++) {
    opts.signal?.throwIfAborted()
    const res = await fetch(url, { signal: opts.signal })
    if (res.ok || (res.status < 500 && res.status !== 429) || i === attempts - 1) return res
    const serverWait = parseRetryAfterMs(res.headers.get('retry-after'))
    const delay = Math.min(capMs, serverWait ?? 300 * 2 ** i)
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
  throw new Error('Retry attempts exhausted')
}
`,
      `export type RetryEvent = { attempt: number; status?: number; delayMs: number }

export async function fetchWithRetry(
  url: string,
  opts: { attempts?: number; signal?: AbortSignal; onRetry?: (ev: RetryEvent) => void } = {},
): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 4)
  for (let i = 0; i < attempts; i++) {
    opts.signal?.throwIfAborted()
    const res = await fetch(url, { signal: opts.signal })
    if (res.ok || (res.status < 500 && res.status !== 429) || i === attempts - 1) return res
    const delayMs = 200 * 2 ** i
    opts.onRetry?.({ attempt: i + 1, status: res.status, delayMs })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delayMs)
      const onAbort = () => { clearTimeout(timer); reject(opts.signal?.reason ?? new Error('Aborted')) }
      opts.signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
  throw new Error('Retry attempts exhausted')
}
`,
    ][index]
    const testCode = `import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchWithRetry } from './retry.ts'

test('fetchWithRetry stops immediately on aborted signal', async () => {
  const ctrl = new AbortController()
  ctrl.abort(new Error('cancelled'))
  await assert.rejects(() => fetchWithRetry('https://example.invalid', { signal: ctrl.signal }))
})
`
    item.files = { 'src/retry.ts': retryCode, 'src/retry.test.ts': testCode }
    item.markdown = `### 구현 전략\n${summary}\n\n- **핵심 설계**: ${a}\n- **안전 장치**: ${b}`
  } else {
    item.files['index.html'] = demoHtml(s.id, index, f)
    item.checks = [{ selector: 'button' }]
    item.markdown = `### 사용해 보기\n${b}을 확인해 보세요. 화면 크기와 데이터 상태를 바꿔 보거나 요소를 선택해 고정할 수 있습니다.\n\n### 디자인 의도\n${a}. 같은 입력으로 다른 후보와 비교해 보세요.`
  }
  return item
}
export async function example(s: Sample): Promise<Workspace> {
  let f = ''
  if (s.id === 'trip' || s.id === 'sound') {
    const img = await fetch('/art/' + (s.id === 'trip' ? 'alps' : 'audio') + '.webp').then((r) => r.blob())
    f = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(img)
    })
  }
  const id = uid()
  return {
    ...empty(),
    active: id,
    sample: s.id,
    rounds: [
      {
        id,
        createdAt: now(),
        format: s.format as Format,
        goal: s.goal,
        action: 'new',
        strategy: 'varied',
        change: '',
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        parents: [],
        blind: false,
        uploads: [],
        urls: [],
        search: false,
        candidates: [0, 1, 2].map((i) => ({
          id: uid(),
          angle: cards[s.id][i][0],
          content: artifact(s, i, f),
        })),
      },
    ],
  }
}
function demoHtml(kind: string, i: number, img: string) {
  const css = `*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;letter-spacing:-.03em}h1,h2,h3,p{margin:0}h1{font:700 clamp(36px,7vw,74px)/1.02 system-ui;letter-spacing:-.055em}button,input{font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:100px;padding:11px 18px}input{border:1px solid #aaa;max-width:70%}button:hover{filter:brightness(.88)}button:focus-visible{outline:3px solid #9982fb}header,.row{display:flex;justify-content:space-between;align-items:center;gap:12px}header{font-weight:680;position:relative;z-index:1}main{max-width:1220px;margin:auto;padding:clamp(18px,5vw,48px);min-height:100vh}section{padding:1.3rem 0;position:relative}small{font-size:12px;display:block;opacity:.75}.tiny{font-size:11px;letter-spacing:.08em;text-transform:uppercase}#alt{display:none;padding:24px;margin:32px;border-radius:18px;background:#f5f5f5;color:#242424;font-weight:600}body.alt main{display:none}body.alt #alt{display:block}body.long h1::after{content:' · 지금 가장 기대하는 새로운 시작을 자세히 살펴보세요';font-size:.85em;overflow-wrap:anywhere}#notes{margin-top:14px;font-weight:600}`
  let style = '',
    content = '',
    script = ''
  if (kind === 'trip') {
    style = `body{background:#f7f6ef;color:#112d36}.hero{background:linear-gradient(110deg,#0918228a,#02152700),url('${img}') center/cover;color:white;padding:24px;border-radius:22px;display:flex;flex-direction:column;justify-content:flex-end;min-height:clamp(235px,48vh,600px);margin-bottom:24px}.hero p{margin:12px 0}button{background:#193e39;color:white}.hero button{background:white;color:#10261d}li{list-style:none;display:flex;align-items:center;gap:15px;padding:16px 0;border-bottom:1px solid #15382629}ul{padding:0}li b{flex:1}em{font:italic 500 18px Georgia}span{font-size:12px}@media(min-width:700px){.hero{padding:45px} .mainrow{display:grid;grid-template-columns:1fr 1fr;gap:25px}}`
    const schedule = `<div><div class="row"><h2>오늘의 코스</h2><small id="saveCount">0곳 저장</small></div><ul>${['그린델발트 산책', '피르스트 전망대', '바흐알프 호수'].map((t, k) => `<li><span>${['09:00', '11:30', '14:00'][k]}</span><b>${t}</b><button data-add>+ 담기</button></li>`).join('')}</ul></div>`
    const hero = `<div class="hero" data-idk="hero"><span class="tiny">Swiss Alps · 01</span><h1 id="name">Grindelwald</h1><p id="topic">알프스의 초록 능선에서 보내는 하루</p><div><button id="next">다음 여행지 →</button></div></div>`
    content = `<header><em>Roam.</em><span>스위스 · 3박 4일</span></header><section class="${i === 1 ? 'mainrow' : ''}">${i === 2 ? '<div class="row" style="margin-bottom:18px"><button data-filter>호수</button><button data-filter>산길</button><button data-filter>마을</button></div>' : ''}${i === 1 ? schedule + hero : hero + schedule}<div id="notes" aria-live="polite"></div></section>`
    script = `let cur=0;function set(k){cur=k;nameEl.textContent=['Grindelwald','Interlaken','Lauterbrunnen'][k];topic.textContent=['알프스의 초록 능선에서 보내는 하루','두 호수 사이를 천천히 걷기','폭포가 흐르는 마을 탐험'][k]}
 const nameEl=document.querySelector('#name');document.querySelector('#next').onclick=()=>set((cur+1)%3)
 document.querySelectorAll('[data-filter]').forEach((b,j)=>b.onclick=()=>set([1,0,2][j]))
 document.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{let on=b.classList.toggle('added');b.textContent=on?'✓ 저장됨':'+ 담기';saveCount.textContent=document.querySelectorAll('.added').length+'곳 저장';notes.textContent=b.parentNode.querySelector('b').textContent+(on?'을 담았습니다.':'을 제외했습니다.')})`
  } else if (kind === 'fund') {
    style = `body{background:${i === 1 ? '#f6faf4;color:#173b33' : '#142c23;color:#f4fbf6'}}button{background:#ffffff22;color:inherit;border:1px solid #a2aa9738;padding:6px 14px}.active{background:#c5f8a8;color:#152819}h1{margin-top:8px;font-size:clamp(28px,6vw,66px)}svg{display:block;margin:18px 0;width:100%;height:clamp(140px,32vh,330px)}footer{display:flex;justify-content:space-between;gap:8px;margin-top:30px}footer div{padding:15px;border:1px solid #748a8044;flex:1;border-radius:12px}#gain{color:${i === 1 ? '#067058' : '#acf9a8'}}`
    content = `<header>Folio <small>My portfolio</small></header><section><small>총 자산</small><h1 data-idk="total">₩ 24,860,000</h1><p id="gain">+ 8.4% &nbsp; 지난 1개월</p>${i === 2 ? '<p id="progress"></p><input id="target" type="number" min="1000" value="35000000" aria-label="목표 금액"><button class="active" id="set">설정</button>' : ''}
 <svg viewBox="0 0 300 165" preserveAspectRatio="none"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#98ea88" stop-opacity=".45"/><stop offset="1" stop-color="#98ea88" stop-opacity="0"/></linearGradient></defs><path id="area" fill="url(#g)" d="${trend} V165 H0 Z"/><path id="line" fill="none" stroke="${i === 1 ? '#117765' : '#bcf595'}" stroke-width="2" d="${trend}"/></svg>
 <div class="row" data-idk="period">${['1주', '1개월', '6개월', '1년'].map((v, k) => `<button class="${k === 1 ? 'active' : ''}" data-filter>${v}</button>`).join('')}</div>
 <footer><div><small>현금</small><b>486만 원</b></div><div><small>투자</small><b>2,000만 원</b></div></footer></section>`
    script = `document.querySelectorAll('[data-filter]').forEach((b,j)=>b.onclick=()=>{document.querySelectorAll('[data-filter]').forEach(x=>x.classList.remove('active'));b.classList.add('active');gain.textContent='+ '+['1.2','8.4','12.5','23.9'][j]+'% · 지난 '+b.textContent;let d=['M0 90 L42 36 102 68 169 24 226 53 300 30','${trend}','M0 150 L64 120 110 128 160 112 205 72 239 90 300 34','M0 150 L42 128 89 94 130 111 199 57 227 85 254 13 300 23'][j];line.setAttribute('d',d);area.setAttribute('d',d+' V165 H0 Z')})
 if(document.querySelector('#set'))document.querySelector('#set').onclick=()=>{document.querySelector('#progress').textContent=Number(target.value)>0?'달성률 '+Math.round(24860000/Number(target.value)*100)+'%':'목표 금액을 입력하세요.'}`
  } else {
    style = `body{background:#ffdfc7;color:#381d12}main{position:relative}button{background:#2c1912;color:#fff}article{padding:18px 0;position:relative;z-index:1}h1{font-weight:730}img{width:100%;border-radius:20px}p{margin:14px 0}.swatch{width:28px;height:28px;padding:0;border:3px solid white;outline-offset:2px;margin-right:9px}.chosen{outline:1px solid currentColor}.purchase{display:flex;gap:8px;align-items:center;margin-top:26px}.purchase button{padding:10px 14px}${i === 0 ? '@media(min-width:630px){img{position:absolute;top:0;left:0;height:100%;object-fit:cover;border-radius:0}article{padding-top:13vh;width:45%}}' : i === 1 ? '@media(min-width:620px){section{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:30px}}' : 'img{height:44vh;object-fit:cover}'}`
    content = `<header>SONO® <small>Studio 01</small></header><section><img id="product" src="${img}" alt="헤드폰"><article><div class="tiny">Wireless headphones</div><h1 data-idk="headline">Sound<br>in color.</h1><p>${i === 1 ? '한 번 충전으로 36시간 · 240g' : '하루의 리듬에 색을 입히세요.'}</p><div><button class="swatch chosen" aria-label="오렌지" style="background:#ed691f"></button><button class="swatch" aria-label="그린" style="background:#2bad70"></button><button class="swatch" aria-label="블루" style="background:#376ce1"></button></div><div class="purchase">${i === 1 ? '<button id="dec">−</button><b id="amount">1</b><button id="inc">+</button>' : ''}<button id="add" data-idk="purchase">선택하기</button></div><div id="notes" aria-live="polite"></div></article></section>`
    script = `let color='오렌지',amountN=1;document.querySelectorAll('.swatch').forEach((b,k)=>b.onclick=()=>{color=b.ariaLabel;product.style.filter='hue-rotate('+[0,115,208][k]+'deg)';document.querySelectorAll('.swatch').forEach(x=>x.classList.remove('chosen'));b.classList.add('chosen');notes.textContent=color})
 if(document.querySelector('#dec')){dec.onclick=()=>{amountN=Math.max(1,amountN-1);amount.textContent=amountN};inc.onclick=()=>amount.textContent=++amountN}
 add.onclick=()=>{notes.textContent=color+' · '+amountN+'개 · '+(249000*amountN).toLocaleString('ko-KR')+'원 선택됨'}`
  }
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${kind}</title><style>${css + style}</style></head><body><div id="alt"></div><main>${content}</main><script>${script}
 window.addEventListener('message',e=>{if(e.data?.type!=='idk:state')return;const state=e.data.state;const alt={error:'연결에 실패했습니다. 다시 시도하세요.',loading:'불러오는 중…',empty:'아직 추가된 항목이 없습니다.'}[state];document.querySelector('#alt').textContent=alt||'';document.body.classList.toggle('alt',!!alt);document.body.classList.toggle('long',state==='long')})
 </script></body></html>`
}
