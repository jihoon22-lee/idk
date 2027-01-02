# idk 변경 기록

## 0.4.0

에이전트 프로토콜 메시(A2A·AG-UI·A2UI/MCP Apps·읽기 전용 MCP 컨텍스트), 결정론적 구조 AST 코드 조합기와 MAP-Elites 2D 탐색 공간, Fisher 정보량 기반 듀얼링 밴딧과 투명 선호 가설 카드, 옵트인 병렬 Git worktree 에이전트 레이스와 격리 WebContainers 셸, 동기화 액션 리플레이와 다차원 Eval Gates, 오프라인 PR 결정 리포트·서버리스 블라인드 투표·프로젝트 간 상호운용(`idk.clip` v1, `lens.recipe` v1, `idk-mcp`)을 도입했습니다. 서버·실행기 통신 규약은 기존과 호환되는 `protocol 1`을 유지합니다.

### Wave 1 — 에이전트 프로토콜 메시 & `app` 포맷 (PR #73)

- **A2A 공급자 및 상호 비평(CritiqueRound)**: Agent Card 탐색(`/.well-known/agent.json`, SSRF 차단·SHA-256 `digest` 고정), `message/stream` JSON-RPC 2.0 스트리밍, `tasks/cancel` 취소와 후보 A↔B 상호 비평 → 사용자 채택 → 후보 C 합성 흐름을 추가했습니다.
- **신규 `app` 포맷 (선언형 A2UI + 격리 MCP Apps)**: 허용 목록 기반 React 렌더러(`A2UIRenderer`, 임의 스크립트 실행 금지), 결정론적 `composeApp` 조합기(`AppMixer`), 불투명 이중 iframe 샌드박스(`/api/mcp-app-shell`, `origin === 'null'`)를 추가했습니다.
- **AG-UI 호환 SSE · 시각 사전 선택 · 읽기 전용 MCP 컨텍스트**: `?protocol=agui-1` 스트리밍(`idk_run_events` 영속화, Migration v13), 2~3장 선택 카드(`ElicitationCards`), `resources/list`·`resources/read` 전용 runner MCP 클라이언트(`tools/call` 차단)를 추가했습니다.
- **과금 정합성**: `jobs.ts:reserve()` 과금 대상에 `critique`, `synthesize`, `elicit`를 포함했습니다.

### Wave 2 — AST 코드 조합기 · MAP-Elites · Fisher InfoGain · 가설 카드 (PR #74)

- **결정론적 구조 AST 코드 조합기**: `'wasm-unsafe-eval'` CSP 완화 없이 TS/TSX/JS/JSX/CSS/HTML/JSON/Py/Rust 구조 단위를 추출하고 임포트 합집합·충돌 명시(`AstConflictError`)·고정 조건 보존으로 0 LLM 호출 조합을 수행하는 `AstCodeMixer`와 선택적 `mergiraf` 사이드카를 추가했습니다.
- **MAP-Elites 2D 탐색 공간**: 탐색 지도(DAG) 옆에 자유 축 2D 좌표 그리드(`MapElitesView`)를 추가하고 자동 추정 배지, 수동 드래그 고정, 빈 셀 가설 초안 작성(자동 과금 금지)을 지원합니다.
- **Fisher 정보량 듀얼링 밴딧 & 투명 선호 가설 카드**: `match.ts` 적응형 페어링을 라플라스 헤시안 기대 정보량 기반으로 고도화하고 95% 신뢰 구간을 제공합니다. AI가 추론한 선호는 `HypothesisCard`로 명시 표시(`[이 회차만 적용]` / `[장기 선호로 승격]` / `[무시]`)하며 `validateIsolation`으로 미승인·무시된 가설의 컨텍스트 유입을 차단합니다(Migration v14).

### Wave 3 — 병렬 Worktree 레이스 · 격리 WebContainers · 액션 리플레이 · Eval Gates (PR #75)

