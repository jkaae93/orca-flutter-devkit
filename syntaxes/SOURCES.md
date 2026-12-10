# Bundled grammars

`dart.json` retains its existing BSD-3-Clause license in `dart.json.license`.

The other grammar JSON files are vendored from [tm-grammars](https://github.com/shikijs/textmate-grammars-themes/tree/8f1828ebccc57930cf0adde9b35ae929584fe191/packages/tm-grammars), commit `8f1828ebccc57930cf0adde9b35ae929584fe191`.
The collection license is in `tm-grammars.LICENSE`; upstream copyright and license notices are preserved in `tm-grammars.NOTICE`.

Grammars use standard TextMate scopes so the Source editor applies the active Orca theme without hardcoded colors. No runtime downloads are needed.

Local correction: in `xml.json`, the JSP comment rule's misplaced `end` and `name` fields are moved out of `captures` onto the rule itself, as required by TextMate and Orca's grammar validator.

Orca checks every internal grammar include during activation. The following upstream includes reference no defined repository rule and are removed (TextMate otherwise silently ignores them): Kotlin `type-constraint`; Swift `constraint`, `member-references`; Objective-C `string_context`, `string_context_c`, `function_call_context`; C `string_context`; Shell `arithmetic_dollar`, `line_continuation_character`.
