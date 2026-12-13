import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Text-level census of the source tree for contract tests: which top-level
 * function a call sits in, which exported functions reach it inside their
 * file, and which other files import and call those. Deterministic and
 * dependency-free; it reads formatting (top-level declarations start at
 * column 0), not types. Not a test file itself: shared by
 * encryptedColumnCoverage.test.ts and encryptedColumnReaders.contract.test.ts.
 */

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

/** Where product code, scripts and first-party extensions live. */
export const SCAN_ROOTS = ['apps/api/src', 'apps/api/scripts', 'scripts', 'ee', 'packages'] as const;

function walk(root: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue;
    const full = join(root, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts)$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry) && !/\.d\.ts$/.test(entry)) out.push(full);
  }
  return out;
}

export function isTestPath(rel: string): boolean {
  return /(^|\/)(__tests__|__helpers__|test|tests|testkit|fixtures)\//.test(rel) || /\/extension-testkit\//.test(rel);
}

const fileCache = new Map<string, string>();
const listCache = new Map<string, string[]>();

/** Every non-test source file under the scan roots, repo-relative. */
export function sourceFiles(roots: readonly string[] = SCAN_ROOTS): string[] {
  const key = roots.join('|');
  let files = listCache.get(key);
  if (!files) {
    files = roots
      .flatMap((root) => walk(join(REPO_ROOT, root)))
      .map((file) => relative(REPO_ROOT, file))
      .filter((rel) => !isTestPath(rel))
      .sort();
    listCache.set(key, files);
  }
  return files;
}

export function readSource(rel: string): string {
  let text = fileCache.get(rel);
  if (text === undefined) {
    text = readFileSync(join(REPO_ROOT, rel), 'utf8');
    fileCache.set(rel, text);
  }
  return text;
}

/** Blanks comment-only lines (keeps the line count), so calls in comments are not counted. */
export function blankComments(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const t = line.trim();
      return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') ? '' : line;
    })
    .join('\n');
}

export interface Segment {
  /** Declared name, or `<top-level>` for statements that declare nothing. */
  name: string;
  exported: boolean;
  text: string;
}

const DECLARATION = /^(export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?\s+(\w+)|(?:const|let|var)\s+(\w+)|class\s+(\w+))/;

/** Splits a file into its top-level statements (each starts at column 0). */
export function topLevelSegments(text: string): Segment[] {
  const segments: Segment[] = [];
  let current: Segment = { name: '<top-level>', exported: false, text: '' };
  const exportedByList = new Set<string>();
  for (const line of blankComments(text).split('\n')) {
    const startsStatement = /^[A-Za-z_$@]/.test(line);
    if (startsStatement) {
      const list = line.match(/^export\s+(?:type\s+)?\{([^}]*)\}\s*;?\s*$/);
      if (list) {
        for (const item of list[1]!.split(',')) {
          const local = item.trim().split(/\s+as\s+/)[0]?.trim();
          if (local) exportedByList.add(local);
        }
      }
      segments.push(current);
      const m = line.match(DECLARATION);
      current = { name: m ? (m[2] ?? m[3] ?? m[4])! : '<top-level>', exported: Boolean(m?.[1]), text: '' };
    }
    current.text += `${line}\n`;
  }
  segments.push(current);
  return segments
    .filter((s) => s.text.trim().length > 0)
    .map((s) => (exportedByList.has(s.name) ? { ...s, exported: true } : s));
}

/** The argument text of the call whose `(` is at `openIndex`. */
export function callArguments(text: string, openIndex: number): string {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return text.slice(openIndex + 1);
}

/**
 * Counts calls of any of `names` per `file#function`, skipping their own
 * definitions. `accept` sees each call's argument text; return false to skip.
 */
