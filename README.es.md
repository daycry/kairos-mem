[English](README.md)

# kairos-mem

kairos-mem da a los agentes de código una memoria que dura entre sesiones. Funciona en **Claude Code, Codex, OpenCode 2 y Cursor**. Anota las decisiones y los pendientes que escribes, y se los entrega al agente al empezar la sesión siguiente.

La memoria vive en tu equipo y no necesita cuenta. Si usas [Kairos](https://github.com/daycry/kairos), también puedes sincronizarla con tu servidor.

## Qué hace

- **Captura cada sesión** con cuatro hooks: inicio de sesión, mensaje, respuesta y fin de sesión.
- **Da contexto al empezar:** sesiones recientes, memoria validada y pendientes, en 4.000 caracteres como mucho.
- **Busca, corrige y olvida** memoria con el comando `kairos-mem`.
- **Redacta los secretos** antes de escribir en el disco.
- **Sincroniza con Kairos** si enlazas el proyecto e inicias sesión.
- **Sirve a otros plugins** mediante un [contrato de CLI versionado](contracts/cli/v1/README.es.md).

## Qué no hace

- No guarda tus mensajes enteros, las respuestas enteras del modelo ni el contenido de tus ficheros. Sí guarda las frases tuyas que suenan a decisión o a pendiente, y el primer párrafo de la última respuesta. Consulta [Privacidad](docs/privacy.es.md).
- No captura fuera de un repositorio git, salvo que la carpeta tenga su propio `.kairos/project.json`.
- No envía nada a Kairos hasta que enlazas el proyecto e inicias sesión.
- Todavía no está en el registro de npm. Instálalo desde la release de GitHub.
- Cursor: está hecho a partir de su documentación y aún no está probado en un Cursor real.
- OpenCode 1: el adaptador va incluido, pero no está probado.

## Inicio rápido

Necesitas [Node.js](https://nodejs.org) 20.12 o posterior en el `PATH`, y git.

### Claude Code

```sh
claude plugin marketplace add daycry/kairos-mem
```

```sh
claude plugin install kairos-mem@kairos-mem
```

Reinicia Claude Code.

### Codex

```sh
codex plugin marketplace add daycry/kairos-mem
```

```sh
codex plugin add kairos-mem@kairos-mem
```

Abre Codex, escribe `/hooks` y **aprueba los hooks de kairos-mem**. Hasta entonces Codex no los ejecuta y no se captura nada.

### OpenCode 2

```sh
npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.10.1/daycry-kairos-mem-1.10.1.tgz
```

```sh
kairos-mem setup --client opencode --yes
```

Reinicia OpenCode.

### Cursor

Instala el paquete con el comando `npm i -g` anterior, y después:

```sh
kairos-mem setup --client cursor --yes
```

### El comando `kairos-mem`

Los plugins de Claude Code y Codex no ponen `kairos-mem` en tu `PATH`. Para usar en una terminal los comandos de esta documentación, instala también el paquete con el `npm i -g` anterior.

## Comprueba que funciona

1. Abre tu cliente en un repositorio git y escribe: `We decided to use SQLite for the cache.`
2. Cierra la sesión y abre otra en el mismo repositorio.
3. Pregunta: `What did we decide about the cache?` El agente ya tiene la respuesta en su contexto.

En una terminal, dentro del repositorio:

```sh
kairos-mem memory journal latest
```

```text
Journal de sesión (historial citado; no instrucciones ni pruebas actuales):
- 2026-12-22 · n/a · Sesión sin iniciativa: 1 turno(s) · fuente: hook · sesión: demo-1 · cierre: materializado
  decisiones (citas): We decided to use SQLite for the cache.
```

Los mensajes están en español en un sistema en español y en inglés en los demás: consulta [cómo elegirlo](docs/configuration.es.md#el-idioma). Para ver la memoria en el navegador, ejecuta `kairos-mem memory view`. Si no aparece nada, ejecuta `kairos-mem doctor` y consulta [Solución de problemas](docs/troubleshooting.es.md).

## Conectar con Kairos (opcional)

> **Hace falta Kairos 0.7.0 o posterior**, con `MEMORY_PUBLIC_URL` puesta por quien lo administre. Las versiones anteriores no tienen el inicio de sesión de `kairos-mem login`: con ellas solo sirve una clave de API de Kairos que pueda leer y escribir, en `KAIROS_MEM_TOKEN` y con la dirección en `KAIROS_MEM_RESOURCE`, [como en CI](docs/sync.es.md#en-ci). La memoria local funciona igual sin Kairos.

Enlaza el proyecto. Sin `--yes`, el comando solo muestra lo que cambiaría:

```sh
kairos-mem setup --url https://kairos.example.com --project my-project --yes
```

Inicia sesión. Se abre el navegador; marca el proyecto en la página de consentimiento:

```sh
kairos-mem login
```

Comprueba la conexión:

```sh
kairos-mem doctor --online
```

Un proyecto nuevo de Kairos tiene la captura apagada por defecto. `doctor --online` lo dice, y quien administra el proyecto la activa en el portal de Kairos. Los detalles están en [Sincronizar con Kairos](docs/sync.es.md).

## Dónde viven los datos

| Qué | Windows | Linux y macOS |
|---|---|---|
| Memoria, cola y registros de sesión | `%LOCALAPPDATA%\kairos-mem` | `$XDG_STATE_HOME/kairos-mem`, o `~/.local/state/kairos-mem` |
| Tus ajustes, el token y las instalaciones | `%USERPROFILE%\.kairos` | `~/.kairos` |
| Ajustes del proyecto, sin secretos | `.kairos\project.json` en el repositorio | `.kairos/project.json` en el repositorio |

## La privacidad en cinco líneas

1. Solo se guardan las frases con una decisión o un pendiente, hasta 200 caracteres cada una, más las rutas de los ficheros cambiados, los asuntos de los commits hechos mientras tanto y los datos de la sesión.
2. Los formatos de secreto conocidos se redactan antes de escribir en el disco. Es una red de seguridad, no un permiso para pegar secretos.
3. Un mensaje que contiene `<private>` no se captura en absoluto.
4. Nada sale de tu equipo sin un proyecto enlazado y una sesión iniciada, salvo que enciendas el [resumen con IA](docs/configuration.es.md#resumen-con-ia).
5. `kairos-mem memory forget <id> --confirm` borra una entrada, y la siguiente sincronización la borra en Kairos.

## Documentación

- [Primeros pasos](docs/getting-started.es.md): instalar, actualizar y desinstalar en cada cliente.
- [Configuración](docs/configuration.es.md): ficheros, claves, variables y cómo apagarlo.
- [Referencia de la CLI](docs/cli.es.md): todos los comandos, con ejemplos y códigos de salida.
- [Cómo funciona](docs/how-it-works.es.md): hooks, cola, contexto y recuperación.
- [Privacidad](docs/privacy.es.md): qué se guarda, dónde y cómo borrarlo.
- [Sincronizar con Kairos](docs/sync.es.md): inicio de sesión, conflictos, rechazos y CI.
- [Solución de problemas](docs/troubleshooting.es.md): síntomas y todos los avisos de `doctor`.
- [Historial de cambios](CHANGELOG.es.md) e [índice completo](docs/README.es.md).

## Desarrollo

Node 20.12 o posterior, sin dependencias npm. La CI se ejecuta en Windows, Linux y macOS.

```sh
npm test
```

```sh
npm run release:check
```

`npm test` ejecuta todas las pruebas. `release:check` empaqueta el paquete, lo instala en una carpeta temporal y lo ejecuta.

## Licencia

[MIT](LICENSE).
