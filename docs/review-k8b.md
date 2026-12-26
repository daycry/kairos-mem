# Revisión de K8-b · T-81

Reúne las revisiones independientes de kairos-mem desde el candidato 1.0 (`7db5d86`, 2026-12-17) hasta hoy. La de K8-a está en [review-k8a.md](review-k8a.md).

- **Quién revisa:** siempre un revisor distinto de quien implementa, de solo lectura y sin el contexto del autor. Opus 5.5 hasta el 2026-12-21 y Opus 5.6 desde el 2026-12-22.
- **Qué significa «cerrado»:** la corrección está en el commit que se cita. Donde hubo otra pasada del revisor, se dice.
- **Dos partes:** primero la superficie de T-81 (inicio de sesión, almacén y fuga del token), revisada sobre el código actual. Después, lo que encontró cada revisión por versión.

## Superficie de T-81 sobre el código actual

Dos revisores leyeron entero el código de `97b259a` (la 1.5.0 más dos commits de pruebas) y lo probaron contra servidores propios, en Windows con Node 23.8. Correcciones en `44044c3`. Pruebas en `login.test.mjs`, `programs.test.mjs` y `secrets.test.mjs`.

| Punto | Resultado |
|---|---|
| `state` | Sin defectos: 32 bytes, ausente, vacío, repetido o ajeno se rechaza, y tres respuestas a la vez dan un solo canje |
| PKCE | Sin defectos: S256, y el verificador solo viaja al canje |
| `iss` y direcciones publicadas | Sin defectos: `iss` exacto, y ninguna dirección de otro servidor |
| Loopback | D1, D2, D4 y D9 |
| `resource`, permisos y red | D8, D10 e I3. Las redirecciones no se siguen en ninguna orden |
| Inicio con código (dispositivo) | D8 y M5 |
| Sustitución de sesión y `logout` | D3, D5, D6, D7 y M1 |
| Almacén del token | I2. Modo, ACL, enlaces, fichero dañado y clave por recurso: sin defectos |
| Fuga del token | I1, M2, M3 y M4. Argumentos de procesos, stderr, trazas, cola, vista web y registro MCP: sin defectos |

| Id | Grado | Defecto | Corrección |
|---|---|---|---|
| D1 | Critical | En Windows, `login` lanzaba `explorer.exe` por su nombre: se ejecutaba el que trajera el repositorio (CWE-427). Al comprobarlo vimos lo mismo con `git.exe` al resumir una sesión. **Afecta a todas las versiones hasta la 1.5.0** | Ruta completa para los programas de Windows, y solo carpetas absolutas del `PATH` para los demás |
| D2 | Important | `GET //` al puerto del inicio de sesión terminaba el proceso | Responde 400 y sigue |
| D3 | Important | Si no se podía guardar el token nuevo, quedaba vivo en Kairos sin avisar | Se revoca. Si tampoco se puede, se dice que hay que hacerlo en el portal |
| I1 | Important | `server_code` sacaba por la salida lo que respondiera el servidor, también el token | Solo admite una palabra con forma de código. Todo texto y campo de fuera se limpia |
| I2 | Important | En Windows, guardar el token fallaba si otro proceso lo estaba leyendo | Reintenta, y D3 cubre el fallo |
| I3, D10 | Important / Minor | El token viaja por `http://` a otro equipo sin aviso | `login` y `doctor` avisan. **No se rechaza: límite declarado** |
| D4 | Minor | Una conexión abierta del navegador, sin petición, mantenía vivo el proceso | Se cierran todas al terminar |
| D5 | Minor | Dos inicios a la vez podían dejar un token vivo sin dueño | Cerrojo al sustituir la sesión |
| D6, M1 | Minor | `logout` podía borrar la sesión que otro `login` acababa de guardar | Solo borra el token que leyó |
| D7 | Minor | La sesión anterior se revocaba después de otra petición; si se cortaba, seguía viva | Se revoca justo después de guardar la nueva |
| D8 | Minor | Respuestas del canje sin límite de tamaño, y un corte terminaba el inicio con código | Límite de 64 KiB. Un corte se reintenta |
| D9 | Minor | La página decía «ya tiene acceso» antes de saberlo | Espera al canje y dice cómo terminó |
| M2 | Minor | Un token repetido en otra caja, cortado o en Base64 no se limpiaba | Se limpian las tres formas |
| M3 | Minor | Campos de una respuesta correcta se guardaban o mostraban sin limpiar | Se limpian antes de guardar y mostrar |
| M4 | Minor | Los programas que lanza kairos-mem heredaban `KAIROS_MEM_TOKEN` | Ya no lo reciben |
| M5 | Minor | El código del dispositivo salía en un error si el servidor lo repetía | Se limpia. En un texto del usuario no se reconoce: **límite declarado** |
| M6 | Minor | El motor de redacción no reconoce algunas formas raras de un token en un texto | **Límite declarado:** el corpus es común con Kairos y se cambia con ellos |