- **옵트인 병렬 Git worktree 에이전트 레이스**: `IDK_ENABLE_WORKTREE_RACE=1` 기본 OFF, `IDK_RUNNER_ALLOW` 우회 불가(항상 `race <id>` 터미널 확인 필수), `--detach` 격리 worktree와 `.env*`·키 파일 diff 제외, 강제 정리 확인, 블라인드 모드 하네스명 마스킹, `jobs.ts:reserve()` 슬롯별 예산 합산 예약을 구현했습니다.
- **격리 `/api/webcontainer-shell`**: 메인 오리진(OAuth 팝업 보존)은 건드리지 않고 전용 라우트에만 COOP/COEP를 적용하며, `IDK_ENABLE_WEBCONTAINERS=1` 기본 OFF·최대 1개 인스턴스(`WebContainerPreview`)로 제한합니다.
- **동기화 액션 리플레이 & 다차원 Eval Gates**: 비밀번호·결제 필드를 제외한 조작 녹화/재생(`ActionReplayBar`), 정적 보안 단언·XSS 프로브·Web Vitals·수용 기준 검증(`eval-gates.ts`, `idk_eval_gates` Migration v15)을 추가하고 블라인드 투표 중 검증 점수는 `[검증 근거 보기]` 토글 뒤에 숨깁니다.

### Wave 4 — 오프라인 리포트 · 블라인드 투표 · 상호운용 · `idk-mcp` (PR #76)

- **단일 파일 오프라인 PR 결정 리포트(`.idk.report.html`)**: SHA-256 해시 고정 엄격 CSP, 정적 DAG SVG, 사용자 결정·고정·제외 및 승인된 가설 구분, Bradley-Terry 95% CI·Eval Gate 요약을 담고 비밀값·이메일·로컬 경로·UUID 티켓·대화 기록·미승인 가설을 제거합니다.
- **서버리스 블라인드 투표(`.idk.ballot.html` → `.idk.votes.json`)**: 모델·경로·티켓을 제거한 시드 셔플 투표지를 생성하고 `ballotDigest` 검증 후 `idk_external_ballots`에 분리 저장해 개인 `pairReview`를 절대 덮어쓰지 않습니다.
- **프로젝트 간 상호운용 계약**: `ici → idk` 클립 포맷(`idk.clip` v1, 직접 비교 가져오기)과 `idk → lens` 실시간 위젯 레시피(`lens.recipe` v1, 정적 덤프·비밀값 0건)를 확정했습니다.
- **최소 권한 로컬 MCP 서버(`idk-mcp`)**: 프로젝트 범위 SHA-256 해시 토큰(`idk_mcp_tokens`, Migration v16)으로 인증하며 `idk_submit_candidate`(0 LLM 비용), `idk_get_round_summary`(결정·고정·제외 읽기 전용), `idk_await_human_pick` 3개 도구만 노출합니다.

## 0.3.0

기능 확장, 품질 게이트, 디자인·접근성, 성능과 안정성 전반을 전면 정비했습니다. 서버·실행기 통신 규약은 기존과 호환되는 `protocol 1`을 유지하며 `.idk.json` v1과 `.idk.zip` v2 파일을 모두 열 수 있습니다.

### 기능 확장 및 강화

