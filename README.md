# kairos-mem

Plugin de memoria de [Kairos](https://github.com/daycry/kairos) para **Claude Code, Codex y OpenCode**, con o sin [custom-agents](https://github.com/daycry/custom-agents).

> **Estado: esqueleto 1.0 (`1.0.0-alpha.0`).** Ya funcionan los manifiestos del plugin, las skills y la CLI de contrato (`version`, `status`, `call` y `token`), probada contra un Kairos simulado. Todavía no hay `login` ni captura de sesiones: llegan cuando se extraiga el cliente del monorepo de Kairos (`client/`, paquete `@daycry/kairos` 0.4.2), al terminar el hito H1 de la iniciativa `identity-oauth`. Hasta entonces, el cliente vigente sigue en el monorepo.

## Contenido previsto (v1.0.0)

- **Conexión con un comando:** `kairos-mem login` entra con Google mediante el servidor OAuth de Kairos. Usa PKCE con redirección a loopback o, si no hay navegador, el flujo de dispositivo (RFC 8628). No hay claves que copiar a mano.
- **Registro del MCP de Kairos** en los tres clientes, con el OAuth nativo de cada uno.
- **Captura de sesiones** con hooks, una cola local con reintentos y conciliación, y redacción local verificada contra el contrato `redaction-cases.json` de Kairos.
- **`kairos-mem doctor`** para diagnosticar la instalación, el token, la cola y la conexión.
- **Skills** que enseñan a cualquier agente a consultar y guardar memoria.
- **CLI de contrato** para otros plugins: `version`, `status`, `call` y `token`, con salida JSON versionada.

Se instala sola, desde su propio marketplace (`claude plugin marketplace add daycry/kairos-mem`), y funciona igual con o sin custom-agents.

## Documentación

- [Contrato de la CLI v1](contracts/cli/v1/README.md): `version`, `status`, `call` y `token`, con sus esquemas JSON, códigos de salida y ejemplos.
- [Plan de extracción](docs/plan-extraccion.md): qué se trae del monorepo, cómo se conserva la historia, la estructura del plugin, la CLI de contrato, la CI y el impacto en custom-agents.

## Desarrollo

Node ≥ 20.12, sin dependencias npm. `npm test` ejecuta todas las pruebas: el contrato de la CLI contra un Kairos simulado, los manifiestos y los ficheros vendorizados.

## Licencia

MIT, como el cliente de origen.