**Una comprobación anterior no valía.** La revisión del 2026-12-17 probó un `git.exe` plantado y lo dio por bueno. La consola de los agentes tiene puesta la variable `NoDefaultCurrentDirectoryInExePath`, que Windows no trae, y con ella el fallo no se ve. La prueba nueva la quita antes de comprobar, y falla con el código anterior.

### Segunda pasada

Los mismos revisores repitieron sus casos sobre `44044c3`. **Los hallazgos críticos e importantes, y los del inicio de sesión, están cerrados.** Encontraron siete menores más, corregidos en `8c5b844` y `a8d7dda` con pruebas nuevas. No los dieron por bloqueantes.

| Grado | Defecto | Corrección |
|---|---|---|
| Minor | Tras una espera larga, cerrar la sesión anterior en Kairos fallaba porque la conexión ya no servía | Se intenta otra vez |
| Minor | Un programa ajeno que llamara a kairos-mem recibía `KAIROS_MEM_RESOURCE` sin el token, y fallaba | No recibe ninguna de las dos |
| Minor | La limpieza no reconocía una credencial con comillas, y una solo de cifras podía romper un número | Se limpia cada texto y cada clave, nunca los números |
| Minor | Un proyecto llamado `mp_algo` salía tapado en los errores | Se exige la longitud de una clave |
| Minor | La fecha de un conflicto se guardaba sin limpiar (resto de M3) | Se limpia todo lo que devuelve una herramienta |
| Minor | Un cerrojo abandonado podía bloquear `login` 24 horas | Caduca a los 5 minutos, y el error dice qué fichero es |
| Minor | Prueba lenta con cuatro inicios a la vez | Tres |

- **Guardar con el fichero ocupado:** la espera de I2 se contaba por intentos, y en una máquina rápida se quedaba en 2 segundos. Lo descubrió la CI de Windows con Node 20.12. `03f995e` cuenta tiempo, 5 segundos; lo cubre la prueba que fallaba, sin otra pasada del revisor.
- **Fallo sin explicar del todo:** esa prueba y la de varios inicios a la vez habían fallado una vez al revisor, en una ejecución que cortó por tiempo. La primera encaja con lo anterior. La segunda no se ha vuelto a ver.
- **Resto de M2, límite declarado:** el resultado de `call` puede llevar un trozo del token si el servidor lo repite cortado, en hexadecimal o partido en líneas.

### Tercera pasada

Solo sobre `44044c3..a8d7dda`. Los menores están cerrados, y las pruebas nuevas fallan con el código anterior. No encontró nada que bloquee. Quedan tres observaciones, sin corregir:

- **CI con una sesión guardada:** si la máquina tiene además un `kairos-mem login` para ese servidor, un enriquecedor que llame a kairos-mem usa esa sesión, porque ya no recibe la credencial de CI.
- **Credencial de menos de 8 caracteres:** la limpieza puede tapar palabras normales de una respuesta. Las claves de Kairos tienen 43.
- **Respuesta con miles de niveles anidados:** esa pasada falla. Hace falta un servidor hostil.

## Revisiones por versión

### 1.0 · seguridad del candidato (`7db5d86`, 2026-12-17)

Corregido en `41937c2`, salvo donde se indica.

| Id | Grado | Defecto | Cierre |
|---|---|---|---|
| I1 | Important | Una edición posterior a la subida no llegaba a Kairos | Sube como la versión siguiente |
| I2 | Important | Un rechazo de la herramienta (`isError`) contaba como éxito | Es un rechazo |
| I3 | Important | Desde una subcarpeta, la memoria iba a otra partición | Se decide por la raíz del proyecto |
| I4 | Important | Sin navegador, `login` terminaba con un error | Sigue con la dirección impresa |
| M1 a M4 | Minor | `doctor` fallaba con un enlace roto; aviso de sincronización parada que nunca salía; borrado sin avisar a Kairos en `depurar`; permisos de la configuración ampliados | Corregidos |
| M5 | Minor | El token en Windows no tenía permisos propios | `f8c8eb2` (S1 de K8-a) |

### 1.0 · calidad de las pruebas (2026-12-17)

34 cambios introducidos a propósito: 28 detectados y 6 no. Los seis eran la ruta exacta `/callback` (M03), abrir el navegador sin shell (M06), la limpieza del secreto en dos sitios (M07 y M34), el enlace antes de purgar (M33), reenviar el mismo evento (M26) y `<private>` al guardar (M27). `a9db0d8` añade pruebas para todos.

### 1.0 · traer lo curado en el portal (S3, 2026-12-21)

Cinco pasadas sobre `13f48a6`, `715cfe6`, `c1d6fea`, `c0126f4` y `52374e3`.

| Id | Grado | Defecto | Cierre |
|---|---|---|---|
| C1 | Critical | Si fallaba la lectura previa, no subía nada | `13f48a6`; el diagnóstico que faltaba, en `715cfe6` |
| I1 | Important | La versión podía bajar y repetir un identificador de evento | `13f48a6` |
| I2 | Important | Cada comprobación sin cambios hacía crecer el almacén | `13f48a6` |
| I3 | Important | Las entradas desconocidas agotaban el cupo de cada pasada | `13f48a6` |
| I4 | Important | `take-remote` dejaba el texto local distinto del remoto sin decirlo | `13f48a6` |
| I5 | Important | Una entrada pendiente podía pisar un cambio del portal | `13f48a6` |
| M1 a M4 | Minor | Consultas explícitas que ocultaban lo borrado; pendientes sin remedio; códigos de salida; esquemas sin los campos nuevos | `13f48a6` |
| 2.ª pasada | 3 Minor | Lectura rechazada sin diagnóstico; `keep-local` perdido en un corte; identificadores olvidados | `715cfe6` |
| 3.ª pasada | Minor | Una marca de rechazo que no se borraba | `c1d6fea` |
| Respuesta omitida | Important | Una entrada que nunca cabe en la respuesta no subía ni se explicaba | `52374e3`, con Kairos que conserva los estados. **Con un Kairos anterior queda el aviso: límite declarado** |
| Respuesta omitida | 3 Minor | Lecturas sin tope; marca antigua; conflicto sin salida | `52374e3` |
| Última | 2 Minor | Prueba que no cubría los aplazados; cuenta de comprobados | `52374e3` |

### 1.0 · prueba con el Kairos real, ledger y rechazos (2026-12-21)

| Revisión | Defectos | Cierre |
|---|---|---|
| `kairos-it` | 1 Critical (puerto sin fijar), 1 Important (podía escuchar fuera de `127.0.0.1`) y 4 Minor | `a81fcd1` |
| Preparación y ledger | 5 Minor, y otro de `release.yml` | `20586c8` |
| Motivo de un rechazo | 3 Minor: aviso que no se borraba, token en el motivo y ejecutor sin prueba | `c8d6e20` |

