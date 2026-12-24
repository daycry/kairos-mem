# Evidencia de K8-b · T-27 y T-77 a T-82

Estado a 2026-12-24. El ledger lo lleva Kairos: aquí solo está la evidencia. Las revisiones están en [review-k8b.md](review-k8b.md).

Repo `daycry/kairos-mem`. Salvo que se diga otra cosa, la evidencia es de la 1.5.0 publicada: `10525c1` = `main` = `kairos-mem--v1.5.0`.

- **CI de `10525c1`** (run 51532321308): 8 trabajos en verde. `test` en Ubuntu, Windows y macOS × Node 20.12 y 22: 810 pruebas en verde, 0 fallos y 6 omitidas (Windows: 809 y 7), más 1.334 de privacidad, 0 fallos y 0 omitidas. También `release-check` y `kairos-it`.
- **Clientes reales** (run 51532321253): 6 trabajos en verde.
- **Posterior a la 1.5.0, en la rama `ci/1.6`, sin publicar:** `a6be7f0` (prueba de `slow_down`) y `97b259a` (mínimo de las suites). Su CI pasó, igual que la 1.5.0. Las correcciones de la revisión de T-81 van después, en `44044c3` y siguientes.

| Tarea | Estado | Decisión de Kairos (2026-12-24) |
|---|---|---|
| T-27 | Cerrada con alcance reducido | No se vendorizan el OpenAPI, `privacy-budget-cases.json` ni `kairos-oauth-clients.md`, y no hay tag alpha.1 |
| T-77 | Cerrada | Criterios cumplidos |
| T-78 | Cerrada | Criterios cumplidos |
| T-79 | Cerrada como sustituida | El usuario autorizó publicar |
| T-80 | **Abierta** | Kairos la propone al usuario junto con T-102, con el portal nuevo |
| T-81 | **Abierta** | Depende de T-80 |
| T-82 | **Abierta** | Depende de T-81 y de lo que decida el usuario sobre el PR |

## T-27

| Criterio | Estado | Evidencia |
|---|---|---|
| Inventario: digest de imagen | Cumplido | `vendor/kairos/kairos-it.json` y `digests.txt`: cinco imágenes de Kairos por sha256: 0.7.0 en la 1.5.0 (`821e490`) y 0.8.0 en la 1.6.0. `kairos-it-stack.test.mjs` «rejects a mutable image before any command» |
| Inventario: OpenAPI | **No cumplido** | `memory-platform.openapi.json` no está en `vendor/kairos/` |
| Inventario: `privacy-budget-cases.json` | **No cumplido** | No está vendorizado. Además, en `main` de Kairos no está en `docs/contracts/`, sino en `client/tests/` y `server/memory_platform/tests/` |
| Inventario: contrato OAuth | **No cumplido** | `kairos-oauth-clients.md` se cita, pero no está vendorizado |
| Tag `kairos-mem--v1.0.0-alpha.1` | **No cumplido; retirado del alcance** | Nunca se creó. La primera etiqueta es `kairos-mem--v1.0.0` (`9fce5a3`) |

Ninguna prueba de este repositorio lee esos tres ficheros. Por eso Kairos cerró la tarea sin ellos.

Integridad de lo que sí está: `manifests.test.mjs` «the vendored Kairos files match SOURCE.json» y «vendor check rejects unregistered files and changed bytes».

## T-77

Código: `7cfcc90`; correcciones posteriores hasta `10525c1`.

| Criterio | Estado | Evidencia |
|---|---|---|
| Servidor simulado | Cumplido | `login.test.mjs`: «loopback with PKCE: exact /callback, S256, the resource, iss checked…», «a callback with a foreign state is discarded…», «the callback is compared with the issuer as the server writes it», «device flow: shows the code, polls past authorization_pending…», «logout revokes at the server (RFC 7009)…» |
| Imagen de H3 | Cumplido con la 0.7.0 publicada | Job `kairos-it` (159261334897), `tests/login-live.mjs`: `login --device`, `sync with the session`, `login --device, read only: the previous session is closed`, `without write permission the entries wait`, `login with the browser`, `the waiting entry goes up`, `a declined login keeps the session`, `logout` |
| `token` y `status` sin `not_logged_in` | Cumplido | `token`: `login-live.mjs` lo pide tras el login y el servidor lo acepta (200). `status`: «as commands: login --device from the project binding, then status, then logout…» comprueba `logged_in: true` y, tras `logout`, `false` |
| Ningún mensaje contiene el token | Cumplido en lo que se prueba | `cli.test.mjs`: su función `cli()` busca un token marcado en la salida de cada orden que lanza (excepto stdout de `token`, que lo entrega a propósito). `login.test.mjs` «as commands…», para `login`. `sync.test.mjs`, errores de búsqueda |

De la descripción:
- **Aviso a 14 días y «token caducado»:** `doctor.test.mjs` «it warns 14 days before the token expires…».
- **`slow_down`:** el código lo tenía desde `7cfcc90`, pero **ninguna prueba lo cubría en la 1.5.0**. La he añadido hoy (`a6be7f0`): esperas 1, 6, 11 y 11 s. Falla si se quita la regla.

Sustituido: `lib/auth/oauth.mjs` y `device.mjs` son `lib/auth/login.mjs`; `oauth-stub.mjs` es `tests/helpers/fake-kairos.mjs`; `logout.test.mjs` y `token-leak.test.mjs` no existen (sus pruebas están en `login.test.mjs` y `cli.test.mjs`).

