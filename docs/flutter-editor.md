# Orca Flutter 개발 에디터 명세

**상태** 개발 제안. 첫 릴리스의 목표는 두 worktree에 같은 앱을 열어도 한쪽 Navigator에서 미저장 타입 오류를 고치고 저장했을 때 그쪽 앱만 갱신되는 것이다. 후속 릴리스에서 화면의 위젯, 실패한 테스트, 중단된 스택 프레임으로부터 원래 소스까지 돌아오는 경로를 완성한다.

로컬 기준 환경은 Flutter 3.41.0, Dart 3.11.0, DevTools 2.54.1이다. 설치된 SDK 도움말과 Flutter 도구의 daemon.md에서 명령·이벤트를 확인했다. 이하 IPC 이름은 새로 구현할 플러그인 내부 계약이다. 지원 범위는 로컬 worktree와 폴더에서 시작한다.

## 공통 경계

| 식별자 | 생성·검증 책임 | 사용하는 곳 |
|---|---|---|
| workspaceKey | worker가 Orca workspace ID와 실제 루트 경로를 결합한다. 요청마다 대상 루트를 검증한다. | 모든 프로세스·초안·실행 구성의 소유권 |
| documentKey | workspaceKey와 정규화한 파일 URI. 프레임 ID와 문서를 바인딩한다. 동일 파일의 복수 탭은 하나의 문서로 중재한다. | 편집·LSP·댓글·소스 이동 |
| revision | 편집 버퍼를 수락할 때마다 증가하는 정수. 외부 교체에도 증가한다. 호스트 문서 버전은 별도로 보관한다. | 오래된 완성·수정안·진단 판별 |
| packageRoot | 실제 pubspec.yaml의 디렉터리. 현재 앱과 편집 파일의 패키지는 각각 기록한다. | 모노레포 분석·실행·테스트 |
| runId | 실행마다 worker가 발급한다. Flutter appId, deviceId와 함께 보관한다. | Reload·Inspector·디버거·Logcat |

worker가 프로세스와 상태를 소유하고 에디터·패널은 스냅샷과 변경 알림을 구독한다. 화면이 바뀌어도 요청의 대상은 고정한다. 응답에는 대상 ID와 세대 번호를 넣는다. 같은 파일명·같은 기기라도 다른 세대의 이벤트는 폐기한다. 저장소에는 실행 구성, 사용자 설정, 브레이크포인트를 남긴다. 프로세스 핸들·VM Service 인증 URI·미저장 코드의 전체 사본은 메모리에 둔다.

## 1. 주 편집기와 문서 계약

**결정.** 1차 주 편집기는 Dart Navigator다. 기본 Source는 기존 진입점과 구문 강조를 유지한다. 현재 SDK의 editor.open은 파일 열기만 제공하고, EditorDocument에는 파일 경로가 없다. Source에 진단·완성·코드 액션·범위 이동을 등록하는 API가 확보되면 같은 worker 서비스를 연결한다. 처음부터 두 편집기에 편집 로직을 복제하지 않는다.

**첫 구현 티켓은 문서 바인딩이다.** 호스트가 프레임에 workspaceId와 파일 URI를 넘기는 방식이 우선이다. 현재처럼 경로를 직접 확인하는 환경에서는 사용자가 경로를 명시한 문서만 바인딩한다. 루트 밖 경로, 읽기 전용 대상에 대한 수정, 이미 다른 내용으로 편집 중인 중복 탭에는 오류와 복구 동작을 표시한다. 내용 검색이나 포커스만으로 파일을 정하지 않는다.

