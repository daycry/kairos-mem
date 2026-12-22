# kairos-mem

Plugin de memoria de [Kairos](https://github.com/daycry/kairos) para **Claude Code, Codex y OpenCode**, con o sin [custom-agents](https://github.com/daycry/custom-agents).

La memoria funciona en local sin cuenta. Con `kairos-mem login` puedes sincronizarla con Kairos. Consulta los [cambios de la versión 1.0.0](CHANGELOG.md).

## Funciones de la versión 1.0.0

- **Conexión con un comando:** `kairos-mem login` entra con Google mediante el servidor OAuth de Kairos. Usa PKCE con redirección a loopback o, si no hay navegador, el flujo de dispositivo (RFC 8628). No hay claves que copiar a mano.
- **Registro del MCP de Kairos** en los tres clientes, con el OAuth nativo de cada uno.
- **Captura de sesiones** con hooks, una cola local con reintentos y conciliación, y redacción local verificada contra el contrato `redaction-cases.json` de Kairos.
- **`kairos-mem doctor`** para diagnosticar la instalación, el token, la cola y la conexión.
- **Skills** que enseñan a cualquier agente a consultar y guardar memoria.
- **CLI de contrato** para otros plugins: `version`, `status`, `call` y `token`, con salida JSON versionada.

Funciona igual con o sin custom-agents.

## Instalación

- **Claude Code:** `claude plugin marketplace add daycry/kairos-mem` y después `claude plugin install kairos-mem@kairos-mem`.
- **Codex:** `codex plugin marketplace add daycry/kairos-mem` y después `codex plugin add kairos-mem@kairos-mem`. **Aprueba sus hooks** cuando Codex te lo pida al abrirlo: hasta entonces no los ejecuta, y `kairos-mem` no captura ni recuerda nada.
- **OpenCode 2, o la CLI sin plugin:** instala el paquete de la [release](https://github.com/daycry/kairos-mem/releases) y registra el cliente:

  ```sh
  npm i -g https://github.com/daycry/kairos-mem/releases/download/kairos-mem--v1.0.0/daycry-kairos-mem-1.0.0.tgz
  kairos-mem setup --client opencode --yes
  ```

El paquete todavía no está en el registro de npm: instálalo desde la release. `SHA256SUMS` trae su sha256.

## Documentación

- [Contrato de la CLI v1](contracts/cli/v1/README.md): `version`, `status`, `call` y `token`, con sus esquemas JSON, códigos de salida y ejemplos.
- [Plan de extracción](docs/plan-extraccion.md): qué se trae del monorepo, cómo se conserva la historia, la estructura del plugin, la CLI de contrato, la CI y el impacto en custom-agents.

## Desarrollo

Node ≥ 20.12, sin dependencias npm. `npm test` ejecuta todas las pruebas: el contrato de la CLI contra un Kairos simulado, los manifiestos y los ficheros vendorizados.

## Licencia

MIT, como el cliente de origen.
