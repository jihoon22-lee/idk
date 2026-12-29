# AI 공급자와 개인 실행기

idk의 실행 위치와 AI 공급자는 프로젝트에서 따로 선택한다. 서버는 모델의 응답으로 받은 파일을 탐색 결과물로 저장한다. 파일 실행과 변경 반영은 해당 사본의 실행 절차에서 따로 요청한다. 모델에 파일이나 명령 실행 도구를 자동으로 제공하지 않는다.

## 연결 방식

- 개인 서버에서는 서버를 **시작하는 환경**에 키나 실행기를 등록한다. Docker Compose에 개인 홈이나 CLI 인증 폴더를 마운트할 필요가 없다. PC의 도구는 아래의 개인 실행기로 연결한다.
- 공개판은 가입 전 예시를 무료로 체험할 수 있다. 실제 모델 호출에는 본인의 OpenRouter 연결 또는 개인 실행기가 필요하다. 공개 서버는 운영자의 다른 API 키와 하네스를 후보로 제공하지 않는다.
- 연결한 공급자에 프롬프트와 첨부 내용을 전송한다. 개인 실행기에서 외부 모델을 선택해도 마찬가지다. 직접 입력한 자료와 생성 결과는 idk 서버에 저장되므로 신뢰하는 서비스에만 연결한다.
- 모델 사용량은 사용자 계정에 청구된다. 클라우드 코드 실행과 저장 비용은 별도다. idk는 공급자 오류나 한도 소진 시 다른 모델로 자동 전환하지 않는다.

### 직접 API

환경변수로 연결한 공급자는 해당 프로세스를 다시 시작한 뒤 표시된다. 키 원문은 브라우저에 전달하거나 프런트엔드 번들에 넣지 않는다. 운영 환경은 서비스의 비밀 관리 기능을 사용한다. 로컬에서 파일로 관리하면 소유자만 읽을 수 있게 하고 Git에 커밋하지 않는다.

