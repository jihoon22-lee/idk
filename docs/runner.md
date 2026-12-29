# idk 개인 실행기

## 배포 파일에서 시작하기

Linux x64에서 실행기 파일과 매니페스트 및 체크섬을 같은 폴더에 둔다. 설치하려는 파일의 체크섬을 확인한 뒤 비어 있는 폴더에 압축을 푼다.

```bash
grep '  idk-runner-0.3.0-linux-x64.tar.gz$' idk-0.3.0-SHA256SUMS | sha256sum --check -
mkdir -m 700 ./idk-0.3.0
tar -xzf idk-runner-0.3.0-linux-x64.tar.gz -C ./idk-0.3.0
cd ./idk-0.3.0/idk-runner
```

소스 저장소에서 실행할 때는 보관 파일 대신 저장소 루트에서 `pnpm install --frozen-lockfile`을 실행하고 아래의 `node --import tsx src/main.ts`를 `pnpm runner`로 바꾼다.

## 서버와 연결하기

브라우저의 **설정 → 연결 → 개인 실행기**에서 등록 토큰을 발급한다. 토큰이 있으면 개인 실행기로 동작할 수 있으므로 다른 사람에게 공개하지 않는다. 기존 실행기를 교체하려면 새 토큰을 발급한다. 한 계정에는 실행기 한 대를 연결할 수 있다.

이 압축 파일은 생성한 플랫폼과 CPU 아키텍처에 맞는 의존성을 포함한다. 같은 종류의 Linux 시스템과 Node.js 24 이상이 필요하다. 설치된 하네스, 직접 API 키, Docker, Chromium은 사용하는 기능에 맞게 별도로 준비한다. 루트 권한은 필요 없다.

아래 명령에서 서비스 주소와 허용할 프로젝트 경로를 실제 값으로 바꾼다.

```bash
export IDK_SERVER=http://127.0.0.1:4310
export IDK_LOCAL_ROOTS=/absolute/path/to/project
read -rsp 'idk runner token > ' IDK_RUNNER_TOKEN
echo
IDK_RUNNER_TOKEN="$IDK_RUNNER_TOKEN" node --import tsx src/main.ts
unset IDK_RUNNER_TOKEN
```

원격 서버는 HTTPS 주소를 사용한다. 하네스와 모델 설정은 이 프로세스를 실행할 때 환경변수로 지정한다. 로컬 폴더는 `IDK_LOCAL_ROOTS`의 절대 경로만 열리며 Linux에서 여러 경로는 콜론으로 구분한다. 선택한 파일을 모델에 제공하거나 클라우드에 보낼 때는 웹에서 전송 범위를 확인한다. 서버에는 실행 기록과 생성한 결과물이 저장된다. 신뢰하는 서버에만 연결한다.

처음에는 각 작업을 터미널에서 확인한다. 승인할 작업의 종류, 경로와 모델을 보고 판단한다. 원본 반영에는 실제 입력이 필요하다. 웹 설정에서 등록을 해제하면 연결이 끊어진다. 브라우저 검증에는 샌드박스가 가능한 Chromium이 필요하며 `IDK_CHROMIUM_PATH`로 위치를 지정할 수 있다.

자세한 연결과 실행 옵션은 [공급자](https://github.com/jihoon22-lee/idk/blob/main/docs/providers.md)와 [실행 환경](https://github.com/jihoon22-lee/idk/blob/main/docs/execution.md) 문서에 있다. 실행기 패키지에는 공급자와 프로젝트의 인증정보가 들어 있지 않다.

## 선택 사항인 게시 기능

개인 실행기를 시작하기 전에 Git 대상이나 정적 호스팅 폴더를 설정하면 검증한 빌드를 게시할 수 있다. 게시에는 매번 이 터미널에서 별도 확인이 필요하다. 자동 허용은 적용되지 않는다. [게시 대상 설정](https://github.com/jihoon22-lee/idk/blob/main/docs/execution.md#검토한-결과-게시)에서 전송 범위와 운영 조건을 확인하세요.