| 내부 요청 | 동작 |
|---|---|
| document.bind(frameId, workspaceKey, uri, text, hostVersion) | 검증 후 documentKey와 revision 반환. 같은 파일에 미저장 내용이 충돌하면 기존 편집 탭으로 이동을 제공한다. |
| document.change(documentKey, baseRevision, edits) | UTF-16 기준의 끝 제외 범위 편집을 한 단위로 반영한다. 불일치 시 최신 스냅샷을 재요청한다. IME 조합이 끝난 텍스트를 언어 서비스에 전달한다. |
| document.reveal(documentKey, range, origin) | 열린 Navigator에서 범위를 선택하고 스크롤한다. 닫힌 파일은 열기와 프레임 준비 확인을 거친다. Source에 열렸으면 파일과 대상 줄 번호를 표시한다. 뒤로 가기는 직전 문서·선택·스크롤을 복원한다. |
| document.apply(documentKey, baseRevision, edits, label) | 버전·쓰기 가능 여부·겹치는 범위를 검증하고 한 Undo 단위로 반영한다. 외부 변경 충돌 시 현재 버퍼를 유지하고 재비교를 제공한다. |

**기존 기능 이전.** editor/main.ts의 위젯 감싸기·완성 삽입, editor/review-ui.ts의 수정 제안, 향후 Quick Fix가 같은 편집 경로를 사용한다. editor/sync.ts는 호스트 동기화를 계속 담당한다. 명시적 저장 전 flush 실패 시 저장 완료나 리로드를 알리지 않는다. 댓글은 기존 첨부 사본을 유지하고 새 바인딩을 얻은 항목부터 documentKey를 사용한다.

**인수 기준 E1.** 한글 조합 중 Enter, 이모지 앞뒤 범위 선택, 다중 줄 위젯 감싸기 후 Undo, 미저장 상태에서 외부 포맷, 같은 이름의 파일을 연 두 worktree를 시험한다. 각각 조합 보존, 정확한 범위, 단일 Undo, 충돌 복구, 올바른 문서 이동을 확인한다.

## 2. Dart Analysis Server와 실시간 언어 기능

**구성.** worker의 신규 언어 서비스가 선택된 프로젝트 SDK의 dart language-server --protocol=lsp를 stdio로 실행한다. 동일 worktree와 SDK를 쓰는 패키지는 분석 프로세스를 공유한다. SDK가 다르면 분리한다. 전송 계층은 Content-Length 바이트 프레임을 사용하고 stderr는 별도로 수집한다. initialize 결과에서 서버 기능과 위치 인코딩을 협상한다.

**문서 수명.** 첫 편집 탭을 열면 didOpen에 미저장 원문을 보낸다. 입력은 revision 순서대로 didChange로 전송한다. 완성·정의 이동 직전에는 보류한 변경부터 보낸다. 마지막 탭을 닫으면 didClose한다. 서버 재시작 시 열린 버퍼를 현재 버전으로 다시 열고, 이전 서버 응답을 무효화한다. 분석 서버를 시작할 수 없을 때 기존 스니펫·자체 완성과 수동 Analyze 명령은 계속 사용할 수 있게 한다.

| 기능 | 요청·결과 처리 | UI |
|---|---|---|
| 인라인 진단 | publishDiagnostics를 URI별로 교체한다. 빈 목록은 기존 진단을 지운다. 버전이 명시된 오래된 결과는 폐기한다. 버전 없는 결과는 편집 후 잠정 상태로 두고 자동 수정의 근거로 사용하지 않는다. | 밑줄·hover·Analyze 패널이 같은 목록을 표시한다. 행 클릭과 다음 오류 이동은 document.reveal을 쓴다. 수동 분석 결과에는 실행 시각과 출처를 표시한다. |
| 완성·도움말 | completion, hover, signatureHelp를 호출한다. 최신 요청과 문서 버전이 일치할 때만 표시한다. 자동 import 등 추가 편집도 함께 검증한다. | named parameter, 선언 타입, 문서 설명을 표시한다. 기본 스니펫과 중복된 후보는 한 번만 노출한다. |
| 탐색 | definition, references의 URI와 범위를 공통 위치 형식으로 변환한다. SDK·패키지 캐시 파일은 읽기 전용으로 연다. | F12, 참조 목록, 뒤로 가기. 여러 후보면 선택기를 연다. |
| 수정 | codeAction, rename이 반환한 WorkspaceEdit을 먼저 검증한다. 열린 파일은 버퍼 버전, 닫힌 파일은 디스크 내용 해시를 비교한다. | 단일 파일은 공통 Undo를 사용한다. 여러 파일은 diff를 먼저 보여준다. 여러 파일의 이름 변경은 저장된 원문과 연결된 버퍼를 다시 검사한 뒤 하나의 패치로 적용한다. 다른 다중 파일 변경은 미리보기를 제공한다. |

