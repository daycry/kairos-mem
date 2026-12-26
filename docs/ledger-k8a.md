# Kairos · Evidencia de K8-a en daycry/kairos-mem

Fases 8 y 9 del ledger de Kairos en `feat/oauth-k8a`. Corte del 2026-12-21 en `main` y `origin/main`, ambos en `da92a9f`. Historial consultado con `git log --first-parent main` y `git log --all`. Los SHA de las listas de commits pertenecen a este repositorio.

El usuario confirma la CI verde en los seis entornos de `da92a9f`. También confirma el resultado de `npm test` citado en cada tarea. Hubo 592 pruebas generales, 6 omitidas por plataforma y 1300 de privacidad. Ambos bloques dieron `fail 0`. Aquí se ejecutaron las comprobaciones puntuales indicadas abajo.

«Completada» indica que se cumplen los criterios o que una decisión documentada los ha sustituido. El tag de T-27 requiere autorización aparte.

### Verificación local posterior a `da92a9f`

- En Windows con Node 23.8, el sandbox impidió que `npm test` creara los procesos de prueba. Se contaron los ficheros por separado con `node --test --experimental-test-isolation=none`. Para `kairos-it-stack.test.mjs` se usó `node` directamente porque su prueba de señales interrumpe el ejecutor sin aislamiento.
- Antes de los cambios se contaron 598 pruebas generales, 5 omitidas y 593 ejecutadas (343 pases y 250 fallos en el entorno restringido). El recuento local no acredita una suite general verde. Las dos pruebas nuevas elevan el recuento a 595 ejecutadas. El mínimo general es 580 al restar 10 y redondear hacia abajo a la decena. Pasaron las 1300 pruebas de privacidad.
- Pasaron las 11 pruebas de manifiestos y del ejecutor. En `doctor` pasaron 2 de 8 con el entorno real. Las otras 6 quedaron bloqueadas al lanzar la CLI o consultar los permisos de Windows. La prueba del reloj pasó por separado con un almacén simulado temporal. La CI verde citada arriba corresponde a la revisión anterior.

## T-26 — Importar `client/` con su historia (`git filter-repo`)

**Estado:** completada.

**Commits:** `0155155`, `94e156c`, `a042f45`, `e2a8f32`, `05b9eaf`, `beffed0`, `cbadf00`.

**Criterios:**

- `0155155` adaptó el Dockerfile y las pruebas al uso de `client/`. El merge `e2a8f32` identifica `client/`, `packages/kairos-cli/` y `docs/release-cli.md`. Cita el origen `daycry/kairos@a86e61e95342adc705211484ca3b8c15e8f5b06c`.
- `git rev-list --count 94e156c` dio 119. `a042f45` trasladó el cliente a `legacy/0.4/` antes del merge. `05b9eaf` adaptó sus pruebas.
- `beffed0` fijó `* -text` en `.gitattributes`. `cbadf00` creó el paquete `@daycry/kairos-mem` en `package.json`.
- `gitleaks detect --log-opts=--all` tuvo coincidencias. Solo eran fixtures sintéticos. Lo confirman el usuario, `e2a8f32` y el apartado F1 de `docs/plan-extraccion.md`.
- `git ls-files --eol` dio hoy 156 LF y 33 CRLF en el índice completo. F1 registra 49 LF, 7 CRLF y 6 binarios. `git rev-parse 94e156c^{tree} e2a8f32:legacy/0.4` dio dos veces `545db05cece193d2641468e2083ad11f43f68c20`. El traslado conservó los bytes.
- `npm test` dio `fail 0` en `da92a9f`. F1 documenta además 934 pruebas de 0.4 con `npm run test:legacy`.
- El merge y el plan F1 registran que `git filter-repo` se ejecutó en una copia desechable del monorepo. El clon de trabajo quedó fuera.
- `git branch -avv` muestra `origin/main` en `da92a9f`. El historial local no identifica al orquestador que hizo el push.

**Límites declarados:** La comparación directa cubre el árbol filtrado y el importado. El reparto de origen procede del registro de F1. Queda sin acreditar la autoría del push.

**Changelog:** Se incorporó el cliente 0.4.2 con sus 119 commits y su procedencia.