| ID           | 연결 정보                                                                                             | 기본 모델             |
| ------------ | ----------------------------------------------------------------------------------------------------- | --------------------- |
| `openai`     | `OPENAI_API_KEY` · [Responses API](https://developers.openai.com/api/docs/guides/streaming-responses) | `gpt-4.1-mini`        |
| `anthropic`  | `ANTHROPIC_API_KEY` · [Messages API](https://platform.claude.com/docs/en/build-with-claude/streaming) | `claude-sonnet-4-6`   |
| `gemini`     | `GEMINI_API_KEY` · [Gemini GenerateContent](https://ai.google.dev/api/generate-content)               | `gemini-3.5-flash`    |
| `openrouter` | 개인 서버·실행기의 `OPENROUTER_API_KEY` 또는 사용자별 OAuth                                           | `openai/gpt-4.1-mini` |
| `compatible` | `IDK_COMPATIBLE_BASE_URL`, `IDK_COMPATIBLE_MODELS`, 선택적 `IDK_COMPATIBLE_API_KEY`                   | 명시 필수             |

기본값은 선택 후보이며 계정에서의 사용 가능 여부, 비용, 이미지·추론 기능 지원을 보장하지 않는다. 계정에 맞춰 `IDK_<ID 대문자>_MODELS`에 허용할 모델 ID를 쉼표로 구분해 등록한다. 설정이 바뀌어 이전 모델이 사라지면 프로젝트에서 다시 선택한다.

로컬 OpenAI 호환 서버 예시다. 실제 모델 ID와 포트는 해당 서버에 맞춘다.

```sh
export IDK_COMPATIBLE_BASE_URL=http://127.0.0.1:1234/v1
export IDK_COMPATIBLE_MODELS=local-model
```

- 호환 서버는 `/chat/completions`를 지원해야 한다. 요청은 스트리밍과 사용량 반환을 요청한다(`IDK_COMPATIBLE_STREAM_OPTIONS=0`으로 `stream_options` 비활성 가능). SSE의 완료 이벤트 또는 완결된 JSON 응답을 확인한다.
- OpenAI, Anthropic, Gemini도 `IDK_<ID 대문자>_BASE_URL`로 직접 관리하는 API의 버전 경로까지 지정할 수 있다. 지정한 주소로 해당 키가 전송된다. OpenRouter는 공식 주소만 사용한다.
- 기본적으로 HTTPS와 로컬 루프백의 HTTP만 허용한다. 직접 관리하는 격리망에서만 `IDK_TRUST_HTTP_BACKEND=1`로 평문 API를 허용할 수 있다. 연결 정보가 노출될 수 있다.
- 직접 API는 실시간 토큰·추론 델타 스트리밍, 프롬프트 프리픽스 캐싱(`cachePrefix`/`cacheKey`)과 구조화 출력(`structuredOutput`)을 지원한다. `openai`, `anthropic`, `gemini`는 사용자가 검색을 켤 때 네이티브 웹 검색을 사용할 수 있으며, `image` 포맷 생성은 모델별 `supportsImageModel` 지원 여부를 사전 검사한다(미지원 모델은 안내와 함께 Markdown 프롬프트 폴백 제공).
- 설정 화면의 연결 점검 버튼(`/api/providers/probe`)은 토큰을 소비하지 않고 API 연결 설정 또는 실행기 하네스 핸드셰이크를 비과금으로 확인한다.
- 타임아웃은 `IDK_PROVIDER_TIMEOUT_MS`(전체 상한, 기본 180000), `IDK_PROVIDER_TTFB_TIMEOUT_MS`(첫 바이트 대기, 기본 30000), `IDK_PROVIDER_IDLE_TIMEOUT_MS`(스트림 유휴, 기본 45000)로 조절한다. 작업별 시간 한도가 더 짧으면 먼저 적용한다.
- 입력·출력 단가는 100만 토큰당 미국 달러이며 출처(`source: env | catalog | builtin`)를 구분한다. 환경변수 지정(`IDK_<ID 대문자>_PRICING`, 예: `IDK_COMPATIBLE_PRICING='{"local-model":{"input":0.5,"output":1.8}}'`)이 최우선이며, 공식 기본 주소 연결에는 내장 기준 단가(`IDK_BUILTIN_PRICING=0`으로 비활성, `1`로 강제 활성)와 5분 캐시 동적 카탈로그 조회를 활용한다. 알 수 없는 모델의 단가는 임의로 추정하지 않으며 0으로 채우지 않는다. 실제 공급자 과금에는 캐시, 부가 요청, 모델별 청구 방식 등이 반영될 수 있다.

### OpenRouter 로그인

[OpenRouter OAuth PKCE](https://openrouter.ai/docs/guides/overview/auth/oauth)를 사용한다. 공개 서비스의 브라우저 주소는 HTTPS여야 한다. 로컬 개발은 localhost 또는 루프백 HTTP를 사용할 수 있다. 리버스 프록시에서는 `/api/oauth/openrouter/callback`의 쿼리를 로그에 남기지 않는다.

설정에서 연결을 시작하면 공급자가 사용자에게 직접 계정 사용 동의를 받는다. 한 번만 쓸 수 있는 로그인 상태를 현재 idk 세션과 연결하고, 인증 코드를 교환해 받은 키는 서버가 사용자별로 암호화해 관리한다. 키가 로그나 모델 결과, 작업 사본에 들어가지 않도록 한다. idk의 연결 해제는 저장된 키를 삭제한다. 발급된 키 자체를 폐기하려면 OpenRouter 계정에서도 해당 키를 삭제한다.

## 하네스

실행기를 설치한 본인의 PC에서 도구 자체의 인증과 모델 선택을 먼저 마친다. `IDK_HARNESSES`에 쉼표로 허용한 실행기만 노출한다. 예를 들어 `IDK_HARNESSES=codex,claude,opencode,pi,omp`를 사용한다. CLI 검색에는 절대 경로인 PATH 항목을 사용한다. `IDK_<ID 대문자>_BIN`에 실행 파일 경로를 직접 지정해도 된다.

| ID           | 연결과 한계                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codex`      | [App Server](https://learn.chatgpt.com/docs/app-server) 표준입출력, 임시 읽기 전용 스레드, 셸·앱·플러그인 비활성화                                                         |
| `claude`     | [Claude Code](https://code.claude.com/docs/en/headless) stream-json, 세션 저장과 도구 비활성화                                                                             |
| `claude_sdk` | 별도로 설치한 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript)의 `query`, 임시 사용자 폴더와 전용 API 키 사용                                      |
| `opencode`   | [OpenCode v2](https://opencode.ai/docs/build/api)의 임시 로컬 서버, 전체 도구 거부 규칙 확인, 명시 모델은 `provider/model`                                                 |
| `pi`         | [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md), 도구·확장 비활성화, 명시 모델은 `provider/model` 권장                          |
| `omp`        | [OMP ACP](https://github.com/can1357/oh-my-pi/blob/main/docs/cli-reference.md), 도구 비활성화                                                                              |
| `acp`        | [ACP v1](https://agentclientprotocol.com/protocol/session-setup) 표준입출력, `IDK_ACP_BIN` 필수, `IDK_ACP_ARGS`는 선택적인 JSON 문자열 배열. 예컨대 `["acp","--no-tools"]` |

- `IDK_<ID 대문자>_MODELS`를 생략하면 실행기 자체의 `default`를 사용한다. 명시한 CLI의 모델, 구독과 부가 호출 정책은 해당 도구의 설정을 확인한다.
- `OPENAI_API_KEY`와 `ANTHROPIC_API_KEY`를 직접 API용으로 설정해도 하네스에 자동 전달하지 않는다. 해당 실행기에 직접 키를 제공할 경우 `IDK_CODEX_API_KEY` 또는 `IDK_CLAUDE_API_KEY`를 별도로 지정한다.
- 도구의 기본 프로필을 활용하지만 idk 서버의 전체 환경을 상속하지 않는다. 설치 위치에 따라 `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `OPENCODE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`, `OMP_DIR` 등을 지정한다.
- 하네스 실행은 하나의 요청마다 별도 임시 폴더에서 시작한다. 허용된 클라이언트가 직접 수행하는 파일·터미널 요청은 없으며, ACP 권한 요청은 거절한다. 하네스 자체는 로컬 사용자의 권한을 가지므로 실행 파일과 실행기별 설정은 신뢰할 수 있는 것만 사용한다. 임시 폴더는 OS 보안 경계가 아니다.
- [Claude Code 사용 조건](https://code.claude.com/docs/en/legal-and-compliance)과 [OpenAI의 호스트별 인증 안내](https://developers.openai.com/siwc/token-sharing-open-source)를 확인한다. 개인 하네스의 인증을 다른 사용자의 요청에 사용하지 않는다.
- idk는 실행기 세션 ID를 복사해 이전 요청을 재전송하지 않는다. 탐색 이력과 결정 사항으로 다음 요청을 만든다. 직접 모델 API만 출력 토큰 상한을 지정할 수 있다. 취소 시 idk는 HTTP 연결 또는 자신이 만든 하네스 프로세스 그룹을 종료한다. 원격 모델이 이미 처리한 토큰은 과금될 수 있다.

### Claude Agent SDK를 별도로 사용하기

`claude`는 CLI를 직접 사용하고 `claude_sdk`는 사용자가 설치한 SDK와 Claude Code 실행 파일을 함께 사용한다. 각 연결은 별개로 선택한다. idk의 실행기 배포 파일에 SDK나 Claude Code를 묶지 않는다. SDK를 사용할 PC에서 해당 패키지의 라이선스와 [인증 및 사용 조건](https://code.claude.com/docs/en/legal-and-compliance)을 확인한다.

아래는 Claude Code 2.1.358이 설치된 환경에서 검사한 조합이다. 사용자 소유의 신뢰하는 설치 경로만 지정한다. SDK는 그 실행기의 전용 키를 사용할 수 있다.

```bash
sdk_home="$HOME/.local/share/idk-claude-sdk"
npm install --prefix "$sdk_home" --omit=optional --ignore-scripts @anthropic-ai/claude-agent-sdk@0.3.358
export IDK_HARNESSES=claude,claude_sdk
export IDK_CLAUDE_SDK_DIR="$sdk_home/node_modules/@anthropic-ai/claude-agent-sdk"
export IDK_CLAUDE_SDK_BIN="$(command -v claude)"
export IDK_CLAUDE_SDK_MODELS=claude-sonnet-4-6
```

`IDK_CLAUDE_SDK_API_KEY`를 해당 프로세스의 비밀 관리 기능으로 지정한다. SDK 경로와 전용 키가 설정되지 않으면 SDK 연결은 비활성화된다. 일반 `ANTHROPIC_API_KEY`, CLI에 지정한 키나 로그인 프로필을 이 연결에 사용하지 않는다. 매 요청에 임시 홈을 만들고 세션 저장, 도구 실행과 외부 플러그인을 끈다. 시안 하나당 한 번의 응답을 요청한다. 지원하지 않는 버전이거나 초기화가 실패하면 해당 요청의 실패로 기록한다.

## PC의 개인 실행기 연결

설정에서 개인 실행기를 등록한다. 새로 발급한 연결 토큰은 한 번만 보인다. 토큰이 노출됐다면 등록을 해제하고 다시 발급한다. 같은 계정에 새 실행기를 연결하면 이전 연결은 끝난다.

PC에 Node.js 24와 pnpm을 설치하고 idk 저장소 루트에서 아래처럼 실행한다. 셸 명령 기록에 토큰을 직접 붙여 넣지 않는다.

```bash
pnpm install --frozen-lockfile
export IDK_SERVER=https://idk.example.com
export IDK_RUNNER_NAME=my-computer
export IDK_HARNESSES=codex,pi
read -rsp 'idk runner token > ' IDK_RUNNER_TOKEN
echo
IDK_RUNNER_TOKEN="$IDK_RUNNER_TOKEN" pnpm runner
unset IDK_RUNNER_TOKEN
```

연결은 PC에서 서버 쪽으로 연다. `IDK_SERVER`는 서비스의 원본 주소이며 원격에는 HTTPS가 필요하다. 로컬 개발 기본값은 `http://127.0.0.1:4310`이다. 로컬 소스 접근에는 `IDK_LOCAL_ROOTS`로 허용할 절대 프로젝트 경로들을 지정한다. Linux는 콜론으로 구분한다. 실행 로그와 미리보기, 변경 요약 등 작업 결과가 연결된 idk 서버로 돌아간다.

기본값은 실행기 터미널에서 요청마다 직접 승인하는 것이다. 신뢰하는 개인 서버에만 `IDK_RUNNER_ALLOW`에 다음 값을 쉼표로 지정해 상시 허용할 수 있다.

| 값         | 허용 범위                                               |
| ---------- | ------------------------------------------------------- |
| `inspect`  | 프로젝트 파일 목록과 지문 조회                          |
| `generate` | 선택한 모델 호출, 요청에 포함된 첨부 자료 처리          |
| `source`   | `generate`·로컬 `build`와 함께 선택한 로컬 소스 접근    |
| `urls`     | `generate`와 함께 직접 첨부한 참고 URL 페이지 읽기      |
| `search`   | `generate`와 함께 검색 API 호출 및 참고 URL 페이지 읽기 |
| `build`    | 작업 사본에서 빌드와 테스트 실행                        |
| `cloud`    | `build`와 함께 클라우드에서 사본 실행                   |
| `archive`  | 빌드 결과의 압축 파일 전송                              |

직접 첨부한 URL을 비대화식으로 읽으려면 `IDK_RUNNER_ALLOW`에 `urls` 또는 `search`를 포함해야 하며, 로컬 소스를 참조하는 비대화식 `build`에는 `source`가 필요합니다. 별도의 검색 API는 실행기에 `IDK_BRAVE_SEARCH_KEY`를 설정해야 한다. 검색 비용은 해당 계정에 부과될 수 있다.

원본 반영과 외부 게시는 항상 터미널에서 직접 승인해야 한다. 연결이 끊어지면 실행 중이던 작업의 중단을 요청하고, 재접속해도 자동 재실행하지 않는다. 서버는 작업의 중복 등록을 관리한다. 실행기는 프로세스 내 최근 4,096개 전송 ID와 최근 4,096개 작업 티켓의 재실행을 차단한다. 같은 작업을 다시 시도하려면 원본과 과금 내역을 먼저 확인한다.

## 검증

- `listProviders`의 `available`은 실행 파일 또는 API 연결 설정이 있다는 뜻이다. `@idk/providers`의 `probe(config, id)`는 임시 홈에서 실행기와 통신한 뒤 성공하면 `handshake`를 반환한다. API는 키를 전송하지 않고 설정 유무만 확인한다.
- `node --import tsx --test packages/providers/test/*.test.ts tests/runner/bridge.test.ts`로 합성 데이터, 루프백 HTTP와 WebSocket, ACP 대역을 검증한다.
- `node --import tsx --test tests/runner/paired.test.ts`는 임시 PostgreSQL과 실제 공개 모드 서버, 개인 실행기를 연결한다. 로컬 PostgreSQL 서버 도구가 필요하다. 두 사용자 계정의 분리, 파일 전송 동의, 중복 방지, 응답 도중 취소와 연결 해제를 검사한다.
- `bash packages/providers/test/native-smoke.sh`는 Linux에서 bubblewrap과 다섯 실행 파일을 사용한다. 격리된 홈과 외부망이 차단된 루프백 네트워크에서 하네스 협상과 모델 요청·응답을 검사한다. 필요 실행 파일이 없으면 실패하며 유료 모델이나 운영 계정은 호출하지 않는다.
- 추가로 별도 설치한 SDK를 확인하려면 `IDK_TEST_SDK_PREFIX="$sdk_home" bash packages/providers/test/native-smoke.sh`를 사용한다. 검사 전용 설치 경로의 `node_modules`만 읽기 전용으로 연결한다. Claude Agent SDK 0.3.358과 Claude Code 2.1.358 조합으로 초기화와 모의 멀티모달 응답을 확인했다.
- WSL2에서 Codex 0.180.0, Claude Code 2.1.358, OpenCode 2.6.7, Pi 1.11.0, OMP 19.8.11의 실제 실행기와 모의 모델로 텍스트와 PNG 입력의 도착, 한글 응답과 사용량을 확인했다. Pi의 단일 실행 파일 배포판에서는 버전 확인과 이미지 처리를 위해 실행 파일 옆의 `package.json`과 `photon_rs_bg.wasm`이 필요하다. 이 확인은 실제 공급자 과금, 사용 중인 인증 상태와 모델별 추론 품질을 검증하지 않는다.
