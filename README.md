![Flutter DevKit for Orca](docs/media/cover.jpg)

# Flutter DevKit for Orca

English · [한국어](README.ko.md)

Edit Dart, run Flutter on a device, and ask an agent about selected code with Android logs attached, all inside Orca.

## Get started

1. Install Orca 1.4.276 or later and make the Flutter SDK available in your local workspace.
2. Run the following command. Review the trusted worker permissions and follow the approval command Orca prints.

   ```sh
   orca plugin install jkaae93/orca-flutter-devkit
   ```

3. Open a Flutter project with a `pubspec.yaml`. In the Flutter panel, select **Run**, choose a device, and start the app. Under **Files**, open a Dart file to use Dart Navigator.

![English run panel with an iPhone simulator selected](docs/media/run-en.png)

*Orca-rendered example workspace, shown in English. Choose the panel language in Flutter → Settings.*

## Features

### 1. Dart Editor & Language Support
- **Official Dart Syntax Highlighting**: Uses the official Dart TextMate grammar (`dart-lang/dart-syntax-highlight` / VS Code `Dart-Code`, BSD-3-Clause) and language configuration for `.dart` files.
- **Flutter Project Syntax Highlighting**: The standard **Source** editor uses bundled TextMate grammars and the active Orca theme for the following project files (no runtime downloads):

  | Files | Grammar |
  | --- | --- |
  | `.yaml`, `.yml`, `pubspec.lock`, `Podfile.lock`, `.metadata` | YAML |
  | `.json`, `.arb`, `.webmanifest`, `.xcstrings` | JSON |
  | `.jsonc`, `.code-workspace` | JSON with comments |
  | `.kt`, `.kts` (including `.gradle.kts`) | Kotlin |
  | `.java`, `.gradle`, `.groovy` | Java / Groovy |
  | `.swift`, `.m`, `.mm` | Swift / Objective-C |
  | `.c`, `.rc`, `.cc`, `.cpp`, `.cxx`, `.h`, `.hh`, `.hpp`, `.hxx` | C / C++ |
  | `.xml`, `.plist`, `.entitlements`, `.storyboard`, `.xib`, `.xcprivacy`, `.xcworkspacedata`, `.xcscheme`, `.xcsettings`, `.stringsdict`, `.svg`, `.manifest` | XML |
  | `.properties`, `.xcconfig`, `.cfg`, `.ini`, `.conf`, `.strings` | INI / properties |
  | `.sh`, `.bash`, `.zsh`, `gradlew` | Shell |
  | `.rb`, `.podspec`, `.gemspec`, `Podfile`, `Gemfile`, `Fastfile`, `Appfile`, `Brewfile` | Ruby |
  | `.cmake`, `CMakeLists.txt` | CMake |

  Orca's built-in highlighting continues to handle web sources and Markdown. Binary assets (images, fonts, compiled artifacts, binary plists) are not syntax-highlighted text. Grammar sources and license notices are in [`syntaxes/SOURCES.md`](syntaxes/SOURCES.md).

- **`Dart Navigator` Custom Editor** (toggle beside `Source` on `.dart` tabs):
  - **Orca Theme & Typography Sync**: Matches Orca's active light/dark theme (`--orca-*`) and editor font/line-height/wrap settings with distinct Dart syntax palettes for the active light or dark scheme.
  - **Go to Definition (`Cmd/Ctrl + Click` or `F12`)**: Resolves `import 'package:...'` (including Melos/monorepo cross-package imports), relative imports (`../...`), barrel `export`s, classes, mixins, enums, and top-level functions, opening the target file directly in Orca.
  - **IntelliSense Auto-Complete & Snippets (`Ctrl + Space` or auto-trigger)**:
    - Workspace classes, functions, local variables, and `.` member completion (`context.`, `EdgeInsets.`, `Theme.`, workspace class members)
    - Monorepo `import 'package:...'` path completion
    - **BLoC / Cubit snippets** (`bloc`, `cubit`, `blocbuilder`, `bloclistener`, `blocconsumer`, `blocprovider`, `blocselector`, `multiblocprovider`, `repositoryprovider`, `freezedClass`)
    - **Awesome Flutter snippets** (`stless`, `stful`, `statelessW`, `statefulW`, `listViewB`, `listViewS`, `gridViewB`, `singleChildSV`, `futureBldr`, `streamBldr`, `animatedBldr`, `customPainter`, `initS`, `dis`, `didChangeD`, `didUpdateW`, `impm`, `impc`, `debugP`)
  - **Quick Fix and Refactor (`Cmd/Ctrl + .`)**: The SDK's fixes and refactorings, such as extracting a widget or a method, plus `Wrap with Padding / Center / Column / Row / SizedBox / Expanded / Container / BlocBuilder`.
  - **Inline Flutter Color Preview**: Highlights `Color(0xAARRGGBB)`, `Color.fromARGB/RGBO`, and `Colors.*` with live color swatches without shifting caret alignment.
