# 서버 계약과 운영 기준

[개인 서버 시작하기](self-host.md) · [모델과 실행기 연결](providers.md) · [공통 계약](../packages/contracts/src/index.ts)

## 저장과 소유권

Fastify 서버가 PostgreSQL의 계정, 로그인 세션, 프로젝트, 실행 큐와 첨부 파일 메타데이터를 관리한다. `apps/server/src/database.ts`의 마이그레이션은 시작 시 트랜잭션과 PostgreSQL 자문 잠금으로 직렬화한다. 알 수 없는 버전이나 중간 버전이 빠진 데이터베이스는 변경하지 않고 시작을 중단한다.

계정별 프로젝트는 `{id,title,revision,updatedAt,state,starred,bucket,info}` 구조다. `state` 안에 버전, 탐색 회차, 선택, 거절, 직접 편집한 내용과 설정을 저장한다. 모델 응답 원본은 실행 기록에 남고 클라이언트는 작업 티켓으로 해당 결과를 참조한다. 프로젝트를 저장할 때마다 `revision`이 증가한다. 두 탭이 같은 버전을 수정하면 한쪽만 성공한다. 다른 쪽은 로컬 편집 내용을 확보한 뒤 최신 프로젝트를 불러와 다시 반영해야 한다.

조회, 변경, 실행과 다운로드는 서버가 세션에서 확인한 사용자를 기준으로 제한한다. 접근 권한이 없는 항목과 존재하지 않는 항목에는 동일한 `404`를 반환한다. 명시적인 개인 선호만 `/api/preferences`에 저장하고 프로젝트별 결정과 추정은 해당 프로젝트에 둔다. 계정당 최대 100개, 항목당 500자다.

## 인증과 네트워크

- `IDK_MODE=self`가 기본이다. 첫 가입자 하나만 허용한다. `IDK_ADMIN_EMAIL`과 `IDK_ADMIN_PASSWORD`를 함께 주면 빈 데이터베이스에 계정을 미리 만든다. 로그인 입력은 이메일과 10~512자의 비밀번호다. 비밀번호는 개별 솔트로 scrypt 처리한다.
- `IDK_MODE=public`에서는 별도 계정을 허용한다. HTTPS `IDK_ORIGIN`과 32바이트 이상의 임의의 `IDK_SECRET`이 필요하다. `IDK_SECRET`은 모든 재시작에서 유지하고 별도의 비밀 저장소에서 관리한다. 개인용에서는 직접 지정하지 않으면 `IDK_DATA_DIR/master.key`를 최초 생성한다.
- 로그인은 무작위 32바이트 세션을 발급한다. 쿠키 `idk_session`은 `HttpOnly`, `SameSite=Lax`와 14일 수명으로 설정하며 HTTPS 구성에서 `Secure`를 추가한다. DB에는 세션 토큰의 해시를 저장한다. 현재 브라우저의 기존 세션은 재로그인과 로그아웃 시 무효화한다.
- `Host`와 브라우저의 `Origin`을 검사한다. 상태를 바꾸는 API는 `X-Idk-Request: 1` 헤더를 요구하며 사이트 간 브라우저 요청을 거부한다. 단일 출처에서 웹과 API를 제공한다. 개인용 루프백의 비운영 환경에서는 5173 포트 개발 서버를 허용한다.
- OpenRouter OAuth는 세션에 묶인 10분짜리 PKCE 요청을 만든다. 일치하는 `state`를 한 번만 사용하고 코드 교환 후에도 세션과 연결 해제 여부를 확인한다. 검증값과 API 키는 사용자나 세션의 목적별 식별자를 결합해 AES-256-GCM으로 암호화해 저장한다. `DELETE /api/oauth/openrouter`는 idk에 보관된 키와 진행 중인 연결 요청을 제거한다. 이미 발급된 키 자체를 폐기하려면 공급자에서 별도 처리한다.
- 브라우저는 사용자별 AI 키를 받지 않는다. 단, 개인 실행기 등록은 해당 PC로 옮길 연결 토큰을 한 번 돌려준다. 서버에는 그 해시를 저장한다. WebSocket은 브라우저 로그인 쿠키로 인증하지 않으며 별도 Bearer 토큰이 필요하다. 계정당 새 실행기 연결은 이전 연결을 닫는다.
- 인증 시도는 10분 동안 IP별 120회, 이메일별 15회까지 허용한다. 공개 모드는 추가로 서버 프로세스에서 IP별 API 요청 600회/분, 가입 10회/시간, 업로드 40회/분, OpenRouter 연결 20회/분, WebSocket 업그레이드 40회/분을 제한한다. 모든 메모리 레이트 리미터는 LRU 상한을 두어 비정상 트래픽에서도 메모리 증가를 제한한다. 다중 서버 배포 시 연결 라우팅과 공용 요청 제한을 별도로 구성해야 한다.
- 로깅은 Pino 구조화 로거를 사용하며 `IDK_LOG_LEVEL`(`fatal`..`trace`, `silent`)로 수준을 조절한다. 인증 헤더, 세션 쿠키, 실행기 토큰과 자격증명 패턴은 로그 출력에서 마스킹한다.
- 서버 종료 시에는 준비 상태(`/api/ready`)를 먼저 `503 draining`으로 전환하고 실행 워커·스트림 버스·WebSocket 연결을 순서대로 정리한다.

