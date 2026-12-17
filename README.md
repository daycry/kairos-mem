# Kairos CLI

Si instalaste el servidor con el ZIP de Docker o Portainer, completa el asistente y crea el proyecto antes de ejecutar el instalador. Usa el origen del portal y una clave de agente de Kairos. La elección de OpenCode como cliente es independiente del proveedor de generación.

Instalador Node y puente MCP local para **Claude Code, Codex CLI y OpenCode**. El cliente inicia un proceso stdio pequeño; éste conecta con el único MCP autenticado de Kairos. La extracción, los índices y la memoria permanecen en el servidor.

Requiere **Node.js 20.12 o posterior**. El paquete no tiene dependencias npm, no requiere Python y no ejecuta scripts de instalación de terceros.

## Estado de distribución

Nombre previsto: `@daycry/kairos`, versión `0.4.2`, ejecutable `kairos`. **No está publicado en npm**. Un nombre similar en el registro no acredita que sea este proyecto. **Tampoco hay un tarball de la 0.4.2 en el repositorio**: `artifacts/` está en `.gitignore`, así que un clon nuevo no lo tiene y hay que generarlo. Publicar requiere una acción autorizada independiente.

Para usarlo desde un clon, genera primero el tarball (no publica nada) y ejecútalo sin consultar el registro; ambos comandos, desde esta carpeta:

```powershell
npm pack --ignore-scripts --offline --pack-destination ./artifacts
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos --version
```

Ejecuta `npm run release:check` en `client/` para probar la instalación sin red con una caché vacía y comparar los archivos del paquete con los del repositorio. El control ejecuta los mismos archivos que `npm test`, uno por proceso y con el mismo paralelismo. La comprobación no publica el paquete.

La forma `npx @daycry/kairos install` sólo estará disponible cuando el paquete se publique y se compruebe esa distribución.

## Preparación

1. En Kairos, abrir **Configuración → Claves para agentes**.
2. Emitir una clave dedicada y limitarla a los proyectos necesarios. `read` permite consultar; `write` permite guardar memoria; `publish` y `validate` permiten publicar fuentes aprobadas. No conceder `admin` para estos flujos.
3. Guardar sólo el valor de la clave en un archivo privado **fuera del proyecto**, por ejemplo `C:\Private\kairos-agent.key`. No usar la contraseña de `admin` ni el archivo `bootstrap_password`.
4. Anotar la URL base y el ID del proyecto. La URL local es `http://127.0.0.1:5173`; en otro ordenador se necesita la URL HTTPS real del servidor.
5. Para capturar memoria, habilitar su política de proyecto en el servidor. La instalación básica no activa captura. Las opciones explícitas `--capture summary|full --context auto` añaden hooks o adaptadores nativos; el instalador no cambia una política remota `off`.

## Instalar

Con terminal interactivo, el comando pregunta por los parámetros que falten y muestra una vista previa antes de aplicar:

```powershell
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos install
```

Ejemplo no interactivo para los tres clientes, inicialmente sólo vista previa:

```powershell
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos install --client all --root C:/laragon/www/mi-proyecto --url http://127.0.0.1:5173 --project mi-proyecto --key-file C:/Private/kairos-agent.key --opencode-version 2 --dry-run
```

Después de revisar el resultado, sustituir `--dry-run` por **`--yes`** para aplicar. El `--yes` anterior a `--package` pertenece a npx; el que va después de `install` pertenece al instalador de Kairos.

Opciones:

| Opción | Uso |
| --- | --- |
| `--client claude\|codex\|opencode\|all` | Clientes que se configurarán. Claude significa Claude **Code**, no Claude Desktop. |
| `--root DIRECTORIO` | Proyecto consumidor existente; por defecto la carpeta actual. |
| `--url URL` | URL base; no añadir `/app/`, `/v1` ni `/mcp/`. Se exige HTTPS fuera de loopback. |
| `--project ID` | ID de proyecto existente y autorizado. |
| `--key-file ARCHIVO` | Archivo privado externo al proyecto. Su contenido no se inserta en la configuración. |
| `--opencode-version 1\|2` | Generación de configuración. Obligatoria para OpenCode nuevo; una configuración existente permite inferirla. |
| `--dry-run` | Vista previa sin mutaciones ni red; tiene prioridad sobre `--yes`. |
| `--yes` | Aplicar el plan sin otra pregunta. |
| `--replace` | Autorizar la sustitución de una entrada o runtime Kairos en conflicto, conservando copia previa. |