**인수 기준 L1.** 모노레포 앱에서 다른 패키지의 위젯을 가져와 필수 named parameter를 지운다. 저장 전 밑줄과 패널 오류가 같은 범위를 가리키고 값을 입력하면 둘 다 사라져야 한다. L2에서는 연속 입력 중 이전 완성 응답, 서버 종료·복구, 이름이 같은 두 클래스의 참조, 미저장 파일이 포함된 rename 충돌을 재현한다.

## 3. 실제 앱 세션과 저장 시 Hot Reload

**현재 출발점.** src/worker.ts는 terminal.create 성공 시 running을 켜고 복원 시 터미널 존재를 사용한다. 새 관리형 실행은 worker가 flutter run --machine의 stdin/stdout과 종료 이벤트를 직접 소유한다. 사용자에게는 세션별 실행 콘솔을 제공한다. 기존 터미널 실행은 별도 호환 모드로 남기고 기존 Run·Reload·Restart·Stop 명령 ID와 단축키를 유지한다. 기존 flutter.run 응답의 terminalId를 요구하는 호출자는 호환 경로에 둔다. 관리형 UI는 새 session.start를 사용한다.

**실행 구성.** workspace별 profile에 이름, packageRoot, 엔트리포인트, SDK, flavor, 모드, 추가 인자 배열과 기본 deviceId를 저장한다. Run 화면에서 실제 작업 디렉터리·기기·모드를 확인한다. 기존 extraRunArgs는 원문을 보존하고 인자 배열 변환 결과를 보여준다. 실행은 shell 없이 인자 단위로 전달한다. 동일 profile·기기의 중복 시작은 기존 runId를 돌려주며 별도 기기 실행은 독립 runId를 받는다.

| 신호 | 상태 및 처리 |
|---|---|
| session.start → 프로세스 생성 → app.start | starting. appId와 실제 기기를 등록한다. 빌드 진행은 app.progress로 표시한다. |
| app.started | running. 지원 모드에서 Reload/Restart를 활성화한다. app.debugPort와 app.devTools는 순서와 관계없이 같은 appId에 병합한다. |
| session.reload / restart | 요청 ID를 붙인 app.restart를 보낸다. fullRestart와 reason을 구분하고 code=0 응답 후 성공으로 표시한다. 컴파일 오류 시 앱이 살아 있으면 running으로 복귀해 수정 후 재시도한다. |
| session.stop, app.stop, 프로세스 종료, 기기 단절 | 종료 요청 중 stopping. 정상 종료는 stopped, 비정상 종료는 failed와 마지막 오류를 남긴다. 자식 핸들과 대기 요청을 정리한다. worker 재시작 시 소유권을 잃은 세션은 연결 해제로 표시한다. |

**저장 연동.** 기본값은 수동 Reload다. 옵션을 켜면 사용자가 선택한 실행 세션에서 포맷된 최종 내용이 디스크에 반영됐음을 확인한 뒤 reload한다. 현재 editor.save.before는 사전 훅이다. 호스트의 저장 성공 이벤트가 없으면 해당 경로의 파일 변경과 최종 내용 해시를 대조한다. 확인 실패 시 수동 Reload를 제공한다. 저장 도중 활성 탭·기기가 바뀌어도 대상은 바뀌지 않는다. 세션당 리로드는 하나만 진행하고, 처리 중 추가 저장은 마지막 버전으로 한 번 더 실행한다. 공용 패키지를 참조하는 앱이 여러 개면 지정된 세션만 갱신한다.