No comprobado: un login con cuenta de Google real. En la CI aprueba un usuario sintético por la API del portal, no una persona en la pantalla.

## T-78

| Criterio | Estado | Evidencia |
|---|---|---|
| Nunca Google real ni `knowledge-graphs-*` | Cumplido | `scripts/kairos-it-stack.mjs` usa un cliente de Google ficticio (`123456789012-kairosit…`) y crea el usuario dentro del servidor. La pila sale de `vendor/kairos/kairos-it.json` |
| `up` local solo con OK | Cumplido por mi parte | Esta sesión no ha levantado la pila en local; solo corre en la CI. Es mi registro de trabajo, no hay una prueba automática que lo demuestre |

- `kairos-it.py`: `OK 12 comprobaciones` contra la 0.7.0. Primera pasada real, con la 0.5.0: `ead2de2`, run 50859797786.
- Captura y conciliación con `KAIROS_MEM_TOKEN`: `tests/lifecycle-live.mjs`, 10 pasos, en el mismo job.
- Eventos «golden»: `7db5d86`. `golden-events.test.mjs` «the committed events are what the code generates». Los sha256 de los cuatro JSON coinciden con el `docs/contracts/fixtures/kairos-mem/index.json`. No han cambiado desde entonces.

## T-79

| Criterio | Estado | Evidencia |
|---|---|---|
| Nada publicado | **Ya no se cumple; sustituido por decisión del usuario** | Autorizó publicar. Hay nueve releases en GitHub, de la 1.0.0 (`9fce5a3`, 2026-12-22) a la 1.5.0. **En npm no hay nada**: `npm view @daycry/kairos-mem` responde E404 (2026-12-24) |

- `release:check`: job `release-check` en verde.
- `claude plugin tag --dry-run` → `kairos-mem--v1.0.0`: **no tengo evidencia de esa salida.** Hoy la orden responde que `kairos-mem--v1.5.0` ya existe. Las etiquetas las crea `release.yml` con ese mismo formato.
- **Aprobación de entorno: no cumplida.** `release.yml` usa el entorno `release`, pero GitHub no tiene ninguna regla en él: nada pide aprobación. Lo tiene que configurar el usuario.
- Sustituido: `docs/install.md` es `docs/getting-started.md`; la guía de corte es `docs/upgrade-from-0.4.md`; `docs/release.md` no existe.

## T-80 — abierta

El criterio («un cliente que falla queda como hallazgo con su causa») no se puede dar por cumplido: la aceptación no se ha completado.

| Parte | Estado |
|---|---|
| `kairos-mem` sola, manual | **Empezada, sin terminar.** El 2026-12-21 el usuario la inició en Claude Code con la 1.0.0-alpha.0 en un perfil limpio. Las búsquedas que pegó salían vacías porque faltaba abrir la sesión siguiente. No consta que la acabara |
| Codex y OpenCode, manual | Sin hacer |
| Login de una persona, segunda máquina, `doctor --online` | Sin hacer |
| Con custom-agents: dependencia resuelta y un solo dueño de la captura | Sin comprobar por esta sesión. En su etiqueta `v5.0.2` no he encontrado `kairos-mem` ni en `plugin.json` como dependencia ni en `marketplace.json`; falta que lo confirme custom-agents |
| `docs/acceptance.md` con versión y resultado por cliente | **No.** Solo tiene los pasos |

Evidencia automática que ayuda, pero **no sustituye** a la aceptación:
- `scripts/clients-live.mjs`, run 51532321253: Claude Code 2.1.356, Codex 0.169.0 y OpenCode 2.0.12, en Ubuntu y Windows, perfil vacío y modelo simulado. Instala, captura y entrega el contexto. Sin login de Kairos.
- 2026-12-24: instalación de la 1.5.0 desde el marketplace en perfiles limpios de Claude Code y Codex (solo instalar y versión).
- custom-agents, su T-33: 15 de 16 comprobaciones contra kairos-mem 1.0.0 y 1.3.0, con Kairos 0.5.0; una sin comprobar. Es su informe; no lo he repetido.

## T-81 — abierta

| Criterio | Estado | Evidencia |
|---|---|---|
| Sin Critical ni Important abiertos | Ver [review-k8b.md](review-k8b.md) | La revisión sobre el código actual encontró 1 Critical y 5 Important, corregidos en `44044c3` y comprobados en una segunda pasada |
| Suites en verde | Cumplido | Run 51532321308 |
| Mínimo subido | **No en la 1.5.0** | Seguía en 580 y 1.300 desde `20586c8`. Subido hoy a 800 y 1.330 en `ci/1.6` (`97b259a`) |

## T-82 — abierta

| Criterio | Estado | Evidencia |
|---|---|---|
| Sin Critical ni Important abiertos | Igual que en T-81 | — |
| OK del usuario anotado | **No para este PR** | El [PR daycry/kairos-mem#1](https://github.com/daycry/kairos-mem/pull/1) está `OPEN`, y como compara `main` con `review/k8a-base` hoy también enseña K8-b. Pero el usuario lo autorizó el 2026-12-21 para K8-a, y no tiene revisiones ni comentarios en GitHub |

«Sin npm ni tag remoto»: sin npm, sí. Tag remoto, no: las publicaciones con OK del usuario crearon nueve etiquetas. El candidato 1.0.0 ya se publicó, así que un PR previo no tiene sentido tal como está escrito; lo que lo sustituya lo tiene que decidir el usuario.
