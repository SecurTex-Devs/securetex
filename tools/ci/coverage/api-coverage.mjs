// Cobertura de la API para SonarQube: une la de las pruebas unitarias (vitest) con la del servidor
// real durante los casos de abuso (NODE_V8_COVERAGE, ver tools/ci/coverage.compose.yml).
//
//   node tools/ci/coverage/api-coverage.mjs --v8 <volcados> --dist backend/apps/api/dist
//
// --dist es una copia del dist de la imagen que se ejecutó (con sus .js.map) colocada junto a src:
// los volcados se mapean de dist a src con esos source maps. La conversión usa ast-v8-to-istanbul,
// el mismo conversor de @vitest/coverage-v8, para que los dos orígenes cuenten las mismas
// sentencias, funciones y ramas de src y se puedan sumar.
//
// Escribe en --out lcov-unitarias.info, lcov-abuso.info, lcov-sonar.info (la unión, que es la que lee
// sonar-project.properties) y cobertura.json, con rutas relativas a la raíz del repositorio, e imprime
// un resumen en Markdown.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parse } from 'acorn';
import astV8ToIstanbul from 'ast-v8-to-istanbul';
import libCoverage from 'istanbul-lib-coverage';

const REPO = resolve(import.meta.dirname, '../../..');
const SOURCES = 'backend/apps/api/src/';

const { values: options } = parseArgs({
  options: {
    v8: { type: 'string' },
    // Ruta de dist dentro del contenedor de la API, tal como aparece en los volcados.
    'container-dist': { type: 'string', default: '/repo/apps/api/dist' },
    dist: { type: 'string', default: 'backend/apps/api/dist' },
    unit: { type: 'string', default: 'backend/apps/api/coverage/coverage-final.json' },
    out: { type: 'string', default: 'backend/apps/api/coverage' },
  },
});
if (!options.v8) throw new Error('Falta --v8 con el directorio de NODE_V8_COVERAGE.');

// --- Código que añade tsc al compilar a CommonJS ---------------------------------------------
// No es código ejecutable de src y vitest tampoco cuenta sus equivalentes de Vite (imports, exports
// y decoradores). Sin estas reglas, cargar un módulo «cubriría» sus imports y sus decoradores.

const TS_IMPORT_HELPERS = new Set(['__importDefault', '__importStar']);
const TS_DECORATOR_HELPERS = new Set(['__decorate', '__param', '__metadata']);
// Método estático que el plugin de @nestjs/swagger inyecta en cada DTO (nest-cli.json).
const SWAGGER_FACTORY = '_OPENAPI_METADATA_FACTORY';

const REQUIRE = new Set(['require']);

const isCallTo = (node, names) => node?.type === 'CallExpression' && node.callee.type === 'Identifier' && names.has(node.callee.name);
const isRequire = (node) => isCallTo(node, REQUIRE) || (isCallTo(node, TS_IMPORT_HELPERS) && isRequire(node.arguments[0]));
const isExportsMember = (node) => node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'exports';

/** Valor final de `exports.a = exports.b = void 0`, `exports.X = X` o `exports.X = X = __decorate(…)`. */
function assignedValue(expression) {
  let value = expression;
  let exported = false;
  while (value.type === 'AssignmentExpression' && (isExportsMember(value.left) || value.left.type === 'Identifier')) {
    exported ||= isExportsMember(value.left);
    value = value.right;
  }
  return { value, exported };
}

function ignoreTscOutput(node, type) {
  if (type === 'function') return node.type === 'MethodDefinition' && node.key.name === SWAGGER_FACTORY ? 'ignore-this-and-nested-nodes' : false;
  if (type !== 'statement') return false;
  if (node.type === 'VariableDeclarator') return isRequire(node.init);
  if (node.type !== 'ExpressionStatement') return false;
  // `import 'reflect-metadata'` se compila a un require() suelto.
  if (isRequire(node.expression)) return true;
  const { value, exported } = assignedValue(node.expression);
  // Los decoradores, con sus argumentos: vitest tampoco los cuenta.
  if (isCallTo(value, TS_DECORATOR_HELPERS)) return 'ignore-this-and-nested-nodes';
  return exported && (value.type === 'Identifier' || (value.type === 'UnaryExpression' && value.operator === 'void'));
}

// --- Volcados de los casos de abuso ---------------------------------------------------------