**Logcat 연결.** Android 실행에서 확인한 serial과 실제 applicationId를 기존 수집기에 전달한다. flavor의 최종 ID를 확인할 수 없으면 앱을 선택하게 한다. 앱 종료 후에도 선택한 크래시 로그와 고정 댓글은 유지한다. iOS·웹에서는 실행 콘솔을 제공한다.

**인수 기준 R1.** 빌드 실패, 시작 직후 종료, Reload 중 세 번 저장, 실패 후 수정·재시도, 동일 앱의 두 기기 실행, worker 재시작을 재현한다. 상태 배지와 명령 가능 여부가 일치하고 A의 Stop·Reload가 B에 영향을 주지 않아야 한다.

## 4. Inspector·테스트·디버깅

세 기능은 세션과 문서 이동을 재사용하되 독립적으로 출시한다.

| 단위 | 동작 계약 | 인수 기준 |
|---|---|---|
| I1 Inspector 열기 | 실행 세션의 app.devTools.uri를 사용자의 클릭으로 연다. app.debugPort.wsUri는 해당 세션의 서비스 연결에 사용한다. 세션 만료 시 연결 해제를 표시한다. | 두 앱을 동시에 띄워도 선택한 앱의 Inspector가 열린다. |
| I2 위젯 → 소스 | DevTools에서 선택한 위젯의 생성 위치를 Orca로 전달할 IDE 연동 경로를 실기기로 검증한다. 파일 URI·행·열을 document.reveal로 변환한다. 이벤트를 받을 수 없는 SDK에서는 Inspector 열기까지만 제공한다. | 같은 클래스의 인스턴스 두 개 중 화면에서 누른 인스턴스의 생성 호출 위치로 이동한다. 외부 패키지면 읽기 전용으로 연다. |
| T1 테스트 실행기 | 패널에 전체·현재 파일·현재 테스트 실행을 제공한다. 테스트 실행마다 testRunId를 부여하고 패키지 루트에서 flutter test --machine을 실행한다. suite/test ID로 시작·성공·실패·건너뜀·취소를 집계한다. | 두 파일의 동명 테스트, setUpAll 실패, 컴파일 실패, 사용자 취소를 각각 올바르게 표시한다. 실패 스택의 첫 프로젝트 프레임을 클릭하면 소스가 열린다. |
| T2 실패 재실행 | 이전 실행의 패키지·파일·전체 테스트 이름을 보관한다. 이름 필터는 정규식 특수문자를 이스케이프하고 전체 일치를 사용한다. 동적 이름·동명 테스트로 유일하게 식별할 수 없으면 파일 재실행으로 표시한다. | 실패한 테스트 재실행 후 이전 결과를 보존하고 새 결과와 구분한다. 테스트 이름의 괄호나 점 때문에 이웃 테스트까지 실행되지 않는다. |
| D1 디버깅 | 1차는 해당 세션의 DevTools Debugger에서 중단점·스텝·변수 확인을 제공한다. Orca 내장 UI는 Flutter SDK의 flutter debug-adapter와 DAP로 연결한다. attach 지원을 검증하고, launch 방식을 채택하는 경우 디버그 어댑터가 앱 실행을 단독 소유한다. | Debug 클릭 한 번에 앱 하나만 시작한다. 이미 실행 중인 앱에 연결할 수 없으면 그 상태를 명시한다. |
| D2 소스 디버거 | 줄 여백에서 브레이크포인트를 설정하고 응답의 verified 상태를 표시한다. stopped → threads → stackTrace → scopes → variables 순으로 현재 프레임을 조회한다. continue/step 후 이전 변수 핸들을 무효화한다. | 콜백에 멈춰 값 확인 → 한 줄 실행 → 호출자 소스 이동이 가능하다. Hot Restart·종료 시 오래된 스택과 중단 표시가 사라진다. |

