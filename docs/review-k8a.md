# Revisión de K8-a · T-33

Los tres revisores señalaron 29 identificadores. D10 reúne dos carreras independientes. Al separarlas se cuentan 1 Critical, 14 Important y 15 Minor. E1 y E2 son ajustes adicionales.

Las líneas corresponden a la versión revisada. Las pruebas están en `tests/`. Las filas indican la prueba original o el identificador de regresión.

## Seguridad

| Id | Grado | Fichero:línea original | Defecto | Corrección hecha | Prueba |
|---|---|---|---|---|---|
| S1 | Important | lib/tokens.mjs:14-18,38,81 | Windows podía guardar y leer tokens con permisos ajenos. | Se protege el temporal vacío por SID. Se valida la ACL en formato SDDL y se elimina el temporal si falla. | login.test.mjs · S1, permisos y fallo de protección |
| S2 | Important | lib/auth/login.mjs:155-161 · lib/tokens.mjs:38-40 | Un token expuesto impedía cerrar la sesión. | Solo el cierre omite la comprobación de permisos. Intenta revocar y borra incluso si falla la petición. | login.test.mjs · S2 en POSIX y S1 en Windows |
| S3m | Minor | .github/workflows/release.yml:25-26,45-49 | El proceso de publicación conservaba credenciales de escritura. | El checkout descarta las credenciales. Solo el envío de la etiqueta recibe el token. | manifests.test.mjs · S3m |
| E1 | Ajuste | lib/doctor.mjs:23 · plan §5.3 | El diagnóstico omitía las carpetas sincronizadas. | Avisa con `key_file_synced` y propone mover los datos a una carpeta local. | doctor.test.mjs · E1 |
| E2 | Ajuste | lib/auth/login.mjs:115-120 | Un plazo inválido podía impedir la caducidad del código. | El flujo de dispositivo usa 900 s de vigencia y 5 s de espera si los valores fallan. | login.test.mjs · E2 |

## Contrato y corrección

| Id | Grado | Fichero:línea original | Defecto | Corrección hecha | Prueba |
|---|---|---|---|---|---|
| C1 | Important | lib/memory/provider.mjs:52,57 · lib/cli.mjs:284 | Un cuerpo inválido con relaciones daba un error transitorio. | Se comprueban los tipos antes de limpiar y se devuelve `usage`. | contract-memory.test.mjs · C1 |
| C2 | Important | lib/memory/provider.mjs:57 | Se ignoraban citas inventadas. | Se exige la cita literal en el original y se descarta si desaparece al limpiar. | contract-memory.test.mjs y store.test.mjs · C2 |
| C3 | Important | lib/memory-cli.mjs:111-113 · lib/store.mjs:56-66 · lib/binding.mjs:29 | Una raíz inexistente creaba memoria huérfana y un enlace roto daba el código equivocado. | Se valida el directorio y se responde con `resource_mismatch` y salida 4. | contract-memory.test.mjs · C3 |
| C4 | Important | lib/cli.mjs:163,206 | Desde una subcarpeta se perdía el enlace. | Tanto `status` como `call` consultan la raíz Git. | cli.test.mjs · C4 |
| C5 | Important | contracts/cli/v1/examples/version.ok.json:5 · version.schema.json:8 | Faltaba la negociación de contratos. | Se declara el mapa opcional de cadenas y se amplía el ejemplo de v1. | contract-cli.test.mjs · C5 |
| C6 | Minor | lib/cli.mjs:283 | El valor de una opción podía confundirse con la herramienta. | El tratamiento de errores usa el nombre ya validado. | cli.test.mjs · C6 |
| C7 | Minor | lib/memory/search.mjs:188-190 | Se aceptaban resultados sin identificador o con fechas inválidas. | Se descartan los primeros y se sustituye la fecha inválida por `null`. | memory-search.test.mjs · C7 |
| C8 | Minor | lib/memory/search.mjs:197-198 | La consulta remota por identificador devolvía una lista vacía. | Se rechaza la combinación con `usage`. | contract-memory.test.mjs · C8 |
| C9 | Minor | lib/cli.mjs:75,200 | Los límites admitían hexadecimal y exponentes. | Se exigen dígitos decimales y se comprueba el rango. | cli.test.mjs · C9 |
| C10 | Minor | lib/memory-cli.mjs:16 | Se permitían opciones repetidas y valores en indicadores. | El analizador rechaza ambos casos. | contract-memory.test.mjs · C10 |
| C11 | Minor | lib/memory/search.mjs:124 | Se aceptaban fechas imposibles en `since`. | Se comprueba el calendario y se conserva cualquier sufijo admitido por el patrón de v1. | contract-memory.test.mjs y memory-search.test.mjs · C11 |
| C12 | Minor | lib/cli.mjs:167 | Un token expuesto interrumpía la consulta de estado. | Se informa de sesión inactiva con salida 0. | cli.test.mjs · C12 |
| C13 | Minor | contracts/cli/v1/status.schema.json:5 | Se prometía una actualización tras cada llamada correcta. | Se eliminó esa frase de la descripción. | contract-cli.test.mjs · C13 |