## HTTP API

아래 경로는 모두 `/api` 아래에 있다. 본문은 일반적으로 UTF-8 JSON이다. 오류의 형태는 `{code,error}`이며 `error`는 화면에 보여 줄 메시지다. 로그인 없이 볼 수 있는 상태 확인, 세션 조회, 정적 페이지와 격리된 미리보기 셸 외의 작업에는 계정이 필요하다.

| 메서드와 경로                                                                | 동작                                                                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                                                | DB 확인 후 `{ok:true,release,protocol}`                                                                                  |
| `GET /ready`                                                                 | 정상 종료 드레인 중이면 `503`, DB·`StreamBus` 상태와 풀 대기 수(`db`, `streamBus`) 반환                                  |
| `GET /metrics`                                                               | Prometheus 텍스트 형식 메트릭. `IDK_METRICS_TOKEN`(Bearer) 또는 셀프 호스팅 인증 사용자만 허용(PII 미포함)               |
| `GET /session`                                                               | `{user,mode,canRegister,openrouter}`. 비로그인 시 `user:null`                                                            |
| `POST /auth/register`, `POST /auth/login`                                    | `{email,password}`를 받아 세션 발급                                                                                      |
| `POST /auth/logout`                                                          | 현재 세션 폐기 후 204                                                                                                    |
| `GET /usage`                                                                 | 일일 한도, 저장·실행 현황과 `?period=7\|30` 기준 모델별(`byModel`)·프로젝트별(`byProject`)·캐시 입력(`cachedInput`) 집계 |
| `GET /options`                                                               | 현재 연결에서 사용 가능한 공급자, 동적 카탈로그 모델·단가, 서버·개인 실행기 상태                                         |
| `POST /providers/probe`                                                      | 토큰을 소비하지 않는 공급자·실행기 연결 점검(서버 직접 키 점검 또는 실행기 WS `probe` 중계)                              |
| `GET /presets`, `POST /presets`, `PATCH /presets/:id`, `DELETE /presets/:id` | 계정별 개인 탐색 프리셋 CRUD(최대 32개, 명시적 선택 시에만 적용)                                                         |
| `GET /preferences`, `PUT /preferences`                                       | `{items:string[]}` 조회·전체 교체. 빈 배열로 지울 수 있음                                                                |
| `POST /oauth/openrouter`                                                     | `{url}`로 연결 시작. `GET /oauth/openrouter/callback`에서 교환 후 앱으로 복귀                                            |
| `DELETE /oauth/openrouter`                                                   | 연결 해제 후 204                                                                                                         |
| `POST /runner/pair`, `DELETE /runner/pair`                                   | 토큰 재발급 `{token,origin}` 또는 등록 해제                                                                              |
| `GET /runner/socket`                                                         | 개인 실행기의 WebSocket 업그레이드. 서버 수신 메시지당 최대 48 MiB                                                       |
| `GET /projects`                                                              | `{projects,nextCursor?}`. 최신순 목록. `bucket=active`(기본)·`archive`·`trash`·`all`, `limit=1..200`과 `cursor` 지원     |
| `POST /find`                                                                 | `{q,limit?,cursor?}`로 프로젝트와 최근 탐색 검색. 휴지통 제외, `items`, `more`, `nextCursor?` 반환                       |
| `POST /projects`                                                             | `{title,state}`로 생성. `creationReceipt` UUID를 지정하면 상태 본문을 제외한 메타데이터만 반환                           |
| `GET /projects/created/:id`                                                  | 같은 계정의 생성 영수증으로 서버에 등록된 프로젝트 메타데이터 확인                                                       |
| `GET /projects/:id`                                                          | 저장한 프로젝트 전체                                                                                                     |
| `PUT /projects/:id`                                                          | `{title,state,revision}` 조건부 교체. 동시 수정은 409 `REVISION_CONFLICT`                                                |
| `PATCH /projects/:id`                                                        | `{title,revision,receipt,edits}` 조건부 변경. 전체 상태를 제외한 최신 메타데이터 반환                                    |
| `PATCH /projects/:id/filing`                                                 | `{starred}`로 즐겨찾기 변경 또는 `{bucket,revision}`으로 보관·휴지통·복원                                                |
| `DELETE /projects/:id`                                                       | 휴지통의 최신 `{revision}`으로만 영구 삭제. 진행 중인 실행이나 버전 충돌이 있으면 409                                    |
| `GET /projects/:id/checkpoints`                                              | 저장 지점 메타데이터 목록                                                                                                |
| `POST /projects/:id/checkpoints`                                             | `{name,revision}`으로 현재 지점 저장. 충돌 사본은 `local:{title,state}`도 포함                                           |
| `POST /projects/:id/checkpoints/:point/restore`                              | `{revision}` 검증 후 복원 직전 사본을 남기고 프로젝트를 교체                                                             |
| `DELETE /projects/:id/checkpoints/:point`                                    | 지정한 저장 지점만 제거                                                                                                  |
| `GET /uploads`, `POST /uploads`                                              | `{uploads}` 조회. 단일 `file` 필드의 multipart 업로드는 `{id,name,mimeType,size}`와 201                                  |
| `GET /uploads/:id`, `DELETE /uploads/:id`                                    | 소유자 다운로드 또는 해당 파일 삭제                                                                                      |
| `POST /projects/:id/runs`                                                    | `{payload,idempotencyKey}` 등록. 대기·실행 중이면 실행 정보와 202                                                        |
| `GET /projects/:id/runs`                                                     | `{runs,nextCursor?}`. 기본 50개, `limit=1..100`. 큰 결과가 있으면 더 적게 반환하므로 `cursor=nextCursor`로 계속 조회     |
| `GET /runs/:id`                                                              | 요청, 상태, 로그, 결과 또는 오류가 있는 실행 정보                                                                        |
| `GET /runs/:id/events`                                                       | SSE로 현재 실행 상태, 실시간 토큰·추론 `delta` 이벤트와 이후 변경을 전송                                                 |
| `GET /projects/:id/runs/events`                                              | 프로젝트 내 모든 활성 실행의 상태·`delta`를 단일 SSE 연결로 멀티플렉싱 전송(백프레셔 보호 포함)                          |
| `POST /runs/:id/cancel`                                                      | 중단 요청을 기록하고 현재 상태를 반환                                                                                    |
| `GET /runs/:id/artifact`                                                     | 성공한 실행의 `{projectId,ticket,artifact}`만 반환. 후보 내보내기에 사용                                                 |
| `GET /runs/:id/archive`                                                      | 원래 실행기에 남아 있는 작업 사본을 ZIP으로 다운로드                                                                     |