### 1.0 · auditoría antes de publicar (2026-12-22)

| Revisión | Grado | Defecto | Cierre |
|---|---|---|---|
| Primera, I1 a I4 | Important | `session_captured` decía «no» sin saberlo: captura apagada a ratos, cierre lento, cambio de partición y fallo al escribir | `b1cb884` |
| Primera, I5 | Important | Los pendientes se perdían al recortar el contexto | `b1cb884`, completado en `da06ecc` (N6) |
| Primera, I6 | Important | Memorias validadas que no llegaban a nadie | `b1cb884` |
| Primera, I7 | Important | Un `install.json` manipulado se quedaba para siempre | `b1cb884` |
| Primera | 12 Minor | Cuentas de descartadas, reloj, enlaces, coste, pruebas y documentos | `b1cb884`; los documentos, en `da06ecc` |
| Segunda, N1 | Critical | OpenCode 2 no cargaba el plugin | `da06ecc` |
| Segunda, N2 | Important | En OpenCode se capturaban los subagentes | `da06ecc` |
| Segunda, N3 | Important | Mover una sesión mezclaba proyectos | `da06ecc` |
| Segunda, N4 | Important | OpenCode 1 recibía una clave que no lee | `da06ecc` |
| Segunda, N5 a N11 | 7 Minor | Entradas ajenas borradas, contexto pequeño, sincronización, validación, plazo, documentos y rama de la release | `da06ecc` |
| Tercera, I-1 | Important | Un proceso que no arranca podía cerrar OpenCode | `5db626e` |
| Tercera | 5 Minor | Volta y mise, clave antigua, aviso de Codex, tiempos y comentario | `5db626e` |
| Cuarta | 3 Minor | Título escrito a mano y tabla con comillas; contexto por iniciativa | `afce73c`; el tercero, en `memoryContext` (hoy también pide sesiones útiles) |

### 1.1 (2026-12-22)

| Revisión | Grado | Defecto | Cierre |
|---|---|---|---|
| Primera, 1 | Important | Un pendiente de hace meses salía como reciente | `1088683` |
| Primera, 2 a 8 | 7 Minor | Borrado perdido, prueba en falso verde, cerrojo viejo, compactación, 404 repetido, sesiones vacías y medición | `1088683`; el séptimo, en `d7db05a` |
| Segunda, 1 | Important | Un error en los ajustes borraba turnos capturados | `d7db05a` |
| Segunda, 2 | Important | Los pasos para mover la memoria la dejaban oculta | `d7db05a` |
| Segunda, 3 | Important | El inicio leía todas las sesiones | `d7db05a` |
| Segunda, 4 | Important | Privacidad no decía lo que envía el resumen con IA | `d7db05a` |
| Segunda, 5 a 8 | 4 Minor | Enlace, `journal.turns`, aviso falso y documentos | `d7db05a` |
| Tercera | 3 Minor | Sesión que solo está en la cola, diario sin almacén y un paso de la guía | `ece790e` |
| Ficheros de otro repositorio, 1 y 3 | Important | Una carpeta enlazada o las variables `GIT_*` traían nombres de otro repositorio | `2f14833` |
| Ficheros de otro repositorio, 2 y 4 | Minor | Un worktree enlazado perdía sus ficheros; `.git` vacío dentro de otro | `2f14833` |
| Segunda pasada, 1 | Important | Un nombre muy largo podía perder la sesión | `47c24fc` |
| Segunda pasada, 2 | Minor | Protección anulada si la ruta lleva el separador de listas | **Abierto, límite declarado:** hace falta un `.git` vacío dentro de otro repositorio y una ruta con `;` o `:` |
| Tercera pasada | Anterior | Una ruta de más de 500 caracteres perdía la sesión | `c2233fa` (1.2) |