- **공급자 동적 카탈로그·비과금 연결 확인·이미지 지원 판별**: 공급자 API에서 5분 캐시 동적 모델·단가 카탈로그를 자동 조회하고, 토큰을 소비하지 않는 연결 점검(`/api/providers/probe` 및 실행기 WebSocket `probe`)을 추가했습니다. 이미지 생성은 모델별 `supportsImageModel` 지원 여부를 사전 검사하며 미지원 모델에서는 안내와 함께 Markdown 프롬프트 폴백을 제공합니다.
- **멀티모달 조합·직접 비교·내보내기 완성**: Mermaid 블록과 서브그래프를 결정론적으로 조립하는 `DiagramMixer`를 추가하고, `HtmlSectionMixer`에 실시간 고정 체크리스트와 `<script>` 안내(옵트인 승계)를 도입했습니다. **직접 비교**에 이미지·표·코드 네이티브 탭을 추가하고, 무료 멀티모달 예시 4종(아키텍처 다이어그램, 발표 슬라이드 덱, 포스터 이미지, 코드 훅)을 제공합니다. 결과물 내보내기에 표 CSV(UTF-8 BOM), 슬라이드 오프라인 단일 HTML(엄격 CSP), 미디어 ZIP을 추가했습니다.
- **고정 검증 인스펙터·작업 노트·사용량·프리셋**: 카드별 `PinStatusBadge` 팝오버로 고정 조건 충족·복원·누락 상태를 확인하고, 슬라이드 편집기에 SVG/이미지 시각 요소를 지원합니다. 작업 노트는 회차 간 `pairReview`와 Bradley-Terry 순위를 표시하며, 설정 → 사용량은 7일/30일 기간 필터와 모델별·프로젝트별·캐시 입력 집계를 제공합니다. 계정별 개인 탐색 프리셋(최대 32개, 명시적 옵트인 전용)을 추가했습니다.
- **휴대 프로젝트 증빙 안내·회차 합류·빌드 상태 캡처**: `.idk.zip` v2에서 가져온 과거 검증 기록을 "미검증 · 실행 권한 없음"으로 구분 표시하고, 기존 프로젝트에 회차를 안전하게 합류(UUID 재매핑·권한 제거)할 수 있습니다. 코드 빌드는 선택적 상태 스크린샷(`loading`/`empty`/`error`/`long`), 이전 빌드와의 와이프·픽셀 차이(%) 비교, 캡처 확대 모달과 로그 오류 필터를 지원합니다.
- **스트리밍 구조화 미리보기 & 탐색 지도 다중 선택**: 생성 중 불완전 JSON 스트림에서 제목·요약·본문을 실시간으로 추출해 카드 미리보기로 표시하고, 탐색 지도에 형식/빌드/유용 필터, 다중 선택 체크박스와 하단 일괄 작업 바(둘씩 고르기·직접 조합·버전 비교)를 추가했습니다.

### 안정성 · 보안 · 클러스터 정합성

- **보안 및 크래시 핫픽스**: STORED/DEFLATED ZIP 폭탄 차단, 워커 드레인 타임아웃 `unhandledRejection` 제거, `DiagramView` 불투명 샌드박스 `iframe` 격리(`sandbox=""`), 실행기 `axe-core` 번들 및 중도 단절 시 `unknown` 상태 전환·재적용 차단, `PreflightError` 예산 환급, `compose.public.yaml` 프록시 신뢰 설정과 공통 민감정보 마스킹(`redactSensitive`)을 적용했습니다.
- **PostgreSQL 기반 멀티노드 정합성**: Redis 없이 PostgreSQL `LISTEN/NOTIFY`로 대용량 멀티바이트 UTF-8 델타 청크 분할 중계, 작업 취소·웨이크, 실행기 토큰·세션 폐기 이벤트를 서버 인스턴스 간 전파합니다.
- **관측 가능성**: `/api/ready`에 `StreamBus` 리스너 상태와 DB 풀 대기 지표(`total`/`idle`/`waiting`)를 포함하고, `IDK_METRICS_TOKEN`(Bearer) 또는 셀프 호스팅 인증으로 보호되는 Prometheus 텍스트 메트릭 엔드포인트(`/api/metrics`)를 추가했습니다.

### 성능 개선

- **DB·SSE·AI 캐시·워커 오프로드**: `idk_project_search` 인덱스 테이블 및 트리거로 `/api/find` 전체 JSON 스캔을 제거하고, `payload_bytes`/`result_bytes` 컬럼으로 용량 집계를 가속했습니다. 프로젝트 단위 멀티플렉싱 SSE(`/api/projects/:id/runs/events`)와 백프레셔 제어를 도입하고, 프롬프트 프리픽스 캐시 구조와 대용량 첨부(`worker_threads` 오프로드), O(1) SRI `RegistryCache` 용량 추적을 적용했습니다.
- **React Compiler · 번들 · 렌더링 최적화**: `@rolldown/plugin-babel`과 `babel-plugin-react-compiler`로 React Compiler를 활성화하고, 초기 진입 번들에서 Zod를 분리해 첫 화면 JS·CSS Brotli 전송량을 164 KiB 수준(180 KiB 예산 이하)으로 유지합니다. 스트림 델타 rAF 배칭, `Prose` 분리 및 메모이제이션, 대용량 표 가상화(`@tanstack/react-virtual`), Undo 3프로젝트·40 MiB LRU 상한, `DiagramView` SVG 캐시와 `Graph` 레이아웃 메모 분리를 적용했습니다.

### 디자인 · 접근성

