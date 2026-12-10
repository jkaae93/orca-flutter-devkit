import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { discoverWorkspacePackages } from './dart-index'
import { parseDartDirectives, resolveImportUriToWorkspacePath } from './dart-resolver'
import type { CompletionItem, CompletionKind, DartSymbol } from './protocol'

const DART_KEYWORDS = [
  'abstract', 'as', 'assert', 'async', 'await', 'base', 'break', 'case', 'catch', 'class',
  'const', 'continue', 'default', 'deferred', 'do', 'dynamic', 'else', 'enum', 'export',
  'extends', 'extension', 'factory', 'false', 'final', 'finally', 'for', 'get', 'hide', 'if',
  'implements', 'import', 'in', 'interface', 'is', 'late', 'library', 'mixin', 'new', 'null',
  'on', 'override', 'part', 'required', 'rethrow', 'return', 'sealed', 'set', 'show', 'static',
  'super', 'switch', 'this', 'throw', 'true', 'try', 'typedef', 'var', 'void', 'while', 'with',
  'yield'
]

const FLUTTER_SDK_TYPES: { label: string; kind: CompletionKind; detail: string }[] = [
  { label: 'StatelessWidget', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'StatefulWidget', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'State', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'BuildContext', kind: 'class', detail: 'flutter/widgets' },
  { label: 'Widget', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Key', kind: 'class', detail: 'flutter/foundation' },
  { label: 'Scaffold', kind: 'widget', detail: 'flutter/material' },
  { label: 'AppBar', kind: 'widget', detail: 'flutter/material' },
  { label: 'Container', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Column', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Row', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Stack', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Expanded', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Flexible', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'SizedBox', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Padding', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Center', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Align', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Positioned', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'SafeArea', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Text', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Icon', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'ElevatedButton', kind: 'widget', detail: 'flutter/material' },
  { label: 'TextButton', kind: 'widget', detail: 'flutter/material' },
  { label: 'OutlinedButton', kind: 'widget', detail: 'flutter/material' },
  { label: 'IconButton', kind: 'widget', detail: 'flutter/material' },
  { label: 'GestureDetector', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'InkWell', kind: 'widget', detail: 'flutter/material' },
  { label: 'ListView', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'GridView', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'SingleChildScrollView', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'CustomScrollView', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'Builder', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'FutureBuilder', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'StreamBuilder', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'ValueListenableBuilder', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'AnimatedBuilder', kind: 'widget', detail: 'flutter/widgets' },
  { label: 'TextField', kind: 'widget', detail: 'flutter/material' },
  { label: 'TextFormField', kind: 'widget', detail: 'flutter/material' },
  { label: 'TextEditingController', kind: 'class', detail: 'flutter/widgets' },
  { label: 'EdgeInsets', kind: 'class', detail: 'flutter/painting' },
  { label: 'BorderRadius', kind: 'class', detail: 'flutter/painting' },
  { label: 'BoxDecoration', kind: 'class', detail: 'flutter/painting' },
  { label: 'TextStyle', kind: 'class', detail: 'flutter/painting' },
  { label: 'MainAxisAlignment', kind: 'class', detail: 'flutter/rendering' },
  { label: 'CrossAxisAlignment', kind: 'class', detail: 'flutter/rendering' },
  { label: 'MainAxisSize', kind: 'class', detail: 'flutter/rendering' },
  { label: 'Colors', kind: 'class', detail: 'flutter/material' },
  { label: 'Icons', kind: 'class', detail: 'flutter/material' },
  { label: 'Theme', kind: 'class', detail: 'flutter/material' },
  { label: 'Navigator', kind: 'class', detail: 'flutter/widgets' },
  { label: 'MediaQuery', kind: 'class', detail: 'flutter/widgets' },
  { label: 'WidgetsFlutterBinding', kind: 'class', detail: 'flutter/widgets' },
  { label: 'Future', kind: 'class', detail: 'dart:async' },
  { label: 'Stream', kind: 'class', detail: 'dart:async' },
  { label: 'Duration', kind: 'class', detail: 'dart:core' },
  { label: 'DateTime', kind: 'class', detail: 'dart:core' },
  { label: 'VoidCallback', kind: 'class', detail: 'dart:ui' },
  { label: 'ValueChanged', kind: 'class', detail: 'flutter/foundation' }
]

const FLUTTER_SNIPPETS: { label: string; insertText: string; detail: string }[] = [
  {
    label: 'stless',
    detail: 'Flutter StatelessWidget',
    insertText: [
      'class MyWidget extends StatelessWidget {',
      '  const MyWidget({super.key});',
      '',
      '  @override',
      '  Widget build(BuildContext context) {',
      '    return const SizedBox.shrink();',
      '  }',
      '}'
    ].join('\n')
  },
  {
    label: 'stful',
    detail: 'Flutter StatefulWidget',
    insertText: [
      'class MyWidget extends StatefulWidget {',
      '  const MyWidget({super.key});',
      '',
      '  @override',
      '  State<MyWidget> createState() => _MyWidgetState();',
      '}',
      '',
      'class _MyWidgetState extends State<MyWidget> {',
      '  @override',
      '  Widget build(BuildContext context) {',
      '    return const SizedBox.shrink();',
      '  }',
      '}'
    ].join('\n')
  },
  {
    label: 'build',
    detail: '@override Widget build(...)',
    insertText: [
      '@override',
      'Widget build(BuildContext context) {',
      '  return const SizedBox.shrink();',
      '}'
    ].join('\n')
  },
  {
    label: 'initState',
    detail: '@override void initState()',
    insertText: ['@override', 'void initState() {', '  super.initState();', '}'].join('\n')
  },
  {
    label: 'dispose',
    detail: '@override void dispose()',
    insertText: ['@override', 'void dispose() {', '  super.dispose();', '}'].join('\n')
  },
  {
    label: 'impm',
    detail: "import 'package:flutter/material.dart';",
    insertText: "import 'package:flutter/material.dart';"
  },
  {
    label: 'impc',
    detail: "import 'package:flutter/cupertino.dart';",
    insertText: "import 'package:flutter/cupertino.dart';"
  },
  {
    label: 'testWidgets',
    detail: 'Flutter widget test block',
    insertText: [
      "testWidgets('description', (tester) async {",
      '  await tester.pumpWidget(const SizedBox());',
      '});'
    ].join('\n')
  },
  // Awesome Flutter Snippets
  {
    label: 'statelessW',
    detail: 'Flutter StatelessWidget (awesome-flutter-snippets)',
    insertText: [
      'class MyWidget extends StatelessWidget {',
      '  const MyWidget({super.key});',
      '',
      '  @override',
      '  Widget build(BuildContext context) {',
      '    return const SizedBox.shrink();',
      '  }',
      '}'
    ].join('\n')
  },
  {
    label: 'statefulW',
    detail: 'Flutter StatefulWidget (awesome-flutter-snippets)',
    insertText: [
      'class MyWidget extends StatefulWidget {',
      '  const MyWidget({super.key});',
      '',
      '  @override',
      '  State<MyWidget> createState() => _MyWidgetState();',
      '}',
      '',
      'class _MyWidgetState extends State<MyWidget> {',
      '  @override',
      '  Widget build(BuildContext context) {',
      '    return const SizedBox.shrink();',
      '  }',
      '}'
    ].join('\n')
  },
  {
    label: 'listViewB',
    detail: 'ListView.builder',
    insertText: [
      'ListView.builder(',
      '  itemCount: items.length,',
      '  itemBuilder: (context, index) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'listViewS',
    detail: 'ListView.separated',
    insertText: [
      'ListView.separated(',
      '  itemCount: items.length,',
      '  separatorBuilder: (context, index) => const Divider(),',
      '  itemBuilder: (context, index) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'gridViewB',
    detail: 'GridView.builder',
    insertText: [
      'GridView.builder(',
      '  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(',
      '    crossAxisCount: 2,',
      '  ),',
      '  itemCount: items.length,',
      '  itemBuilder: (context, index) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'singleChildSV',
    detail: 'SingleChildScrollView',
    insertText: ['SingleChildScrollView(', '  child: Column(', '    children: const [],', '  ),', ')'].join('\n')
  },
  {
    label: 'futureBldr',
    detail: 'FutureBuilder',
    insertText: [
      'FutureBuilder<Object?>(',
      '  future: future,',
      '  builder: (context, snapshot) {',
      '    if (snapshot.connectionState == ConnectionState.waiting) {',
      '      return const CircularProgressIndicator();',
      '    }',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'streamBldr',
    detail: 'StreamBuilder',
    insertText: [
      'StreamBuilder<Object?>(',
      '  stream: stream,',
      '  builder: (context, snapshot) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'animatedBldr',
    detail: 'AnimatedBuilder',
    insertText: [
      'AnimatedBuilder(',
      '  animation: controller,',
      '  builder: (context, child) {',
      '    return child ?? const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'customPainter',
    detail: 'CustomPainter class',
    insertText: [
      'class MyPainter extends CustomPainter {',
      '  @override',
      '  void paint(Canvas canvas, Size size) {}',
      '',
      '  @override',
      '  bool shouldRepaint(covariant MyPainter oldDelegate) => false;',
      '}'
    ].join('\n')
  },
  {
    label: 'initS',
    detail: '@override void initState()',
    insertText: ['@override', 'void initState() {', '  super.initState();', '}'].join('\n')
  },
  {
    label: 'dis',
    detail: '@override void dispose()',
    insertText: ['@override', 'void dispose() {', '  super.dispose();', '}'].join('\n')
  },
  {
    label: 'didChangeD',
    detail: '@override void didChangeDependencies()',
    insertText: ['@override', 'void didChangeDependencies() {', '  super.didChangeDependencies();', '}'].join('\n')
  },
  {
    label: 'didUpdateW',
    detail: '@override void didUpdateWidget(...)',
    insertText: [
      '@override',
      'void didUpdateWidget(covariant MyWidget oldWidget) {',
      '  super.didUpdateWidget(oldWidget);',
      '}'
    ].join('\n')
  },
  {
    label: 'debugP',
    detail: 'debugPrint(...)',
    insertText: "debugPrint('');"
  },
  // felixangelov.bloc snippets
  {
    label: 'bloc',
    detail: 'Bloc class (flutter_bloc)',
    insertText: [
      'class MyBloc extends Bloc<MyEvent, MyState> {',
      '  MyBloc() : super(const MyState()) {',
      '    on<MyEvent>((event, emit) {',
      '      // TODO: implement event handler',
      '    });',
      '  }',
      '}'
    ].join('\n')
  },
  {
    label: 'cubit',
    detail: 'Cubit class (flutter_bloc)',
    insertText: [
      'class MyCubit extends Cubit<MyState> {',
      '  MyCubit() : super(const MyState());',
      '}'
    ].join('\n')
  },
  {
    label: 'blocbuilder',
    detail: 'BlocBuilder<Bloc, State>',
    insertText: [
      'BlocBuilder<MyBloc, MyState>(',
      '  builder: (context, state) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'bloclistener',
    detail: 'BlocListener<Bloc, State>',
    insertText: [
      'BlocListener<MyBloc, MyState>(',
      '  listener: (context, state) {},',
      '  child: const SizedBox.shrink(),',
      ')'
    ].join('\n')
  },
  {
    label: 'blocconsumer',
    detail: 'BlocConsumer<Bloc, State>',
    insertText: [
      'BlocConsumer<MyBloc, MyState>(',
      '  listener: (context, state) {},',
      '  builder: (context, state) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'blocprovider',
    detail: 'BlocProvider<Bloc>',
    insertText: [
      'BlocProvider(',
      '  create: (context) => MyBloc(),',
      '  child: const SizedBox.shrink(),',
      ')'
    ].join('\n')
  },
  {
    label: 'blocselector',
    detail: 'BlocSelector<Bloc, State, Selected>',
    insertText: [
      'BlocSelector<MyBloc, MyState, Object?>(',
      '  selector: (state) => state,',
      '  builder: (context, selected) {',
      '    return const SizedBox.shrink();',
      '  },',
      ')'
    ].join('\n')
  },
  {
    label: 'multiblocprovider',
    detail: 'MultiBlocProvider',
    insertText: [
      'MultiBlocProvider(',
      '  providers: [',
      '    BlocProvider(create: (context) => MyBloc()),',
      '  ],',
      '  child: const SizedBox.shrink(),',
      ')'
    ].join('\n')
  },
  {
    label: 'repositoryprovider',
    detail: 'RepositoryProvider<Repo>',
    insertText: [
      'RepositoryProvider(',
      '  create: (context) => MyRepository(),',
      '  child: const SizedBox.shrink(),',
      ')'
    ].join('\n')
  },
  {
    label: 'freezedClass',
    detail: '@freezed class template',
    insertText: [
      '@freezed',
      'sealed class MyModel with _$MyModel {',
      '  const factory MyModel({',
      '    required String id,',
      '  }) = _MyModel;',
      '}'
    ].join('\n')
  }
]

const COMMON_DOT_MEMBERS: Record<string, { label: string; detail: string }[]> = {
  context: [
    { label: 'read', detail: 'Provider/Bloc read<T>()' },
    { label: 'watch', detail: 'Provider/Bloc watch<T>()' },
    { label: 'select', detail: 'Provider/Bloc select<T, R>()' },
    { label: 'mounted', detail: 'bool' },
    { label: 'size', detail: 'Size?' },
    { label: 'findRenderObject', detail: 'RenderObject?()' }
  ],
  EdgeInsets: [
    { label: 'all', detail: 'EdgeInsets.all(double value)' },
    { label: 'symmetric', detail: 'EdgeInsets.symmetric({vertical, horizontal})' },
    { label: 'only', detail: 'EdgeInsets.only({left, top, right, bottom})' },
    { label: 'zero', detail: 'EdgeInsets.zero' }
  ],
  BorderRadius: [
    { label: 'circular', detail: 'BorderRadius.circular(double radius)' },
    { label: 'all', detail: 'BorderRadius.all(Radius radius)' },
    { label: 'only', detail: 'BorderRadius.only(...)' },
    { label: 'zero', detail: 'BorderRadius.zero' }
  ],
  MainAxisAlignment: [
    { label: 'start', detail: 'MainAxisAlignment' },
    { label: 'center', detail: 'MainAxisAlignment' },
    { label: 'end', detail: 'MainAxisAlignment' },
    { label: 'spaceBetween', detail: 'MainAxisAlignment' },
    { label: 'spaceAround', detail: 'MainAxisAlignment' },
    { label: 'spaceEvenly', detail: 'MainAxisAlignment' }
  ],
  CrossAxisAlignment: [
    { label: 'start', detail: 'CrossAxisAlignment' },
    { label: 'center', detail: 'CrossAxisAlignment' },
    { label: 'end', detail: 'CrossAxisAlignment' },
    { label: 'stretch', detail: 'CrossAxisAlignment' }
  ],
  Theme: [{ label: 'of', detail: 'Theme.of(context)' }],
  MediaQuery: [
    { label: 'sizeOf', detail: 'MediaQuery.sizeOf(context)' },
    { label: 'paddingOf', detail: 'MediaQuery.paddingOf(context)' },
    { label: 'of', detail: 'MediaQuery.of(context)' }
  ],
  Navigator: [
    { label: 'of', detail: 'Navigator.of(context)' },
    { label: 'push', detail: 'Navigator.push(context, route)' },
    { label: 'pop', detail: 'Navigator.pop(context)' }
  ],
  SizedBox: [
    { label: 'shrink', detail: 'SizedBox.shrink()' },
    { label: 'expand', detail: 'SizedBox.expand()' },
    { label: 'square', detail: 'SizedBox.square(dimension: ...)' }
  ],
  ListView: [
    { label: 'builder', detail: 'ListView.builder(...)' },
    { label: 'separated', detail: 'ListView.separated(...)' }
  ],
  Future: [
    { label: 'value', detail: 'Future.value(val)' },
    { label: 'delayed', detail: 'Future.delayed(duration)' },
    { label: 'wait', detail: 'Future.wait(futures)' }
  ]
}

function extractClassMembers(content: string, className: string): { label: string; detail: string }[] {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const classStart = content.search(new RegExp(`\\b(?:class|mixin|enum)\\s+${escaped}\\b`))
  if (classStart === -1) return []
  const snippet = content.slice(classStart, classStart + 6000)

  const members: { label: string; detail: string }[] = []
  const seen = new Set<string>()

  // Named constructors: ClassName.foo(
  const ctorRegex = new RegExp(`\\b${escaped}\\.([a-zA-Z_]\\w*)\\s*\\(`, 'g')
  let m: RegExpExecArray | null
  while ((m = ctorRegex.exec(snippet)) !== null) {
    if (!seen.has(m[1])) {
      seen.add(m[1])
      members.push({ label: m[1], detail: `${className}.${m[1]}` })
    }
  }

  // Methods / getters / fields
  const memberRegex =
    /^\s+(?:static\s+)?(?:final\s+|const\s+|late\s+)?(?:[A-Za-z_][\w<>?, ]*\s+)?(?:get\s+)?([a-z][A-Za-z0-9_]*)\s*(?:\(|=|;|=>)/gm
  while ((m = memberRegex.exec(snippet)) !== null) {
    const name = m[1]
    if (!name || name === 'if' || name === 'for' || name === 'while' || name === 'switch' || name === 'return') {
      continue
    }
    if (!seen.has(name)) {
      seen.add(name)
      members.push({ label: name, detail: `${className} member` })
    }
  }

  return members
}

function extractLocalIdentifiers(sourceText: string): string[] {
  const seen = new Set<string>()
  const regex = /\b([a-zA-Z_][A-Za-z0-9_]{2,})\b/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(sourceText)) !== null) {
    seen.add(m[1])
    if (seen.size >= 200) break
  }
  return [...seen]
}

function scoreMatch(label: string, query: string): number {
  if (!query) return 1
  const lowerLabel = label.toLowerCase()
  const lowerQuery = query.toLowerCase()
  if (lowerLabel === lowerQuery) return 100
  if (lowerLabel.startsWith(lowerQuery)) return 60
  if (lowerLabel.includes(lowerQuery)) return 25
  return 0
}

export function completeDartCode(params: {
  sourceText: string
  offset: number
  workspacePath: string | null
  packageName: string | null
  workspaceSymbols: DartSymbol[]
  workspacePackages?: Record<string, string>
}): CompletionItem[] {
  const offset = Math.max(0, Math.min(params.offset, params.sourceText.length))
  const lineStart = params.sourceText.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const linePrefix = params.sourceText.slice(lineStart, offset)

  const workspacePackages =
    params.workspacePackages ??
    (params.workspacePath ? discoverWorkspacePackages(params.workspacePath) : {})

  // Mode 1: Import URI completion (`import 'package:...`)
  const importMatch = linePrefix.match(/^\s*(?:import|export|part)\s+['"]([^'"]*)$/)
  if (importMatch) {
    const typed = importMatch[1]
    const items: CompletionItem[] = []
    const seen = new Set<string>()

    // Suggest local packages + their files from workspaceSymbols
    for (const [pkg, relDir] of Object.entries(workspacePackages)) {
      const libPrefix = relDir === '.' ? 'lib/' : `${relDir}/lib/`
      for (const sym of params.workspaceSymbols) {
        if (!sym.file.startsWith(libPrefix)) continue
        const uri = `package:${pkg}/${sym.file.slice(libPrefix.length)}`
        if (seen.has(uri)) continue
        if (!typed || uri.toLowerCase().includes(typed.toLowerCase())) {
          seen.add(uri)
          items.push({
            label: uri,
            insertText: uri,
            kind: 'import',
            detail: pkg,
            replaceLength: typed.length
          })
        }
        if (items.length >= 25) break
      }
    }

    // Also suggest common Flutter SDK imports
    for (const sdkUri of [
      'package:flutter/material.dart',
      'package:flutter/cupertino.dart',
      'package:flutter/widgets.dart',
      'package:flutter/services.dart',
      'dart:async',
      'dart:convert'
    ]) {
      if (!seen.has(sdkUri) && (!typed || sdkUri.toLowerCase().includes(typed.toLowerCase()))) {
        items.push({
          label: sdkUri,
          insertText: sdkUri,
          kind: 'import',
          detail: 'SDK',
          replaceLength: typed.length
        })
      }
    }

    return items.slice(0, 25)
  }

  // Mode 2: Dot member completion (`Foo.` or `context.`)
  const dotMatch = linePrefix.match(/([A-Za-z_]\w*)\.([A-Za-z0-9_]*)$/)
  if (dotMatch) {
    const [, receiver, memberPrefix] = dotMatch
    const scored: { item: CompletionItem; score: number }[] = []
    const seen = new Set<string>()

    const addMember = (label: string, detail: string, bonus: number) => {
      if (seen.has(label)) return
      const s = scoreMatch(label, memberPrefix)
      if (memberPrefix && s === 0) return
      seen.add(label)
      scored.push({
        item: {
          label,
          insertText: label,
          kind: 'member',
          detail,
          replaceLength: memberPrefix.length
        },
        score: s + bonus
      })
    }

    // 2a. Common Flutter/Dart receivers
    const known = COMMON_DOT_MEMBERS[receiver]
    if (known) {
      for (const m of known) addMember(m.label, m.detail, 20)
    }

    // 2b. Workspace class members (if receiver matches a workspace class)
    if (params.workspacePath) {
      const sym = params.workspaceSymbols.find((s) => s.name === receiver)
      if (sym) {
        const abs = join(params.workspacePath, sym.file)
        if (existsSync(abs)) {
          try {
            const content = readFileSync(abs, 'utf8')
            for (const m of extractClassMembers(content, receiver)) {
              addMember(m.label, m.detail, 30)
            }
          } catch {
            // Ignore read error
          }
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
    return scored.slice(0, 25).map((x) => x.item)
  }

  // Mode 3: General identifier, snippet, class, widget, keyword completion
  const identMatch = linePrefix.match(/([A-Za-z_]\w*)$/)
  const prefix = identMatch ? identMatch[1] : ''
  const replaceLength = prefix.length

  const scored: { item: CompletionItem; score: number }[] = []
  const seen = new Set<string>()

  const add = (
    label: string,
    insertText: string,
    kind: CompletionKind,
    detail: string,
    priority: number
  ) => {
    if (seen.has(label)) return
    const s = scoreMatch(label, prefix)
    if (prefix && s === 0) return
    seen.add(label)
    scored.push({
      item: { label, insertText, kind, detail, replaceLength },
      score: s + priority
    })
  }

  // Collect imported files to boost symbols from already-imported files
  const importedFiles = new Set<string>()
  if (params.workspacePath) {
    for (const d of parseDartDirectives(params.sourceText)) {
      if (d.kind !== 'import') continue
      const resolved = resolveImportUriToWorkspacePath(
        d.uri,
        params.workspacePath,
        params.packageName,
        null,
        existsSync,
        workspacePackages
      )
      if (resolved.path) importedFiles.add(resolved.path)
    }
  }

  // 1. Snippets (high priority when prefix matches)
  for (const snp of FLUTTER_SNIPPETS) {
    add(snp.label, snp.insertText, 'snippet', snp.detail, 40)
  }

  // 2. Workspace symbols (boosted if already imported)
  for (const sym of params.workspaceSymbols) {
    const isImported = importedFiles.has(sym.file)
    const kind: CompletionKind = sym.kind === 'function' ? 'function' : 'class'
    const detail = sym.detail ? `${sym.detail} · ${sym.file}` : sym.file
    add(sym.name, sym.name, kind, detail, isImported ? 35 : 18)
  }

  // 3. Flutter SDK widgets & Dart core types
  for (const sdk of FLUTTER_SDK_TYPES) {
    add(sdk.label, sdk.label, sdk.kind, sdk.detail, 24)
  }

  // 4. Local identifiers in current file
  for (const id of extractLocalIdentifiers(params.sourceText)) {
    if (id === prefix) continue
    add(id, id, 'variable', 'local', 15)
  }

  // 5. Dart keywords
  for (const kw of DART_KEYWORDS) {
    add(kw, kw, 'keyword', 'keyword', 10)
  }

  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
  return scored.slice(0, 25).map((x) => x.item)
}
