# Revisión con OWASP ZAP

La revisión conserva los hallazgos originales, incluidos los informativos. Un informe vacío no equivale a una aplicación segura: las reglas de ZAP también describen la autenticación, las sesiones y las distintas políticas de caché.

## Alcance

Se ejecutó primero una exploración pasiva de `https://securetex.dayle.dev`. El análisis activo utiliza una copia HTTPS local con base separada, usuarios sintéticos y Mailpit interno. El recorrido registra la portada, las plantillas, el acceso de una cuenta verificada, el editor, una compilación real y el PDF pintado. No genera carga de ataque en Oracle ni envía correos a personas.

El fuzzing excluye los endpoints de autenticación; sus controles se comprueban mediante los 82 casos de abuso de CI. El escáner conserva una sesión válida mediante renovaciones reales. Los límites del análisis y el estado de cada regla se registran: una regla pendiente o un navegador que no arranca impiden considerar terminada la pasada.

La imagen oficial es ZAP **2.17.0**, digest `sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af`, con reglas estables y beta. Las versiones de los complementos figuran en el [resultado medido](security/zap/revision-local.json). Los informes HTML/JSON originales se conservan fuera de Git porque pueden contener cookies y evidencias. El JSON público conserva los 13 tipos y las instancias representativas exportadas por el informe; omite evidencias, cuerpos, cookies, queries e identificadores. No contiene todas las alertas de la API.

La pasada sobre `a6b81c9` terminó con **20 115 peticiones activas**, **398 eventos de alerta** y estos **13 tipos**: uno alto, dos medios, uno bajo y nueve informativos. Son cifras brutas, anteriores a las correcciones de `d2ab64f`; los eventos del escáner y los tipos deduplicados son métricas distintas. No se presenta como un resultado sin alertas.

De las **75 reglas**, **68 terminaron** y **7 quedaron omitidas**: DOM XSS, User Agent Fuzzer y Backup File Disclosure agotaron el minuto por regla; Log4Shell y Text4Shell necesitaban OAST; Active Script no tenía scripts y enumeración de usuarios quedó fuera del fuzzing de autenticación. La revisión automática rechazó activar un proveedor OAST externo por la salida de datos a un tercero no autorizada. Se mantuvo desactivado. El estado global `FINISHED` no acredita la ejecución de esas siete reglas ni una pasada completa de la revisión corregida.

## Correcciones

La exploración pasiva inicial encontró cinco tipos de nivel bajo y cuatro informativos. Las cabeceras del middleware no alcanzaban los recursos estáticos ni algunas redirecciones. El análisis autenticado identificó además dos 404 HTML sin CSP y la respuesta de apertura del WebSocket sin HSTS.

| Hallazgo | Corrección comprobable |
|---|---|
| COEP ausente en HTML; CORP, permisos, HSTS y `nosniff` ausentes en estáticos | Cabeceras comunes en `next.config.ts`, que también cubren recursos y redirecciones |
| Tipo de contenido ausente en la redirección privada | `text/plain; charset=utf-8` en esa respuesta |
| CSP ausente en los 404 de `/api/v1` y `/_next/static` | CSP de reserva para respuestas excluidas del middleware |
| HSTS ausente en la actualización del WebSocket | Cabecera en el gateway, incluida la respuesta 101 |
| Regla 43, inclusión de archivos en el optimizador de imágenes | No se reprodujo divulgación de código: `/image` y una ruta aleatoria devolvieron el mismo error 400. Se redujo además la entrada del optimizador a `/landing/**`, sin queries ni imágenes remotas; la prueba de navegador comprueba el rechazo de una ruta de API. |
| 90028-1, anuncio de DELETE en OPTIONS | Next.js generaba `Allow: DELETE` para todas las rutas del BFF. OPTIONS ahora llega a la API y responde según la ruta real; se comprueba 404/405 sin ese anuncio genérico. Se conservan las operaciones DELETE autorizadas de la aplicación. |

La reserva permite los scripts propios que importa el worker de PDF.js; mantiene bloqueados scripts en línea y `eval`. Las páginas conservan su nonce. Se volvió a comprobar el renderizado real y la descarga del PDF, además de la colaboración entre Chromium y Firefox. Se conservan el cifrado, los permisos, las cookies de sesión y la caché pública de recursos.