## Datos locales y concurrencia

| Id | Grado | Fichero:línea original | Defecto | Corrección hecha | Prueba |
|---|---|---|---|---|---|
| D1 | Critical | lib/memory/curation.mjs:30 · lib/memory-cli.mjs:87 | Las correcciones guardaban secretos y texto privado. | Guardar y corregir comparten la limpieza. Se retiran las citas obsoletas y se respeta la apertura de bloques privados. | sync.test.mjs · D1 |
| D2 | Important | lib/memory/provider.mjs:52-57 | Los metadatos podían filtrar secretos al almacén y al índice. | Se limpian los textos y los datos anidados antes de calcular la huella y escribir. | sync.test.mjs · D2 |
| D3 | Important | lib/memory/curation.mjs:50-52 · lib/memory/sync.mjs:183-184 · lib/store.mjs:314 | Un olvido durante la subida dejaba una copia remota. | Si la entrada ya desapareció, se registra el borrado con el identificador y la versión del evento enviado, tanto si se aceptó como si la respuesta fue incierta. | sync.test.mjs · D3 |
| D4 | Important | lib/memory/sync.mjs:151-160 · lib/memory/curation.mjs:55 | Al terminar una petición se perdían borrados nuevos. | Se relee el fichero bajo cerrojo y se retiran solo los pares de ítem y versión resueltos. | sync.test.mjs · D4 |
| D5 | Important | lib/memory/sync.mjs:180,217 | El reintento perdía la versión remota. | Se conservan los datos de sincronización salvo los dos campos de error. | sync.test.mjs · D5 |
| D6 | Important | lib/memory/sync.mjs:57 · lib/journal/materialize.mjs:234,341-342 | Cambiar el entorno de ejecución duplicaba la sesión remota. | Se guardan y reutilizan clave e identificador. Se conservan las fórmulas iniciales. | sync.test.mjs · D6 y golden-events.test.mjs |
| D7 | Important | lib/journal/prompt.mjs:174 · lib/journal/materialize.mjs:188 | La purga eliminaba turnos pendientes. | Se conservan los registros en cola y los que aún pueden recuperarse. | journal-replay.test.mjs · D7 y journal-prompt.test.mjs |
| D8 | Important | lib/lockfile.mjs:20-26 | Un PID reutilizado impedía liberar el cerrojo. | En el mismo host se recupera el cerrojo si el PID desaparece o si pasan más de 24 h sin renovación. El replay renueva antes de reclamar cada sobre y antes de cada llamada síncrona a Git o al resumen de IA. El temporizador solo corre cuando el bucle de eventos está libre. El diagnóstico avisa del bloqueo antiguo. | store.test.mjs y doctor.test.mjs · D8 |
| D9 | Minor | lib/journal/materialize.mjs:58-70 | Se retiraban turnos sin adquirir el cerrojo. | Se exige conservar el cerrojo antes de retirar datos. | journal-replay.test.mjs · D9 |
| D10a | Minor | lib/lockfile.mjs:40-47 | Un propietario desplazado podía reescribir el almacén. | Se verifica el token antes de publicar la reescritura. | store.test.mjs · D10, propietario desplazado |
| D10b | Minor | lib/lockfile.mjs:40-47 | Un cerrojo vacío nuevo podía confundirse con el caducado. | Se comparan el inodo y la fecha de modificación. | store.test.mjs · D10, sustitución en vacío |
| D11 | Minor | lib/store.mjs:369 · lib/journal/prompt.mjs:106,139 · lib/journal/materialize.mjs:68 | Los temporales huérfanos conservaban datos privados. | Se eliminan copias del almacén bajo cerrojo y se incluyen temporales del diario en ambas purgas. | store.test.mjs y journal-replay.test.mjs · D11 |
| D12 | Minor | lib/setup.mjs:60-76 | El enlace movía particiones sin exclusión ni reintentos. | Se toma el cerrojo de origen, se sigue al destino y se reintentan los cambios de nombre ocupados. | setup.test.mjs · D12 |
| D13 | Minor | lib/journal/materialize.mjs:225 | Se leían cambios del árbol de trabajo equivocado. | Se usa la raíz Git del directorio registrado en el sobre cuando existe. | journal-replay.test.mjs · D13 |