### 1.2 (2026-12-23)

| Revisión | Grado | Defecto | Cierre |
|---|---|---|---|
| Primera, 1 a 6 | 6 Important | Secreto en el asunto de un commit; `<private>` que vaciaba la sesión; memoria perdida en `--join`; fechas cambiadas; commits de otra carpeta; ficheros borrados al cerrar dos veces | `b98577b` |
| Primera, 7 a 12 | 6 Medium | Exportar e importar, commits, copia de la cola y decisiones | `b98577b`; restos de 9, 11 y 15, en `e078eab` |
| Primera, 13 a 18 | 6 Minor | Carácter en un commit, firma de git, entrada que bloquea, dirección, coste y disco sin enlaces | `b98577b` |
| Segunda, A | Important | `--join` con un enlace incompleto escondía la memoria | `e078eab` |
| Segunda, B y C | 2 Medium | Edición cortada que se perdía; lo olvidado volvía | `e078eab`; B se cerró en `12e7eef` |
| Segunda, D a G | 4 Minor | Worktree borrado, `amend`, búsqueda y cambio de enlace | `e078eab` |
| Tercera, B | Bloqueaba | Falso conflicto con la subida propia cortada | `12e7eef` |
| Cuarta | — | Sin nada que bloquee. Repitió 16 casos | — |

### 1.3 y 1.4 (2026-12-23)

| Revisión | Grado | Defecto | Cierre |
|---|---|---|---|
| 1.3, B1 | Bloqueaba | Extractos malos en las sesiones en inglés | `998b1a1` |
| 1.3, W1 a W6 | 6 menores | Borrado, título, idioma, documentos, índice y listas dañadas | `998b1a1`, comprobado en otra pasada |
| 1.4, redacción | Important | Una sesión guardada por la 1.3 aún podía subir un token nuevo en claro | `69aeaa7`: todo se limpia al salir |
| 1.4, redacción | 2 Minor | Otros campos antiguos en claro; un rechazo falso muy raro | `69aeaa7`; el segundo se acepta |
| 1.4, búsqueda, 1 a 3 | 3 Important | Secreto en una exportación, emoji pegado a una palabra y candidatos que volvían | `c607b22` |
| 1.4, búsqueda, 4 a 8 | 5 Minor | Salidas en claro, lentitud, entrada dañada y extracto | `c607b22`. **El 4, límite declarado:** una subida cortada se repite tal como salió |
| 1.4, segunda | Important | Una palabra normal encontraba todo lo que llevara una común | `cd4f72d` |
| 1.4, segunda y tercera | 7 Minor | Búsquedas en chino, extracto y huellas de los candidatos | `cd4f72d` y `fe79550` |
| 1.4.1, primera | 2 Important | Una aprobación iba a otro candidato; una decisión ocultaba otras | `093a1ab` |
| 1.4.1 | 5 Minor | Decisiones que vuelven, documentos, lentitud y datos dañados | `093a1ab` y `d57120d`, comprobado en otra pasada |

### 1.4.2, 1.4.3 y 1.5.0 (2026-12-23 y 24)

