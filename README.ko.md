![Flutter DevKit for Orca](docs/media/cover.jpg)

# Flutter DevKit for Orca

한국어 · [English](README.md)

Orca에서 Dart 코드를 편집하고 Flutter 앱을 실행하세요. 코드 일부를 선택해 에이전트에게 질문하거나, Android 기기의 로그를 골라 질문에 첨부할 수 있습니다.

## 시작하기

1. Orca 1.4.276 이상과 Flutter SDK를 준비합니다. 터미널에서 `flutter doctor`로 개발 환경을 확인합니다.
2. 아래 명령을 실행합니다. 이 플러그인은 로컬 도구를 실행하는 신뢰된 워커를 사용합니다. Orca가 표시하는 권한을 확인한 뒤 안내된 승인 명령을 실행합니다.

   ```sh
   orca plugin install jkaae93/orca-flutter-devkit
   ```

3. `pubspec.yaml`이 있는 프로젝트를 열고 Flutter 패널의 **실행**에서 디바이스를 선택해 앱을 시작합니다. **파일**에서 Dart 파일을 누르면 Dart Navigator가 열립니다.

![iPhone 시뮬레이터를 선택한 한국어 실행 패널](docs/media/run-ko.png)

*Orca가 예제 워크스페이스 데이터로 렌더링한 화면입니다. Flutter 패널의 설정에서 표시 언어를 선택할 수 있습니다.*

## 개발 흐름

| 작업 | 사용 방법 |
| --- | --- |
| 파일 탐색 | 폴더를 트리로 펼치고 확장자별 아이콘으로 파일을 찾습니다. 탐색한 폴더에 파일을 만들면 목록이 갱신됩니다. |
| Dart 편집 | Dart Navigator에서 F12로 정의로 이동하고 Ctrl+Space로 자동 완성을 엽니다. Flutter 패널이나 정의 이동으로 연 파일은 자동으로 연결되고, 그 밖의 파일은 Dart 도구에서 경로를 연결합니다. 연결된 파일에서는 SDK 진단, 참조 검색, 이름 변경 미리보기를 사용할 수 있고, 여러 줄에 걸친 위젯의 닫는 괄호 옆에 위젯 이름이 표시됩니다. 줄 번호 옆의 화살표나 Ctrl+Shift+[ 와 ]로 코드를 접고 펼칩니다. Cmd/Ctrl+.로 빠른 수정과 위젯·메서드 추출 같은 리팩터링을 적용합니다. Dart 도구의 **프로젝트 전체 바꾸기 미리보기**는 Git이 무시하지 않는 텍스트 파일에서 바뀔 부분을 먼저 보여 주고, 선택한 저장 파일만 바꿉니다. |
| 실행과 디버깅 | 관리형 실행에서 기기와 진입점을 선택합니다. 실행 중에는 Hot Reload와 Hot Restart를 사용할 수 있고, 디버거를 연결하면 중단점과 프레임 변수를 확인할 수 있습니다. Dart Navigator에서 F5로 디버깅을 시작하거나 계속하고, F9로 중단점을 전환하고, F10·F11·Shift+F11로 단계별로 실행합니다. F6은 일시 정지, Shift+F5는 중지입니다. **실행 구성 및 디버거**에서 VS Code의 `launch.json`을 읽어 구성을 채울 수 있습니다. |
| 분석과 테스트 | 분석 결과를 눌러 소스로 이동합니다. 패키지·파일·테스트 이름 단위로 실행하고 실패한 테스트를 다시 실행할 수 있습니다. 테스트 코드 옆의 표시를 누르면 해당 테스트만 실행하고 마지막 결과를 보여줍니다. |
| 작업 현황 | 기본 브랜치 이후의 변경에 필요한 서식, 분석, 테스트와 번역·생성 코드·체크리스트·질문을 한곳에서 확인합니다. 코드가 바뀌면 이전 결과는 다시 확인해야 하는 상태가 됩니다. 이슈 링크를 저장하고, GitHub CLI로 PR의 리뷰와 CI를 조회하고, 검증 요약을 만들 수 있습니다. |
| 패키지와 번역 | 의존성을 추가하거나 업데이트하고, ARB 파일별 누락된 번역 키를 확인합니다. |
| 코드 질문 | 코드를 드래그하고 Cmd/Ctrl+K를 누릅니다. 선택한 텍스트와 작업 경로를 확인한 뒤 기존 Orca 채팅 또는 로컬 Codex에 질문합니다. 로컬 Codex는 CLI 로그인이 필요합니다. 수정 제안을 적용하면 새 분석 오류를 확인하고, 파일을 저장하면 관련 테스트를 실행합니다. |
| 인라인 AI 제안 | 설정에서 켠 뒤 Option/Alt+\를 누르면 커서 주변 코드를 로컬 Codex로 보내 제안을 표시합니다. Tab으로 넣고 Esc로 취소합니다. 이 키를 누르지 않으면 코드를 보내지 않습니다. |
| Android 로그 | ADB로 연결한 기기의 Logcat에서 앱과 로그 행을 선택해 질문에 첨부합니다. 실행 도구에서 공유한 로그는 같은 워크스페이스의 편집기에서 가져올 수 있습니다. |

## 로컬 개발

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev load .
orca plugin open jkaae93.flutter --panel flutter
```

프로젝트 코드는 [MIT 라이선스](LICENSE)를 따릅니다. 번들에 포함된 구문 정의와 아이콘은 각 원본 라이선스를 따릅니다. [문법 출처](syntaxes/SOURCES.md) · [언어 아이콘](assets/languages/SOURCES.md) · [파일 아이콘](assets/material/SOURCES.md)
