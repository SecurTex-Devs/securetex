# Análisis con SonarQube

El análisis estático usa SonarQube Community con la configuración versionada en `sonar-project.properties`. Cubre la API, el sandbox de compilación y su controlador, el frontend, los scripts de operación de `infra/`, las utilidades de CI y los workflows. Los tests del backend se analizan como tests.

## Cómo repetirlo

```bash
docker run -d --name sonar -p 127.0.0.1:9000:9000 -e SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true sonarqube:community
# Cobertura de las pruebas unitarias del backend, con rutas relativas a la raíz del repositorio
(cd backend/apps/api && pnpm exec vitest run --coverage --coverage.reporter=lcov)
sed 's#^SF:src/#SF:backend/apps/api/src/#' backend/apps/api/coverage/lcov.info > backend/apps/api/coverage/lcov-sonar.info
docker run --rm -e SONAR_HOST_URL=http://host.docker.internal:9000 -e SONAR_TOKEN=<token> -v "$PWD:/usr/src" \
  sonarsource/sonar-scanner-cli -Dsonar.qualitygate.wait=true
```

La primera vez hay que cambiar la contraseña inicial de `admin` y generar un token de análisis. El servidor queda en `127.0.0.1` y no se publica.

## Resultado

| Medida | Primer análisis (`fa68530`) | Tras las correcciones |
|---|---|---|
| Quality gate | Aprobado | Aprobado |
| Bugs · fiabilidad | 10 · D | 0 · A |
| Vulnerabilidades · seguridad | 17 · D | 0 · A |
| Code smells · mantenibilidad | 10 · A | 0 · A |
| Security hotspots pendientes | 0 | 0 |
| Duplicación | 0,0 % | 0,0 % |
| Cobertura de unitarias del backend | 18,7 % | 19,4 % |

El quality gate de un primer análisis solo evalúa código nuevo, así que se revisaron todas las incidencias del código completo, no solo el gate.

La cobertura mide únicamente las pruebas unitarias del backend. El comportamiento de la API se prueba con los casos de abuso contra servicios reales y el frontend con el E2E de navegadores; ninguno genera `lcov`. Por eso `sonar.coverage.exclusions` deja fuera el frontend, la infraestructura y el sandbox.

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
