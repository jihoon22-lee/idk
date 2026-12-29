# 개발 및 수용 검증

## 시작

Node.js 24, pnpm 9.15.9와 PostgreSQL을 준비한다. 개인 서버 전체를 실행하려면 [셀프 호스팅](self-host.md)을 참고한다. 로컬 소스 개발 예시는 현재 Linux 사용자가 PostgreSQL 역할을 가지고 있고 새 데이터베이스를 만들 수 있을 때 사용한다.

```bash
pnpm install --frozen-lockfile
createdb idk_dev
export DATABASE_URL="postgresql://localhost/idk_dev?host=%2Fvar%2Frun%2Fpostgresql"
pnpm dev
```

[개발 화면](http://127.0.0.1:5173)을 열면 Vite가 같은 주소의 API 요청을 Fastify에 전달한다. 기본 API 포트는 4310이다. 실제 설치 형태를 확인할 때는 `pnpm build` 후 `pnpm start`를 실행하고 [서버 화면](http://localhost:4310)을 확인한다.

기본 계정, API 공급자, 허용할 프로젝트 경로는 실행 프로세스의 환경변수로 지정한다. `.env.example`은 Compose용 예시다. 공개 서비스 검증에 개인 키나 기존 사용자 데이터베이스를 사용하지 않는다.

## 반복하는 검사

```bash
pnpm release:check
pnpm format:check
pnpm lint:check
pnpm typecheck
pnpm typecheck:scripts
pnpm lint:knip
pnpm build
pnpm benchmark:all
pnpm test
IDK_REQUIRE_BROWSER_AUDIT=1 pnpm test:coverage
pnpm exec playwright install chromium
pnpm test:browser
pnpm test:public
```

- `pnpm lint:check`는 Biome 린터(`--error-on-warnings`)로 코드 품질·React 훅·보안·접근성 규칙을 0오류·0경고 기준으로 검사한다. 코드 서식은 Prettier(`pnpm format:check`)가 전담한다.
- `pnpm typecheck`는 4계층 TypeScript 설정(`tsconfig.json`, `tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.strict-core.json`)으로 Node/DOM 경계 분리와 핵심 계약·매칭 모듈의 `noUncheckedIndexedAccess`를 검사한다. `pnpm typecheck:scripts`는 `strict: true`로 `.mjs` 스크립트를 검사하며, `pnpm lint:knip`은 미사용 파일·수출·의존성을 차단한다.
- `pnpm build`는 4계층 타입 검사를 실행하고 React Compiler와 Tailwind v4 `@theme` 토큰 기반 배포용 웹을 빌드한다. 개발 서버를 켜지 않아도 브라우저 테스트는 빌드한 정적 파일을 사용한다.
- `pnpm test`는 `node:test` 기반으로 엔진·서버·실행기·러너와 `happy-dom` + `@testing-library/react` 프런트엔드 컴포넌트 테스트(`.test.tsx`)를 실행한다(`pnpm test:contracts`, `test:engine`, `test:providers`, `test:execution:unit`, `test:server`, `test:web`, `test:runner`로 패키지별 실행 가능). `IDK_REQUIRE_BROWSER_AUDIT=1`을 지정하면 Chromium/axe-core 테스트가 환경 미비로 건너뛰지 않고 실패하도록 강제한다. 로컬에는 `pg_config`와 `initdb`, `pg_ctl`이 필요하다. `IDK_TEST_POSTGRES_BIN`으로 PostgreSQL 바이너리 경로를 지정할 수 있다. 일반 사용자로 실행한다.
- 개발용 서비스가 별도로 있다면 `IDK_TEST_DATABASE_URL`로 테스트 전용 서버를 지정해도 된다. 연결 역할은 임시 데이터베이스 생성·삭제 권한이 필요하다. 운영용 `DATABASE_URL`은 테스트 데이터베이스 선택에 사용되지 않는다.
- `pnpm test:browser`는 로컬 호환 API의 고정 응답을 사용한다. 실제 세션·프로젝트·첨부·작업·SSE·미리보기·원본 반영을 거쳐 검증하며 접근성 도구로 화면을 확인한다. 테스트가 직접 생성한 원본만 수정한다. 게시 검사는 Linux의 `script`(util-linux)로 실행기 터미널을 열어 임시 Git 저장소와 정적 폴더에만 기록한다. 생성한 페이지 링크는 Playwright가 로컬 파일로 응답한다.
- `pnpm test:public`은 OpenSSL로 일시적인 로컬 HTTPS 인증서를 만들고 두 계정의 브라우저 및 공개 서비스 모드를 검사한다. 테스트용 인증서 허용은 이 실행에만 적용된다. OpenRouter 코드 교환 함수는 합성 응답을 사용한다. 외부 OAuth 승인이 필요 없다.
- 브라우저 테스트는 서로 다른 명령을 순서대로 실행한다. 기본 4385 포트를 다른 작업이 사용 중이라면 `IDK_BROWSER_PORT`를 변경한다. 기존 서비스를 대상으로 테스트하지 않는다.
- 코드의 브라우저 검증은 사용자 인터페이스 테스트와 별도로 Chromium의 OS 샌드박스를 요구한다. 시스템에서 허용된 Chrome이나 Chromium을 `IDK_CHROMIUM_PATH`로 지정할 수 있다. 격리나 검사 도구가 준비되지 않으면 미확인 상태로 처리한다.

테스트 결과를 JUnit으로 저장할 때는 `IDK_TEST_REPORT`와 `IDK_BROWSER_REPORT`를 각각 XML 파일 경로로 설정한다. `IDK_SCREENSHOT_DIR`에 이미 존재하는 폴더를 지정하면 주요 브라우저 장면을 남길 수 있다. 저장소에 실제 사용자 자료나 인증 파일을 넣지 않는다.

### 성능과 회귀

`pnpm benchmark`는 합성 실행 96건이 든 전용 데이터베이스에서 전체 실행을 여는 경우와 요약 목록 및 최근 결과 세 건을 여는 경우를 비교한다. 같은 세 결과를 받았는지 확인하고 두 요청 방식의 직렬화된 응답 크기와 API 처리 및 JSON 해석 시간을 기록한다. 캐시를 준비한 뒤 각 방식으로 세 번 측정한 중앙값을 사용한다.

`pnpm benchmark:all`은 서버·웹·엔진·실행기 4종 성능 게이트(`scripts/benchmark.ts`, `bench-web.ts`, `bench-engine.ts`, `bench-execution.ts`)를 실행한다. 초기 JS·CSS Brotli 전송량(180 KiB 이하 및 초기 청크 Zod 미포함), 인덱스 기반 `/api/find` 응답 속도, 2.9MB 프로젝트 증분 `PATCH`, `worker_threads` 첨부 파싱 시 이벤트 루프 지연, `RegistryCache` 1,000건 쓰기 지연과 SRI 검증을 확인한다. `IDK_BENCH_REPORT`에 JSON 경로를 지정할 수 있다.

UI 회귀에는 밝은 화면과 어두운 화면, `forced-colors`·`reduced-motion`, 320~1440px 범위의 뷰포트, `wcag22aa` 및 주요 버튼 24×24px 타깃 크기·포커스 트랩 자동 접근성 검사, 멀티모달 예시·조합기, 연결 중단 후 복구, 두 탭의 동시 편집이 포함된다. 자동 검사는 보조 기술 사용자의 수동 검증을 대체하지 않는다.

Chromium 기본 검사에 더해 다른 엔진에서 대표 흐름을 확인할 수 있다. Playwright의 Firefox와 WebKit을 실행할 수 있는 환경에서 다음 명령을 사용한다. 모바일 뷰포트 검사는 실제 휴대폰에서의 사용성 평가와 구분한다.

```bash
pnpm exec playwright install firefox webkit
for browser in firefox webkit; do
  pnpm test:browser --browser="$browser" --grep 'primary controls stay|mobile candidates|a guest mixes|portable project files' || exit 1
done
```

## 실제 환경별 검증

`pnpm test:compose`는 별도 이름과 임시 포트로 운영 이미지를 빌드하고 Chromium 웹 검사, 저장·재시작·WebSocket 실행기 연결을 확인한다. 개인용 `.env`는 사용하지 않는다. 완료 후에는 검사에서 만든 스택과 볼륨만 정리한다. Docker Compose 2.24.4 이상이 필요하다.

| 명령                                      | 필요한 환경과 검사 대상                                                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:execution`                     | Docker, Chromium, 공개 GitHub 아카이브와 npm 레지스트리. 작업 사본, 의존성 설치, 개발 서버, 오류·중단, 선택 적용과 ZIP |
| `pnpm test:study`                         | 웹 빌드, PostgreSQL, Docker, Chromium과 npm 레지스트리. 아래의 종합 수용 시나리오                                      |
| `packages/providers/test/native-smoke.sh` | Linux의 설치된 하네스와 격리 도구. 로컬 모의 서버에 대한 실제 프로토콜 검증. [하네스별 조건](providers.md#검증) 참조   |
| `pnpm pack:runner`                        | 현재 플랫폼과 아키텍처의 Node.js 실행기와 운영 의존성을 묶고, 별도 경로에서 압축을 풀어 모듈 로딩 확인                 |
| `docker compose config --quiet`           | 기본 Compose 구성 검증. [실제 기동](self-host.md)은 별도로 확인                                                        |

`pnpm pack:runner`는 잠금 파일로 의존성을 설치한 뒤 실행한다. 임시 작업 공간에 실행기와 그 의존 패키지의 매니페스트를 넣고, 이미 설치한 pnpm 저장소에서 `--frozen-lockfile --offline --prod`로 실행에 필요한 패키지를 가져온다. 레지스트리 버전 목록이 비어 있어도 동작한다. 운영체제와 아키텍처가 바뀌었거나 pnpm 저장소를 비운 경우 먼저 해당 환경에서 `pnpm install --frozen-lockfile`을 다시 실행한다. 동일 플랫폼의 새 폴더에서 압축을 풀고 [실행기 안내](runner.md)에 따라 연결한다. 압축 해제 후 `IDK_TEST_RUNNER_DIR`를 `idk-runner` 폴더의 절대 경로로 지정하면 `node --import tsx --test tests/runner/paired.test.ts`가 패키지 자체를 별도 프로세스로 기동해 검증한다.

## idk로 idk 첫 화면을 고치는 검사

`tests/study/discover.spec.ts`가 새로 만든 워크스페이스 사본으로 검증한다. 원본과 격리한 디렉터리에 코드·공개 자산과 필요한 매니페스트만 복사한다. `.git`, 개인 설정, 빌드 결과와 인증 파일을 복사하지 않는다.

1. 실제 홈 화면을 캡처해서 입력하고, 서로 조작 방식이 다른 세 개의 시안을 만든다.
2. 두 번째 시안에 직접 입력한다. 첫 제목은 고정하고 세 번째 방향을 제외한다. 두 시안을 조합하고 제목과 실행 동작을 확인한다.
3. 조합한 결과로 제품 명세를 만든다. 사용자가 검토한 `Home.tsx` 하나만 참고하도록 지정하고 전송에 동의한다.
4. 생성된 파일로 격리 사본에서 pnpm 의존성 설치, Vite 빌드, 새 테스트를 실행한다. 별도 Chromium에서 1440×900과 390×844의 변경 문구를 확인한다.
5. ZIP과 변경 내역을 확인한다. 임시 원본에 화면 파일만 반영하고 테스트 파일이 반영되지 않았는지, 실제 저장소의 원본이 그대로인지 대조한다.
6. 브라우저 시간을 하루 뒤로 설정하고 프로젝트를 다시 연다. 이전 시안의 문장 한 곳만 추가 편집하고 고정 요소가 그대로인지 확인한다.
7. 프로젝트를 내보내고 새 게스트 브라우저에 가져온다. 이전 원본 폴더, 실행 권한이나 계정 정보 없이 결과 일곱 개와 마지막 시안의 고정 문구를 확인한다.

`IDK_SCREENSHOT_DIR`을 지정하면 검사한 `idk-home.idk.json`도 같은 폴더에 저장한다. 홈에서 **idk 파일 열기**를 누른 뒤 파일을 고르면 모델이나 로그인 없이 탐색 지도를 열고 처음 세 시안을 다시 비교할 수 있다.

모델의 응답은 `scripts/study-fixture.ts`에 명시된 합성 자료다. 실행 과정에 실제 브라우저와 Docker가 참여한다. 유료 모델의 결과 품질, 사용자가 다음 날 실제로 재방문하는 비율과 외부 클라우드 사업자의 가용성은 이 검사로 측정할 수 없다.

## 버전과 배포 파일

`packages/contracts/src/index.ts`의 `RELEASE`와 워크스페이스의 패키지 버전은 일치해야 한다. 통신·요청 계약은 별도의 `VERSION`으로 관리한다. 서버의 `/api/health`는 데이터베이스 연결, 릴리스와 프로토콜을 확인한다. 설치 버전은 웹과 실행기를 연결한 다음 설정에서도 볼 수 있다.

`pnpm release:check`는 버전, 공통 계약, 변경 기록과 필수 배포 파일을 검사한다. 태그나 외부 배포를 만들지 않는다. **커밋한 상태**에서 다음 명령으로 현재 버전의 배포 파일을 생성한다.

```bash
pnpm install --frozen-lockfile
pnpm pack:release
(cd dist && sha256sum --check idk-0.3.0-SHA256SUMS)
```

`dist`에 커밋한 소스, 현재 컴퓨터와 같은 운영체제·아키텍처의 실행기, 버전과 커밋 및 각 파일의 SHA-256을 담은 매니페스트, 체크섬 목록을 생성한다. `IDK_PACKAGE_DIR`로 출력 위치를 바꿀 수 있다. 실행기는 Node.js 24가 필요하며 하네스 바이너리와 사용자 설정을 포함하지 않는다. 체크섬은 전달 중 파일 손상 확인용이다. 소스와 체크섬의 출처는 별도로 확인한다.

## 병합 전 확인

GitHub Actions에서 잠금 파일 설치와 Compose 문법, 포맷·Biome 린트·`.mjs` 정적 검사·타입, 웹 빌드, 서버와 브라우저 검사, 성능 회귀와 배포 파일 검사를 실행한다. 실사용 계정, 외부 배포, 실제 클라우드 과금과 로컬 하네스 설치를 공용 CI에 연결하지 않는다. 스크린샷과 실패 로그를 공개하기 전에는 민감한 경로와 입력을 확인한다. [구조와 경계](architecture.md), [서버 상태 관리](server.md), [실행 격리](execution.md)를 코드와 함께 유지한다.
