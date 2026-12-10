export type UiLocale = 'ko' | 'en'
export type UiLanguagePref = 'auto' | 'ko' | 'en'

export function resolveUiLocale(pref: UiLanguagePref, hostLocale: string): UiLocale {
  if (pref === 'ko' || pref === 'en') return pref
  return hostLocale.toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

export interface Messages {
  // Status & header
  noWorkspace: string
  statusRunning: string
  statusFlutter: string
  statusIdle: string
  loadingWorkspace: string
  flutterError: string
  noWorkspaceTitle: string
  noWorkspaceDesc: string

  // Navigation
  navRun: string
  navRunTip: string
  navClasses: string
  navAnalyze: string
  navDeps: string
  navL10n: string
  navSpecs: string
  navGraph: string
  navSettings: string
  navSettingsTip: string

  // Run & Devices
  runCardTitle: string
  runCardDesc: string
  targetDevice: string
  selectDevice: string
  noDevices: string
  refreshDevices: string
  btnRun: string
  btnStop: string
  btnHotReload: string
  btnHotRestart: string
  focusTerminal: string

  // Tools
  toolsCardTitle: string
  btnPubGet: string
  btnAnalyze: string
  btnAnalyzing: string
  btnDartFix: string
  btnBuildRunner: string
  btnTest: string
  btnClean: string
  btnDoctor: string
  formatOnSave: string

  // Classes tree
  searchSymbolLabel: string
  searchSymbolPlaceholder: string
  expandAll: string
  collapseAll: string
  reindexSymbols: string
  treeLabel: string
  noClassesTitle: string
  noClassesDesc: string
  noMatchingClassesTitle: string
  noMatchingClassesDesc: string

  // Analyze
  errShort: string
  warnShort: string
  infoShort: string
  runAnalyzeTip: string
  runningAnalyze: string
  filterDiagnostics: string
  tabAll: string
  tabErrors: string
  tabWarnings: string
  tabInfo: string
  noIssuesTitle: string
  noIssuesDesc: string
  notAnalyzedTitle: string
  notAnalyzedDesc: string

  // Deps
  addPackageLabel: string
  addPackagePlaceholder: string
  btnAdd: string
  btnAddDev: string
  btnAddDevTip: string
  openPubspec: string
  btnPubUpgrade: string
  noDepsTitle: string
  noDepsDesc: string

  // l10n
  btnGenL10n: string
  btnRescanArb: string
  keysLabel: string
  missingLabel: string
  noArbTitle: string
  noArbDesc: string

  // OpenSpec
  activeBadge: string
  archivedBadge: string
  refreshOpenSpec: string
  activeChangesTitle: string
  filterSpecsLabel: string
  filterSpecsPlaceholder: string
  requirementsSuffix: string
  noMatchingSpecsTitle: string
  noMatchingSpecsDesc: string

  // CodeGraph
  cgModeLabel: string
  btnSync: string
  cgSymbolLabel: string
  cgStatusPlaceholder: string
  cgQueryPlaceholder: string
  cgRunBtn: string
  cgReferencedFiles: string
  cgOutputTitle: string
  cgConnectedTitle: string
  cgConnectedDesc: string

  // Settings
  settingsTitle: string
  settingsDesc: string
  settingLanguage: string
  langAuto: string
  langKo: string
  langEn: string
  settingShowDotFolders: string
  settingNavDisplay: string
  navIconsOnly: string
  navIconsAndLabels: string
  settingFormatOnSave: string
  settingLineLength: string
  settingFlutterPath: string
  settingDartPath: string
  settingExtraRunArgs: string
  btnSaveSettings: string
}

const EN: Messages = {
  noWorkspace: 'No active workspace',
  statusRunning: 'Running',
  statusFlutter: 'Flutter',
  statusIdle: 'Idle',
  loadingWorkspace: 'Loading workspace…',
  flutterError: 'Flutter error',
  noWorkspaceTitle: 'No workspace open',
  noWorkspaceDesc: 'Open a Flutter workspace to run, hot reload, navigate classes, and analyze.',

  navRun: 'Run',
  navRunTip: 'Run & Tools',
  navClasses: 'Classes',
  navAnalyze: 'Analyze',
  navDeps: 'Deps',
  navL10n: 'l10n',
  navSpecs: 'Specs',
  navGraph: 'Graph',
  navSettings: 'Settings',
  navSettingsTip: 'Flutter Plugin Settings',

  runCardTitle: 'Run & Devices',
  runCardDesc: 'Select a target device and control your Flutter session',
  targetDevice: 'Target device',
  selectDevice: 'Select a device',
  noDevices: 'No devices loaded',
  refreshDevices: 'Refresh devices',
  btnRun: 'Run',
  btnStop: 'Stop',
  btnHotReload: 'Hot Reload',
  btnHotRestart: 'Hot Restart',
  focusTerminal: 'Focus Flutter terminal',

  toolsCardTitle: 'Flutter & Dart Tools',
  btnPubGet: 'Pub Get',
  btnAnalyze: 'Analyze',
  btnAnalyzing: 'Analyzing…',
  btnDartFix: 'Dart Fix',
  btnBuildRunner: 'build_runner',
  btnTest: 'Test',
  btnClean: 'Clean',
  btnDoctor: 'Doctor',
  formatOnSave: 'Format Dart on save',

  searchSymbolLabel: 'Go to class or symbol',
  searchSymbolPlaceholder: 'Search class, widget, mixin, enum…',
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
  reindexSymbols: 'Re-index Dart symbols',
  treeLabel: 'Dart classes and symbols',
  noClassesTitle: 'No Dart classes found',
  noClassesDesc: 'Press Refresh to scan .dart files in this workspace.',
  noMatchingClassesTitle: 'No matching classes',
  noMatchingClassesDesc: 'Try another class, widget, mixin, or file name.',

  errShort: 'err',
  warnShort: 'warn',
  infoShort: 'info',
  runAnalyzeTip: 'Run dart analyze',
  runningAnalyze: 'Running dart analyze…',
  filterDiagnostics: 'Filter diagnostics',
  tabAll: 'All',
  tabErrors: 'Errors',
  tabWarnings: 'Warnings',
  tabInfo: 'Info',
  noIssuesTitle: 'No analysis issues',
  noIssuesDesc: 'Your Dart & Flutter code passed analysis cleanly.',
  notAnalyzedTitle: 'Not analyzed yet',
  notAnalyzedDesc: 'Press Refresh to inspect diagnostics for this workspace.',

  addPackageLabel: 'Add pub.dev package',
  addPackagePlaceholder: 'e.g. dio, freezed_annotation',
  btnAdd: 'Add',
  btnAddDev: 'Dev',
  btnAddDevTip: 'Add to dev_dependencies',
  openPubspec: 'Open pubspec.yaml',
  btnPubUpgrade: 'Pub Upgrade',
  noDepsTitle: 'No dependencies listed',
  noDepsDesc: 'No packages were parsed from pubspec.yaml.',

  btnGenL10n: 'Gen l10n',
  btnRescanArb: 'Rescan ARB',
  keysLabel: 'keys',
  missingLabel: 'missing',
  noArbTitle: 'No .arb files found',
  noArbDesc: 'Add .arb localization files to track translations and missing keys.',

  activeBadge: 'active',
  archivedBadge: 'archived',
  refreshOpenSpec: 'Rescan openspec/',
  activeChangesTitle: 'Active Changes',
  filterSpecsLabel: 'Filter specs',
  filterSpecsPlaceholder: 'Search openspec/specs/…',
  requirementsSuffix: 'requirements',
  noMatchingSpecsTitle: 'No matching specs',
  noMatchingSpecsDesc: 'No spec.md files matched your filter.',

  cgModeLabel: 'CodeGraph mode',
  btnSync: 'Sync',
  cgSymbolLabel: 'Symbol or query',
  cgStatusPlaceholder: 'Press Run to check index status',
  cgQueryPlaceholder: 'e.g. AppLocaleController, bootstrap',
  cgRunBtn: 'Run',
  cgReferencedFiles: 'Referenced Files',
  cgOutputTitle: 'Output',
  cgConnectedTitle: 'CodeGraph connected',
  cgConnectedDesc: 'Query symbols, callers, callees, or impact directly from .codegraph/.',

  settingsTitle: 'Flutter Plugin Settings',
  settingsDesc: 'Synced with Orca Settings → Plugins → Flutter',
  settingLanguage: 'Menu language',
  langAuto: 'Auto (follow Orca)',
  langKo: '한국어 (Korean)',
  langEn: 'English',
  settingShowDotFolders: 'Show folders starting with a dot',
  settingNavDisplay: 'Sidebar navigation display',
  navIconsOnly: 'Icons only',
  navIconsAndLabels: 'Icons and labels',
  settingFormatOnSave: 'Format Dart files on save',
  settingLineLength: 'Dart format line length',
  settingFlutterPath: 'Flutter executable',
  settingDartPath: 'Dart executable',
  settingExtraRunArgs: 'Extra flutter run arguments',
  btnSaveSettings: 'Save Settings'
}

const KO: Messages = {
  noWorkspace: '열린 워크스페이스 없음',
  statusRunning: '실행 중',
  statusFlutter: 'Flutter',
  statusIdle: '대기',
  loadingWorkspace: '워크스페이스 불러오는 중…',
  flutterError: 'Flutter 오류',
  noWorkspaceTitle: '열린 워크스페이스가 없습니다',
  noWorkspaceDesc: 'Flutter 워크스페이스를 열면 실행, Hot Reload, 클래스 탐색, 분석을 사용할 수 있습니다.',

  navRun: '실행',
  navRunTip: '실행 및 도구',
  navClasses: '클래스',
  navAnalyze: '분석',
  navDeps: '패키지',
  navL10n: '다국어',
  navSpecs: '스펙',
  navGraph: '그래프',
  navSettings: '설정',
  navSettingsTip: 'Flutter 플러그인 설정',

  runCardTitle: '실행 & 디바이스',
  runCardDesc: '타겟 디바이스를 선택하고 Flutter 앱을 제어합니다',
  targetDevice: '타겟 디바이스',
  selectDevice: '디바이스 선택',
  noDevices: '조회된 디바이스 없음',
  refreshDevices: '디바이스 새로고침',
  btnRun: '실행',
  btnStop: '중지',
  btnHotReload: 'Hot Reload',
  btnHotRestart: 'Hot Restart',
  focusTerminal: 'Flutter 터미널 포커스',

  toolsCardTitle: 'Flutter & Dart 도구',
  btnPubGet: 'Pub Get',
  btnAnalyze: '분석',
  btnAnalyzing: '분석 중…',
  btnDartFix: 'Dart Fix',
  btnBuildRunner: 'build_runner',
  btnTest: '테스트',
  btnClean: 'Clean',
  btnDoctor: 'Doctor',
  formatOnSave: '저장 시 Dart 자동 포맷',

  searchSymbolLabel: '클래스 / 심볼 검색',
  searchSymbolPlaceholder: '클래스, 위젯, 믹스인, enum 검색…',
  expandAll: '모두 펼치기',
  collapseAll: '모두 접기',
  reindexSymbols: 'Dart 심볼 다시 인덱싱',
  treeLabel: 'Dart 클래스 및 심볼',
  noClassesTitle: 'Dart 클래스가 없습니다',
  noClassesDesc: '새로고침을 눌러 워크스페이스의 .dart 파일을 스캔하세요.',
  noMatchingClassesTitle: '일치하는 클래스가 없습니다',
  noMatchingClassesDesc: '다른 클래스, 위젯, 파일 이름으로 검색해 보세요.',

  errShort: '오류',
  warnShort: '경고',
  infoShort: '정보',
  runAnalyzeTip: 'dart analyze 실행',
  runningAnalyze: 'dart analyze 실행 중…',
  filterDiagnostics: '진단 필터',
  tabAll: '전체',
  tabErrors: '오류',
  tabWarnings: '경고',
  tabInfo: '정보',
  noIssuesTitle: '분석 이슈가 없습니다',
  noIssuesDesc: 'Dart / Flutter 정적 분석을 깔끔하게 통과했습니다.',
  notAnalyzedTitle: '아직 분석하지 않았습니다',
  notAnalyzedDesc: '새로고침 버튼을 눌러 워크스페이스 진단을 실행하세요.',

  addPackageLabel: 'pub.dev 패키지 추가',
  addPackagePlaceholder: '예: dio, freezed_annotation',
  btnAdd: '추가',
  btnAddDev: 'Dev',
  btnAddDevTip: 'dev_dependencies에 추가',
  openPubspec: 'pubspec.yaml 열기',
  btnPubUpgrade: 'Pub Upgrade',
  noDepsTitle: '등록된 의존성이 없습니다',
  noDepsDesc: 'pubspec.yaml에서 파싱된 패키지가 없습니다.',

  btnGenL10n: 'l10n 생성',
  btnRescanArb: 'ARB 재스캔',
  keysLabel: '키',
  missingLabel: '누락',
  noArbTitle: '.arb 파일이 없습니다',
  noArbDesc: '.arb 다국어 파일을 추가하면 번역 키와 누락 항목을 확인할 수 있습니다.',

  activeBadge: '진행 중',
  archivedBadge: '아카이브',
  refreshOpenSpec: 'openspec/ 재스캔',
  activeChangesTitle: '진행 중인 변경 (Changes)',
  filterSpecsLabel: '스펙 검색',
  filterSpecsPlaceholder: 'openspec/specs/ 검색…',
  requirementsSuffix: '개 요구사항',
  noMatchingSpecsTitle: '일치하는 스펙이 없습니다',
  noMatchingSpecsDesc: '검색어와 일치하는 spec.md 파일이 없습니다.',

  cgModeLabel: 'CodeGraph 모드',
  btnSync: '동기화',
  cgSymbolLabel: '심볼 또는 검색어',
  cgStatusPlaceholder: '실행 버튼을 눌러 인덱스 상태 확인',
  cgQueryPlaceholder: '예: AppLocaleController, bootstrap',
  cgRunBtn: '실행',
  cgReferencedFiles: '참조 파일',
  cgOutputTitle: '결과',
  cgConnectedTitle: 'CodeGraph 연결됨',
  cgConnectedDesc: '.codegraph/ 인덱스에서 심볼, 호출자, 영향 범위를 바로 조회합니다.',

  settingsTitle: 'Flutter 플러그인 설정',
  settingsDesc: 'Orca Settings → Plugins → Flutter와 실시간 동기화됩니다',
  settingLanguage: '메뉴 언어 (Language)',
  langAuto: '자동 (Orca 언어 따름)',
  langKo: '한국어',
  langEn: 'English',
  settingShowDotFolders: '점(.)으로 시작하는 폴더 표시',
  settingNavDisplay: '사이드바 메뉴 표시',
  navIconsOnly: '아이콘만 보기',
  navIconsAndLabels: '아이콘 + 이름 보기',
  settingFormatOnSave: '저장 시 Dart 자동 포맷',
  settingLineLength: 'Dart 포맷 줄 길이',
  settingFlutterPath: 'Flutter 실행 경로',
  settingDartPath: 'Dart 실행 경로',
  settingExtraRunArgs: 'flutter run 추가 인자',
  btnSaveSettings: '설정 저장'
}

export function getMessages(locale: UiLocale): Messages {
  return locale === 'ko' ? KO : EN
}