- **통일된 토큰·프리미티브·WCAG 2.2 AA**: `--z-*` 계층 토큰, 공통 버튼·카드 프리미티브, 시맨틱 대비 토큰(라이트/다크 AA 충족)과 Radix 포커스 트랩 `Drawer`를 적용하고, `ToastStack` 라이브 리전을 상시 마운트했습니다. 자동 접근성 검사에 `wcag22aa`, 주요 버튼 24×24px 타깃 크기 검사, 모달 포커스 트랩, `forced-colors`·`reduced-motion` 시나리오를 추가했습니다.

### 품질 게이트 · 테스트 · CI

- **엄격 정적 게이트**: Biome `--error-on-warnings` 0오류·0경고, 4계층 TypeScript(`tsconfig.{base,node,web,strict-core}.json`, 핵심 계약/매칭 `noUncheckedIndexedAccess`), `.mjs` 스크립트 `strict: true`, `knip` 데드 코드 0건 게이트를 적용했습니다.
- **테스트 & 벤치마크 확장**: `node:test` + `happy-dom` + `@testing-library/react` 프런트엔드 컴포넌트 테스트, `StreamBus` 멀티노드·`/api/metrics` 테스트, 오피스/웹 파서 보안 테스트, `IDK_REQUIRE_BROWSER_AUDIT=1` 강제 게이트 및 4종 성능 벤치마크(`benchmark:all`)를 병렬 GitHub Actions 워크플로에 통합했습니다.

## 0.2.0

멀티모달 결과물 비교·조합, 실시간 스트리밍, 확장 둘씩 고르기, Tailwind v4 디자인 시스템과 운영 안정성을 정비했습니다. 서버·실행기 통신 규약은 기존과 호환되는 `protocol 1`을 유지합니다.

### 신규 결과물 포맷 & 멀티모달 조합

- **이미지(`image`)**: 와이프(커튼) 비교, 줌·패닝, 이미지 생성(지원 모델)과 시각 요소 고정을 지원합니다.
- **다이어그램(`diagram`)**: Mermaid 엄격 모드(`securityLevel: 'strict'`)와 DOMPurify 엄격 SVG 정제, 실시간 분할 코드 편집기, SVG·PNG 내보내기를 지원합니다.
- **슬라이드(`slide`)**: 16:9 슬라이드 덱(`cover`, `content`, `two-column`, `quote`, `metric`, `image`), 동기화 슬라이드 비교, 발표자 노트와 발표 모드를 추가했습니다.
- **포맷별 결정론적 조합기와 회차 간 조합**: 문단 조합에 더해 코드 파일, 표·의사결정, HTML 섹션, 슬라이드 조합기를 추가했습니다. 모델 호출 없이 여러 회차의 후보를 가로질러(Cross-Round) 조합할 수 있으며 원문 계보와 고정 조건을 유지합니다.

### 확장 둘씩 고르기 & 탐색 UX

- **적응형 둘씩 고르기**: 2~16개 후보를 지원합니다. 7개 이상은 적응형 스위스/Bradley-Terry 방식으로 비교 횟수를 줄이고, 기준별 평가(최대 12개), 늦은 후보 비파괴 합류, 회차 간 대표 비교를 지원합니다. 순환 비교(A > B > C > A)가 생기면 안내만 표시하며 자동으로 선호를 확정하지 않습니다.
- **작업 공간 조작성**: `Cmd/Ctrl+K` 통합 명령 팔레트(브라우저 `Cmd/Ctrl+P` 인쇄 충돌 해소), 인세션 실행 취소·다시 실행(`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`/`Ctrl+Y`), 다중 Toast 알림 큐, 접근성 React `ConfirmDialog`를 도입했습니다.
- **비교·탐색·코드 환경 개선**: 동기화 뷰포트·상태 스테이지, iframe 런타임 오류 배너와 호버 툴팁, 계층 레이아웃·MiniMap·인스펙터 피크를 갖춘 탐색 지도를 추가했습니다. 코드 작업에는 멀티모델 Monaco 편집기, 폴더 트리, ANSI 로그 필터, 격리된 Chromium 데스크톱·모바일 스크린샷과 접근성(`axe-core`) 진단을 제공합니다.

### 실시간 스트리밍 · 성능 · 디자인 시스템