- **Format on Save**: Runs `dart format` automatically on `.dart` explicit save via Orca's `editor.save.before` hook.
- **Widget File Templates**: Create `Flutter StatelessWidget` and `Flutter StatefulWidget` files from Orca's `+` menu or Command Palette.

### 2. Flutter Sidebar Panel (Vertical Rail + EN/KO UI)
- **Left Vertical Navigation Rail**: Switch between `Icons only` and `Icons and labels` modes in Settings; supports **English** and **한국어** (auto-follows Orca locale or manual override).
- **Quick Header Controls**: Live `Running` / `Flutter` / `Idle` status badge, selected device info, and 1-click **Hot Reload / Hot Restart** buttons accessible from any tab while running.
- **Run (`실행`)**: Device picker (`flutter devices --machine`), Run / Stop / Hot Reload (`r`) / Hot Restart (`R`), Focus Terminal, `Pub Get`, `Analyze`, `Dart Fix` (`dart fix --apply`), `build_runner`, `Test`, `Clean`, `Doctor`, and Format-on-Save toggle.
- **Files (파일)**: Browse workspace folders in the Flutter sidebar. Select a Dart file to open Dart Navigator directly. Other files open in Orca’s standard viewer.
- **Classes (`클래스`)**: Compact file-tree view of all Dart classes, mixins, enums, extensions, typedefs, and top-level functions; click anywhere on a folder/file row to expand/collapse, click a symbol to open its file.
- **Analyze (`분석`)**: Runs `dart analyze --format=machine`, filters by Errors / Warnings / Info, and clicks through to open files.
- **Deps (`패키지`)**: Add packages (`flutter pub add` / `--dev`), run `flutter pub upgrade`, open `pubspec.yaml`, or jump to `pub.dev` docs.
- **l10n (`다국어`)**: Scans workspace `.arb` files, reports key counts and missing translation keys per locale, opens `.arb` files, and runs `flutter gen-l10n`.
- **Specs (`스펙`, auto-shown when `openspec/` exists)**: Displays active changes with `tasks.md` checkbox progress (`done/total`), opens `proposal.md` / `design.md` / `tasks.md`, and searches `openspec/specs/*/spec.md`.
- **Graph (`그래프`, auto-shown when `.codegraph/` exists)**: Runs `codegraph` (`query`, `callers`, `callees`, `impact`, `explore`, `status`, `sync`) and extracts clickable workspace files from results.
- **Settings (`설정`)**: Inline plugin settings synced in real time with Orca's **Settings → Plugins → Flutter**.

### 3. Commands, Shortcuts & Status Bar
- **Keybindings**: `Mod+Alt+R` (Hot Reload), `Mod+Shift+Alt+R` (Hot Restart)
- **Status Bar**: Displays active device and running state; click to run.

## Installation & Development

```bash
# Validate manifest, run unit tests, and check panel/editor rendering
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json

# Load into Orca for local development (follow the printed --approve command on first load)
orca plugin dev load .
orca plugin open jkaae93.flutter --panel flutter
```

## License

MIT. Dart TextMate grammar (`syntaxes/dart.json`) is BSD-3-Clause (see `syntaxes/dart.json.license`).

### Code comments and Android Logcat

Open **Dart Navigator**, select code and press **Cmd/Ctrl+K**. Confirm the workspace shown and enter the active Dart file’s relative path. Orca’s custom editor document API does not supply a file path. The question uses the selected unsaved text.

Past questions are under **Dart tools → Question history**. In a new question, expand **Attach logs** to paste logs, import shared logs, or select rows from an Android device. Use **Select from Android device → Devices → Start device log** to collect Android logs. Filter or select rows and attach them before sending. **Flutter → Run → Run tools → Logcat** can share its edited attachment with the Navigator via **Share attached logs with editor → Import shared logs**. Both surfaces must show the same workspace.

Select **Codex · new read-only request** for an inline answer or a single-selection edit proposal (requires an authenticated local Codex CLI). Choose **Refresh chats** to send a question to an existing local Orca chat and read the answer there. That chat retains its configured tools and permissions. Use **Pin** to keep a comment across worker restarts. Check a proposed replacement before applying it.