export function callsPerFunction(
  names: readonly string[],
  accept: (args: string) => boolean = () => true,
  files: readonly string[] = sourceFiles(),
): Record<string, number> {
  const pattern = new RegExp(`(?<![\\w.$])(?:\\w+\\.)?(${names.join('|')})\\(`, 'g');
  const census: Record<string, number> = {};
  for (const file of files) {
    const text = readSource(file);
    if (!names.some((n) => text.includes(`${n}(`))) continue;
    for (const segment of topLevelSegments(text)) {
      let count = 0;
      for (const match of segment.text.matchAll(pattern)) {
        const before = segment.text.slice(Math.max(0, match.index! - 24), match.index!);
        if (/function\s*\*?\s*$/.test(before)) continue; // its definition
        const open = match.index! + match[0].length - 1;
        if (accept(callArguments(segment.text, open))) count++;
      }
      if (count > 0) {
        const key = `${file}#${segment.name}`;
        census[key] = (census[key] ?? 0) + count;
      }
    }
  }
  return census;
}

/**
 * Exported functions of `file` that reach any of `direct` (function names in
 * that file), directly or through other functions of the file. A reference
 * counts as reaching (a function passed as a callback is reached too).
 */
export function exportedReachers(file: string, direct: ReadonlySet<string>): string[] {
  const segments = topLevelSegments(readSource(file)).filter((s) => s.name !== '<top-level>');
  const reaching = new Set<string>([...direct].filter((n) => n !== '<top-level>'));
  let changed = true;
  while (changed) {
    changed = false;
    for (const segment of segments) {
      if (reaching.has(segment.name)) continue;
      for (const name of reaching) {
        if (new RegExp(`(?<![\\w.$'"])${name}\\b`).test(segment.text)) {
          reaching.add(segment.name);
          changed = true;
          break;
        }
      }
    }
  }
  return segments.filter((s) => s.exported && reaching.has(s.name)).map((s) => s.name).sort();
}

function resolveCandidates(fromFile: string, specifier: string): string[] {
  if (!specifier.startsWith('.')) return [];
  const base = normalize(join(dirname(fromFile), specifier)).replace(/\.(js|ts|tsx|mjs)$/, '');
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
}

function resolvesTo(fromFile: string, specifier: string, targets: ReadonlySet<string>): boolean {
  return resolveCandidates(fromFile, specifier).some((candidate) => targets.has(candidate));
}

const reexportCache = new Map<string, Array<{ file: string; specifier: string }>>();

/** `file` plus files that re-export from it (`export * from` / `export { ... } from`), one level. */
function moduleAliases(file: string, files: readonly string[]): Set<string> {
  const key = files.length.toString();
  let reexports = reexportCache.get(key);
  if (!reexports) {
    reexports = [];
    for (const other of files) {
      const text = readSource(other);
      if (!text.includes(' from ')) continue;
      for (const m of text.matchAll(/export\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g)) reexports.push({ file: other, specifier: m[1]! });
    }
    reexportCache.set(key, reexports);
  }
  const aliases = new Set([file]);
  for (const r of reexports) if (resolvesTo(r.file, r.specifier, new Set([file]))) aliases.add(r.file);
  return aliases;
}

interface FileImports {
  text: string;
  body: string;
  imports: Array<{ specifier: string; localsByName: Map<string, string[]>; namespaces: string[] }>;
}

const importCache = new Map<string, FileImports>();

