[English](acceptance.md)

# Prueba de aceptación de la distribución (T-80, CA-75 y CA-78)

Es manual y **necesita el OK del usuario**: instala en perfiles limpios de los clientes y usa una instancia real de Kairos. Se hace antes de publicar la 1.0.0 (F4).

## 1. `kairos-mem` sola, en Claude Code, Codex y OpenCode

Para cada cliente, en un perfil limpio y en un repositorio git de prueba:

1. Instala `kairos-mem`: en Claude Code y Codex desde el marketplace `daycry/kairos-mem` (en Codex, aprueba los hooks del plugin cuando lo pida); en OpenCode, con el `.tgz` de la release y `kairos-mem setup --client opencode --yes`.
2. **Sin cuenta (CA-78, modo local):** abre una sesión, escribe un turno con una decisión («Decidimos …») y ciérrala. Abre otra sesión: el contexto inicial cita esa decisión. `kairos-mem memory search "<palabra>"` la encuentra.
3. `kairos-mem setup --url <url> --project <id> --yes` y `kairos-mem login`.
4. Abre y cierra otra sesión. Comprueba que `kairos-mem memory status --json` acaba con `sync.pending: 0`, y que la entrada aparece una sola vez en Kairos.
5. **Desde una segunda máquina** con el mismo login: `kairos-mem memory search "<palabra>" --scope all` encuentra la entrada subida.
6. `kairos-mem doctor --online` termina sin avisos.

## 2. Claude Code con custom-agents 5.0.0

1. Instala custom-agents 5.0.0 desde el marketplace `daycry`. La dependencia `kairos-mem` se resuelve; si `kairos-mem` ya estaba instalada desde su propio marketplace, se reutiliza.
2. Solo `kairos-mem` captura: no hay logs `.claude/session-prompts-*` nuevos de custom-agents, y `kairos-mem memory status` no muestra el aviso de doble captura.
3. El `/doctor` de custom-agents reconoce el proveedor (`contracts.memory: "1"`) y el enriquecedor registrado.

Anota el resultado de cada paso, con fecha, versión y cliente, en el ledger de Kairos (T-80).