## T-27 — Contratos vendorizados y CI básica de `kairos-mem`

**Estado:** parcial.

**Commits:** `cbadf00`, `05b9eaf`, `69df901`, `68fcbe1`, `9db431c`, `a3c7641`, `a81fcd1`, `da92a9f`.

**Criterios:**

- F1 se desbloqueó tras el cierre de acceso en Kairos. `05b9eaf:vendor/kairos/SOURCE.json` fija SHA y SHA-256 por fichero. El mapa de escrituras procede de `a86e61e`. Permisos, redacción y límites proceden de `1acb780`.
- La copia de §2.3 fue gradual. `68fcbe1` incorporó esquemas y ejemplos. `9db431c` retiró `limit-messages.json` con el cliente antiguo. `da92a9f` incorporó `kairos-it.py` y actualizó `kairos-mcp.json`.
- `.github/workflows/ci.yml` fija las acciones por SHA. Cruza Ubuntu, Windows y macOS con Node 20.12 y 22. El usuario confirma los seis resultados verdes.
- `npm run vendor:check` ejecutó `node scripts/vendor-kairos.mjs --check` con código 0. La función compartida con `tests/manifests.test.mjs` verificó los 37 archivos, el inventario completo, los commits y cada SHA-256. Las pruebas rechazan archivos adicionales y bytes alterados.
- `npm test` dio `fail 0` en `da92a9f`.
- `npm run release:check` terminó con código 0. El job `release-check` invoca el mismo script. Comprueba el contenido del paquete, lo instala sin conexión con caché vacía y verifica el contrato `1` y la versión `1.0.0` del ejecutable instalado.
- `git grep -F '../../docs/contracts/' -- tests` no encontró coincidencias. Tampoco en las pruebas de `05b9eaf`, incluidas las de 0.4. `tests/redaction.test.mjs` y `tests/privacy/corpus.test.mjs` leen `vendor/kairos/redaction-cases.json`.
- El único tag observado en el corte fue `v0.4.2`. Esta revisión no crea tags.
- `.github/workflows/release.yml` exige ejecución manual y excluye las versiones preliminares de `npm publish`. No consta publicación en npm. No se consultó el registro.

**Límites declarados:** El tag `kairos-mem--v1.0.0-alpha.1` queda pendiente del OK del usuario. La comprobación de integridad cubre el inventario de `SOURCE.json`. Quedan pendientes de §2.3 del [plan de extracción](plan-extraccion.md) el OpenAPI (`memory-platform.openapi.json`), `privacy-budget-cases.json` y el contrato OAuth de CA-48 (`kairos-oauth-clients.md`). §2.4 no los excluye. Según el apartado «Job `kairos-it`» del plan, el digest de imagen se incorporará con `vendor/kairos/kairos-it.json` cuando Kairos publique la pila de la release.

**Changelog:** Se fijaron los contratos utilizados por las pruebas y se activó la matriz de seis entornos.

## T-28 — Revisión y cierre de fase

**Estado:** completada.

**Commits:** `e2a8f32`, `05b9eaf`, `69df901`, `f8c8eb2`.

**Criterios:**

- `e2a8f32` y F1 de `docs/plan-extraccion.md` registran la revisión de secretos, los fines de línea y el SHA de origen. T-26 recoge la comparación de árboles.
- `npm test` dio `fail 0` en `da92a9f`.
- Lectura de `docs/review-k8a.md` en `da92a9f`. La revisión conjunta de T-33 recoge correcciones y pruebas. No enumera Critical ni Important abiertos.
- El usuario confirma las suites verdes en seis entornos. `scripts/test.mjs` exige 580 pruebas generales y 1300 de privacidad. Tras una ejecución correcta cuenta los pases de TAP, excluye omisiones y TODO, y muestra el mínimo y el recuento real si faltan pruebas.

**Límites declarados:** La revisión es conjunta con T-33. No consta un parte de horas de la fase 8.

**Changelog:** Se documentaron la procedencia del cliente, la conservación de sus bytes y el resultado del análisis de secretos.

## T-29 — Retirar lo que no entra en 1.0 y almacén de tokens por `resource`

**Estado:** completada.