| Revisión | Grado | Defecto | Cierre |
|---|---|---|---|
| 1.4.2, primera | 2 Important | Las guías llevaban a un inicio de sesión que ese Kairos no tenía, y una hacía borrar la clave | `6ed58e1` |
| 1.4.2, segunda | Important | El primer paso aún costaba la clave | `b3e6e59` |
| 1.4.2 | 12 Minor | Mensajes, skill y guías | `6ed58e1`, `b3e6e59` y `28c7ddb` |
| 1.4.3 | 6 Minor | `logout` sin revocar, texto del servidor en la terminal, `null`, prueba de `iss` y guías | `a52bb3f`, comprobado en otra pasada |
| 1.5.0, Cursor | 1 mayor, 6 menores y 5 detalles | Cierre cortado en PowerShell; `--client all`, comillas, acentos, carpetas y pruebas | `2e409f6`, comprobado en otra pasada |
| 1.5.0, sincronización, 1 | Mayor | Se tomaba como propia la entrada de otro equipo, y olvidarla la borraba | `efb7a8f` |
| 1.5.0, sincronización, 2 y 3 | 2 mayores | `admin` no contaba como escritura; un fallo de red perdía borrados | `efb7a8f` |
| 1.5.0, sincronización | 6 menores y 5 detalles | Permisos de la clave, credencial en una búsqueda, conflictos y pruebas | `efb7a8f` |
| 1.5.0, tercera | 2 menores y 2 detalles | El mismo texto en conflicto si no cabía; pruebas y documentos | `a71a973` |
| 1.5.0, cuarta | 2 menores y 3 detalles | `Retry-After`, aviso de `MEMORY_PUBLIC_URL`, prueba y nombre del menú | `10525c1`, **sin otra pasada**. El nombre del menú espera al portal nuevo |

### 1.6.0 (2026-12-24)

Cuatro pasadas sobre lo que cambia frente a la 1.5.1: códigos de rechazo de Kairos, y borrados tras una subida cortada.

| Revisión | Defecto | Cierre |
|---|---|---|
| Primera | Olvidar una entrada tras una caída dejaba su texto en Kairos, y tres entradas que fallaban siempre bloqueaban el resto | `a0f75b5` |
| Segunda | Olvidar tras una subida cortada podía borrar el texto de otra persona; si no había llegado nada, el `source` quedaba inutilizable; borrar lo que ya se había borrado en el portal no terminaba; tras una caída, lo que fallaba seguía delante | `84f2702` |
| Tercera | El texto propio quedaba vivo tras un rechazo posterior; sin la copia de los permisos podía borrarse el texto nuevo; sin fecha, el de otra persona | `792811f` |
| Cuarta («publicable») | Se perdía un borrado si la entrada se guardaba y olvidaba durante el envío; una línea repetida contaba dos veces | `f16afd2`, **sin otra pasada** |

Lo que viene después solo cambia pruebas, documentos y los datos de Kairos 0.8.0.

### 1.7.0 (2026-12-25)

Dos pasadas sobre la guía para dejar el 0.4 y la línea de `doctor` sobre el MCP, con el cliente 0.4.2 y Codex, OpenCode y Claude Code reales.

| Revisión | Defecto | Cierre |
|---|---|---|
| Primera | Con Codex, migrar proyecto a proyecto impedía que arrancara en los que seguían en el 0.4; la cola podía parecer vacía con capturas solo en memoria; una prueba dependía de la configuración del equipo; cuatro menores | `64d573e` |
| Segunda | `doctor` abría las carpetas de los demás proyectos de Claude Code y podía esperar segundos por una unidad de red; la guía dejaba sincronizando solo el último proyecto; un fichero de clave compartido se borraba antes de tiempo | Commit siguiente a `64d573e`, **sin otra pasada** |

## Límites declarados

- **`http://` a otro equipo:** se avisa, no se rechaza.
- **Texto del usuario con un código de dispositivo o un token deformado:** el motor de redacción común no lo reconoce (M5 y M6).
- **Codex en Windows con `cmd.exe`:** el plugin llama a `node` por su nombre. Codex usa PowerShell, que no busca en la carpeta actual; con `cmd.exe` como alternativa sí lo haría. `setup --client codex` registra la ruta completa.
- **Subida cortada antes de la 1.4:** se repite tal como salió, con lo que llevara entonces.
- **Entrada demasiado grande con un Kairos anterior a los estados:** se avisa, y no se reconcilia.
- **Olvidar una primera subida cortada:** puede quedar la copia en Kairos ([registro](audit-backlog.md)).
- **Sin comprobar:** una cuenta real de Google (T-102), Cursor real y la aceptación manual (T-80).