잘못된 요청은 400, 세션이 없으면 401, 허용하지 않은 출처는 403, 크기 초과는 413이다. 예산·동의 조건에 맞지 않는 요청은 422, 요청·저장·실행 한도 초과는 429 `QUOTA`다. 저장소에 문제가 있으면 503 `BLOB_UNAVAILABLE`이 반환될 수 있다.

### 저장과 충돌 처리

`PATCH`는 최신 `revision`을 기준으로 최대 192곳을 바꾼다. 각 `edits` 원소는 `{op:'set',path,value}`, `{op:'remove',path}` 또는 `{op:'splice',path,index,deleteCount,items?}`다. 경로는 문자열 키와 음수가 아닌 배열 첨자의 목록이다. `receipt`는 저장 시도별 UUID다. 마지막으로 적용한 요청과 영수증 및 내용이 같으면 같은 결과를 돌려준다. 영수증만 같고 내용이 다르거나 기준 버전이 낡았으면 409다.

같은 프로젝트의 저장 지점 한도는 수동·충돌 사본을 포함해 32개다. 32개가 찬 상태에서 복원을 실행하면 가장 오래된 자동 백업(복원 대상 제외)을 먼저 정리하고, 모두 수동 지점인 경우에도 복원 직전 자동 백업 1건(최대 33개)을 허용해 복원 데드락이 발생하지 않는다. 복원과 휴지통 이동, 영구 삭제는 진행 중인 실행이 끝날 때까지 기다린다. 저장 지점 복원은 작업 공간에만 적용한다. 이미 실행한 모델 호출과 외부 반영, 계정 연결과 첨부 파일은 되돌리지 않는다.