async function generatedFile(path, cache) {
  if (!cache.has(path)) {
    const [code, map] = await Promise.all([readFile(path, 'utf8'), readFile(`${path}.map`, 'utf8')]);
    cache.set(path, { code, map });
  }
  return cache.get(path);
}

function convertScript(script, generated, path) {
  // AST y source map nuevos en cada conversión: el conversor marca nodos y no deben compartirse.
  return astV8ToIstanbul({
    code: generated.code,
    ast: parse(generated.code, { ecmaVersion: 'latest', sourceType: 'script' }),
    sourceMap: JSON.parse(generated.map),
    coverage: { url: pathToFileURL(path).href, functions: script.functions },
    wrapperLength: 0,
    ignoreNode: ignoreTscOutput,
  });
}

async function abuseCoverage() {
  const prefix = `file://${options['container-dist']}/`;
  const dumps = (await readdir(options.v8)).filter((name) => name.endsWith('.json'));
  if (dumps.length === 0) throw new Error(`No hay volcados de NODE_V8_COVERAGE en ${options.v8}.`);
  // Todos los volcados vienen del mismo dist: mismas posiciones, se suman con la fusión de istanbul.
  const map = libCoverage.createCoverageMap({});
  const cache = new Map();
  let scripts = 0;
  for (const dump of dumps) {
    const { result } = JSON.parse(await readFile(join(options.v8, dump), 'utf8'));
    for (const script of result.filter(({ url }) => url.startsWith(prefix) && url.endsWith('.js'))) {
      const path = resolve(options.dist, decodeURIComponent(script.url.slice(prefix.length)));
      map.merge(await convertScript(script, await generatedFile(path, cache), path));
      scripts += 1;
    }
  }
  if (scripts === 0) throw new Error(`Ningún volcado contiene scripts de ${prefix}.`);
  return { files: relocate(map.toJSON()), dumps: dumps.length };
}

// --- Fusión ---------------------------------------------------------------------------------

/** Datos de istanbul por ruta relativa a la raíz, limitados al código de la API. */
function relocate(coverage) {
  const files = {};
  // JSON y no structuredClone: el mapa de istanbul contiene instancias de FileCoverage con toJSON().
  for (const [file, { path, meta, ...data }] of Object.entries(JSON.parse(JSON.stringify(coverage)))) {
    const relativePath = relative(REPO, path ?? file).split(sep).join('/');
    if (relativePath.startsWith(SOURCES)) files[relativePath] = { ...data, path: relativePath };
  }
  return files;
}

// Vitest (Vite + esbuild) y dist (tsc) transforman el mismo src de forma distinta, y el mapeo de
// vuelta no da siempre las mismas columnas: Vite reescribe las llamadas a funciones importadas y
// tsc quita los modificadores (`private async m()` empieza en `async`). La fusión de istanbul, que
// exige el mismo inicio y fin, duplicaría casi todas las ramas y funciones. Aquí se emparejan por
// línea y, dentro de cada línea, por orden: las sentencias en conjunto, las ramas por tipo y número
// de caminos, y las funciones por nombre. Es la granularidad con la que SonarQube lee DA y BRDA.
const line = (loc) => loc.start.line;
const column = (loc) => loc.start.column ?? 0;
const KINDS = [
  ['statementMap', 's', (statement) => line(statement), (statement) => statement],
  ['fnMap', 'f', (fn) => `${line(fn.decl ?? fn.loc)}#${fn.name.startsWith('(anonymous') ? '' : fn.name}`, (fn) => fn.decl ?? fn.loc],
  ['branchMap', 'b', (branch) => `${branch.type}@${line(branch.loc)}/${branch.locations.length}`, (branch) => branch.loc],
];
const add = (a, b) => (Array.isArray(a) ? a.map((count, index) => count + b[index]) : a + b);
const inSourceOrder = (entries, locOf) => entries.sort(([, a], [, b]) => line(locOf(a)) - line(locOf(b)) || column(locOf(a)) - column(locOf(b)));