### Flutter IDE

Open a local Flutter workspace. A file opened from the Flutter panel or by navigation binds by itself when no other Dart file in the workspace has the same text. Otherwise, in **Dart Navigator → Dart tools**, confirm the suggested path or choose the current file from the workspace paths, then select **Bind Dart file**. The SDK analyzes the live editor buffer. Closing brackets of multi-line widgets show the widget's name, which is never part of the file. Fold code with the arrows beside the line numbers or Ctrl+Shift+[ and ]; Ctrl+Alt+[ and ] fold and unfold everything. Diagnostics appear in both Navigator and **Flutter → Analyze**. Use F12 for definitions, Ctrl+Space for completion, and Dart tools for references, type information, quick fixes and rename previews. Single-document changes support Undo. Cross-file renames can be previewed and applied to saved Dart files together.

To replace text across the workspace, enter it under **Dart tools**, narrow the paths if needed (`lib/**, !*.g.dart`), and select **Preview replace in project**. The preview covers text files that Git does not ignore. Choose the files, then apply. Only saved files change, and nothing is written if a chosen file changed after the preview. **Undo this replacement** restores them until the next preview.

When a project has `.vscode/settings.json` or `launch.json`, **Flutter → Run** offers to import it once; **Flutter → Settings → Import from VS Code** opens the same review later. Run configurations, the Flutter SDK, run arguments and reload on save are saved for that project only. Format on save, line length and SDKs outside the project change the plugin settings for every project, so each shows its current and new value. Nothing changes until you select **Import selected**, and the `.vscode` files are never edited.

Choose **Flutter → Run → Managed run** to launch the selected device, or choose **Run tools → Configuration and debugger** for a named configuration. Set the package directory, entry point, device, flavor, build mode, SDK and argument array. The plugin also recognizes a package’s FVM SDK. Enable **Hot reload after save** to reload the selected debug app after the formatted file reaches disk. The original terminal Run command remains available.

In **Configuration and debugger**, select a session to open Inspector, attach a debugger, pause, step or inspect frame variables. In Navigator, F5 starts or continues debugging, F9 toggles a breakpoint, F10, F11 and Shift+F11 step, F6 pauses, Shift+F5 stops and Cmd/Ctrl+Shift+F5 restarts. **Read VS Code launch.json** fills a configuration from `.vscode/launch.json`; settings it cannot apply are listed. Double-click a bound file’s line number to toggle a breakpoint, with or without a session. A hollow marker is pending verification. Inspector source navigation requires the application’s DTD connection. A closed source file may open in Source first. Bind its Navigator to restore the requested range.

Run tests by package, file or exact test name. In Navigator, the mark beside a test runs it and shows its last result. **Run test** can reuse a unique test name reported at the current declaration line by a previous run. **Run tools → Test results** retains prior runs, links failures to source and reruns failures. Session output and test errors can be attached and edited, then copied into any agent chat with **Copy** or shared with the question composer in Navigator. Android Logcat uses the managed session’s device and an explicitly selected installed application.

After you apply a suggested edit, the question shows new analysis errors at once and runs the related tests when you save the file. On a line with an error or a failed test, Cmd/Ctrl+. also offers to ask about it; likely secrets are hidden, and nothing is sent until you confirm.

**Flutter → Work** lists what the changes since the default branch still need: formatting, analysis errors and tests, and translations, generated code, change checklists and pinned questions when the change involves them. Coverage is required only while you set a goal. Results expire when the code changes. The tab also keeps issue links per branch, reads the branch's pull request with your GitHub CLI when you ask, and writes a summary to copy.

**Flutter → Agents** shows agent progress. Progress needs no setup: what each agent of this project is doing, its running commands and helper agents, and tasks that are blocked or wait for a decision. Finished counts come from Orca orchestration tasks and from Markdown checklists changed on this branch; other work shows only its current state. Showing progress sends nothing to the agents.

Inline AI suggestions are off by default. After you turn them on in the settings, Option/Alt+\ sends the code around the cursor to the local Codex CLI; Tab inserts the suggestion and Esc dismisses it.

For the local development checkout, open the Flutter panel with `orca plugin open jkaae93.flutter --panel flutter`.

The [Flutter IDE checklist](docs/flutter-ide-checklist.md) and [implementation notes](docs/flutter-ide-implementation.md) cover project creation, emulator startup, debugger watches, test discovery and coverage.