## Segunda pasada

| Id | Grado | Fichero:línea original | Defecto | Corrección hecha | Prueba |
|---|---|---|---|---|---|
| R1 | Important | lib/journal/select.mjs:32-34 | La proyección no detectaba la redacción previa de D2. | Se marca la identidad con `[REDACTED]` como irresoluble y se señala el recorte si el resumen o las listas contienen el marcador. | journal-parity-misc.test.mjs · a secret as initiative y journal-select.test.mjs · the public projection |
| R2 | Important | lib/lockfile.mjs:19,87 · lib/journal/materialize.mjs | Durante un replay síncrono podía caducar un cerrojo vivo. | Se aplica el límite local de 24 h de D8 y se renueva explícitamente antes de cada sobre, cada comando Git y el resumen de IA. | store.test.mjs y journal-replay.test.mjs · R2 |
| R3 | Important | tests/login.test.mjs:203 | La prueba simulada comparaba todo el historial de revocaciones del servidor compartido. | Se comprueba el último token revocado. | login.test.mjs · S1 ACL inspection |
| R4 | Minor | lib/memory/sync.mjs:199 | Faltaba el borrado si la respuesta era incierta y la entrada ya se había olvidado. | Se registra la lápida del evento enviado al fallar la actualización local por ausencia de la entrada. | sync.test.mjs · R4 |
| R5 | Minor | lib/memory/search.mjs:30-38,53 | El filtro de fecha exigía una hora más estricta que v1. | Solo se valida la fecha de calendario del prefijo de `since`. | memory-search.test.mjs · R5 |
| R6 | Minor | lib/memory/sync.mjs:121-123 | Una línea ilegible detenía la sincronización. | Se conservan sus bytes y se procesan los demás borrados. `memory status --json` y `doctor` indican el recuento en `warnings`. | sync.test.mjs · R6 |
| R7 | Minor | lib/journal/prompt.mjs:118-120 | Se acumulaban registros de sesiones reanudadas tras purgar el sobre. | Tras 30 días se purgan los registros sin trabajo en cola ni posibilidad de recuperación, incluso sin sobre en `done/`. | journal-replay.test.mjs · R7 y D7 |
| R8 | Minor | lib/tokens.mjs · readStored | Cada lectura ejecutaba dos comandos de Windows. | Se conserva el SID por proceso y el resultado de ACL por fichero. La caché comprueba tamaño, modificación, cambio de metadatos e identidad del fichero. | login.test.mjs · S1 ACL inspection |
| N1 | Minor | lib/journal/select.mjs:32 | La iniciativa opcional vacía invalidaba la identidad. | Una iniciativa ausente o guardada como `''` conserva la identidad y no fuerza el recorte. El almacén no conserva el origen de un vacío. Si la proyección elimina un bloque `<private>` del valor guardado, detecta el cambio. | journal-parity-misc.test.mjs · N1 |
| N2 | Minor | tests/journal-parity-misc.test.mjs:503 | La guarda de imports debía admitir el marcador de R1. | La guarda admite `import { REDACTED, redact }` porque `REDACTED` es una constante y su importación no lanza procesos ni escribe en disco. | journal-parity-misc.test.mjs · select spawns nothing |
| N3 | Minor | tests/store.test.mjs:341-346 | R2 usaba el PID propio y omitía la comprobación de actividad. | La prueba lanza otro Node, comprueba su PID vivo con `process.kill(pid, 0)` a través de `isStale` y termina el hijo en `finally`. | store.test.mjs · R2 local live PID |
| P1 | Minor | lib/journal/prompt.mjs:127-134 | Cada captura volvía a leer la cola y el índice si quedaban registros antiguos recuperables. | Las capturas consultan el mtime de `last-purge` en el directorio del diario y purgan como máximo una vez por hora. El replay y la desactivación mantienen la limpieza inmediata. | journal-parity-misc.test.mjs · P1 |

## Verificación