Sin terminal interactivo, omitir `--yes` conserva el modo de vista previa. El instalador no conecta con el servidor, no crea proyectos o claves y no inicia los clientes.

## Qué se escribe

| Cliente | Archivo | Entrada |
| --- | --- | --- |
| Claude Code | `.mcp.json` | `mcpServers.kairos`, transporte `stdio` |
| Codex | `.codex/config.toml` | Tabla `[mcp_servers.kairos]`, `command` y `args` |
| OpenCode 1 | `opencode.json` | `mcp.kairos`, tipo `local`, `enabled: true` |
| OpenCode 2 | `opencode.json` | `mcp.servers.kairos`, tipo `local`, `disabled: false` |

Cada entrada apunta al ejecutable Node utilizado para instalar y a una copia estable de este paquete en `.kairos/runtime/0.4.2/`. No depende de que npx conserve su caché ni de exportar variables de entorno antes de abrir el cliente. El proxy lee el archivo privado al realizar solicitudes y envía la clave al servidor mediante `Authorization: Bearer`.

`.kairos/installation.json` contiene la URL, el ID de proyecto, la ruta del archivo privado y los hashes del runtime; no la clave. Las copias de configuración se conservan en `.kairos/backups/`. `.kairos/.gitignore` excluye esos archivos de Git. Las copias pueden contener otros ajustes sensibles que ya existieran: proteger la carpeta mediante los permisos del sistema y evitar sincronizarla o publicarla.

Se preservan otros servidores MCP y ajustes. La edición TOML sólo administra una tabla convencional de Kairos; conserva los bytes ajenos. JSONC y construcciones TOML que no se puedan editar con seguridad se rechazan antes de modificar destinos. No se eliminan carpetas ni archivos ajenos.

Los clientes pueden requerir aprobar el servidor o confiar en el proyecto. El instalador no desactiva esas comprobaciones ni modifica sus políticas de aprobación.

## Comprobar

```powershell
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos doctor --root C:/laragon/www/mi-proyecto
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos doctor --root C:/laragon/www/mi-proyecto --online
```

La primera comprobación es local. `--online` añade únicamente `GET /v1/auth/me` con la clave y, por MCP, `initialize`, `notifications/initialized`, `tools/list` y una consulta `projects`. Exige el conjunto mínimo de once herramientas de Kairos; admite herramientas adicionales. Un servidor anterior puede aparecer como `degraded` con `missing_tools`. No se guarda ninguna nota ni se activa captura para obtener un resultado verde.

