# Historial de cambios

## 1.0.0

- La memoria funciona primero en local, sin cuenta. Captura datos de sesión sin guardar el texto de los mensajes y permite buscar y curar recuerdos.
- La CLI de contrato y el contrato de memoria v1 permiten que otros plugins consulten y guarden memoria.
- El inicio de sesión con OAuth permite sincronizar la memoria con Kairos. Los cambios de curación del portal vuelven al almacén local (S3).
- El plugin integra la captura y la recuperación de contexto en Claude Code, Codex y OpenCode.

Esta versión sustituye a `@daycry/kairos` 0.4.x. Se retiran el runtime por proyecto, la lectura de claves desde fichero (`--key-file`), el puente MCP por stdio y las herramientas `code_*`. En CI siguen siendo válidas las credenciales de servicio con `KAIROS_MEM_TOKEN` y `KAIROS_MEM_RESOURCE`. Consulta la [guía de actualización desde 0.4](https://github.com/daycry/kairos-mem/blob/HEAD/docs/upgrade-from-0.4.md).