**Commits:** `cbadf00`, `9db431c`, `7cfcc90`, `41937c2`, `f8c8eb2`, `907d640`, `30517c7`.

**Criterios:**

- `9db431c` retiró `legacy/0.4/`. La CLI de `lib/cli.mjs` prescinde del puente stdio, `--key-file`, el instalador por proyecto y las herramientas locales `code_*` de U-1.
- `lib/tokens.mjs` usa `~/.kairos/tokens/<sha256(resource)[:16]>.json`. Aplica `0600` o ACL por SID. `tests/login.test.mjs` cubre S1, S2, el fallo de protección y el administrador integrado de Windows.
- `lib/doctor.mjs` avisa de carpetas sincronizadas. `tests/doctor.test.mjs` comprueba el aviso y el remedio en E1.
- `envCredential` exige `KAIROS_MEM_TOKEN` junto a `KAIROS_MEM_RESOURCE`. `tests/cli.test.mjs` comprueba el rechazo de otro recurso y que `token` no entrega la credencial de CI. El código no exige que el proceso esté en CI.
- `npm test` dio `fail 0` en `da92a9f`.
- `node bin/kairos-mem.mjs mcp` devolvió 64 y `{"error":{"code":"usage","message":"unknown command mcp"}}`.
- `tests/cli.test.mjs` busca un token marcado en stdout y stderr. También provoca una excepción y comprueba la limpieza del error tipado y la traza. `tests/login.test.mjs` comprueba los mensajes de acceso. La salida solicitada de `token` es la excepción deliberada.
- `lib/cli.mjs` carece de comando para guardar una clave manual. `lib/auth/login.mjs` guarda la credencial obtenida por OAuth.
- **Criterio superado por el diseño acordado (§5.3 de `docs/plan-extraccion.md`).** «Ninguna ruta acepta una clave `mp_`» queda sustituido por la entrada de credenciales opacas para CI y procesos sin usuario. Las credenciales de servicio de Kairos (`kind=service`, usadas por su CI y `kairos-it-provision`) son `mp_`. Con `KAIROS_MEM_TOKEN` y `KAIROS_MEM_RESOURCE`, el servidor valida la credencial. El cliente nunca inspecciona el formato ni guarda esa clave.

**Límites declarados:** Ningún comando guarda una clave manual. Solo `login` escribe en el almacén el token OAuth concedido por el servidor.

**Changelog:** Se retiró el cliente antiguo y se protegieron las credenciales OAuth por recurso.

## T-30 — CLI de contrato v1: `version`, `status`, `call`, `token` y errores tipados

**Estado:** completada.

**Commits:** `beffed0`, `0711fb7`, `76a3038`, `cbadf00`, `68b95a6`, `b4484ed`, `7cfcc90`, `f8c8eb2`.

**Criterios:**

- `lib/cli.mjs` implementa los cuatro comandos. `tests/cli.test.mjs` cubre `status --json --root`, el enlace desde subcarpetas y los errores JSON por stdout.
- `contracts/cli/v1/exit-codes.json` fija éxito 0, errores 2 a 8 y `usage` 64. `b4484ed` distingue permisos insuficientes de rechazo.
- `token` devuelve `not_logged_in` (2) sin sesión o con credencial de CI. Tras incorporar OAuth en `7cfcc90`, entrega el token de una sesión válida. `tests/cli.test.mjs` cubre ambos casos y la caducidad (3).
- `npm test` dio `fail 0` en `da92a9f`.
- `node bin/kairos-mem.mjs version --json` devolvió 0 y `{"version":"1.0.0-alpha.0","contract":"1","contracts":{"cli":"1","memory":"1","enricher":"1"}}`. Difiere de `alpha.1`. C5 documenta el mapa adicional.
- `expectOK` y `expectError` de `tests/cli.test.mjs` validan las respuestas v1 contra sus esquemas. `node tests/contract-cli.test.mjs` pasó 21 de 21. Hay ejemplos por esquema y por error. La CI los ejecuta en `test`, sin trabajo separado `contract-cli`.
- `tests/cli.test.mjs` simula `destroy` tras enviar `remember`. Espera `uncertain` (8). El mismo corte en lectura da `transient` (5).