- **실시간 토큰 스트리밍**: 모델 응답과 추론 과정을 SSE `delta` 이벤트와 PostgreSQL `LISTEN/NOTIFY` 스트림 버스로 실시간 전달합니다.
- **공급자 최적화와 검색**: 프롬프트 프리픽스 캐싱과 구조화 출력을 적용했습니다. 환경변수·동적 카탈로그·내장 기준표(`source: env/catalog/builtin`)로 모델과 단가를 관리하며 OpenAI·Anthropic·Gemini 네이티브 웹 검색을 지원합니다.
- **확장 문서·웹 파서**: CSV/TSV·XLSX·ODS·PPTX 오피스 문서, EUC-KR/CP949 및 gzip/deflate 웹 페이지 파서를 추가하고 텍스트가 부족한 스캔 PDF를 자동 안내합니다.
- **저장과 빌드 성능**: 증분 이력 용량 카운터, 프로젝트·검색 커서 페이지네이션, `PATCH` 배열 `splice` 연산을 도입했습니다. 로컬 Docker 빌드에는 SRI 무결성 검증을 포함한 호스트 npm 레지스트리 캐시를 추가했습니다.
- **이동성과 Git PR 게시**: 자산 중복 제거와 선택적 비비밀 증빙을 지원하는 압축 `.idk.zip` v2 포맷을 추가했습니다(기존 `.idk.json` v1 호환). 개인 실행기의 Git 게시는 기존 독립 브랜치 외에 PR용 부모 커밋 기반 브랜치(`parented`)를 선택할 수 있습니다.
- **디자인 시스템**: Tailwind v4 `@theme` 시맨틱 토큰과 통합 UI 프리미티브로 전환하고 다크모드 대비와 접근성을 정비했습니다.

### 안정성 · 품질 게이트

- 공통 계약을 단일화하고 서버 정상 종료(drain) 순서와 32개 저장 지점 한도에서의 복원 데드락을 해결했습니다.
- Pino 구조화 로깅(`IDK_LOG_LEVEL`·민감 헤더/토큰 마스킹), `/api/ready` 준비 상태 엔드포인트, `IDK_TRUST_PROXY`(홉 수/CIDR), `IDK_DB_POOL_MAX`, 메모리 상한 LRU 레이트 리미터, 공급자 TTFB·유휴 타임아웃을 도입했습니다.
- 실행기의 스테일 적용 잠금(`applying-*`)과 고아 Docker 컨테이너를 자동 복구합니다.
- Biome 린트(`pnpm lint:check`), `.mjs` 정적 타입 검사(`pnpm typecheck:scripts`), 테스트 커버리지(`pnpm test:coverage`)를 품질 게이트에 추가했습니다.

## 0.1.0

**I don't know. I'll know it when I see it.**

처음부터 무엇을 원하는지 설명하기 어려울 때, 몇 가지 결과를 직접 써 보고 더 나은 쪽으로 좁혀 갈 수 있습니다.

### 내 결과로 바로 시작하기

- 홈의 **직접 비교**에서 글, Markdown, 단일 HTML, JPG·PNG·WebP 시안을 2~6개씩 비교합니다. 파일을 끌어 놓거나 스크린샷을 붙여 넣어도 됩니다. 로그인이나 모델 연결 없이 쓸 수 있습니다.
- 글을 두 개 이상 골라 **조합**을 누르면 원하는 문단만 옮기고 다듬어 독립된 문서를 만들 수 있습니다. 모델 호출이 필요 없으며, 사용한 원문과의 연결과 고정한 문장을 유지합니다.
- **둘씩 고르기**는 각 조합을 한 번씩 보여 줍니다. 둘 다 선택하거나, 둘 다 넘기거나, 판단을 보류할 수 있습니다. 선택을 취소하고 기록을 확인한 뒤 원하는 결과만 확정하거나 조합합니다.
- **작업 노트**에서 선택한 이유와 다음에 할 일을 남깁니다. 직접 확인할 목록과 자동 검증 결과를 구분하고, 노트를 복사하거나 Markdown으로 저장하고 인쇄할 수 있습니다.
- 프로젝트 이름을 눌러 **프로젝트 내보내기**를 열면 전체 또는 현재 탐색을 `.idk.json` 파일로 저장합니다. 홈의 **idk 파일 열기**로 다른 환경에서 이어갑니다.
- 임시 작업은 해당 탭의 메모리에만 있습니다. 예시에서 수정한 글과 선택 기록도 홈에 다녀온 뒤 다시 열 수 있습니다. 탭을 닫거나 새로고침하기 전에 파일로 내보내거나 개인 공간에 저장하세요.

