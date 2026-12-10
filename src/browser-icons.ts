const languageLogos: Readonly<Record<string, string>> = {
  dart: 'dart',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  java: 'java',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  jsx: 'react',
  tsx: 'react',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cc: 'cplusplus',
  cpp: 'cplusplus',
  hpp: 'cplusplus',
  cs: 'csharp',
  php: 'php',
  html: 'html5',
  css: 'css3',
  scss: 'sass',
  sass: 'sass',
  yaml: 'yaml',
  yml: 'yaml',
  json: 'json',
  jsonc: 'json',
  bash: 'bash',
  ps1: 'powershell',
  md: 'markdown-badge'
}

const materialBySuffix = new Map<string, string>()
for (const [icon, suffixes] of Object.entries({
  dart_generated: 'g.dart freezed.dart',
  'typescript-def': 'd.ts d.mts d.cts',
  'test-js': 'test.js spec.js',
  'test-ts': 'test.ts spec.ts',
  'test-jsx': 'test.jsx spec.jsx',
  'javascript-map': 'js.map mjs.map cjs.map',
  'objective-c': 'm',
  'objective-cpp': 'mm',
  groovy: 'groovy',
  gradle: 'gradle gradle.kts',
  android: 'apk aab aar',
  xml: 'xml plist storyboard xib entitlements xcprivacy',
  settings: 'ini cfg conf properties xcconfig pbxproj env editorconfig',
  toml: 'toml',
  i18n: 'arb strings stringsdict xcstrings po pot',
  database: 'sql sqlite sqlite3 db',
  table: 'csv tsv',
  image: 'png jpg jpeg gif webp ico avif bmp tiff heic',
  svg: 'svg svgz',
  font: 'ttf otf woff woff2',
  pdf: 'pdf',
  zip: 'zip gz tgz bz2 xz 7z rar tar jar',
  audio: 'mp3 wav ogg aac flac m4a',
  video: 'mp4 mov webm avi mkv',
  document: 'txt log rst',
  vue: 'vue',
  svelte: 'svelte',
  lua: 'lua',
  r: 'r',
  scala: 'scala sc',
  perl: 'pl pm',
  graphql: 'graphql gql',
  proto: 'proto',
  webassembly: 'wasm wat',
  terraform: 'tf tfvars',
  console: 'sh zsh fish bat cmd',
  cmake: 'cmake',
  lock: 'lock',
  docker: 'dockerfile',
  git: 'gitignore gitattributes gitmodules',
  makefile: 'mk',
  license: 'license'
})) {
  for (const suffix of suffixes.split(' ')) materialBySuffix.set(suffix, icon)
}

const specialFiles: Record<string, string> = {
  'pubspec.yaml': 'languages/dart',
  'pubspec.lock': 'material/lock',
  'analysis_options.yaml': 'material/settings',
  'l10n.yaml': 'material/i18n',
  'androidmanifest.xml': 'material/android',
  podfile: 'languages/ruby',
  'podfile.lock': 'material/lock',
  gemfile: 'languages/ruby',
  dockerfile: 'material/docker',
  'compose.yaml': 'material/docker',
  'docker-compose.yml': 'material/docker',
  makefile: 'material/makefile',
  'cmakelists.txt': 'material/cmake',
  license: 'material/license'
}
const folderIcons: Record<string, string> = {
  lib: 'folder-lib',
  test: 'folder-test',
  integration_test: 'folder-test',
  android: 'folder-android',
  ios: 'folder-ios',
  l10n: 'folder-i18n'
}

export function browserIconPath(
  name: string,
  folder = false
): string | undefined {
  const file = name.toLowerCase()
  if (folder)
    return Object.hasOwn(folderIcons, file)
      ? 'assets/material/' + folderIcons[file] + '.png'
      : undefined
  if (Object.hasOwn(specialFiles, file))
    return 'assets/' + specialFiles[file] + '.png'
  if (file.startsWith('.env.')) return 'assets/material/settings.png'
  if (file.startsWith('dockerfile.')) return 'assets/material/docker.png'
  // Try compound suffixes before their language fallback, e.g. d.ts before ts.
  const parts = file.split('.')
  for (let i = 1; i < parts.length; i++) {
    const suffix = parts.slice(i).join('.')
    const material = materialBySuffix.get(suffix)
    if (material) return 'assets/material/' + material + '.png'
    if (Object.hasOwn(languageLogos, suffix))
      return 'assets/languages/' + languageLogos[suffix] + '.png'
  }
  return undefined
}