function mergeKind(target, source, [mapKey, hitsKey, keyOf, locOf]) {
  const slots = new Map();
  for (const [id, entry] of inSourceOrder(Object.entries(target[mapKey]), locOf)) slots.set(keyOf(entry), [...(slots.get(keyOf(entry)) ?? []), id]);
  const used = new Map();
  let next = Math.max(-1, ...Object.keys(target[mapKey]).map(Number)) + 1;
  for (const [id, entry] of inSourceOrder(Object.entries(source[mapKey]), locOf)) {
    const key = keyOf(entry);
    const occurrence = used.get(key) ?? 0;
    used.set(key, occurrence + 1);
    const slot = slots.get(key)?.[occurrence];
    if (slot === undefined) {
      target[mapKey][next] = entry;
      target[hitsKey][next] = source[hitsKey][id];
      next += 1;
    } else {
      target[hitsKey][slot] = add(target[hitsKey][slot], source[hitsKey][id]);
    }
  }
}

function merge(...origins) {
  const merged = {};
  for (const files of origins) {
    for (const [path, data] of Object.entries(structuredClone(files))) {
      if (merged[path]) for (const kind of KINDS) mergeKind(merged[path], data, kind);
      else merged[path] = data;
    }
  }
  return merged;
}

/**
 * Los mismos archivos con todos los contadores a cero. Los casos de abuso solo informan de los
 * módulos que el servidor llegó a cargar; así su porcentaje se calcula sobre los mismos archivos
 * que el de las unitarias, que incluye también los no cargados.
 */
function zeroed(files) {
  const zero = (hits) => Object.fromEntries(Object.entries(hits).map(([id, count]) => [id, Array.isArray(count) ? count.map(() => 0) : 0]));
  return Object.fromEntries(Object.entries(structuredClone(files)).map(([path, data]) => [path, { ...data, s: zero(data.s), f: zero(data.f), b: zero(data.b) }]));
}

// --- Informes -------------------------------------------------------------------------------

function lcov(files) {
  const map = libCoverage.createCoverageMap(files);
  const out = [];
  for (const file of map.files().sort((a, b) => a.localeCompare(b))) {
    const fc = map.fileCoverageFor(file);
    const summary = fc.toSummary();
    const { fnMap, f, branchMap, b } = fc.data;
    out.push('TN:', `SF:${file}`);
    for (const fn of Object.values(fnMap)) out.push(`FN:${(fn.decl ?? fn.loc).start.line},${fn.name}`);
    out.push(`FNF:${summary.functions.total}`, `FNH:${summary.functions.covered}`);
    for (const [id, fn] of Object.entries(fnMap)) out.push(`FNDA:${f[id]},${fn.name}`);
    for (const [line, hits] of Object.entries(fc.getLineCoverage())) out.push(`DA:${line},${hits}`);
    out.push(`LF:${summary.lines.total}`, `LH:${summary.lines.covered}`);
    for (const [id, taken] of Object.entries(b)) {
      taken.forEach((count, index) => out.push(`BRDA:${branchMap[id].loc.start.line},${id},${index},${count}`));
    }
    out.push(`BRF:${summary.branches.total}`, `BRH:${summary.branches.covered}`, 'end_of_record');
  }
  return `${out.join('\n')}\n`;
}

function summarize(files) {
  const map = libCoverage.createCoverageMap(structuredClone(files));
  const { lines, statements, branches, functions } = map.getCoverageSummary().toJSON();
  return { files: map.files().length, lines, statements, branches, functions };
}

const percent = ({ covered, total }) => `${(total ? (100 * covered) / total : 100).toFixed(1).replace('.', ',')} % (${covered}/${total})`;

const unit = relocate(JSON.parse(await readFile(options.unit, 'utf8')));
const abuse = await abuseCoverage();
const sources = [
  ['Unitarias (vitest)', 'unitarias', unit],
  [`Casos de abuso (API real, ${abuse.dumps} volcados)`, 'abuso', merge(zeroed(unit), abuse.files)],
  ['Unión (lcov-sonar.info)', 'sonar', merge(unit, abuse.files)],
];
const report = {};
for (const [, name, files] of sources) {
  await writeFile(join(options.out, `lcov-${name}.info`), lcov(files));
  report[name] = summarize(files);
}
await writeFile(join(options.out, 'cobertura.json'), `${JSON.stringify(report, null, 2)}\n`);

console.log(`### Cobertura de ${SOURCES}\n`);
console.log('| Origen | Archivos | Líneas | Sentencias | Ramas | Funciones |\n|---|---|---|---|---|---|');
for (const [label, name] of sources) {
  const { files, lines, statements, branches, functions } = report[name];
  console.log(`| ${label} | ${files} | ${percent(lines)} | ${percent(statements)} | ${percent(branches)} | ${percent(functions)} |`);
}