function parsedImports(rel: string): FileImports {
  let parsed = importCache.get(rel);
  if (parsed) return parsed;
  const text = readSource(rel);
  const imports: FileImports['imports'] = [];
  for (const m of text.matchAll(/import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
    if (m[1]) continue;
    const clause = m[2]!;
    const localsByName = new Map<string, string[]>();
    const named = clause.match(/\{([\s\S]*)\}/);
    for (const item of named?.[1]?.split(',') ?? []) {
      const [imported, local] = item.trim().replace(/^type\s+/, '').split(/\s+as\s+/).map((x) => x.trim());
      if (!imported) continue;
      const locals = localsByName.get(imported) ?? [];
      locals.push(local ?? imported);
      localsByName.set(imported, locals);
    }
    const ns = clause.match(/\*\s+as\s+(\w+)/);
    imports.push({ specifier: m[3]!, localsByName, namespaces: ns ? [ns[1]!] : [] });
  }
  parsed = {
    text,
    body: blankComments(text).split('\n').filter((line) => !/^\s*import\s/.test(line)).join('\n'),
    imports,
  };
  importCache.set(rel, parsed);
  return parsed;
}

function usesOf(body: string, locals: readonly string[], namespaces: readonly string[], name: string): number {
  let count = 0;
  for (const local of locals) count += [...body.matchAll(new RegExp(`(?<![\\w.$'"])${local}\\b(?!\\s*:)`, 'g'))].length;
  for (const ns of namespaces) count += [...body.matchAll(new RegExp(`(?<![\\w.$])${ns}\\.${name}\\b`, 'g'))].length;
  return count;
}

function callersFromParsed(file: string, name: string, files: readonly string[], targets: ReadonlySet<string>): Record<string, number> {
  const callers: Record<string, number> = {};
  for (const caller of files) {
    if (caller === file) continue;
    const parsed = parsedImports(caller);
    if (!parsed.text.includes(name)) continue;
    const locals: string[] = [];
    const namespaces: string[] = [];
    for (const entry of parsed.imports) {
      if (!resolvesTo(caller, entry.specifier, targets)) continue;
      locals.push(...(entry.localsByName.get(name) ?? []));
      namespaces.push(...entry.namespaces);
    }
    if (locals.length === 0 && namespaces.length === 0) continue;
    const count = usesOf(parsed.body, locals, namespaces, name);
    if (count > 0) callers[caller] = count;
  }
  return callers;
}

/**
 * Files other than `file` that import `name` from it (or from a file that
 * re-exports it) and use it, with the exact number of uses (calls, or passing
 * it as a callback) in each. Named imports (with aliases) and namespace
 * imports are followed; type-only imports are not uses.
 */
export function importingCallers(file: string, name: string, files: readonly string[] = sourceFiles()): Record<string, number> {
  return callersFromParsed(file, name, files, moduleAliases(file, files));
}

/**
 * Same census as calling `importingCallers` for every site, but each source
 * file is parsed once. The coverage contract walks every seal wrapper; doing
 * that as repeated full-tree scans exceeded Vitest's default 5 s on a loaded
 * Test API shard.
 */
export function importingCallersForSites(
  sites: readonly { file: string; name: string }[],
  files: readonly string[] = sourceFiles(),
): Record<string, Record<string, number>> {
  const namesByFile = new Map<string, Set<string>>();
  const census: Record<string, Record<string, number>> = {};
  for (const site of sites) {
    const names = namesByFile.get(site.file) ?? new Set<string>();
    names.add(site.name);
    namesByFile.set(site.file, names);
    census[`${site.file}#${site.name}`] = {};
  }

  const siteFilesByModule = new Map<string, string[]>();
  for (const file of namesByFile.keys()) {
    for (const alias of moduleAliases(file, files)) {
      const owners = siteFilesByModule.get(alias) ?? [];
      owners.push(file);
      siteFilesByModule.set(alias, owners);
    }
  }

  for (const caller of files) {
    const parsed = parsedImports(caller);
    const matched = new Map<string, { locals: string[]; namespaces: string[]; name: string }>();
    for (const entry of parsed.imports) {
      const owners = new Set<string>();
      for (const candidate of resolveCandidates(caller, entry.specifier)) {
        for (const owner of siteFilesByModule.get(candidate) ?? []) owners.add(owner);
      }
      for (const owner of owners) {
        if (caller === owner) continue;
        for (const name of namesByFile.get(owner) ?? []) {
          if (!parsed.text.includes(name)) continue;
          const locals = entry.localsByName.get(name) ?? [];
          if (locals.length === 0 && entry.namespaces.length === 0) continue;
          const key = `${owner}#${name}`;
          const current = matched.get(key) ?? { locals: [], namespaces: [], name };
          current.locals.push(...locals);
          current.namespaces.push(...entry.namespaces);
          matched.set(key, current);
        }
      }
    }
    for (const [key, hit] of matched) {
      const count = usesOf(parsed.body, hit.locals, hit.namespaces, hit.name);
      if (count > 0) census[key]![caller] = count;
    }
  }
  return census;
}

/** Non-test files that declare a Drizzle table, found by content rather than by path. */
export function schemaFiles(files: readonly string[] = sourceFiles()): string[] {
  return files.filter((file) => /pgTable\(\s*['"]/.test(readSource(file)) && !/\/migrations?\//.test(file));
}

export function fileExists(rel: string): boolean {
  return existsSync(join(REPO_ROOT, rel));
}