## Observaciones revisadas

### Banderas informativas de caché y tecnologías

| Observación de ZAP | Evidencia comprobada |
|---|---|
| 10050-2 · Recuperado de la caché | `/_next/static/chunks/webpack-f8c86550e830932b.js` es el runtime público de Webpack. Respondió `200`, `CF-Cache-Status: HIT` y `Cache-Control: public, max-age=31536000, immutable`, sin `Set-Cookie`. La API respondió `401` con `Cache-Control: no-store` y sin `Age` a una petición sin sesión a `/api/v1/projects`. [Regla 10050-2](https://www.zaproxy.org/docs/alerts/10050-2/). |
| 10004 · C3.js | Falso positivo. El patrón `scriptSrc` del complemento coincide con el sufijo `c3.js` del archivo generado `page-4a68e7a19d49e6c3.js` en `/plantillas/tesis-uta`. El recurso es un módulo de Webpack y C3.js no figura en las dependencias fijadas del frontend. [Detección de tecnologías](https://www.zaproxy.org/docs/desktop/addons/technology-detection/). |
| 10004 · Cloudflare, Browser Insights, HSTS y HTTP/3 | La respuesta pública anuncia Cloudflare y HTTP/3 mediante `CF-Ray` y `Alt-Svc`. La portada incluye el script de métricas de Cloudflare y `/robots.txt` envía HSTS. |
| 10004 · Lucide, Radix UI, Tailwind CSS y Priority Hints | Las tres bibliotecas figuran en el manifiesto del frontend. El HTML público incluye `fetchpriority`, el atributo que detecta Priority Hints. |

Para exportar un informe de las alertas que requieren revisión, abre **Informe → Generar informe → Filtro** y desmarca **Informativo** en los niveles de riesgo. El filtro se aplica a la exportación y la sesión de ZAP conserva las observaciones originales. [Generación de informes de ZAP](https://www.zaproxy.org/docs/desktop/addons/report-generation/).

### Cabeceras en la protección de correo de Cloudflare

Una comprobación de producción del 30 de noviembre de 2026 confirmó CSP, `X-Content-Type-Options: nosniff` y HSTS en `/`, `/entrar`, `/privacidad`, `/terminos`, `/health` e `/icon.svg`. Las tres alertas de esta revisión aparecieron en respuestas del proveedor, que gestiona y sirve `/cdn-cgi/`. [Documentación del endpoint de Cloudflare](https://developers.cloudflare.com/fundamentals/reference/cdn-cgi-endpoint/).

| Regla de ZAP | Recurso | Respuesta observada |
|---|---|---|
| 10038-1 · CSP ausente | `/cdn-cgi/l/email-protection` | 404 HTML sin CSP, con una referencia condicional al CSS de errores |
| 10021 · `nosniff` ausente | `/cdn-cgi/styles/cf.errors.ie.css` | 200 CSS sin `X-Content-Type-Options` |
| 10035-1 · HSTS ausente | `/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js` | 200 JavaScript sin HSTS |

Cloudflare reescribía el enlace de soporte en las páginas legales e insertaba el decodificador sin el nonce de su CSP. El ajuste muestra el enlace `mailto:` cuando se activa React en el navegador. Si JavaScript está deshabilitado, el correo se puede copiar desde un campo de solo lectura. La CSP con nonce y los controles de Cloudflare siguen activos. [Documentación de ofuscación de correo](https://developers.cloudflare.com/waf/tools/scrape-shield/email-address-obfuscation/).

Para verificar el despliegue, abre `/privacidad` y `/terminos` en una sesión nueva de ZAP y revisa pasivamente el HTML y las solicitudes. Comprueba que el correo sigue disponible como enlace y que el HTML legal dejó de referenciar `/cdn-cgi/l/email-protection` y `email-decode.min.js`. Las peticiones directas a esas URL pueden seguir generando alertas del proveedor. Conserva esas observaciones si el informe abarca la infraestructura pública completa.

Después de publicar `1ba0fb6` se recorrieron pasivamente ocho rutas públicas por HTTPS, sin ataques activos ni sesión de cuenta. La [pasada de producción](security/zap/revision-produccion-pasiva.json) conserva **230 instancias** de la API de alertas y **12 tipos**: cero altos, uno medio, cinco bajos y seis informativos. Todos los medios y bajos de esta pasada corresponden a respuestas `/cdn-cgi/` de Cloudflare; los recursos de la aplicación solo generaron informativos. Esto no sustituye la pasada activa local ni acredita cero alertas.

El medio 10098 identifica `Access-Control-Allow-Origin: *` en el JavaScript público del desafío de Cloudflare. Los bajos describen `cf_clearance` con SameSite=None, cabeceras de recursos del desafío y números interpretados como fechas; no son respuestas privadas de SecureTex. Se conservan también sus observaciones de alcance de cookie y sesión. La [documentación de Cloudflare](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/) confirma que inyecta esos recursos y emite esa cookie. Se mantiene la protección del proveedor y se omiten los identificadores efímeros de sus desafíos al publicar las rutas.

### HTML sin transformar por Cloudflare

El gateway añade `no-transform` al `Cache-Control` de las respuestas HTML y conserva las demás directivas. Según la [documentación de Cloudflare](https://developers.cloudflare.com/cache/concepts/cache-control/), con esa directiva no se inyecta el script de JavaScript Detections. Tampoco se modifica el cuerpo, de modo que no hay beacon automático de Web Analytics ni reescritura del correo. Las páginas públicas dejan de cargar recursos `/cdn-cgi/`, que eran el origen de todas las alertas medias y bajas de la pasada de producción. Las respuestas que no son HTML conservan su `Cache-Control` sin cambios.

En el plan gratuito, JavaScript Detections solo aporta señales: [según Cloudflare](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/), aplicar su resultado requiere reglas de Bot Management. Bot Fight Mode y la CSP con nonce siguen activos. Next.js comprime el HTML en el origen, porque Cloudflare no lo recomprime con `no-transform`.

La primera prueba de PDF tras desplegar detectó un worker conservado por Cloudflare con cabeceras antiguas. Se renovó la caché de 128 URL exactas de recursos de SecureTex, sin purgar el resto de `dayle.dev`. Después se comprobó la nueva revisión y se repitieron renderizado, colaboración, compilación y descarga reales en escritorio y móvil.

| Regla | Interpretación y evidencia |
|---|---|
| 43 · Source Code Disclosure, alto | La evidencia de ZAP es una comparación heurística de respuestas del parámetro `url`, no código fuente recuperado. La reproducción directa no confirmó la divulgación. Se conserva su severidad original y se registra el endurecimiento; no se declara resuelto mediante otra pasada completa de ZAP. |
| 40025-2 · Proxy Disclosure, medio | Detecta componentes proxy por diferencias ante TRACE, TRACK y OPTIONS. La aplicación usa nginx y un BFF de forma deliberada. No se acreditó un proxy abierto, reflexión de credenciales ni omisión de autorización. Se mantiene la observación y su riesgo de identificación de infraestructura. |
| 10010 · Cookie sin HttpOnly | Se refería a `__Host-stx_csrf`, que el cliente leía para enviar `X-CSRF-Token`. **Corregido:** esa cookie se retiró. El token es un HMAC de la semilla aleatoria de la sesión, se obtiene con `GET /api/v1/auth/csrf` y el cliente lo guarda solo en memoria. Ahora todas las cookies son HttpOnly. |
| 90027 · Cookie Slack | El arnés de sesión reemplazaba la cabecera Cookie para mantener el acceso durante el fuzzing; interfiere con una regla que intenta quitar cookies. Una prueba directa sin ZAP confirmó acceso válido 200, cookie de acceso alterada 401 y CSRF incorrecto o ausente 403/403. Esta prueba local adicional no equivale a repetir la regla completa. |
| 10015 · Revisar caché | La evidencia de las respuestas privadas es `no-store`, establecido por la API. Se conserva y se comprueba; la observación no acredita que se estén almacenando documentos. |
| 10049-1, 10049-2 y 10049-3 | Clasifican contenido no almacenable, almacenable que requiere revalidación y contenido cacheable. Los archivos públicos y los datos privados requieren políticas distintas. |
| 10109 · Aplicación web moderna | Identifica una interfaz que ejecuta JavaScript. |
| 10111 y 10112 · Autenticación y sesión identificadas | Identifican el acceso y las cookies; no describen por sí solas una vulnerabilidad. |
| 10104 · User Agent Fuzzer | Registra variaciones según el agente de usuario; por sí sola no demuestra una omisión de permisos. La regla agotó su plazo en esta pasada. |

El conteo bruto y los estados de ejecución se publican tal como se midieron en el JSON. La alerta de la cookie CSRF se resolvió retirando la cookie; no se eliminó del informe ni se desactivó la regla para conseguir un cero visual.

Referencias: [clasificación de caché en ZAP](https://www.zaproxy.org/docs/alerts/10049/), [revisión de caché](https://www.zaproxy.org/docs/alerts/10015/), [cookie HttpOnly](https://www.zaproxy.org/docs/alerts/10010/), [prevención CSRF de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [cookies implementadas](https://github.com/SecurTex-Devs/securetex/blob/a6b81c9ab961b5f2c9eb063ec1a1af08128d6f65/backend/apps/api/src/presentation/http/cookies.ts).

Reglas activas revisadas: [inclusión de archivos](https://www.zaproxy.org/docs/alerts/43/), [identificación de proxies](https://www.zaproxy.org/docs/alerts/40025-2/) y [Cookie Slack](https://www.zaproxy.org/docs/alerts/90027/).

## Segunda revisión: 30 de noviembre de 2026

### Pasada activa local

Contra una copia local aislada (proyecto Docker propio, base nueva, claves de prueba) de la rama `sec/endurece-hallazgos-zap`. ZAP 2.17.1 con reglas estables y beta. Sesión real de un usuario sintético sin privilegios de administración, renovada con `/auth/refresh`. Se recorrió la web y se importó el contrato OpenAPI completo: 39 rutas, sin las de autenticación (cubiertas por los casos de abuso de CI), la gestión de sesiones ni las operaciones DELETE. El proxy bloqueó logout y refresh para que el escáner no cerrara su sesión.

| Pasada | Peticiones activas | Alto | Medio | Bajo | Informativo |
|---|---|---|---|---|---|
| Antes de corregir (`fa68530`) | 43 484 | 1 | 1 | 1 | 6 |
| Con las correcciones | 45 399 | 0 | 0 | 0 | 6 |

Reglas: 72 de 76 completas. DOM XSS agotó su plazo; Log4Shell y Text4Shell necesitan un servicio OAST externo, que no se autoriza. La enumeración de usuarios queda fuera porque la autenticación no entra en el fuzzing.

| Regla | Evidencia | Corrección |
|---|---|---|
| 43 · Source Code Disclosure, alto | `/_next/image` respondía `"url" parameter is not allowed` o `is invalid` según el motivo: 70 % de parecido, por debajo del umbral. No había código en la respuesta. | El middleware valida `url`, `w` y `q` y responde siempre `400 Imagen no disponible.` |
| 40038 · Bypassing 403, medio | `GET /` con `X-Original-URL: /api/v1/admin/audit` devolvía la portada (200). Ninguna capa honra la cabecera. | `X-Original-URL` y `X-Rewrite-URL` se rechazan con 400. |
| 2 · Private IP Disclosure, bajo | `/api/v1/me/activity` mostraba `172.20.0.0/24`, la red de Docker local. | `anonymizeIp` guarda «red interna» para direcciones privadas, de bucle y de enlace local. |

Las informativas restantes describen la aplicación (tecnologías, caché, sesión) y la tolerancia a variaciones de agente de usuario y de cookies; no son vulnerabilidades.

### Pasada pasiva de producción

Con el gateway que entrega el HTML con `no-transform`, Cloudflare ya no inyecta recursos `/cdn-cgi/`, y la cookie CSRF legible ya no existe. La pasada pasiva de producción quedó en 0 altas, 0 medias, 1 baja y 5 informativas. La baja (10096, marcas de tiempo) estaba en las cabeceras `Content-Security-Policy-Report-Only` y `Reporting-Endpoints` que añadía el monitor de scripts de Cloudflare (Client-side security) a una muestra de visitas. Se desactivó en la zona: en 60 visitas de navegador posteriores no apareció ninguna. La CSP con nonce de la aplicación sigue siendo el control efectivo frente a scripts inyectados.