**Límites declarados:** Se comprobó el contrato v1 del repositorio. La versión publicada por el binario sigue en `alpha.0`.

**Changelog:** La CLI ofrece respuestas JSON validadas y distingue una escritura incierta de un fallo de lectura.

## T-31 — `kairos-mem setup`, estado privado y enlace del proyecto

**Estado:** completada.

**Commits:** `a296ccd`, `92d381c`, `3fd338b`, `925992f`, `68fcbe1`, `053d875`, `f8c8eb2`.

**Criterios:**

- `lib/setup.mjs` genera `.kairos/project.json` con esquema, URL, proyecto y preferencias. No añade credenciales. `tests/setup.test.mjs` comprueba la vista previa, `--yes`, la validación y el traslado de datos.
- `lib/register.mjs` configura `<url>/mcp` en Codex y OpenCode. Para Claude Code muestra `claude mcp add --transport http --scope user`. No edita `~/.claude.json`.
- `tests/register.test.mjs` verifica la fusión idempotente, `--replace`, la copia de seguridad y la escritura atómica. Conserva hooks ajenos en Claude Code y Codex. OpenCode carga el plugin npm.
- `npm test` dio `fail 0` en `da92a9f`.
- Las comparaciones exactas de `tests/register.test.mjs` comprueban las entradas MCP y el comando de Claude Code sin `Authorization`. La fusión conserva la configuración ajena.
- `tests/store.test.mjs` enlaza el mismo proyecto a dos URL y exige claves distintas. `lib/journal/paths.mjs` usa esa clave en `<estado>/journal/<partición>/queue`. `lib/journal/outbox.mjs` separa los sobres pendientes.

**Límites declarados:** El alta MCP de Claude Code requiere ejecutar el comando mostrado. OpenCode usa el plugin para los hooks. Como contexto, la fase L de memoria local (L1 a L8) y S3 de sincronización de retorno ampliaron el plan original de Kairos.

**Changelog:** `setup` enlaza el proyecto y separa el estado privado por proyecto y recurso.

## T-32 — Manifiestos de plugin, marketplaces, hooks, `doctor` y skills

**Estado:** completada.

**Commits:** `cbadf00`, `80cb56d`, `92d381c`, `bb2ac31`, `9db431c`, `053d875`, `fe88ba3`, `f8c8eb2`.

**Criterios:**

- `tests/manifests.test.mjs` iguala las versiones de `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` y ambos marketplaces con `package.json`. Los catálogos están en `.claude-plugin/marketplace.json` y `.agents/plugins/marketplace.json`.
- OpenCode usa la exportación npm `opencode/kairos-mem.mjs` y `tests/opencode.test.mjs`. Carece de marketplace propio en este árbol.
- `tests/manifests.test.mjs` comprueba seis eventos en `hooks/hooks.json` y `hooks/codex-hooks.json`. También valida los `SKILL.md` de `kairos-memory` y `kairos-setup`. La CI integra estas pruebas en `test`, sin trabajo independiente `plugin-manifests`.
- `lib/doctor.mjs` avisa cuando quedan 14 días o menos. El modo `--online` consulta `/v1/auth/me` y MCP.
- Cloudflare: sin requisito concreto en el plan (`docs/plan-extraccion.md`).
- `npm test` dio `fail 0` en `da92a9f`.
- `claude plugin validate .` devolvió 0. Reconoció seis hooks y dos skills. Avisó de la falta de icono y de la restricción de `bin/` en claude.ai.
- **Criterio sustituido por decisión del usuario U-5 (2026-12-17).** En lugar de salir enseguida sin `.kairos/project.json`, el hook captura localmente en cualquier repositorio Git. Con `capture: "off"` en el usuario o el proyecto no captura. Lo aplican `lib/settings.mjs` y los hooks. `tests/journal-end.test.mjs` y `tests/journal-prompt.test.mjs` cubren la exclusión y la limpieza.
- `tests/doctor.test.mjs` fija `now` en `2026-01-01T00:00:00Z`. A 14 días exactos exige el aviso y a 14 días y 1 segundo lo descarta. También exige «token caducado: ejecuta `kairos-mem login`» y comprueba que el informe no expone el token.