**Caducidad de la clave.** Una clave puede crearse con fecha de caducidad (sin ella no caduca). Cuando `GET /v1/auth/me` acepta la clave, `doctor --online` guarda en el directorio de estado del enlace (el de la cola de capturas: `--state-dir`, o `%LOCALAPPDATA%/Kairos/memory` en Windows y `~/.local/state/Kairos/memory` en Linux y macOS, con un subdirectorio por proyecto, URL y fichero de clave) un `credential.json` con `key_id`, `prefix` (los diez primeros caracteres de la clave, los mismos que muestra la lista de claves del servidor), `expires_at` (`null` si no caduca) y `checked_at`. **Nunca guarda la clave** ni la escribe en la salida. El dato solo vale para la clave cuyo comienzo coincide con `prefix`: si cambias el contenido del fichero de clave, la clave nueva no hereda la caducidad de la anterior hasta la siguiente comprobación con `--online`. Con ese dato, `doctor` (también sin `--online`) muestra `key` con `id`, `prefix`, `expires_at`, `checked_at` y, si caduca, `expires_in_days`; a menos de 14 días añade `"warnings": ["key_expires_soon"]` (`key_expired` si ya venció), el estado pasa a `degraded` y el comando sale con 1: rota la clave (`POST /v1/keys/{id}/rotate`, ver [operaciones](../docs/operations.md#claves-y-acceso)) y sustituye el fichero. Si el servidor responde 401, `doctor --online` termina con `kairos: key_expired` cuando el dato guardado de **esta** clave dice que ya venció, y con `kairos: key_invalid` en cualquier otro caso (revocada, de un usuario deshabilitado, sin dato guardado o sin caducidad): el servidor responde igual a una clave caducada y a una inválida. Sin red, con un servidor anterior que no devuelve `key` o con una respuesta distinta de 200 y 401, el dato guardado no cambia y el resto de `doctor` informa como siempre.

`ready` comprueba transporte, catálogo y autorización del proyecto. No prueba todas las escrituras, la extracción, el worker, la indexación ni la conexión nativa dentro de los tres programas. Después de configurar, abrir el cliente y revisar su inventario MCP; probar las escrituras únicamente en un proyecto autorizado para ello.

**Permisos de la clave.** En Linux y macOS, `kairos install`, `kairos doctor` y el transporte devuelven `key_file_too_open` antes de enviar peticiones si el fichero concede algún permiso al grupo o a otros usuarios. Usa `chmod 600 /ruta/a/la/clave`. `kairos doctor` avisa con `key_file_synced` si la clave está en una carpeta sincronizada. Se comprueban OneDrive, Dropbox, GoogleDrive y Google Drive (incluidos los nombres con esos prefijos), My Drive, Mi unidad, Shared drives, Unidades compartidas, iCloud Drive, iCloudDrive, Mobile Documents y Library/CloudStorage. También se comprueban las rutas configuradas por OneDrive, OneDriveCommercial y OneDriveConsumer, y las cuentas de Dropbox en `Dropbox/info.json` de `LOCALAPPDATA` y `APPDATA` en Windows. En Windows, también puede mostrar `key_file_acl_open` si la ACL del fichero concede acceso a Todos, Usuarios autentificados, Usuarios, Inicio de sesión anónimo, Invitados, Usuarios del dominio (y sus Invitados y Equipos), Interactivo, Red, los paquetes de aplicaciones, los grupos de cuenta local, Esta organización, Local, el inicio de sesión interactivo remoto o el acceso compatible con versiones anteriores a Windows 2000. También cuenta como acceso amplio que el propietario del fichero sea una de esas cuentas, salvo que la DACL tenga una entrada para Derechos del propietario (`OW`) que le quite el derecho implícito de cambiar la ACL (una entrada `OW` que solo heredan los hijos no cuenta). La DACL se lee con `icacls /save` y el propietario con `Get-Acl` de Windows PowerShell (`icacls /save` no lo escribe); solo se consulta al PowerShell, que tarda unos segundos en arrancar, cuando la DACL por sí sola no ha avisado. Se reconocen por su SID, así que el aviso no depende del idioma de Windows. También avisa si el fichero no tiene DACL (DACL nula: cualquiera tiene acceso completo) o si su ACL no se puede interpretar. Los avisos permiten continuar con el diagnóstico. Si `icacls` falla o se queda sin tiempo, o PowerShell no puede leer el propietario, `doctor` sigue ejecutándose y avisa con `key_file_acl_unknown`: la ACL no se ha comprobado. Una DACL vacía o que no se puede interpretar se trata como `key_file_acl_open`. Ambos avisos fallan cerrado.

**Cola de capturas atascada.** Con la captura automática activa, `doctor` (también sin `--online`) lee la cola en disco **en solo lectura**: no toma el bloqueo del dispatcher, no escribe y no envía nada al servidor; como el dispatcher puede hacer un checkpoint mientras lee, repite la lectura (hasta 8 veces) si el snapshot o el diario cambian entre las dos lecturas, de modo que nunca mezcla dos momentos de la cola. Si hay capturas sin entregar (`pending`, `unknown` o `accepted`) añade `capture_queue` con `pending`, `oldest_pending_seconds`, `threshold_seconds` y `stale`. Cuando la más antigua espera más que el umbral (900 s; `KAIROS_QUEUE_STALE_SECONDS` lo cambia, y un valor que no es un número positivo vuelve a 900) añade `"warnings": ["capture_queue_stale"]`, el estado pasa a `degraded` y el comando sale con 1: revisa `kairos status`, reintenta con `kairos queue-retry --event-id UUID --yes` o retira con `kairos queue-retire --event-id UUID --yes`. Sin capturas pendientes la salida es la de siempre; una cola ilegible aparece como `"capture_queue": {"status": "unreadable"}` y no cambia el estado (también lo es una cola que se sustituye en los 8 intentos).


## Recuperar una instalación interrumpida

El instalador valida todos los destinos antes de escribir. Cada archivo se sustituye de forma atómica y el lote mantiene un diario. El lote completo no se presenta como una transacción multiarchivo: si falla una escritura pueden quedar cambios parciales, señalados por `partial_installation_recovery_required`.

```powershell
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos recover --root C:/laragon/www/mi-proyecto --dry-run
npx --offline --yes --package ./artifacts/daycry-kairos-0.4.2.tgz kairos recover --root C:/laragon/www/mi-proyecto --yes
```

La recuperación valida hashes, copias y destinos antes de mutar. Si otro proceso o el usuario modificaron un destino, se rechaza la recuperación automática para conservar esa modificación. No borrar manualmente el diario ni las copias para forzar una nueva instalación.

Si un proceso terminó abruptamente y dejó `install.lock`, añadir `--unlock` únicamente a una recuperación explícita. Se comprueba que el PID registrado no esté activo. Los locks son cooperativos; los permisos del sistema siguen siendo necesarios frente a procesos que no los respeten. Un lock inválido o cuyo propietario no se pueda descartar no se elimina automáticamente.

## Puente MCP

El subcomando `mcp` es el proceso iniciado por los clientes:

```text
node .kairos/runtime/0.4.2/bin/kairos.mjs mcp --url URL_BASE --key-file ARCHIVO_PRIVADO
```

Su entrada y salida usan mensajes JSON-RPC 2.0 delimitados por líneas. `stdout` contiene exclusivamente el protocolo; los diagnósticos saneados van a `stderr`. No se inventan IDs para notificaciones ni se convierten errores HTTP en respuestas de éxito. Las llamadas conservan IDs y contenido; los resultados inciertos deben reconciliarse con las herramientas de Kairos antes de reintentarlos.

El destino HTTP se limita a `/mcp/` bajo la URL configurada. No sigue redirecciones. El puente aplica límites de entrada, respuesta, concurrencia y tiempo y admite respuestas JSON o SSE del servidor stateless actual. La automatización opcional utiliza un dispatcher propio separado del proxy stdio.

## Automatización opcional

Añade `--capture summary --context auto` a `install --dry-run`. Para actualizar una instalación, selecciona todos sus clientes y usa `--replace`. El servidor necesita el contrato que incluye `capture_policy` y la conciliación `event_status(event_id, project_id)`, además de permisos vigentes. La política más restrictiva entre cliente y servidor prevalece. `summary` guarda metadatos técnicos y resúmenes explícitos; no fabrica resúmenes leyendo transcripciones. `full` añade entradas/resultados admitidos y mensajes nativos disponibles, con consentimiento independiente del servidor.

Se fusionan handlers en `.claude/settings.json` y `.codex/hooks.json`, o un adaptador propio en `.opencode/plugins/`. Se conservan ajustes ajenos y la revisión de confianza del cliente. Los hooks inline de Codex requieren una fusión manual explícita. La orquestación cloud de Codex no ejecuta estos hooks locales. Los adaptadores V1/V2 comprueban el directorio de cada sesión antes de capturar o inyectar contexto.

La outbox privada se sitúa fuera del proyecto, por defecto en `%LOCALAPPDATA%/Kairos/memory/` o `~/.local/state/Kairos/memory/`; `--state-dir` permite elegir otra base privada. No sincronizarla ni compartirla. Conserva UUID y fecha originales, confirma permisos antes de persistir y concilia entregas inciertas antes de repetir el evento exacto. El cuerpo local se elimina tras aceptación. Los datos nuevos sin autorización comprobable se omiten con diagnóstico. El contexto usa hasta cinco fuentes del proyecto, sin respaldo de caché ante errores.

`kairos sync --root PROYECTO` arranca el dispatcher y solicita envío en segundo plano. `kairos status --root PROYECTO` consulta un dispatcher activo: `pending` espera envío, `unknown` conciliación, `accepted` trabajos centrales, `complete` comprobación terminada, `retired` sustitución y `failed` intervención tras error o agotamiento de intentos. `recent` muestra los últimos 20 registros modificados. `attention` muestra hasta 20 registros en estado `failed`, empezando por los que llevan más tiempo sin cambios. Ambas listas omiten el contenido capturado y los recibos. El total de fallos está en `phases.failed`. Si se interrumpe la conexión local o vence su plazo, el cliente muestra `dispatcher_unavailable`. `queue-retry --event-id UUID --yes` vuelve a conciliar el mismo evento; `queue-retire --event-id UUID --yes` lo abandona localmente sin borrar memoria remota. Ninguna operación vuelve a publicar una fuente ya aceptada ni relanza por sí sola trabajos centrales fallidos.

Límites: 200 cuerpos, 10.000 registros y 8 MiB; cinco envíos por evento, espera por registro y hasta sesenta segundos ante fallos de transporte; inactividad del dispatcher de quince minutos. La outbox v2 separa cuerpos de su journal de metadatos y compacta sólo recibos terminales sin cuerpo. Las identidades compactadas se comprueban contra `capture_hash` remoto antes de reutilizarse. Una cola sin espacio recuperable rechaza nuevas admisiones sin descartar trabajo pendiente. Cambiar la conexión crea otra partición; no migra envíos inciertos.

**Vuelta a un cliente anterior.** Las revisiones que desconocen `admission_pending` no pueden reconstruir una cola si `queue.json` o `queue.jsonl` aún contiene esa fase, incluso como entrada histórica. Que `kairos status` muestre cero en `phases.admission_pending` no basta. Mantén el cliente compatible hasta que termine la sincronización y guarde un nuevo punto de control con la cola ya procesada. Una parada por sí sola no fuerza ese guardado. Si no puedes confirmarlo, conserva el cliente compatible. No borres ni edites los archivos de la cola.

Cierra los clientes y espera a que termine el dispatcher antes de reemplazar los archivos del runtime, aunque la versión coincida. Si aparece `dispatcher_upgrade_requires_stop`, vuelve a ejecutar la instalación después de la parada.

Actualiza primero el servidor. Para pasar de cualquier versión de la 0.1.0 a la 0.1.6, de la 0.2.0, 0.3.0, 0.4.0 o 0.4.1 a la 0.4.2, cierra clientes, deja terminar el dispatcher anterior y usa `--replace` para todos los clientes gestionados. La instalación rechaza un propietario activo antes de cambiar archivos. Nunca compartas una partición entre versiones simultáneas. Se conserva el runtime anterior y se migra la cola sin cambiar UUID, fecha ni contenido. El ejecutable Node registrado se usa aunque OpenCode hospede el plugin en otro runtime. No borres locks activos; la recuperación de una guarda obsoleta requiere comprobar ausencia de propietarios y una copia privada. El procedimiento completo está en [instalación](../docs/install.md).

IPC v2 autentica y cifra cada petición y respuesta con AES-256-GCM; el secreto del endpoint no se transmite al listener. Los endpoints de otra versión se rechazan sin contacto y `doctor` los diagnostica. Los cuerpos en disco siguen necesitando permisos privados. Un cuerpo ausente, inválido o sobredimensionado queda aislado como `failed`; contexto y demás entregas continúan. `queue-retire` funciona también sin dispatcher y con la captura apagada para `pending`, `unknown` y `failed`. Retirar localmente una entrega incierta no confirma que el servidor la haya borrado.

Los eventos técnicos automáticos no solicitan embeddings; los aprendizajes derivados, notas manuales y documentos sí pueden hacerlo. El contexto automático combina términos alternativos y excluye `agent-activity`, con cinco fuentes y 5.000 caracteres como máximo. La admisión de una captura por IPC tiene un plazo de 1 s. El hook `SessionEnd` de Codex es síncrono y dispone de 3 s para todo el proceso, incluido el arranque de Node y la conexión al dispatcher. En diez arranques en frío con el dispatcher ya activo, la mediana fue de 1,9 s y el peor tardó 4,2 s. Si el hook supera los 3 s, Codex corta el proceso y esa captura se pierde. El dispatcher valida la entrada y responde cuando la tiene en memoria. Comprueba el consentimiento y concilia `event_status` en segundo plano antes de escribir la captura. Consulta la política en cada lote de admisión y la renueva si ese lote sigue activo al cabo de 5 s. Un lote admitido puede seguir usando la política anterior hasta 5 s. Si se agotan los 5 s de espera al cerrar el dispatcher, las admisiones todavía en memoria se descartan y se cuentan como `ipc_busy`. `kairos status` muestra las admisiones en memoria y, junto a `kairos doctor`, el último `admission_error_code` del proceso activo. La API responde 422 `invalid_capture_text` cuando el JSON incrustado supera el presupuesto de reescaneo de cuatro veces la longitud de cada cadena o los ocho niveles de anidación. El cliente aplica el mismo presupuesto al `content` serializado. El dispatcher admite hasta 64 capturas y 8 MiB en memoria. Si se alcanza cualquiera de los límites, responde `ipc_busy` y cuenta el descarte. `kairos status` y `kairos doctor` muestran `capture_discarded` y `capture_discard_error_code` del proceso activo. `doctor` queda en `degraded` mientras haya un `admission_error_code`, que se limpia tras una admisión correcta. Un 422 `invalid_capture_text` al entregar una captura se cuenta y retira sin reintento. Al retirar o reducir el consentimiento, el siguiente intento de entrega retira las capturas afectadas y borra sus cuerpos de disco sin reintento. El código de descarte es `capture_not_authorized` o `capture_policy_downgraded`.

La petición de contexto automático tiene su propio plazo. Desde la versión 0.3.0 el contexto automático pide también la capa semántica (`semantic: true`, la combinación híbrida del servidor). El cliente hace una sola petición al servidor y espera como máximo 1,8 s (el hook, 8 s). Con ella envía `semantic_budget_ms: 1100`, el presupuesto de la capa semántica: si se agota, el servidor mismo responde con los aciertos léxicos y `degraded` (`reason: timeout`), sin reintento del cliente. El servidor solo deja de esperar al proveedor (cancela su propia petición HTTP); Ollama puede terminar el cálculo que ya empezó. Si el servidor informa `degraded` (`timeout`, `provider_error`, `store_error`, `no_vectors` o `embeddings_disabled`), el campo viaja igual en la evidencia. Cualquier otro fallo (autorización, red, plazo del cliente) sigue haciendo fallar el contexto, no se oculta. El servidor limita su propia espera de embeddings de consulta a `MEMORY_EMBED_QUERY_TIMEOUT` (10 s). Para desactivar, instala `--capture off --context off --replace` para todos los clientes gestionados. Esto conserva recibos y configuración ajena. La aceptación en cada cliente real es una comprobación adicional a las pruebas de protocolo y del proceso de hook.

## Desarrollo y entrega local

La versión 0.2.0 añade navegación local opcional mediante `--code-analysis on`; permanece apagada por defecto. Las herramientas `code_outline`, `code_smart_search` y `code_unfold` sólo leen archivos elegidos explícitamente y no los publican en el servidor. Esta entrega identifica su analizador como léxico; no acredita paridad AST. Límites, ejemplos y exclusiones: [análisis local](../docs/code-analysis.md). Preparación verificable y publicación: [entrega CLI](../docs/release-cli.md).

```powershell
npm test
npm pack --ignore-scripts --offline --pack-destination ./artifacts
```

Si el entorno bloquea los subprocesos de Node, `node tests/run.mjs` recorre los mismos archivos en un solo proceso desde el repositorio. El contenedor aislado que solo monta `client/` informa de la única excepción, el contrato de redacción de `docs/contracts/` que se verifica en la CI del repositorio. El paquete distribuido contiene sólo `bin/`, `lib/`, README, licencia y `package.json`; no incluye fixtures, claves, configuración local ni `node_modules`.

El código es propio de Kairos. Instalar el proxy básico no activa la automatización ni certifica todos los recorridos de cada versión de cliente.
