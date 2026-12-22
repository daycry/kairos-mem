# Historial de cambios

## 1.0.0

- La memoria funciona primero en local, sin cuenta. Captura datos de sesión sin guardar el texto de los mensajes y permite buscar y curar recuerdos.
- La CLI de contrato y el contrato de memoria v1 permiten que otros plugins consulten y guarden memoria.
- El inicio de sesión con OAuth permite sincronizar la memoria con Kairos. Los cambios de curación del portal vuelven al almacén local (S3).
- Los hooks se quedan en tres: `SessionStart`, `UserPromptSubmit` y `SessionEnd`. Ya no se arranca un proceso por cada herramienta que usa el agente.
- El contexto inicial dice cada cosa una sola vez y ocupa como mucho 4.000 caracteres.
- `memory journal status` muestra las sesiones descartadas y por qué. `status --session-id` dice a otro plugin si kairos-mem capturó una sesión.
- Con varios perfiles de un cliente, `~/.kairos/install.json` recuerda todas las instalaciones y ofrece la más nueva que exista.
- El plugin integra la captura y la recuperación de contexto en Claude Code, Codex y OpenCode, en sus versiones 1 y 2. En OpenCode 2 hace falta el servicio o una sesión interactiva: `opencode run --standalone` termina antes de activar los plugins.
- Sin cuenta de Kairos, `kairos-mem setup --client` registra solo la captura local.

Esta versión sustituye a `@daycry/kairos` 0.4.x. Se retiran el runtime por proyecto, la lectura de claves desde fichero (`--key-file`), el puente MCP por stdio y las herramientas `code_*`. En CI siguen siendo válidas las credenciales de servicio con `KAIROS_MEM_TOKEN` y `KAIROS_MEM_RESOURCE`. Consulta la [guía de actualización desde 0.4](https://github.com/daycry/kairos-mem/blob/HEAD/docs/upgrade-from-0.4.md).