**Límites declarados:** La captura local procede de la ampliación L (L1 a L8). S3 añadió el diagnóstico de sincronización.

**Changelog:** Se integraron los tres clientes y se añadieron diagnósticos de sesión, instalación y sincronización.

## T-33 — Revisión y cierre de fase

**Estado:** completada.

**Commits:** `41937c2`, `a9db0d8`, `f8c8eb2`, `0fbc5cb`, `907d640`, `30517c7`.

**Criterios:**

- `f8c8eb2` documenta tres revisiones y dos comprobaciones posteriores. `tests/login.test.mjs` cubre el almacén en S1 y S2. `tests/contract-cli.test.mjs` cubre C5 y C13. `tests/cli.test.mjs` comprueba el token marcado en errores y trazas.
- `npm test` dio `fail 0` en `da92a9f`.
- Lectura de `docs/review-k8a.md`. Se corrigieron 1 Critical y 14 Important iniciales. El usuario confirma que no queda ninguno abierto.
- `docs/review-k8a.md` queda con «Abiertos: ninguno». El usuario confirma las pruebas POSIX en Ubuntu y macOS y la ACL real en Windows.
- `scripts/test.mjs` propaga los fallos y exige los mínimos de T-28 (580 y 1300). `tests/test-runner.test.mjs` cubre el umbral exacto, las omisiones, el mensaje de déficit y la ausencia del resumen.

**Límites declarados:** Las 43,5 h de revisión y 0,5 h de cierre son previsiones sin parte de horas verificado.

**Changelog:** Se corrigieron los hallazgos de permisos, contrato y datos locales con pruebas de regresión.

## T-34 — Revisión del diff de K8-a y PR en `kairos-mem` (requiere OK)

**Estado:** completada.

**Commits:** `f8c8eb2` (revisión), `cf50419` (base) y `da92a9f` (punta revisada en este corte).

**Criterios:**

- `git diff --shortstat cf50419..da92a9f` dio 189 ficheros, 30 804 inserciones y 15 eliminaciones. `f8c8eb2` documenta las lentes de seguridad, contrato y datos locales.
- Lectura de `docs/review-k8a.md`. Las tablas relacionan defectos, correcciones y pruebas. El informe indica «Abiertos: ninguno».
- Para `gh pr view --repo daycry/kairos-mem --json state`, el usuario confirma `state: OPEN` en el [PR #1](https://github.com/daycry/kairos-mem/pull/1). La rama de origen es `main`. La base es `review/k8a-base` en `cf50419`. El PR queda abierto y no se fusiona.
- El usuario confirma el cierre de todos los Critical e Important. El OK expreso consta en las notas.
- La apertura del PR no incluye publicación npm ni tag remoto. El flujo de publicación es manual. No se verificaron los registros externos.

**Notas:** El 2026-12-21 el usuario autorizó la apertura con «Sí, abre el PR». Después eligió la «rama base de revisión».

**Límites declarados:** La revisión de `f8c8eb2` precede a `da92a9f`. El informe no desglosa una nueva revisión de todo el diff final frente a CA-72, CA-73, CA-75 y `docs/plan-extraccion.md`. El estado del PR procede del usuario.

**Changelog:** Se abrió el PR #1 autorizado para revisar K8-a sin fusionarlo.

## Resumen

| Tarea | Estado | Commits principales |
|---|---|---|
| T-26 | completada | `94e156c`, `a042f45`, `e2a8f32`, `05b9eaf` |
| T-27 | parcial | `cbadf00`, `05b9eaf`, `a3c7641`, `da92a9f` |
| T-28 | completada | `e2a8f32`, `05b9eaf`, `f8c8eb2` |
| T-29 | completada | `9db431c`, `7cfcc90`, `f8c8eb2`, `30517c7` |
| T-30 | completada | `beffed0`, `cbadf00`, `b4484ed`, `f8c8eb2` |
| T-31 | completada | `3fd338b`, `925992f`, `68fcbe1`, `053d875` |
| T-32 | completada | `cbadf00`, `bb2ac31`, `9db431c`, `053d875` |
| T-33 | completada | `f8c8eb2`, `0fbc5cb`, `30517c7` |
| T-34 | completada | `f8c8eb2`, `cf50419`, `da92a9f` |