Un revisor confirmó en Windows que pasan las cinco pruebas T33 de login con la caché de R8, incluida la de ACL real. El fallo anterior de S1 correspondía al historial compartido de la prueba simulada (R3).

En esta segunda pasada se ejecutaron pruebas dirigidas con `node --test --test-isolation=none`. Para las que necesitan Git y el enriquecedor se usó un adaptador temporal de entrada y salida por ficheros fuera del repositorio. También pasó `node scripts/golden-events.mjs --check`.

En la tercera pasada pasaron 13 pruebas dirigidas con `node --test --test-isolation=none` y el mismo adaptador temporal. Incluyen N1, la guarda de N2, R2 con un proceso hijo vivo y la lectura de la cola antes y después de vencer el marcador de P1.

## S3

| Hallazgo | Corrección y comprobación |
| --- | --- |
| C1 | Se comprueba `read` por proyecto. Una lectura rechazada deja la pasada en `unsupported`. Las entradas nuevas siguen subiendo incluso ante un fallo transitorio de lectura. Doctor explica cómo recuperar el permiso. |
| I1 | Una versión atrasada solo actualiza la marca de consulta. La versión aceptada nunca baja y la siguiente edición usa una versión nueva. |
| I2 | Las marcas se escriben por lote mediante sustitución atómica de `state-checks.json` en la partición. Una consulta sin cambios deja intacto el JSONL. |
| I3 | Los ítems `unknown` reciben marca y rotan incluso con un cupo de uno. |
| I4 | En conflictos de contenido, `take-remote` usa el ítem de la misma respuesta, limpia título y cuerpo y recalcula el hash. Sin contenido vivo devuelve `usage` y conserva el conflicto. |
| I5 | La comprobación previa incluye reintentos `pending` con `item_id`. Los envíos `uncertain` siguen conciliándose por evento. |
| I6 | T-108 fix3 (`278e5fb`). S3 comprueba estados sin contenido y los aplica incluso con `structured_omitted`. Solo `take-remote` pide contenido de un id y conserva el conflicto con `usage` si excede el límite. Con servidores antiguos se prueban la partición en mitades, el máximo de 16 lecturas por pasada, la rotación, el bloqueo de `keep-local` y el aviso de `sync.omitted` en status y doctor. Una respuesta omitida borra `state_check_rejected`. |
| M1 | La búsqueda y el contexto omiten borrados. El journal permite seleccionarlos por `entry` o `sessionId`. |
| M2 | `sync.unknown` cuenta aparte las ediciones inaccesibles. Doctor indica cómo revisar el acceso y la cuenta se limpia al recuperar la lectura. |
| M3 | La resolución explícita propaga errores tipados, con salida 64 por uso inválido y 5 por fallo transitorio. |
| M4 | Los esquemas v1 de búsqueda declaran los booleanos opcionales `include_superseded` y `remote_deleted`. |
| M5 | Se comprueba `read` en el proyecto y en los scopes declarados por la clave. Un 403 de `get_observations` queda registrado y se borra al completar una lectura correcta. `memory status` indica `read_rejected` y `doctor` explica cómo recuperar el permiso. Se prueban tres pasadas con una clave de solo escritura y un 403 con permisos en caché. |
| M6 | `keep-local` conserva la versión, la validación y el estado remotos. Tras un 503, la siguiente pasada sube la edición sin reabrir el conflicto si la observación sigue igual. Se prueban observaciones vivas, borradas y sustituidas. |
| M7 | La sincronización elimina de `state-checks.json` los identificadores sin entrada local. Se comprueba que tras subir, consultar y olvidar cinco entradas, la siguiente pasada deja el fichero vacío de identificadores. |
| M8 | La sincronización borra el 403 si no quedan entradas que consultar o si una caché posterior confirma `read` para la clave y el proyecto. Se prueba con `forget` y con cupo cero. Si el servidor deja de anunciar `observation_state`, `memory status` y `doctor` dejan de atribuirlo a un rechazo de lectura. |
| F1 | T33 D3 muestra la excepción de `forget` y comprueba que la espera de red deja libre el cerrojo. Se simulan `EPERM`, `EBUSY` y `EACCES` al sustituir el almacén y eliminar el índice. La causa exacta de la incidencia en CI sigue sin confirmarse. |

## Abiertos

- La suite completa sigue pendiente. En este sandbox `npm test` falla con `spawn EPERM` al crear los procesos de prueba.
- Queda comprobar los resultados de las pruebas exclusivas de POSIX en la CI de Linux y macOS.
