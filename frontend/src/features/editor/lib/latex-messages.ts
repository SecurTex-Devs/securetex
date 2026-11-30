import { getT, type MessageKey } from '@/shared/i18n';

/** Mensaje del registro real de TeX en español, con el original para buscarlo y una pista si la hay. */
export interface ReadableMessage {
  readonly message: string;
  /** Texto original de TeX; solo cuando se ha traducido. */
  readonly original?: string;
  readonly hint?: string;
}

type Key = MessageKey<'editor'>;
type Vars = Record<string, string> | undefined;
type Rule = readonly [RegExp, (m: RegExpExecArray) => readonly [Key, Vars?, (Key | undefined)?, Vars?]];

const pt = (value: string | undefined) => Number(value ?? 0).toFixed(1).replace('.', ',');
const env = (name: string | undefined) => name ?? '?';

/**
 * Los mensajes llegan como los escribe TeX (en inglés). Se reconocen los más
 * habituales; los demás se muestran tal cual. Las reglas van de lo concreto a
 * lo genérico: la primera que coincide gana.
 */
const RULES: readonly Rule[] = [
  [/^LaTeX Error: \\begin\{([^}]*)\} on input line (\d+) ended by \\end\{([^}]*)\}\.?$/, (m) => [
    'latex.endedBy', { begin: `\\begin{${env(m[1])}}`, line: m[2] ?? '?', end: `\\end{${env(m[3])}}` },
    'latex.endedBy.hint', { close: `\\end{${env(m[1])}}` },
  ]],
  [/^LaTeX Error: \\begin\{document\} ended by \\end\{([^}]*)\}\.?$/, (m) => ['latex.documentEndedBy', { end: `\\end{${env(m[1])}}` }]],
  [/^LaTeX Error: Environment (\S+) undefined\.?$/, (m) => ['latex.envUndefined', { env: env(m[1]) }, 'latex.envUndefined.hint']],
  [/^LaTeX Error: File [`'](.+?)' not found\.?$/, (m) => ['latex.fileNotFound', { file: m[1] ?? '' }, 'latex.fileNotFound.hint']],
  [/^LaTeX Error: Missing \\begin\{document\}\.?$/, () => ['latex.missingBeginDocument', undefined, 'latex.missingBeginDocument.hint']],
  [/^LaTeX Error: Can be used only in preamble\.?$/, () => ['latex.preambleOnly', undefined, 'latex.preambleOnly.hint']],
  [/^LaTeX Error: There's no line here to end\.?$/, () => ['latex.noLineToEnd', undefined, 'latex.noLineToEnd.hint']],
  [/^LaTeX Error: Something's wrong--perhaps a missing \\item\.?$/, () => ['latex.missingItem', undefined, 'latex.missingItem.hint']],
  [/^LaTeX Error: Command (\\\S+) already defined\.?$/, (m) => ['latex.alreadyDefined', { command: m[1] ?? '' }, 'latex.alreadyDefined.hint']],
  [/^LaTeX Error: Unknown option [`'](.+?)' for package [`'](.+?)'\.?$/, (m) => ['latex.unknownOption', { option: m[1] ?? '', pkg: m[2] ?? '' }]],
  [/^Undefined control sequence\.?$/, () => ['latex.undefinedCommand', undefined, 'latex.undefinedCommand.hint']],
  [/^Missing \$ inserted\.?$/, () => ['latex.missingDollar', undefined, 'latex.missingDollar.hint']],
  [/^Extra \}, or forgotten \$\.?$/, () => ['latex.extraBrace']],
  [/^Missing \} inserted\.?$/, () => ['latex.missingCloseBrace']],
  [/^Missing \{ inserted\.?$/, () => ['latex.missingOpenBrace']],
  [/^Too many \}'s\.?$/, () => ['latex.tooManyBraces']],
  [/^Extra alignment tab has been changed to \\cr\.?$/, () => ['latex.extraTab', undefined, 'latex.extraTab.hint']],
  [/^Misplaced alignment tab character &\.?$/, () => ['latex.misplacedTab', undefined, 'latex.misplacedTab.hint']],
  [/^Paragraph ended before (\\\S+) was complete\.?$/, (m) => ['latex.paragraphEnded', { command: m[1] ?? '' }, 'latex.paragraphEnded.hint']],
  [/^Emergency stop\.?$/, () => ['latex.emergencyStop', undefined, 'latex.emergencyStop.hint']],
  [/^Package (\S+) Error: (.+)$/, (m) => ['latex.packageError', { pkg: m[1] ?? '', detail: m[2] ?? '' }]],
  [/^Class (\S+) Error: (.+)$/, (m) => ['latex.classError', { pkg: m[1] ?? '', detail: m[2] ?? '' }]],
  [/^LaTeX Error: (.+)$/, (m) => ['latex.genericError', { detail: m[1] ?? '' }]],
  [/^Reference [`'](.+?)' on page (\d+) undefined$/, (m) => ['latex.refUndefined', { label: m[1] ?? '', page: m[2] ?? '' }, 'latex.refUndefined.hint']],
  [/^Citation [`'](.+?)' on page (\d+) undefined$/, (m) => ['latex.citeUndefined', { key: m[1] ?? '', page: m[2] ?? '' }, 'latex.citeUndefined.hint']],
  [/^There were undefined references$/, () => ['latex.undefinedRefs']],
  [/^Label\(s\) may have changed\. Rerun to get cross-references right$/, () => ['latex.rerun']],
  [/^Label [`'](.+?)' multiply defined$/, (m) => ['latex.multiplyDefined', { label: m[1] ?? '' }]],
  [/^There were multiply-defined labels$/, () => ['latex.multiplyDefinedAll']],
  [/^Overfull \\hbox \(([\d.]+)pt too wide\)/, (m) => ['latex.overfullH', { amount: pt(m[1]) }]],
  [/^Underfull \\hbox \(badness (\d+)\)/, (m) => ['latex.underfullH', { badness: m[1] ?? '' }]],
  [/^Overfull \\vbox \(([\d.]+)pt too high\)/, (m) => ['latex.overfullV', { amount: pt(m[1]) }]],
  [/^Underfull \\vbox \(badness (\d+)\)/, (m) => ['latex.underfullV', { badness: m[1] ?? '' }]],
];

export function readableLatexMessage(message: string): ReadableMessage {
  const t = getT('editor');
  for (const [pattern, build] of RULES) {
    const m = pattern.exec(message);
    if (!m) continue;
    const [key, vars, hintKey, hintVars] = build(m);
    return { message: t(key, vars), original: message, ...(hintKey ? { hint: t(hintKey, hintVars) } : {}) };
  }
  return { message };
}