실패한 테스트와 실행 예외는 기존 질문 작성기의 첨부 입력으로 연결한다. 사용자가 선택한 스택·소스만 첨부 미리보기에 넣는다. VM Service URI에 포함된 인증 정보는 댓글·질문·일반 로그에 저장하지 않는다.

## 구현 순서와 검수

| 납품 단위 | 선행 | 코드 접점 | 완료 판정 |
|---|---|---|---|
| A. 문서 바인딩·편집 | 없음 | editor/main.ts, editor/sync.ts, editor/review-ui.ts, src/protocol.ts | E1 및 기존 편집·댓글 회귀 검사 |
| B. 언어 서버 | A | 신규 LSP 클라이언트, src/worker.ts, Analyze 패널 | L1 우선 출시, L2를 통과한 기능부터 추가 |
| C. 관리형 실행 | 프로세스·SDK 선택부터 A와 병행 | src/flutter-cli.ts, src/worker.ts, Run 패널, 상태 표시줄 | R1. 저장 연동은 A와 저장 완료 확인에 의존 |
| D. Inspector와 테스트 | I1은 C, T1은 패키지 루트, 위치 이동은 A | 세션 상세 화면, 테스트 결과 패널 | I1, T1 → I2, T2 순으로 검수 |
| E. 내장 디버거 | A·C 및 DAP 연결 검증 | 디버그 어댑터, 줄 여백, 호출 스택·변수 패널 | D1·D2와 Reload/Stop 회귀 검사 |

첫 배포에는 A, L1, C를 묶는다. 자동 시험은 분할된 프로토콜 프레임, 순서가 바뀐 응답, 프로세스 종료, 범위 인코딩, 잘못된 worktree 라우팅을 포함한다. Orca 실기 검수에서는 같은 모노레포의 두 worktree로 **편집 → 저장 전 진단 → 수정·저장 → 선택한 앱만 Hot Reload**를 시연한다. Inspector 역방향 이동과 DAP attach는 SDK·호스트 양쪽에서 확인한 버전과 결과를 지원표에 기록한 뒤 노출한다.

## 참조

- 기존 [코드 댓글·Logcat 명세](flutter-agent-logcat.md)
- [Flutter 도구의 machine/daemon 프로토콜](https://github.com/flutter/flutter/blob/44a626f4f0/packages/flutter_tools/doc/daemon.md)
- [Dart Analysis Server](https://github.com/dart-lang/sdk/tree/main/pkg/analysis_server)

## 구현 및 검증 메모

관리형 실행은 Flutter 패널의 실행 화면에서 ‘관리형 실행’ 또는 ‘실행 도구 → 실행 구성 및 디버거’에서 시작한다. Navigator 바인딩은 현재 호스트 API에 맞춰 사용자가 상대 경로를 확인하는 방식이다. 여러 파일의 이름 변경은 미리보기에서 저장된 파일에 일괄 적용한다. 다른 다중 파일 코드 액션은 미리보기를 제공한다. 실행 세션 디버깅에는 Dart SDK의 debug_adapter를 기존 VM Service에 직접 연결해 앱 실행 소유권을 유지한다.

로컬 Flutter 3.41.0 환경에서 미저장 진단 생성·해제, 언어 서버의 정의·완성·rename·코드 액션 응답, 위젯 테스트, 관리형 Hot Reload를 확인했다. flutter-tester에서 실제 중단점에 정지하고 스택·변수를 읽은 뒤 재개했다. 같은 세션의 DTD에서 Editor.navigateToCode 호출이 소스 이동 콜백에 전달되는 것도 확인했다. 브라우저 UI 검사는 호스트 브리지를 대체한 환경에서 수행했다.

두 실제 Git worktree에 같은 Flutter 앱을 실행한 통합 검사에서 A의 미저장 타입 오류가 B에 나타나지 않았고, A의 수정 내용을 저장한 뒤 A의 위젯만 새 값으로 리로드됐다. 이 검사는 호스트 요청을 대체하고 실제 Dart Analysis Server와 두 flutter-tester 프로세스를 사용했다.
