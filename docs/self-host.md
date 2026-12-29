# idk를 개인 서버에서 쓰기

## Docker Compose로 시작하기

Linux에서 Docker Engine과 Compose 플러그인(v2.24 이상)을 준비한다. 저장소 루트에서 다음 명령을 실행한다. 첫 빌드는 Node.js와 PostgreSQL 이미지, npm 패키지를 받는다.

```sh
docker compose up --build -d --wait
docker compose ps
curl --fail http://localhost:4310/api/health
curl --fail http://localhost:4310/api/ready
```

[http://localhost:4310](http://localhost:4310)을 열어 예시 프로젝트를 둘러보거나 소유자 계정을 만든다. 처음 가입한 계정 하나만 서버를 사용할 수 있다. 인증 전에는 외부에 포트를 열지 않는다. 공개 URL이 꼭 필요한 경우 초기 계정을 먼저 만들거나 아래 사전 등록을 사용한다.

`/api/health`의 `{"ok":true}`는 서버가 PostgreSQL에 연결된 상태를 뜻한다. `/api/ready`는 정상 종료 드레인 중 `503`을 반환하므로 로드밸런서나 오케스트레이터의 준비 상태 프로브에 사용한다. 예시에는 AI 계정이 필요 없다. 실제 생성은 설정에서 OpenRouter 계정을 연결하거나 [개인 실행기 또는 직접 API](providers.md)를 설정한 뒤 시작한다. 생성 요청과 클라우드 실행은 각 공급자의 조건에 따라 비용이 발생할 수 있다.

### 설정과 업데이트

기본 설정은 `.env` 없이 동작한다. 값을 바꾸려면 아래 명령으로 새 파일을 만들고 필요한 항목만 편집한다. 이미 `.env`가 있으면 내용을 보존한다.

```sh
(umask 077 && test ! -e .env && cp .env.example .env)
```

- 포트를 바꾸려면 `IDK_HTTP_PORT`를 변경한다. Compose는 호스트 `127.0.0.1`에만 포트를 연다. 브라우저 주소에 기본 포트를 제외한 포트 번호도 포함한다.
- 첫 시작 시 `IDK_ADMIN_EMAIL`과 `IDK_ADMIN_PASSWORD`를 함께 설정하면 별도 가입 없이 로그인할 수 있다. 암호는 10자 이상이다. 계정이 만들어진 뒤 두 값을 지우고 컨테이너를 다시 생성해도 계정은 남는다. 환경변수로 기존 계정의 암호를 변경할 수는 없다.
- Compose에서 `.env`의 설정값은 idk 컨테이너로 전달된다. 이 서비스에 사용할 설정만 적는다. 원본 키를 웹 번들, 프로젝트 설명이나 첨부 파일에 넣지 않는다. `docker compose config`의 전체 출력에도 비밀값이 포함될 수 있다.
- Compose는 `IDK_MODE=self`와 내부 데이터베이스 연결을 고정한다. 다중 계정 서버는 아래 별도 배포 항목을 참고한다.

설정이나 소스가 바뀐 뒤에는 같은 디렉터리와 Compose 프로젝트 이름에서 다시 실행한다.

```sh
docker compose config --quiet
docker compose up --build -d --wait
docker compose logs --tail=80 idk database
```

종료할 때는 `docker compose down`을 사용한다. `pgdata`에는 계정, 프로젝트, 실행 이력과 암호화된 OpenRouter 키가 남는다. `state`에는 로컬 첨부 파일과 암호화 마스터 키, 서버의 실행 자료가 남는다. `socket`은 PostgreSQL과 통신하는 전용 Unix 소켓 디렉터리다. 데이터베이스는 TCP를 수신하지 않고 idk가 전용 역할로 연결한다. `down --volumes`는 데이터를 지우므로 유지할 서버에서는 사용하지 않는다. 암호화 키를 잃으면 기존 OpenRouter 연결을 다시 설정해야 한다.

### 로컬 프로젝트 쓰기

웹 컨테이너는 일반 사용자로 실행되며 Docker 소켓과 사용자 홈을 마운트하지 않는다. 로컬 구현과 테스트는 PC의 개인 실행기를 연결하면 사용할 수 있다.

1. PC에서 Node.js 24, pnpm 9.15.9와 Docker를 준비한다. 브라우저 검증에는 샌드박스를 사용할 수 있는 Chromium을 설치한다.
2. 웹 설정에서 개인 실행기를 등록한다. 토큰을 공유하거나 명령 기록에 직접 넣지 않는다.
3. PC에서 저장소 루트를 열고 아래와 같이 실행한다. 프로젝트 경로에는 열어 줄 실제 디렉터리의 절대 경로를 쓴다. Linux에서는 여러 경로를 `:`로 나눈다.

```bash
pnpm install --frozen-lockfile
export IDK_SERVER=http://127.0.0.1:4310
export IDK_LOCAL_ROOTS=/absolute/path/to/project
export IDK_CHROMIUM_PATH=/usr/bin/chromium
read -rsp 'idk runner token > ' IDK_RUNNER_TOKEN
echo
IDK_RUNNER_TOKEN="$IDK_RUNNER_TOKEN" pnpm runner
unset IDK_RUNNER_TOKEN
```

원격 서버는 `IDK_SERVER`에 HTTPS 주소를 사용한다. 기본적으로 실행기 터미널에서 작업마다 확인한다. 설정 화면에 실행기가 나타나면 프로젝트에서 실행 위치와 모델을 선택한다. 확인할 파일 범위를 명시하고, 원본 반영 전 사본의 변경 내역과 검증 상태를 확인한다. 토큰을 폐기하려면 설정에서 실행기 등록을 해제한다.

관리형 클라우드 실행에는 서버나 실행기에서 `IDK_VERCEL_TOKEN`, `IDK_VERCEL_PROJECT_ID`, `IDK_VERCEL_TEAM_ID`를 설정한다. 서버에 할당된 한도는 [서버 문서](server.md)를 참고한다. 클라우드 비용과 저장소 용량은 AI 계정의 사용량과 별개다.

## Node.js로 직접 실행하기

Node.js 24, pnpm 9.15.9와 PostgreSQL을 준비한다. 데이터베이스 소유자에게 해당 데이터베이스에서 테이블과 인덱스를 생성할 권한이 필요하다. 아래는 로컬 PostgreSQL 역할이 현재 Linux 계정명과 같고 데이터베이스를 만들 수 있는 경우다. 기존 프로젝트나 다른 서비스의 데이터베이스를 공유하지 않는다.

```bash
createdb idk
export DATABASE_URL='postgresql:///idk?host=%2Fvar%2Frun%2Fpostgresql'
pnpm install --frozen-lockfile
pnpm build
NODE_ENV=production pnpm start
```

소켓 경로는 설치 환경에 맞춘다. `pnpm start`는 현재 셸의 환경변수를 읽는다. Compose용 `.env`를 자동으로 읽지 않는다. 서버를 시작하면 마이그레이션을 실행하고 `apps/web/dist`를 제공한다. 개발에는 `pnpm dev`를 사용하고 [http://127.0.0.1:5173](http://127.0.0.1:5173)을 연다. Vite가 `/api`를 Fastify로 전달한다.

## 원격 접속과 공개판

도메인에 TLS를 설정한 리버스 프록시 뒤에 서버를 둔다. `IDK_ORIGIN`은 브라우저에서 사용하는 정확한 주소(예시 `https://idk.example.net`)로 지정한다. 경로나 쿼리를 넣지 않는다.

- `Host`와 `Origin`을 유지하고 `/api/runner/socket`의 WebSocket 업그레이드와 `Authorization`을 전달한다.
- `/api/runs/*/events`와 `/api/projects/*/runs/events`는 PostgreSQL `LISTEN/NOTIFY` 기반 실시간 토큰·추론 델타를 전달하는 SSE다. 프록시 버퍼링과 캐시를 끄고 유휴 시간 제한을 1분 이상으로 둔다. 일반 요청은 6 MiB 파일에 multipart 헤더가 더해질 수 있다. 본문 한도를 설정한다면 이 여유분도 포함한다.
- `/api/metrics`는 Prometheus 형식의 서버·DB 풀·`StreamBus`·작업 큐 지표를 제공한다. 공개 모드에서는 최소 16바이트의 `IDK_METRICS_TOKEN`을 설정하고 `Authorization: Bearer <token>`으로만 수집한다.
- 외부의 임의 요청이 전달한 프록시 헤더는 신뢰하지 않는다. 실제 운영 프록시 홉 수(`1..64`) 또는 IP/CIDR 목록만 `IDK_TRUST_PROXY`에 명시하고, 프록시가 클라이언트 주소를 다시 쓰도록 설정한다. Pino 구조화 로그 수준은 `IDK_LOG_LEVEL`로, DB 연결 풀 상한은 `IDK_DB_POOL_MAX`로 조정할 수 있다. 세션 쿠키, 인증 헤더와 OAuth 콜백 쿼리를 접근 로그에 기록하지 않는다.
- 공개판은 별도 PostgreSQL과 영속 저장소를 준비하고 `IDK_MODE=public`, HTTPS `IDK_ORIGIN`, 임의로 생성한 32바이트 이상의 `IDK_SECRET`을 설정한다. 개인용 관리자 설정은 제거한다. 운영자의 일반 모델 키와 로컬 프로젝트 디렉터리를 넣지 않는다. 사용자는 자신의 OpenRouter 연결이나 개인 실행기를 사용한다.
- 다중 서버 인스턴스 구성에서는 PostgreSQL `LISTEN/NOTIFY`로 실시간 스트림 델타, 실행 취소·웨이크, 실행기·세션 폐기를 노드 간 동기화한다. 단, WebSocket 세션 친화성(sticky routing)과 공용 요청 제한은 앞단 프록시에서 함께 구성한다. 이메일 소유 확인, 비밀번호 복구, 데이터 보존 정책, 계정별 운영 지원, 실서비스 부하 검증은 별도로 마련해야 한다. 이 저장소에서 공개 배포나 유료 공급자 검증을 자동 실행하지 않는다.

### 공개 모드 Compose 예시

기본 파일과 `compose.public.yaml`을 함께 쓴다. 이 예시는 `!override` 태그를 지원하는 Docker Compose 2.24.4 이상과 외부의 TLS 리버스 프록시를 전제로 한다. 별도 디렉터리의 `.env.public`을 사용하고 개인용 `.env`를 함께 읽지 않는다. 파일의 읽기 권한을 운영 계정에만 부여한다.

```bash
docker compose --env-file .env.public -p idk-public -f compose.yaml -f compose.public.yaml config --quiet
docker compose --env-file .env.public -p idk-public -f compose.yaml -f compose.public.yaml up --build -d --wait
```

`.env.public`의 필수 값은 `IDK_ORIGIN`과 `IDK_SECRET`이다. 운영 환경의 비밀 관리 도구로 새 난수 비밀을 만들어 보관한다. `IDK_HTTP_PORT`는 개인용 인스턴스와 다른 포트로 지정한다. 이 구성도 루프백에만 바인딩하며 프록시가 외부 연결을 처리한다. 같은 위치에 기존 개인용 데이터 볼륨을 재사용하지 않는다. 서버 호스트의 하네스, 개인 키와 로컬 작업 폴더를 공유하지 않는다.

기본 웹 이미지는 Chromium을 포함하지 않는다. 실제 브라우저 검사가 필요한 코드 실행은 샌드박스 지원 브라우저를 갖춘 개인 실행기로 보내거나, 브라우저를 갖춘 서버에 Node.js 방식으로 설치한다. 검사 도구가 없으면 해당 검사가 미실행으로 남는다.

## 문제가 생기면

- `/api/health`가 실패하면 `docker compose ps`와 두 서비스의 로그에서 먼저 데이터베이스 시작과 마이그레이션을 확인한다.
- `403 HOST`나 `BAD_ORIGIN`이 나면 브라우저 주소, `IDK_ORIGIN`과 프록시가 전달한 호스트 및 포트를 대조한다.
- 저장 한도나 실행 한도에 도달하면 [한도와 재시도 규칙](server.md)을 확인한다. 불확실한 작업은 원격 처리 여부를 먼저 확인한 뒤 다시 요청한다.
- 실행기와 API 연결은 [공급자 문서](providers.md)에서 설치 여부, 인증 여부, 실제 실행 검증을 구분해 확인한다.