### 탐색과 제작

- 주제와 화면 자료를 입력하고 기획, 글, 조사, 의사결정, UI, 코드를 나란히 살펴봅니다. 요청별 모델과 방향을 정해 병렬 실행할 수 있습니다.
- 마음에 드는 문장과 화면 요소를 고정합니다. 후보를 거절하거나 조합하고, 과거 결과에서 분기하거나 이전 전제를 지우고 다시 시작할 수 있습니다.
- 탐색 지도에서 후보와 기록을 찾고 선택한 후보의 이전·이후 경로만 볼 수 있습니다. 버전 비교, 표·차트 편집, 반응형 시안과 소스 편집을 지원합니다.
- 기존 프로젝트와 새 소스를 사본에서 실행하고 빌드·테스트·브라우저 검증 결과를 확인합니다. 원본 반영과 외부 게시는 각각 별도로 확인합니다.

### 다시 열고 관리하기

- **내 프로젝트**에 즐겨찾기, 보관함, 휴지통과 복원이 추가됐습니다. 검색에서 이전 요청, 후보, 결정으로 바로 이동할 수 있습니다.
- **저장 지점**을 만들고 복원합니다. 복원 직전 상태도 남습니다. 다른 탭에서 먼저 저장했다면 현재 변경을 별도 저장 지점에 남기고 최신본을 열 수 있습니다.
- 실행 기록을 현재 탐색, 진행 중, 확인이 필요한 작업으로 나눠서 찾습니다. 설정에서 최근 사용량, 실행 한도, 저장 공간과 버전을 확인합니다. 공급자가 보고하지 않은 비용은 미확인으로 표시합니다.

### 성능과 안정성

- 네트워크 복구 시 같은 계정의 저장 영수증을 확인합니다. 모델 요청을 자동으로 다시 보내지 않습니다.
- 밝게, 어둡게, 기기 설정을 선택할 수 있습니다. 시안 자체의 색은 유지합니다.
- 실행 이력에는 작은 목록을 사용하고 필요한 결과를 열 때 상세 내용을 읽습니다. 진행 상태 스트림에서 매번 원본 코드와 요청 본문을 전송하지 않습니다.
- 변경된 내용만 저장하고 저장 응답이 유실되면 같은 요청을 확인합니다. 빌드·반영 작업과 후보 연결을 하나의 트랜잭션에 기록합니다.
- 코드 편집기와 사용 빈도가 낮은 화면을 필요할 때 불러옵니다. 배포용 웹은 압축된 JavaScript·CSS를 미리 준비합니다.
- 개인 실행기와 서버는 프로토콜 1을 사용합니다. Linux용 실행기와 소스 아카이브를 `pnpm pack:release`로 준비하면 매니페스트와 SHA-256 체크섬을 함께 만듭니다.

### API 변경

프로젝트 영구 삭제는 휴지통에 있는 최신 버전에서만 허용합니다. 먼저 `PATCH /api/projects/:id/filing`으로 휴지통으로 옮긴 뒤, 최신 `revision`을 포함해 `DELETE /api/projects/:id`를 호출하세요.

### 사용 범위

- 생성에는 사용자가 연결한 공급자가 필요합니다. 예시와 직접 비교는 생성 비용이 없습니다. 비용과 지원 기능은 실제 공급자, 계정, 실행 환경에 따라 달라집니다.
- 다시 열 수 있는 프로젝트 파일은 6MiB 미만이며 결과 자체에 포함된 코드와 개인 메모를 담습니다. 계정, 실행 설정, 원본 폴더 연결, 첨부, 채팅과 실행 이력은 옮기지 않습니다. 공유하기 전에 내용을 확인하세요.
- 새 웹 제품은 개인별 작업 공간을 사용합니다. 초기 제품의 명령행 도구나 데이터 형식과의 호환성을 제공하지 않습니다.

[사용 안내](docs/guide.md) · [설치](docs/self-host.md) · [실행기](docs/runner.md) · [검증](docs/development.md)