`GET /projects/:id/runs?view=index`는 요청·코드 본문·로그가 빠진 목록을 내린다. 웹은 현재 회차와 관련된 티켓만 개별 상세 API로 읽는다. `GET /runs/:id?view=progress`와 `GET /runs/:id/events?view=progress`는 대기·실행 중에 `progress:true`와 가변 상태, 그리고 PostgreSQL `LISTEN/NOTIFY` 스트림 버스를 통해 전달되는 토큰·추론 `delta` 이벤트를 전송하고 종료 시 전체 실행 결과를 전송한다. 스트림이 정상일 때는 같은 실행을 주기적으로 다시 읽지 않는다. 연결이 중단되거나 다른 실행이 있으면 HTTP 조회로 보완한다.

## 실행 큐와 복구

`payload`는 공통 계약의 `jobSchema`로 검증한다. `version:1`과 `kind`(`generate`, `inspect`, `build`, `apply`, `publish`), `ticket`, `explorationId`, `via`, `limits`가 공통이다. 같은 사용자와 프로젝트에서 동일한 `idempotencyKey` 또는 `ticket`으로 같은 내용을 다시 전송하면 처음 생성한 실행 기록으로 응답한다. 같은 키에 다른 내용이 들어오면 409 `IDEMPOTENCY_CONFLICT`다. 다른 모델로 자동 전환하지 않는다.

웹이 `build`와 `apply`를 보낼 때는 `binding:{candidateId,revision}`도 보낸다. 현재 회차, 이전 실행 상태와 최신 버전을 확인한 뒤 큐 등록과 티켓 연결을 같은 트랜잭션에서 처리한다. 응답을 잃은 브라우저는 실행 목록으로 해당 티켓을 조회한다. 같은 키의 재접수는 프로젝트 버전을 올리지 않는다.

`publish`는 `via: runner`만 허용한다. 같은 사용자와 프로젝트의 성공한 `runId`에 속한 `buildId`와 `channel`, 게시 대상과 검증 데이터를 연결하는 `seal`, `confirmed: true` 및 Git 게시 시 `gitMode`(`'orphan'` 또는 `'parented'`)를 확인한다. `seal`은 권한 토큰이 아니다. 실제 게시 직전에 실행기가 저장한 사본과 대상을 확인하고 터미널 승인을 받는다. 성공 응답의 `published`는 해당 빌드, 채널과 확인값을 포함한다. Git 게시에는 원격에서 확인한 커밋 ID가 필요하다.

1. 계정과 프로젝트 행을 잠그고 중복, 한도, 예산을 확인한 뒤 큐에 `queued` 상태로 기록한다. 실패하면 이 트랜잭션의 예약도 취소된다.
2. 워커가 전체·사용자별 동시 실행 한도를 확인하고 `FOR UPDATE SKIP LOCKED`로 대기 작업을 하나 가져간다. 시작한 작업에는 고유한 실행 권한과 30초 만료 시간을 부여하고 주기적으로 갱신한다.
3. `running` 동안 로그와 중단 요청을 갱신한다. 기본 SSE는 연결할 때 현재 상태 전체를 보내며 진행 중에는 변경된 스냅샷을 전송한다. 마지막 상태를 받은 클라이언트는 연결을 닫는다. 같은 실행으로 다시 연결해도 작업을 다시 시작하지 않는다.
4. 대기 중 취소는 바로 `cancelled`로 기록한다. 실행 중에는 `cancelRequested`를 저장하고 실행기에 중단을 전달한다. 중단 확인 전에 작업이 실제 완료되면 해당 결과를 반영한다. 10초 내 종료를 확인하지 못하면 `unknown`으로 남긴다.
5. 검증 실패나 실행기 오류는 `failed`다. 확인할 수 없는 검사나 처리 결과는 `unknown`이다. `succeeded`여도 개별 검사는 `skipped`일 수 있으므로 검증 여부는 `result.build.checks`를 기준으로 본다. 건너뛴 검사는 통과한 검사로 세지 않는다.
6. 서버 재시작 후 대기 중인 작업은 계속 처리한다. 만료된 `running`은 다음 큐 확인 때 `unknown`으로 바뀐다. 이전 워커가 뒤늦게 결과를 기록할 수 없으며 동일 작업을 자동으로 재실행하지 않는다. 공급자나 사본에서 처리 여부를 확인한 뒤 필요한 후보만 새 키로 다시 요청한다.

