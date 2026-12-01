# Análisis con SonarQube

El análisis estático usa SonarQube Community con la configuración versionada en `sonar-project.properties`. Cubre la API, el sandbox de compilación y su controlador, el frontend, los scripts de operación de `infra/`, las utilidades de CI y los workflows. Los tests del backend se analizan como tests.

## Cómo repetirlo

```bash
docker run -d --name sonar -p 127.0.0.1:9000:9000 -e SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true sonarqube:community
```

La primera vez hay que cambiar la contraseña inicial de `admin` y generar un token de análisis. El servidor queda en `127.0.0.1` y no se publica. El análisis con la cobertura de CI se describe en [Analizar en local con la cobertura del CI](#analizar-en-local-con-la-cobertura-del-ci).

Sin una ejecución de CI solo se puede medir en local la cobertura de las unitarias: `pnpm exec vitest run --coverage --coverage.reporter=lcov` en `backend/apps/api` y `sed 's#^SF:src/#SF:backend/apps/api/src/#'` de `coverage/lcov.info` a `coverage/lcov-sonar.info`. Ese análisis da el número de la fila «Unitarias» de la tabla siguiente, no el de la unión.

## Analizar en local con la cobertura del CI

Desde PowerShell, en la raíz del checkout, con Docker Desktop y `gh`. No hace falta Node ni instalar dependencias: con y sin `node_modules` el análisis da el mismo resultado. Usa el SonarQube local de `http://localhost:19000` (proyecto `securetex`).

1. Poner el checkout en el último commit de develop:

    ```powershell
    git switch develop; git pull --ff-only
    ```

2. Descargar la cobertura que midió CI para ese commit. Es el artefacto `cobertura-api-<sha del commit>`, que CI publica en cada PR (con el último commit de la rama) y cada vez que se lanza el workflow. Deja `lcov-sonar.info` en `backend\apps\api\coverage\`, que es la ruta que lee `sonar-project.properties`. Antes borra la descarga anterior, porque `gh` no sobrescribe archivos:

    ```powershell
    Remove-Item backend\apps\api\coverage\lcov-*.info, backend\apps\api\coverage\cobertura.json -ErrorAction SilentlyContinue; gh run download -R SecurTex-Devs/securetex -n "cobertura-api-$(git rev-parse HEAD)" -D backend\apps\api\coverage
    ```

    Si responde `no artifact matches`, CI aún no ha medido ese commit (develop solo se mide en los PR de develop a main). Para lanzarlo a mano sobre develop, espera a que termine (unos 15 minutos) y repite la descarga:

    ```powershell
    gh workflow run production.yml -R SecurTex-Devs/securetex --ref develop
    ```

3. Analizar. El token se lee del archivo y se pasa por el entorno, sin escribirlo en la orden ni mostrarlo:

    ```powershell
    $env:SONAR_TOKEN = (Get-Content 'D:\UTA\8vo_Semestre\Seguridad de Software\OverleafProject\sonarqube-token-cobertura.txt' -Raw).Trim(); docker run --rm --memory 3g -e SONAR_HOST_URL=http://host.docker.internal:19000 -e SONAR_TOKEN -v "${PWD}:/usr/src" sonarsource/sonar-scanner-cli "-Dsonar.qualitygate.wait=true" "-Dsonar.scm.disabled=true" "-Dsonar.javascript.node.maxspace=1536"; Remove-Item Env:SONAR_TOKEN
    ```

    Los `-D…` van entre comillas porque PowerShell, si no, parte el argumento en el primer punto. `sonar.scm.disabled` reproduce las condiciones de las cifras de esta página: con git activo, SonarQube decide con la autoría de cada línea qué cuenta como código nuevo, y la cobertura del código nuevo puede variar.

El resultado aparece en `http://localhost:19000/dashboard?id=securetex`.

## Cobertura

### Cómo se mide

1. **Unitarias.** `pnpm --dir backend test:coverage` ejecuta `test/unit` con vitest y deja `coverage/coverage-final.json`.
2. **Casos de abuso.** En el paso «Todos los casos de abuso contra servicios reales» la API arranca con `tools/ci/coverage.compose.yml`: la misma imagen, con `NODE_V8_COVERAGE` solo para el proceso del servidor (no para las sondas de salud ni para los scripts lanzados con `docker compose exec`). Entre suites la API se reinicia con SIGTERM. V8 solo escribe la cobertura si el proceso sale por sí mismo, y Node es el PID 1 del contenedor, que ignora la señal que Nest se reenvía al cerrar: si el proceso no termina solo, Docker lo mata con SIGKILL a los 10 s y la cobertura se pierde (en la prueba local, sin el manejador, la parada final acabó así). Por eso `tools/ci/coverage/flush-on-signal.cjs`, precargado con `--require`, la vuelca con `v8.takeCoverage()` en cuanto llega la señal y sale cuando Nest ha cerrado. Al acabar se para la API y los pasos siguientes vuelven a la API sin cobertura. La imagen de producción no cambia.
3. **Conversión y unión.** `tools/ci/coverage/api-coverage.mjs` copia el `dist` de la imagen que se ejecutó y mapea los volcados a `src` con los source maps de tsc (`sourceMap` ya está activo en `tsconfig.json`). Convierte con `ast-v8-to-istanbul`, el mismo conversor de `@vitest/coverage-v8`, e ignora lo que añade tsc al compilar a CommonJS (los `require` de los imports, `exports.X = X`, los `__decorate` y la fábrica `_OPENAPI_METADATA_FACTORY` del plugin de Swagger), igual que vitest ignora sus equivalentes de Vite: si no, cargar un módulo «cubriría» sus imports y sus decoradores. Después suma los dos orígenes emparejando por línea, porque esbuild y tsc no dan las mismas columnas al mapear de vuelta a `src`.
4. **Publicación.** El job publica el artefacto `cobertura-api-<sha>` (`lcov-sonar.info`, `lcov-unitarias.info`, `lcov-abuso.info` y `cobertura.json`) y deja la tabla de los tres orígenes en el resumen de la ejecución. `<sha>` es el commit que se tiene en local: el último de la rama en un PR y el ejecutado en los demás casos. En un PR, CI mide la fusión de prueba con la rama base, que coincide con ese commit cuando la rama está al día.

### Qué mide cada número

| Número | Qué mide |
|---|---|
| Unitarias | Las líneas de `backend/apps/api/src` que ejecutan las pruebas de `test/unit`, en proceso y sin servicios externos. |
| Casos de abuso | Las líneas que ejecuta el servidor de la API de la pila de CI mientras corren las suites de `test/security` contra PostgreSQL, el sandbox de compilación y Mailpit reales, arranque incluido. |
| Unión | Una línea cuenta como cubierta si la ejecuta cualquiera de los dos. Es `lcov-sonar.info`, lo que lee SonarQube. |
| Coverage de SonarQube | (líneas cubiertas + condiciones cubiertas) / (líneas + condiciones) de la unión, sin lo que excluye `sonar.coverage.exclusions`. Por eso no coincide con el porcentaje de líneas. |

Cubierta quiere decir ejecutada, no comprobada. Al arrancar, el servidor ejecuta los módulos, las clases y los constructores aunque ninguna prueba los verifique, igual que las unitarias ejecutan lo que importan. Los casos de abuso comprueban códigos de estado, rechazos y efectos en la base de datos, no cada línea que recorren.

Fuera del número quedan el frontend (lo prueba el E2E de navegadores, que no mide cobertura), el sandbox y su controlador, `infra/` y los scripts de operación de la API (`src/scripts`: semillas y contrato), que no se ejecutan en ninguna de las dos mediciones. `src/main.ts` ya no se excluye: el servidor medido lo ejecuta.

Las dos transformaciones no son idénticas. Tras emparejar, las líneas coinciden exactamente; quedan 7 ramas y 3 sentencias que solo existen en un origen (un ternario encadenado y un `else if` que esbuild y tsc sitúan en líneas contiguas). Esas pocas cuentan una vez en cada origen, así que como mucho bajan un poco el porcentaje de ramas; nunca lo suben.

### Medición

CI del PR #24 (ejecución 46705154755, develop `63a4ec2` con esta rama): 158 pruebas unitarias y las 11 suites de `test/security`, con 101 pruebas y ninguna omitida. Hay dos volcados por proceso de la API, uno al recibir la señal y otro al terminar Nest. Porcentajes sobre todo `backend/apps/api/src`, tomados de `cobertura.json`:

| Origen | Líneas | Sentencias | Ramas | Funciones |
|---|---|---|---|---|
| Unitarias | 20,1 % (551/2736) | 20,3 % (654/3225) | 24,0 % (395/1647) | 18,9 % (136/720) |
| Casos de abuso | 72,7 % (1990/2736) | 67,8 % (2187/3228) | 59,9 % (990/1654) | 75,8 % (546/720) |
| Unión | 75,5 % (2067/2736) | 71,8 % (2318/3228) | 67,6 % (1118/1654) | 77,6 % (559/720) |

SonarQube sobre ese mismo código, sin `src/scripts`:

| Medida | Solo unitarias | Unión |
|---|---|---|
| Coverage | 22,1 % | 75,3 % |
| Líneas | 20,6 % | 78,7 % (2138/2717) |
| Condiciones | 24,7 % | 69,7 % (1118/1605) |
| Coverage del código nuevo | menos del 80 % | 91,4 % |
| Quality gate | Suspendido | Aprobado |

Con solo las unitarias, el gate suspende por la cobertura del código nuevo (umbral del 80 %), porque buena parte de lo añadido desde el primer análisis, como los enlaces de compartición, se prueba con casos de abuso. Las otras dos condiciones (duplicación e incidencias nuevas) no dependen del lcov y son 0 en los dos análisis. `src/main.ts`, que ahora se mide, aporta 13 líneas y 6 condiciones; sin él la cifra seguiría en 75,3 %.

En la primera prueba, una fusión directa con `istanbul-lib-coverage` daba un 83 % de líneas. Contaba 515 líneas de imports, exports y decoradores que vitest no considera ejecutables y casi duplicaba ramas y funciones. Esa cifra estaba inflada y se descartó.

## Resultado

| Medida | Primer análisis (`fa68530`) | Tras las correcciones | Con los casos de abuso |
|---|---|---|---|
| Quality gate | Aprobado | Aprobado | Aprobado |
| Bugs · fiabilidad | 10 · D | 0 · A | 0 · A |
| Vulnerabilidades · seguridad | 17 · D | 0 · A | 0 · A |
| Code smells · mantenibilidad | 10 · A | 0 · A | 0 · A |
| Security hotspots pendientes | 0 | 0 | 0 |
| Duplicación | 0,0 % | 0,0 % | 0,0 % |
| Cobertura | 18,7 % (unitarias) | 19,4 % (unitarias) | 75,3 % (unión) |

El quality gate de un primer análisis solo evalúa código nuevo, así que se revisaron todas las incidencias del código completo, no solo el gate.

Los dos primeros análisis solo contaban la cobertura de las pruebas unitarias del backend. El tercero, ya con los enlaces de compartición, lee la unión con los casos de abuso (ver [Medición](#medicion)).

## Correcciones

| Hallazgo | Corrección |
|---|---|
| S6324 · caracteres de control en `sessions.ts` | Las comprobaciones de `account_locked` y `account_unavailable` contenían retrocesos (0x08) en lugar de `\b` y nunca coincidían. Un rechazo del trigger `sessions_account_guard` devolvía 500 en vez de 429 o 401. Ahora se usa `includes()`. |
| S8786 · expresiones con retroceso cuadrático (ReDoS) | Correo en `values.ts` y `check-mail.py` con etiquetas de dominio sin puntos; `parseBib` cuenta llaves en lugar de usar `[\s\S]*?\n\s*\}`; los recortes de nombres subidos y del relleno base64url son bucles lineales. |
| S4036 · `PATH` en el controlador del sandbox | `spawn('/usr/bin/ssh', …)` con ruta absoluta. |
| S9383 · promesas sin esperar en `mailbox.test.mjs` | `await test(…)`. |
| S2871 · `sort()` sin comparador | Comparador explícito. En `audit-log.ts` conserva el orden por unidades de código del que depende el hash de la cadena de auditoría. |
| S7773 | `Number.parseInt`. |

## Excepciones revisadas

Se marcan en la misma línea con `NOSONAR` y su motivo, o en `sonar-project.properties` cuando el analizador no admite el comentario. No se desactivan reglas.

| Regla | Dónde | Motivo |
|---|---|---|
| S4790 · SHA-1 | `breached-passwords.ts` | El k-anonimato de Pwned Passwords exige SHA-1; solo se envían 5 caracteres del hash y no se guarda. |
| S5542 · AES-CBC | `field-cipher.ts` | Encrypt-then-MAC con HMAC-SHA-256 verificado en tiempo constante antes de descifrar: sin oráculo de relleno (14-Criptografia-Multicapa §6.3). |
| S2068 · contraseña en código | `i18n/es/auth.ts`, `account.ts` | Son etiquetas de la interfaz («Contraseña»). |
| S5443 · directorios públicos | Controlador y worker del sandbox | `/tmp` es un tmpfs privado de cada contenedor (`mode=0700` en el controlador, raíz de solo lectura); los archivos se crean con `wx` y 0600. |
| S5443 · `/dev/shm` | `provision-sandbox.py` (en `sonar-project.properties`) | Directorio 0700 con nombre aleatorio y umask 077: la clave del sandbox nunca toca el disco. |
| S4830 · TLS | `check-mail.py`, `configure-resend.py` | El contexto verifica certificado y nombre (`CERT_REQUIRED` y `check_hostname`), ahora de forma explícita. |
| S6845 · `tabIndex` | Botón de proveedor deshabilitado y distintivo de PDF firmado | Contenedores enfocables para que la explicación del tooltip llegue también por teclado. |
| S9379 · `autoFocus` | Código del segundo factor | El foco pasa al código justo después de pedirlo. |
