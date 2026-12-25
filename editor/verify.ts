import type { CodeSurface } from './surface'
import type { languageEditor } from './language'

type Language = ReturnType<typeof languageEditor>
export type Verification = {
  analysis: string
  tests: string
  /** The first failure, for asking about it. */
  failure: string
  /** The code changed after this result. */
  stale: boolean
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** `dart format` moves space and trailing commas when the file is saved. */
const shape = (text: string) => text.replace(/[\s,]/g, '')

/** Checks an applied edit: new analysis errors at once, and the related tests when it is saved. */
export function verifier(editor: CodeSurface, language: Language) {
  const korean = orca.locale?.startsWith('ko')
  const t = (en: string, ko: string) => (korean ? ko : en)
  let run = 0
  let edited = () => {}
  editor.on('input', () => edited())
  return async (apply: () => void, show: (result: Verification) => void) => {
    const id = ++run
    const before = language.bound ? await language.errors() : []
    apply()
    const applied = editor.value
    const result: Verification = {
      analysis: t('Analyzing…', '분석하고 있습니다'),
      tests: t('Save the file to run the related tests', '파일을 저장하면 관련 테스트를 실행합니다'),
      failure: '',
      stale: false
    }
    const update = (part: Partial<Verification>) => {
      if (id !== run) return
      Object.assign(result, part)
      show(result)
    }
    edited = () => {
      if (editor.value !== applied) update({ stale: true })
    }
    const current = () => {
      if (id === run && !result.stale && shape(editor.value) !== shape(applied)) update({ stale: true })
      return id === run && !result.stale
    }
    if (!language.bound)
      return update({
        analysis: t('Not checked: bind the Dart file first', '확인하지 못함: Dart 파일을 먼저 연결하세요'),
        tests: t('Not run', '실행하지 않음')
      })
    update({})
    try {
      await language.analyzed()
      const known = new Set(before.map((e) => e.file + '\n' + e.message))
      const errors = await language.errors()
      const fresh = errors.filter((e) => !known.has(e.file + '\n' + e.message))
      if (current())
        update({
          failure: fresh.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n'),
          analysis: fresh.length
            ? t('New errors: ', '새 오류 ') +
              fresh.length +
              t('', '개') +
              ' · ' +
              fresh[0].message
            : errors.length
              ? t('No new errors; errors from before: ', '새 오류 없음. 이전부터 있던 오류 ') +
                errors.length +
                t('', '개')
              : t('No errors in the open Dart files', '연결된 Dart 파일에 오류 없음')
        })
    } catch (e) {
      if (current()) update({ analysis: t('Not checked: ', '확인하지 못함: ') + String(e) })
    }
    try {
      let started
      do {
        if (!current()) return update({ tests: t('Not run', '실행하지 않음') })
        started = await language.verify()
        if (!started.saved) await sleep(1000)
      } while (!started.saved)
      if (!started.id) return update({ tests: t('No related test; not run', '관련 테스트가 없어 실행하지 않음') })
      const files = started.files.join(', ')
      update({ tests: t('Running ', '실행 중: ') + files })
      for (;;) {
        await sleep(700)
        if (id !== run) return
        current()
        const r = await language.testResult(started.id)
        if (r.state === 'running') continue
        const count = t(`${r.passed} passed, ${r.failed} failed`, `통과 ${r.passed}개, 실패 ${r.failed}개`)
        return update({
          failure: r.error ? r.error : result.failure,
          tests:
            (r.state === 'passed' ? t('Passed', '통과') : r.state === 'cancelled' ? t('Cancelled', '취소됨') : t('Failed', '실패')) +
            ' · ' + count + ' · ' + files
        })
      }
    } catch (e) {
      update({ tests: t('Not run: ', '실행하지 못함: ') + String(e) })
    }
  }
}