## 한도와 비용

숫자 환경변수는 양의 정수다. 일일 한도는 **등록 시점의 UTC 날짜**에 계산하며, 작업이 실패하거나 삭제되어도 일일 요청 수와 클라우드 예약 시간을 되돌리지 않는다.

| 환경변수                    | 개인용 기본값 | 공개판 기본값 | 적용 범위                                    |
| --------------------------- | ------------: | ------------: | -------------------------------------------- |
| `IDK_WORKERS`               |             4 |             4 | 같은 데이터베이스의 전체 동시 실행           |
| `IDK_USER_PARALLEL`         |             3 |             3 | 계정별 동시 실행                             |
| `IDK_PENDING_RUNS`          |            24 |            24 | 계정별 대기와 실행 합계                      |
| `IDK_RUNS_PER_DAY`          |          1000 |           100 | 계정별 일일 요청                             |
| `IDK_MAX_RUN_SECONDS`       |          1800 |          1800 | 단일 작업 제한 시간. 계약상 최대 1800초      |
| `IDK_CLOUD_SECONDS_PER_DAY` |         86400 |          1800 | 서버 전체 일일 클라우드 빌드 예약 시간       |
| `IDK_EXECUTION_TIMEOUT_MS`  |        120000 |        120000 | 빌드 환경당 시간 상한. 최대 600000ms         |
| `IDK_HISTORY_MB`            |          2048 |           512 | 계정별 프로젝트와 실행 이력의 추정 용량(MiB) |
| `IDK_STORAGE_MB`            |          1024 |           100 | 계정별 첨부 파일 원본 합계(MiB)              |
| `IDK_EXECUTION_STORAGE_MIB` |           512 |           512 | 실행기에서 사용자·프로젝트별 빌드 사본(MiB)  |

- `payload.budget`의 `scope`는 `project` 또는 `exploration`이다. `exploration` 범위는 `explorationId`와 일치해야 한다. `maxTokens`, `maxCostUsd`, `maxSeconds`는 해당 범위의 누적 한도다. 병렬 등록 시 `estimate`에 의존하지 않고 `limits`에 설정한 각 요청의 상한을 먼저 예약한다. 모델 사용량이 확인된 항목은 실측값을 반영한다. 사용량이 불명확하면 예약량을 유지하고, 기존 사용량을 산정할 수 없으면 해당 예산을 요구하는 다음 호출을 거부한다.
- 비용·토큰 상한을 지원하지 않는 실행기, 단가가 없는 모델이나 토큰 수 상한을 확인할 수 없는 첨부 이미지에는 관련 한도를 적용한 호출을 진행하지 않는다. 공급자의 실제 청구 내역은 해당 계정에서 확인한다.
- 서버 클라우드 빌드는 명시적 `cloudConsent`가 있어야 하며 서버가 설정한 실행 환경 제한 시간을 초 단위로 올림해 예약한다. 개인 실행기의 작업은 이 운영자 예약량을 사용하지 않는다.
- 계정당 프로젝트 최대 1,000개, 요청 JSON 최대 6 MiB, 실행 결과 최대 12 MiB다. 진행 로그는 최근 72줄, 줄당 최대 1,200자를 저장한다. 진행 중인 작업은 결과와 로그를 위해 12 MiB + 384 KiB를 예약한다. 이력은 계정별 증분 용량 카운터로 프로젝트·저장 지점·실행 이력의 PostgreSQL 열 크기를 추적하며, 저장 직후 같은 트랜잭션에서 새 본문의 압축 전 JSON 크기를 하한으로 삼아 확인한다. 한도를 넘으면 변경과 실행 예약을 함께 되돌린다. 실제 볼륨의 DB 인덱스, 쓰기 로그, 빌드 사본은 별도 관리한다.
- 저장 한도에 도달하면 추가 프로젝트 저장과 새 실행 등록을 제한한다. 진행 중인 결과 예약은 종료 후 실제 저장량으로 줄어든다. 완료한 기록을 자동 삭제하지 않으며 조회와 사용자가 직접 요청한 삭제는 가능하다.

## 파일과 설정

첨부 파일 하나는 최대 6 MiB, 계정당 최대 5,000개다. 생성 요청은 최대 10개와 합계 12 MiB까지 허용한다. 이름이나 MIME 값은 실행 권한을 부여하지 않는다. 다운로드는 일부 래스터 이미지를 제외하면 `application/octet-stream`과 첨부 응답으로 보낸다. 스토리지 저장과 모델이 읽을 수 있는 파일 형식은 서로 다르다.

기본 저장 경로는 `IDK_DATA_DIR/blobs/idk/uploads/<사용자 UUID>/<파일 UUID>`다. S3 호환 저장소는 `IDK_S3_BUCKET`으로 선택한다. 리전은 `IDK_S3_REGION`, `AWS_REGION`, `us-east-1` 순서로 정한다. 별도 `IDK_S3_ENDPOINT`를 주면 경로 방식으로 접근한다. AWS SDK가 사용할 자격증명은 운영 환경에서 주입하고 버킷은 비공개로 운영한다. 서비스가 전용 접두사의 객체를 읽고 만들고 삭제할 권한만 부여한다.

파일은 용량을 먼저 예약하고 객체 저장을 마친 뒤 소유자에게 표시한다. 읽을 때 저장 대상과 바이트 수, SHA-256을 확인한다. 저장 대상 변경은 자동 이관하지 않는다. 미완료 상태로 한 시간이 지난 업로드와 명시적으로 삭제 중인 파일만 정리 대상이다. 첨부 자료는 계정 소유이므로 프로젝트를 삭제해도 별도로 남긴다. 삭제할 때 다른 탐색에서 필요한지 확인한다.

| 기타 환경변수          | 의미                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`         | 기본 `postgresql://127.0.0.1:5432/idk`                                                            |
| `IDK_DB_POOL_MAX`      | PostgreSQL 연결 풀 최대 수. 기본 `min(40, max(16, IDK_WORKERS * 3))`, 범위 `1..100`               |
| `IDK_HOST`, `IDK_PORT` | 기본 `127.0.0.1`, `4310`. `HOST`와 `PORT`도 지원                                                  |
| `IDK_ORIGIN`           | 기본 `http://localhost:4310`. 지정한 포트를 반영                                                  |
| `IDK_TRUST_PROXY`      | 신뢰할 리버스 프록시 홉 수(`1..64`) 또는 쉼표로 구분한 IP/CIDR 목록. 기본 비활성                  |
| `IDK_LOG_LEVEL`        | Pino 로그 수준(`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`)                      |
| `IDK_METRICS_TOKEN`    | 선택적 `/api/metrics` 스크랩용 Bearer 토큰(최소 16바이트). 공개 모드에서 메트릭 접근에 필요       |
| `IDK_DATA_DIR`         | 기본 `$XDG_DATA_HOME/idk-explore` 또는 `~/.local/share/idk-explore`. Compose에서는 `/var/lib/idk` |
| `IDK_WEB_DIR`          | 기본 `apps/web/dist`. `-`로 지정하면 정적 웹 제공 생략                                            |

## 서버 검증

`pnpm --filter @idk/server test`는 일반 `DATABASE_URL`과 분리된 임시 PostgreSQL에서 실행한다. Linux의 일반 사용자 계정과 `initdb`, `pg_ctl`이 필요하다. `pg_config --bindir`가 서버 설치 경로와 다르면 `IDK_TEST_POSTGRES_BIN`을 지정한다. 별도 테스트 전용 DB 서버를 쓸 경우에만 `IDK_TEST_DATABASE_URL`을 지정한다. 이 계정은 임시 데이터베이스를 생성하고 삭제할 수 있어야 한다.

테스트는 실제 PostgreSQL 트랜잭션, 재시작, 연결 중단, 사용자별 격리, 동시 예약, 취소, 조건부 저장, 정적 페이지 제공을 확인한다. OpenRouter 키 교환, 모델 응답 및 S3 HTTP 엔드포인트에는 테스트용 응답을 사용한다. 운영 공급자 인증, 과금, 관리형 실행 환경 연결은 해당 계정이 있는 배포 환경에서 따로 확인한다.
