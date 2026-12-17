# Paridad del port del journal

> Revisión de la tabla de paridad (§16 de [`port-journal-spec.md`](port-journal-spec.md), 427 filas) frente al código y las pruebas de `kairos-mem` tras L2a–L2e (`baad9dd`). Fecha: 2026-12-17. Las decisiones de adaptación son las de [`port-journal-design.md`](port-journal-design.md). Cumple lo que pide el §7 del diseño: una columna «kairos-mem» con `port`, `adapt` o `n/a` y la prueba equivalente.

Cómo se ha clasificado cada fila:

- `port`: el comportamiento aplica a kairos-mem y debe ser equivalente.
- `adapt`: aplica en forma adaptada: almacén local en lugar de Markdown en el repositorio, `.kairos/project.json` y `~/.kairos/config.json` en lugar de `.claude/dev.json`, enriquecedor en lugar del usage-meter y los ledgers, `kairos-mem memory journal …` en lugar de `journal.py …`, y exit 64 en lugar de 2.
- `n/a`: no aplica según el §7 del diseño o el §15 de la especificación. La nota dice por qué.
- «Cubierta por»: la prueba de kairos-mem que afirma ese comportamiento, aunque sea en parte. Si es en parte, la nota dice qué queda fuera. Se ha leído el cuerpo de cada prueba, no solo su título. Por ejemplo, M9 solo prueba `max`, y M15 no prueba la parte «a materialized one never» de su título.
- Para cada fila `port`/`adapt` sin prueba se ha leído el código para saber si el comportamiento ya está implementado (§3).
- Los bugs del §4 se han verificado leyendo el código. Donde se indica, además se han reproducido con un script sobre un proyecto temporal, sin tocar `lib/` ni `tests/`.

## 0. Estado tras L2f (2026-12-17)

Las 116 filas que estaban «implementado, sin prueba» (§3.1) ya tienen prueba. Las escribieron tres revisores independientes, cada uno con la fila original citada encima de cada prueba:

| Fichero | Pruebas | Alcance |
|---|---:|---|
| `tests/journal-recover.test.mjs` | 44 | §7 `recover`, incluida la mitad «una materializada nunca» que M15 no comprobaba |
| `tests/journal-replay.test.mjs` | 42 | §5 cola y §6 `replay`, incluido el presupuesto que M9 no comprobaba |
| `tests/journal-parity-misc.test.mjs` | 49 | §3, §4, §8, §10, §11, §13 y §14 |

Encontraron tres fallos más, ya corregidos:
- `adoptPending` seguía una carpeta `pending/` que fuera un enlace o una junction.
- La purga de logs seguía una carpeta `prompts/` que fuera un enlace o una junction. Ahora todas las carpetas del journal tienen que ser directorios reales (`isRealDir`).
- `recover` abortaba toda la pasada si fallaba la lectura de la entrada previa de una sesión.

Además, `atomicWrite` del almacén ya no deja el temporal cuando falla la escritura.

No se pueden comprobar aquí, y quedan omitidas con su motivo:
- el log en `0600` (solo POSIX);
- el pendiente como enlace simbólico (en esta máquina no hay privilegio para crearlos; la variante con enlace duro sí se prueba);
- el `fsync` fallido dentro de la cola (no hay punto de inyección).

Las 81 filas de §3.2 siguen como decidió [`port-journal-design.md`](port-journal-design.md) §9. La tabla de §5 conserva la clasificación original: las filas que cubre L2f aparecen como `—` en «Cubierta por».

## 1. Resumen

| Clase | Filas | Cubiertas | Sin cubrir |
|---|---:|---:|---:|
| `port` | 224 | 95 | 129 |
| `adapt` | 127 | 53 | 74 |
| `n/a` | 76 | — | — |
| **Total** | **427** | **148** de 351 | **203** de 351 |

De las 203 filas `port`/`adapt` sin prueba: 116 tienen el comportamiento implementado en el código, 81 describen comportamiento que falta y 6 están implementadas con un bug verificado (§3).

## 2. Leyenda de las pruebas de kairos-mem

| ID | Prueba (`fichero::nombre`) |
|---|---|
| P1 | `tests/journal-prompt.test.mjs::one JSON line per turn and per session, with only the extracted state` |
| P2 | `tests/journal-prompt.test.mjs::nothing is written in the repository` |
| P3 | `tests/journal-prompt.test.mjs::a turn with <private>, in any case or position, writes nothing and leaves the log as it was` |
| P4 | `tests/journal-prompt.test.mjs::a private turn in a new session does not create its log` |
| P5 | `tests/journal-prompt.test.mjs::<caso> writes nothing` (array, null, sin `session_id`, `session_id` vacío, prompt vacío, prompt no texto) |
| P6 | `tests/journal-prompt.test.mjs::a subagent (agent_id) writes nothing; agent_type alone is not a subagent mark` |
| P7 | `tests/journal-prompt.test.mjs::outside a git repository nothing is captured and nothing is created` |
| P8 | `tests/journal-prompt.test.mjs::from a subdirectory it captures into the repository partition` |
| P9 | `tests/journal-prompt.test.mjs::capture "off" in the project removes every capture log: turning it off is not a pause` |
| P10 | `tests/journal-prompt.test.mjs::capture "off" for the user applies to every project` |
| P11 | `tests/journal-prompt.test.mjs::journal.turns false records no turns and only purges logs older than 30 days` |
| P12 | `tests/journal-prompt.test.mjs::a capture purges logs of other sessions older than 30 days` |
| P13 | `tests/journal-prompt.test.mjs::a broken project.json captures nothing rather than guess the partition` |
| P14 | `tests/journal-prompt.test.mjs::a broken user config falls back to the defaults` |
| P15 | `tests/journal-prompt.test.mjs::obvious secrets never reach the log, without false positives` |
| P16 | `tests/journal-prompt.test.mjs::the turn is clipped to 4000 characters, after redaction` |
| P17 | `tests/journal-prompt.test.mjs::a private key without its END is redacted to the end` |
| P18 | `tests/journal-prompt.test.mjs::Spanish and English markers at sentence level; other sentences do not count` |
| P19 | `tests/journal-prompt.test.mjs::items are deduplicated without case, clipped and capped` |
| P20 | `tests/journal-prompt.test.mjs::a bullet is stripped and a sentence starting with < is ignored` |
| P21 | `tests/journal-prompt.test.mjs::a log over the cap keeps its last half from a whole line, with the new turn` |
| P22 | `tests/journal-prompt.test.mjs::readRecords ignores broken lines and a missing log` |
| P23 | `tests/journal-prompt.test.mjs::the transcript path is kept only when it is the session's own file under the Claude projects folder` |
| P24 | `tests/journal-prompt.test.mjs::never writes stdout or stderr and always exits 0, even with garbage` |
| P25 | `tests/journal-prompt.test.mjs::3 rounds of 8 concurrent captures keep the 24 turns` |
| E1 | `tests/journal-end.test.mjs::has exactly the fields of the contract and no conversation text` |
| E2 | `tests/journal-end.test.mjs::event_id hashes the log content, not the sequence` |
| E3 | `tests/journal-end.test.mjs::closing twice without new turns gives one envelope; a new turn gives another` |
| E4 | `tests/journal-end.test.mjs::without any turn there is still an envelope (the session may have changed files)` |
| E5 | `tests/journal-end.test.mjs::the reason is normalized` |
| E6 | `tests/journal-end.test.mjs::<caso> writes nothing` (subagente, sin `session_id`, captura `off`) |
| E7 | `tests/journal-end.test.mjs::outside a git repository nothing is written` |
| E8 | `tests/journal-end.test.mjs::out of the process budget, the envelope stays pending for the next start` |
| E9 | `tests/journal-end.test.mjs::published, the pending file is removed` |
| E10 | `tests/journal-end.test.mjs::a queue that cannot be written keeps the pending file and says so on stderr` |
| E11 | `tests/journal-end.test.mjs::an existing pending file counts only if it is the same event and session` |
| E12 | `tests/journal-end.test.mjs::write is idempotent across the four folders` |
| E13 | `tests/journal-end.test.mjs::claim takes the oldest first and complete writes the manifest` |
| E14 | `tests/journal-end.test.mjs::a requeued item waits its backoff, and goes to dead-letter after three attempts` |
| E15 | `tests/journal-end.test.mjs::an item left in processing longer than its TTL goes back to the outbox` |
| E16 | `tests/journal-end.test.mjs::another process holding the claim lock gets nothing` |
| E17 | `tests/journal-end.test.mjs::done/ older than 30 days and orphan temporaries are purged; dead-letter is kept` |
| E18 | `tests/journal-end.test.mjs::capturedSessionIds lists the sessions of outbox, processing and done` |
| E19 | `tests/journal-end.test.mjs::SessionEnd publishes an envelope, prints nothing and exits 0` |
| E20 | `tests/journal-end.test.mjs::a payload over the limit is refused with a hint, without an envelope` |
| E21 | `tests/journal-end.test.mjs::the capture modules never reach the network, git or other processes` |
| M1 | `tests/journal-materialize.test.mjs::materializes an envelope into one session entry with the filter mark` |
| M2 | `tests/journal-materialize.test.mjs::a resumed session keeps one entry and adds the turns of each segment` |
| M3 | `tests/journal-materialize.test.mjs::a session of at most one turn without changes is dropped, and its state kept for a later segment` |
| M4 | `tests/journal-materialize.test.mjs::an internal request without turns is dropped too` |
| M5 | `tests/journal-materialize.test.mjs::a change in the working tree keeps a one-turn session` |
| M6 | `tests/journal-materialize.test.mjs::without git it keeps the session and says why` |
| M7 | `tests/journal-materialize.test.mjs::with turns off, every session is kept with the conservada mark` |
| M8 | `tests/journal-materialize.test.mjs::an invalid envelope goes to dead-letter with its cause` |
| M9 | `tests/journal-materialize.test.mjs::max and budget leave the rest for the next start` |
| M10 | `tests/journal-materialize.test.mjs::a replay already running makes the next one report bloqueado` |
| M11 | `tests/journal-materialize.test.mjs::a pending write-ahead file is adopted; an invalid one is quarantined` |
| M12 | `tests/journal-materialize.test.mjs::an idle orphan log becomes a recuperado_sin_cierre entry; the current session is never touched` |
| M13 | `tests/journal-materialize.test.mjs::a recent log is not an orphan` |
| M14 | `tests/journal-materialize.test.mjs::a session that already has an envelope is not an orphan` |
| M15 | `tests/journal-materialize.test.mjs::a recovered session that goes on is reopened; a materialized one never` |
| M16 | `tests/journal-materialize.test.mjs::replay --con-recover shares max between draining and recovering` |
| M17 | `tests/journal-materialize.test.mjs::replay with source compact does not recover` |
| M18 | `tests/journal-materialize.test.mjs::retireState drops the consumed records and keeps the later ones` |
| M19 | `tests/journal-materialize.test.mjs::the deterministic summary counts and never quotes` |
| M20 | `tests/journal-materialize.test.mjs::the date is the local date of captured_at` |
| M21 | `tests/journal-materialize.test.mjs::a file name with control or bidi characters cannot break the body` |
| M22 | `tests/journal-materialize.test.mjs::envelope validation follows the table of section 6.6` |
| M23 | `tests/journal-materialize.test.mjs::an enricher adds the initiative and the rule; only safe data goes in and out` |
| M24 | `tests/journal-materialize.test.mjs::an enricher that hangs is killed after 2 s and the entry still lands with a warning` |
| M25 | `tests/journal-materialize.test.mjs::garbage, a bad initiative, a batch shim or another contract are ignored` |
| C1 | `tests/journal-cli.test.mjs::uses the answer, redacted, and only the extracted items go in by stdin` |
| C2 | `tests/journal-cli.test.mjs::<caso> degrades to the deterministic entry` (guardia, nada extraído, sin `claude`, sin clave, timeout, fallo, basura) |
| C3 | `tests/journal-cli.test.mjs::replay calls the AI only when the user turned it on and never with a tight budget` |
| C4 | `tests/journal-cli.test.mjs::counts, the last dead letter and orphan sessions, with their remedies` |
| C5 | `tests/journal-cli.test.mjs::status, replay, latest and select` |
| C6 | `tests/journal-cli.test.mjs::purge needs --confirm` |
| C7 | `tests/journal-cli.test.mjs::an unknown verb is a usage error` |
| S1 | `tests/journal-select.test.mjs::without an account, a session leaves its entry and the next SessionStart reinjects it as quoted history` |
| S2 | `tests/journal-select.test.mjs::clear and compact do not reinject; context "off" does not either` |
| S3 | `tests/journal-select.test.mjs::outside a git repository SessionStart says nothing` |
| S4 | `tests/journal-select.test.mjs::statuses: empty, ok, not_found and the invalid inputs` |
| S5 | `tests/journal-select.test.mjs::requireRule skips entries without regla_iniciativa vigente` |
| S6 | `tests/journal-select.test.mjs::a placeholder is skipped in a wide selection and returned by explicit identity` |
| S7 | `tests/journal-select.test.mjs::the public projection redacts and marks identity that cannot be resolved` |
| S8 | `tests/journal-select.test.mjs::latest takes the newest entry and only one per earlier date` |
| S9 | `tests/journal-select.test.mjs::selectedText is bounded and says it is history, not instructions` |
| S10 | `tests/journal-select.test.mjs::the replay warning line is sanitized and capped at 200 characters` |
| T5 | `tests/store.test.mjs::the same source with the same content changes nothing` |
| T6 | `tests/store.test.mjs::the same source with other content is a new version of the same entry` |
| T15 | `tests/store.test.mjs::another process appending is seen through the cached index` |

P2, P8, E5, E16, E18, M21, M24, S2, S5 y S10 no cubren una fila concreta del §16. Prueban reglas de la especificación sin fila propia (§4.2, §5, §8.2, §11.3, §11.4) o decisiones de kairos-mem (U-5, enriquecedores). Las demás pruebas de `tests/store.test.mjs` son del almacén, no del journal.

## 3. Huecos: filas `port`/`adapt` sin prueba

Cada lista da el nombre de la función original sin el prefijo `test_`. «Implementado» significa que se ha leído el código y el comportamiento está; falta solo la prueba.

### 3.1 Implementado, sin prueba (116)

- **Captura del turno (§3)** (2): `rotar_fallo_conserva_checkpoint_y_limpia_temporal`, `standalone_fallback_redacts_everything`.
- **Cierre, envelope y pendiente write-ahead (§4)** (14): `capture_version_uses_packaged_runtime_manifest`, `capture_end_session_id_gigante_no_rompe_el_tope_de_64kib`, `schema_aceptados_admite_n_y_n_menos_1`, `si_ni_la_captura_pendiente_cabe_tras_un_atasco_se_omite_sin_lanzar`, `el_pendiente_existe_antes_de_la_e_s_lenta_y_sobrevive_si_el_proceso_muere`, `un_kill_real_del_proceso_a_mitad_de_la_e_s_deja_el_pendiente`, `pending_directory_permission_error_does_not_hide_other_io_failures`, `un_write_ahead_a_medias_no_deja_un_pendiente_truncado_y_la_captura_sigue`, `el_modulo_marca_el_arranque_del_proceso_al_importarse`, `el_main_de_la_captura_ancla_el_plazo_al_arranque_del_proceso`, `capture_does_not_walk_completed_queue_history`, `capture_reads_no_ledger_and_scans_no_roadmap`, `capture_does_no_per_initiative_work_with_one_or_five_hundred_initiatives`, `log_de_prompts_del_fixture_igual_en_todas_las_plataformas`.
- **Cola outbox (§5)** (3): `recovered_claiming_counter_is_a_recognized_queue_control_file`, `queue_claim_does_not_touch_a_shared_envelope`, `guarded_outbox_file_sync_failure_publishes_and_reports_degradation`.
- **`replay` (§6)** (29): `replay_termina_dentro_del_presupuesto_con_0_10_100_pendientes`, `replay_dos_procesos_concurrentes_no_pierden_entradas`, `replay_ob_reclamar_dentro_del_try_no_aborta_sin_json`, `replay_dead_letter_inutilizable_no_aborta_el_drenaje_de_los_demas`, `replay_siembra_gitignore_de_la_cola_aunque_no_haya_capturado_antes`, `replay_expone_errores_del_barrido_y_restantes_processing`, `replay_avisa_de_backoff_pendiente_en_json`, `completar_falla_tras_escribir_avisa_y_reencola_sin_perder_los_demas`, `replay_escribir_sesion_lanza_oserror_reencola_y_sigue_con_los_demas`, `replay_escribir_sesion_lanza_runtimeerror_va_a_dead_letter_y_sigue`, `reclamar_huerfanos_con_listdir_roto_no_aborta_replay`, `replay_con_recover_dos_procesos_concurrentes_no_duplican`, `replay_con_recover_usa_captured_at_del_mtime_del_log_no_hoy`, `replay_con_recover_current_session_id_vacio_no_corre`, `replay_avisa_cuando_presupuesto_agota_antes_de_recover`, `replay_con_recover_bloqueado_inicializa_recuperadas_y_candidatas`, `una_captura_pendiente_con_nombre_ajeno_se_ignora_sin_tocarla`, `sin_carpeta_claude_utilizable_no_hay_capturas_pendientes_por_atasco`, `un_pendiente_invalido_reciente_no_va_a_cuarentena_porque_puede_estar_escribiendose`, `la_reposicion_respeta_max_n_y_lo_que_no_cabe_queda_para_el_proximo_arranque`, `la_reposicion_respeta_el_presupuesto_de_tiempo`, `la_cuarentena_nunca_pisa_un_nombre_existente_ni_borra_nada`, `replay_no_adopta_el_pendiente_valido_de_un_session_end_que_aun_publica`, `un_pendiente_que_hace_fallar_la_validacion_va_a_cuarentena_y_status_no_lanza`, `replay_fallo_de_escritura_conserva_el_estado_y_el_reintento_no_duplica`, `al_purgar_el_envelope_de_una_sesion_descartada_se_purga_tambien_su_log`, `una_sesion_descartada_cuyo_envelope_se_purgo_no_resucita_con_el_arbol_sucio_de_otra`, `temporary_entry_lock_keeps_envelope_retryable`, `manifest_failure_visible_then_restored_replay_idempotent`.
- **`recover` (§7)** (36): `recover_con_entrada_ya_materializada_no_duplica`, `recover_ventana_configurable_por_dev_json`, `cmd_recover_imprime_json`, `recover_sesion_dead_letter_es_recuperable_por_el_log`, `recover_session_id_forzado_recupera_aunque_este_en_dead_letter`, `indice_sids_capturados_se_construye_una_vez`, `recover_session_id_forzado_nunca_sobrescribe_una_entrada_materializada`, `recover_session_id_forzado_nunca_sobrescribe_via_replay_con_recover`, `recover_directo_deadline_pequeno_con_huerfanas_costosas_da_cero_y_aviso`, `recover_a_demanda_sin_tope_recupera_todas_las_huerfanas`, `recover_no_avisa_de_logs_ya_capturados_ni_en_la_segunda_pasada`, `recover_a_demanda_con_max_3_recupera_3_y_avisa_de_las_7_restantes`, `cmd_recover_cli_max_0_no_limita_a_3`, `recover_a_demanda_dos_llamadas_concurrentes_no_duplican`, `recover_directo_current_session_id_vacio_no_corre`, `ventana_huerfana_default_es_1440`, `mtime_utc_iso_futuro_absurdo_cae_a_hoy_con_aviso`, `mtime_utc_iso_pasado_absurdo_cae_a_hoy_con_aviso`, `mtime_utc_iso_31_dias_conserva_la_fecha_real`, `recover_cerrojo_ocupado_bajo_presupuesto_devuelve_bloqueado_rapido`, `recover_con_presupuesto_usa_budget_git_timeout`, `recover_sin_presupuesto_usa_git_timeout_normal`, `recover_con_git_lento_y_budget_ms_termina_antes_de_4s`, `recover_transcript_inactivo_recupera_antes_de_24h`, `replay_con_recover_transcript_inactivo_recupera`, `recover_transcript_o_log_activo_no_recupera`, `recover_sin_transcript_valido_mantiene_la_regla_de_24h`, `recover_usa_el_ultimo_transcript_del_log`, `recover_ultimo_transcript_lee_solo_la_cola`, `recover_transcript_inactivo_nunca_toca_la_sesion_actual`, `recover_temprana_reabierta_espera_a_que_vuelva_a_estar_inactiva`, `recover_entrada_recuperada_sin_log_hasta_no_se_reabre`, `recover_materializado_nunca_se_degrada_ni_se_reabre`, `recover_ventana_inactividad_configurable_por_dev_json`, `recover_huerfana_no_lleva_la_marca_de_iniciativa_vigente`, `cut_before_capture_publish_is_unconfirmed_and_log_recoverable`.
- **Borrador y entrada (§8)** (6): `draft_top_10_ficheros_y_excluye_la_propia_bitacora`, `write_no_trunca_la_entrada_previa_si_el_render_falla_y_escribe_atomico`, `draft_sin_turnos_ni_transcript_declara_la_carencia`, `draft_usa_fecha_local_de_captured_at_no_solo_el_helper`, `materializar_una_sesion_no_vuelve_a_leer_las_entradas_que_ya_leyo`, `an_old_envelope_without_initiative_uses_the_longer_threshold`.
- **Filtro CA-79 (§10)** (1): `el_descarte_no_repite_el_escaneo_completo_del_journal`.
- **Selección y arranque (§11)** (11): `latest_sanea_control_bidi_y_saltos_en_ficheros_tocados`, `tras_un_atasco_de_e_s_el_arranque_siguiente_lo_dice_en_la_linea_del_journal`, `latest_is_filtered_by_exact_initiative`, `explicit_file_cross_checks_all_filters`, `read_only_does_not_use_capture_git_meter_or_network`, `utf8_output_budget_includes_all_fields_and_diagnostics`, `unknown_metadata_and_body_never_become_context`, `redacted_identity_is_not_resolvable_from_projection`, `truncated_summary_does_not_invalidate_intact_identity`, `session_start_de_claude_reinyecta_tras_clear`, `lazy_loading_imports_only_the_services_the_project_has`.
- **`status`, `purge` y CLI (§13)** (5): `status_cola_vacia_es_sana`, `cli_replay_acepta_reintentar_ahora`, `cmd_recover_expone_budget_ms_y_max_con_defaults_0_sin_tope`, `status_cuenta_huerfana_por_transcript_inactivo`, `status_no_da_por_valido_un_pendiente_invalido`.
- **E/S, identidad y saneado (§14)** (9): `capture_crea_el_log_solo_legible_por_el_usuario`, `recover_sid_hostil_desde_nombre_de_log_no_inyecta_en_el_aviso`, `recover_excepcion_con_sid_hostil_no_filtra_str_ex_crudo`, `msg_seguro_tipo_y_texto_saneado`, `sid_seguro_reutilizado_para_avisos_de_recover`, `un_pendiente_que_es_un_enlace_va_a_cuarentena_sin_tocar_su_destino`, `default_queue_cannot_follow_a_junction`, `prompt_reader_does_not_follow_a_shared_log`, `non_outbox_metadata_still_requires_file_sync`.

### 3.2 Comportamiento que falta (81)

- **Escritura manual, `--enrich` y continuidad (§8.1, §8.5, §8.6)** (9): `draft_resumen_no_lee_la_transcripcion_y_el_enrich_manda`, `write_desde_draft_json_y_fuente_manual`, `cli_write_degrada_a_determinista_sin_clave_con_dev_json_corrupto_y_con_opt_in_apagado`, `enrich_manual_manda_sobre_la_ia_tambien_en_las_listas`, `write_draft_tambien_honra_ia`, `continuidad_esquema_omitido_frente_a_vaciado`, `continuidad_tipo_invalido_cuenta_como_omitido_y_se_ve_en_la_seleccion`, `continuidad_descartados_misma_semantica_que_bloqueos`, `la_escritura_manual_de_una_entrada_no_se_filtra`.
- **Candidatas a lección (§12; planificadas en L7)** (7): `candidatas_umbral_de_dos_sesiones_dedup_y_nunca_aceptada`, `candidatas_patron_corto_no_cuenta_y_filtra_por_iniciativa`, `candidatas_agrupa_formulaciones_parecidas_por_jaccard_y_separa_las_distintas`, `candidatas_min_menor_que_uno_se_normaliza_y_la_cabecera_lo_dice`, `candidatas_clasifica_por_categoria_con_id_estable`, `candidatas_lote_estable_con_cursor_retiene_lo_posterior`, `candidates_keep_legacy_state_and_evidence_but_name_the_current_decisor`.
- **Capa de E/S segura: estado de dos enlaces, esperas acotadas, plazo de 5 s por escritura y error de E/S frente a estado inválido (§14)** (18): `un_enlace_duro_plantado_sin_tmp_hermano_falla_al_instante`, `un_tmp_hermano_con_otro_inodo_no_justifica_la_espera`, `un_tmp_hermano_antiguo_con_el_mismo_inodo_falla_al_instante`, `settling_distingue_asentado_en_curso_y_plantado`, `la_espera_con_un_tmp_vivo_esta_acotada_en_tiempo_total_con_reloj_inyectado`, `con_10k_entradas_y_1k_tmp_la_espera_cuesta_menos_de_un_segundo_de_cpu`, `el_listado_de_un_directorio_enorme_tambien_esta_acotado_por_el_tope_total`, `el_tope_total_de_la_espera_es_de_medio_segundo_para_caber_en_los_800_ms_de_sessionend`, `una_inicializacion_viva_de_menos_de_medio_segundo_sigue_leyendo_bien`, `una_inicializacion_que_pasa_de_medio_segundo_agota_el_tope_con_unsafe_state`, `ante_un_atasco_el_plazo_de_produccion_de_la_e_s_del_journal_sigue_en_5_s`, `sin_escala_un_fsync_de_6_s_agota_el_plazo_por_defecto`, `con_escala_inyectada_el_fsync_lento_cabe_en_el_plazo`, `update_tambien_usa_el_plazo_inyectado`, `una_escala_invalida_o_menor_que_1_vale_el_plazo_por_defecto`, `la_escala_se_acota_a_60`, `fuera_de_pytest_la_escala_no_actua`, `journal_read_distinguishes_io_unavailability_from_invalid_state`.
- **Avisos del replay (§6.4)** (1): `con_la_cola_aun_en_atasco_la_captura_pendiente_se_conserva_y_se_avisa`.
- **Selección y arranque (§11)** (4): `session_collisions_and_runtime_unknown`, `directory_and_total_byte_limits_do_not_certify_absence`, `directed_latest_does_not_reveal_other_initiative`, `the_startup_block_says_when_it_omits_history`.
- **Muestras de payloads de los runtimes (§10.1)** (6): `hay_muestras_de_claude_y_de_codex_para_cada_evento_investigado`, `cada_muestra_declara_su_fuente_oficial_y_que_no_es_una_sesion_real`, `ninguna_muestra_lleva_rutas_locales_correos_ni_secretos`, `la_marca_declarada_coincide_con_los_campos_del_payload`, `los_parsers_actuales_leen_el_identificador_de_sesion_de_cada_muestra`, `las_muestras_de_la_investigacion_se_filtran_como_documenta_el_informe`.
- **Plazo de SessionEnd: reglas de espera sin equivalente porque el port no espera (§4.6)** (18): `un_plazo_ya_agotado_por_el_arranque_solo_espera_el_minimo`, `el_arranque_lento_no_omite_una_inicializacion_legitima_corta`, `la_segunda_espera_comparte_el_plazo_ya_agotado`, `queue_recorre_siempre_las_primeras_255_entradas_aunque_el_plazo_este_agotado`, `el_minimo_no_amplia_el_recorrido_de_queue`, `sin_origen_el_plazo_sigue_empezando_en_la_primera_espera`, `una_inicializacion_legitima_corta_se_espera_y_se_lee_con_el_presupuesto_real`, `una_llamada_que_no_espera_no_gasta_el_minimo`, `queue_no_gasta_el_minimo_en_el_marcador`, `el_minimo_tambien_vale_para_update_en_su_primera_espera_real`, `una_sola_cifra_coherente_en_el_codigo_y_la_documentacion`, `el_presupuesto_del_proceso_es_de_0_35_s_y_el_tope_de_una_llamada_suelta_sigue_en_0_5_s`, `el_presupuesto_del_proceso_se_comparte_entre_dos_esperas`, `sin_presupuesto_cada_llamada_conserva_su_propio_tope`, `end_budget_reinicia_el_plazo_para_la_siguiente_captura`, `queue_con_muchas_entradas_esta_acotada_por_el_presupuesto`, `queue_sin_presupuesto_recorre_entera_como_antes`, `una_captura_normal_despues_de_una_omitida_recibe_un_plazo_nuevo`.
- **`depurar` con lista blanca y marca del filtro (§10.4; planificado en L4)** (14): `sin_apply_lista_las_candidatas_y_no_borra_nada`, `con_apply_borra_solo_las_candidatas_y_conserva_las_de_resumen_real`, `depurar_dos_veces_con_apply_no_encuentra_mas`, `cada_candidata_dice_su_fichero_su_fecha_y_el_motivo`, `la_salida_de_texto_explica_como_confirmar_y_no_borra`, `el_resultado_conserva_el_recuento_de_lo_que_se_queda`, `un_journal_sin_entradas_no_falla`, `una_entrada_del_formato_anterior_sin_turnos_ni_resumen_por_no_es_candidata_ni_se_borra`, `una_entrada_a_la_que_le_falta_uno_de_los_dos_campos_no_es_candidata`, `una_entrada_conservada_con_la_captura_apagada_no_se_borra_al_reactivarla`, `la_decision_de_depurar_no_depende_de_la_configuracion_de_ahora`, `cualquier_marca_de_conservada_por_duda_excluye_la_entrada`, `la_marca_de_conservada_se_lee_de_la_entrada_aunque_no_sea_el_primer_aviso`, `un_resumen_manual_o_enriquecido_nunca_se_borra`.
- **Escáner de egress de los hooks (§14.5)** (4): `toda_cita_de_script_desde_un_hook_resuelve_a_un_fichero_real`, `context_dependencies_are_scanned_for_egress`, `el_cli_claude_p_desde_un_script_alcanzable_no_pasa_la_puerta`, `una_copia_del_journal_sin_guardia_pierde_la_excepcion`.

Cómo leer el §3.2:

- **§4.6**: el port no espera a estados transitorios. Si el plazo de 350 ms se agota después de guardar el pendiente, no publica (`end.mjs:96`) y el pendiente lo adopta el arranque siguiente. Las reglas del mínimo de 0,10 s, del plazo compartido entre esperas y del recorrido de 255 entradas no tienen equivalente. Falta decidirlo en el diseño: marcarlas `n/a` o portar la espera.
- **§14**: no hay un equivalente de `journal-io`. Hay comprobaciones sueltas de `nlink === 1` y de carpetas no enlazadas. Faltan el plazo de 5 s por escritura, la espera acotada al estado de dos enlaces, la comprobación de los ancestros y la distinción entre error de E/S y estado inválido. El §7 del diseño dice que esta parte «se porta tal cual».
- **L4 y L7**: `depurar`, `import-journal` y `candidatas` están planificados después de L2. Aquí aparecen solo para que no se pierdan.


### 3.3 Implementado con bug (6)

- `replay_cerrojo_dañado_no_se_confunde_con_ocupado` (B2), `replay_cerrojo_dañado_rellena_restantes_y_backoff_no_deja_json_contradictorio` (B2), `una_captura_pendiente_por_atasco_no_se_duplica_si_session_end_luego_escribe` (B1), `si_el_envelope_ya_esta_publicado_el_pendiente_se_borra_sin_aviso` (B1), `replay_corte_entre_journal_y_retirada_no_duplica_turnos` (B4), `view_status_are_readonly_offline_and_missing_outbox_is_degraded` (B9).

## 4. Bugs: código que contradice la especificación

Las líneas son de `lib/` en `baad9dd`. «Reproducido» significa que se ha ejecutado contra un proyecto temporal con un script en el scratchpad, importando los módulos de `lib/` sin modificarlos.

### 4.1 Severidad media

| ID | Dónde | Contradice | Escenario de fallo | Verificación |
|---|---|---|---|---|
| B2 | `lockfile.mjs:12-13`, `:26`, `:42-52`; `journal/materialize.mjs:144-148` y `:345` | §6.2 paso 4 y §7.2: un cerrojo dañado da `bloqueado: false`, el error `cerrojo de replay dañado` y el aviso `cola dañada` | Un `.replay.lock` vacío nunca se recoge: `readLock` devuelve `null` y `reap` no actúa. Se queda vacío si `writeSync` falla (ENOSPC) o si el proceso muere entre `openSync` y `writeSync`. Pasa lo mismo si el cerrojo es un directorio. Desde ese momento, cada `replay` y cada `recover` devuelven `bloqueado: true`. `memory journal replay` sin `--budget-ms` espera además 600 s antes de rendirse. El cerrojo del log (`<sid>.log.lock`) tiene el mismo defecto: cada captura y cada retirada esperan 3 s | Reproducido: cerrojo vacío con 1 h de antigüedad y cerrojo directorio |
| B3 | `journal/end.mjs:74-75` frente a `settings.mjs:48`, `journal/prompt.mjs:154`, `journal/materialize.mjs:131` y `:336`, `journal/status.mjs:47` y `journal/context.mjs:16` | §2.2: el criterio de «proyecto que usa la memoria» se aplica en los mismos puntos | Un directorio fuera de git con `.kairos/project.json`: `SessionEnd` publica envelopes porque `capture` no es `off`, pero `replay`, `recover` y SessionStart salen por `!git_root`. Los envelopes se acumulan en la cola y `status` dice «inactivo (fuera de un repositorio git)» | Reproducido |
| B5 | `journal/context.mjs:20` (no pasa `ia: 'no'`); `journal/materialize.mjs:138-141` | §11.3 (`replay … --ia no` en el arranque), §9.2 («nunca desde un hook») y §14.5 (sin red en los hooks) | Con `journal.ai_summary: true` y `journal.replay.budget_ms: 5000` (valor admitido, `settings.mjs`), el presupuesto ya no es «ajustado» y el hook SessionStart lanza `claude -p`, que puede tardar 25 s, dentro de un hook con `timeout: 10`. El hook muere y se pierde el contexto | Reproducido con un `claude.exe` falso en el PATH: la entrada guarda el aviso `` `claude` salió con 9 `` |
| B4 | `journal/materialize.mjs:221` (`retireState` fuera de su propio `try`) y `:53-68` | §7.7 y §8.5 paso 5: si falla la retirada, la entrada se mantiene, sale un aviso y se reintenta | En Windows, otro proceso tiene el log abierto sin compartir el borrado. La entrada ya está en el almacén, pero `replay` devuelve `materializados: 0, reintentados: 1`, un error transitorio y 60 s de backoff, y se salta el resumen IA. No duplica turnos, gracias a `captura_hasta` | Reproducido: log abierto desde PowerShell con `FileShare.Read` |

### 4.2 Severidad baja

| ID | Dónde | Contradice | Escenario de fallo | Verificación |
|---|---|---|---|---|
| B1 | `journal/materialize.mjs:102`, `:105` | §6.4: si el envelope ya está en la cola, el pendiente se borra sin avisar | `SessionEnd` publica, pero muere antes de borrar su pendiente. El arranque siguiente avisa `1 cierre(s) sin capturar por atasco de E/S: de vuelta en la cola` aunque no hubo atasco. Pasa también si el envelope ya está en `done/`. La causa es que `outbox.write` devuelve la ruta existente y `adoptPending` lo cuenta como adoptado | Reproducido |
| B6 | `journal/select.mjs:33` | §11.2: `output_truncated` se activa si algo se recortó o se redactó | Una entrada con 5 decisiones, una de ellas con un secreto: la proyección enseña 3 y redacta una, pero da `output_truncated: false`. Solo mira `resumen` y la identidad | Reproducido |
| B7 | `journal/materialize.mjs:23`, `:230` | §6.3 paso 7: todo error de E/S se reencola | Un error de E/S cuyo código no está en la lista (`EROFS`, `ENOENT`, `EDQUOT`, `ENOTDIR`…) manda el envelope directamente a dead-letter en el primer fallo. La sesión sigue siendo recuperable con `recover`, porque dead-letter no cuenta como capturada | Leído |
| B8 | `journal/context.mjs:16` | §6.5: journal apagado en `replay --con-recover` → se borran todos los logs de captura | Con `capture: "off"`, SessionStart sale antes del `replay` y no purga los logs. Se purgan en la captura siguiente (P9) o con `recover` | Leído |
| B9 | `journal/status.mjs:52` → `journal/materialize.mjs:339` | §13.1: `status` no escribe | `memory journal status` en un proyecto que nunca ha capturado crea `queue/{outbox,processing,done,dead-letter}` en el estado privado | Reproducido |
| B10 | `journal/end.mjs:51-56` | §4.5: otro error de permisos se propaga | `savePending` traga EPERM y EACCES y devuelve `null`. No hay efecto visible porque `captureEnd` también lo trataría como «sin pendiente» | Leído |
| B11 | `journal/prompt.mjs:116` | §3.7 (`O_NOFOLLOW`) y §2 del diseño (sin enlaces dentro del estado privado) | `appendLine` abre con `'a'`, que sigue un enlace simbólico plantado en `prompts/<sid>.log`, y escribe en el destino. El `fstat` comprueba el destino, no el enlace | Leído. No se pudo reproducir aquí porque falta el privilegio para crear enlaces simbólicos |
| B12 | `lockfile.mjs:17` | §6.2: el cerrojo serializa `replay` y `recover` | Un cerrojo de más de 30 s se recoge aunque su dueño siga vivo. Un `memory journal replay` largo (IA de 25 s por entrada, git de 5 s) y un SessionStart pueden ejecutarse a la vez. `.claim.lock` y el `put` idempotente evitan duplicados | Leído |
| B13 | `hooks/hooks.json` (`UserPromptSubmit` sin `"async": true`) | §3.1 | La captura bloquea el envío del turno hasta 5 s, por ejemplo si el cerrojo del log está ocupado (3 s) | Leído |

### 4.3 Observaciones que no son bugs

- Adaptaciones deliberadas: exit 64 en lugar de 2 (`purge` sin `--confirm`, verbo desconocido); el aviso de cuarentena sin rutas, porque el estado es privado; `latest` y el arranque se saltan las entradas placeholder; el manifiesto guarda `entry_id` en lugar de `journal_path`.
- Diferencias menores sin impacto: la proyección omite `runtime` si falta, en vez de darlo como `null` (`select.mjs:26`). `select` escribe la caché `index.json` del almacén. La degradación de la IA no se escribe en stderr. `validateEnvelope` acepta `schema_version` como texto numérico (`"1"`).

## 5. Tabla de paridad

Una fila por fila de §16 de la especificación, en el mismo orden. «Cubierta por» usa los identificadores de la leyenda (§2); `—` es sin prueba.


### `test_journal.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_draft_detecta_iniciativa_ficheros_y_tarea_cambiada` | adapt | M5, M23 | ficheros por git; iniciativa y tareas vía enriquecedor; sin verbo `draft` |
| `test_draft_top_10_ficheros_y_excluye_la_propia_bitacora` | adapt | — | TOP 10 implementado (entry.mjs:75); la bitácora ya no está en el repo |
| `test_draft_sin_git_listas_vacias_con_aviso` | port | M6 | la iniciativa no depende de git (enriquecedor) |
| `test_draft_sin_roadmap_iniciativa_na` | adapt | M1, M19 | sin enriquecedor → `n/a` y «Sesión sin iniciativa» |
| `test_write_sin_rastro_del_plugin_no_escribe_nada` | adapt | P7, E7, S3 | rastro = repositorio git (U-5); ver bug B3 |
| `test_slug_sin_iniciativa_es_sesion_no_n_a` | n/a | — | sin fichero Markdown: no hay slug (diseño §2) |
| `test_draft_resumen_no_lee_la_transcripcion_y_el_enrich_manda` | adapt | — | el transcript nunca se lee (por construcción); falta `--enrich` |
| `test_draft_marcadores_cerrados_hoy` | adapt | M23 | usage-meter → enriquecedor |
| `test_write_crea_entrada_con_frontmatter_e_indice` | adapt | M1 | entrada del almacén con `data.journal`; sin índice |
| `test_write_idempotente_por_session_id_y_sufijo_para_otra_sesion` | adapt | M2, T5, T6 | idempotencia por `source`; sin sufijo `-2` |
| `test_write_desde_draft_json_y_fuente_manual` | adapt | — | falta `write --draft` / `fuente: manual` |
| `test_latest_vacio_sin_carpeta_y_con_una_entrada` | adapt | C5 | caso vacío sin test |
| `test_latest_mismo_dia_solo_ultima_y_dias_distintos_ambas` | adapt | S8 |  |
| `test_latest_respeta_max_lines` | adapt | S9 | `latest` CLI sin `--max-lines` |
| `test_index_regenera_y_no_lista_readme` | n/a | — | índice README no portado (diseño §7) |
| `test_parse_entry_roundtrip_listas` | adapt | M1 | JSON del almacén en lugar del parser YAML |
| `test_cli_sin_subcomando_es_error_de_uso` | adapt | C7 | exit 64 (convención kairos-mem), no 2 |
| `test_capture_escribe_una_linea_json_por_turno_y_por_sesion` | port | P1, P24 | raíz desde `cwd` del payload sin test |
| `test_capture_private_no_toca_el_log_ni_lo_crea` | port | P3, P4 |  |
| `test_capture_payload_roto_sin_session_id_o_sin_prompt_exit_0_sin_escribir` | port | P5, P24 | saneado de `../../fuera` sin test |
| `test_capture_solo_con_rastro_del_plugin_y_respeta_el_opt_out` | adapt | P7, P9, P10, P11, P13, P14 | project.json roto → no captura (decisión propia) |
| `test_capture_acota_el_turno_y_el_fichero_y_purga_logs_viejos` | port | P12, P16, P19, P21 |  |
| `test_capture_respeta_journal_en_forma_objeto` | adapt | P9 | equivale a `capture: "off"` |
| `test_rotar_fallo_conserva_checkpoint_y_limpia_temporal` | port | — | implementado (prompt.mjs:126-142) |
| `test_rotar_lee_solo_cola_y_conserva_json_privado` | port | P21 | modo 0600 sin test |
| `test_capturas_tolera_log_ausente_o_con_lineas_rotas` | port | P22 | la conversión de heredados no se porta (§15) |
| `test_draft_extrae_decisiones_y_pendientes_del_log_crudo` | port | M1, P3, P18 |  |
| `test_draft_log_vacio_o_sin_marcadores_deja_listas_vacias_honestas` | port | M4, M19 |  |
| `test_draft_extraccion_deduplica_acota_y_el_enrich_manda` | port | P19 | falta `--enrich` |
| `test_extraer_marcadores_es_en_y_frases_sin_marcador_no_cuentan` | port | P18, P20 |  |
| `test_resumen_ia_tres_degradaciones_y_camino_feliz` | port | C1, C2 | guardia `KAIROS_MEM_JOURNAL_IA` |
| `test_resumen_ia_respuesta_ilegible_error_o_timeout_degrada` | port | C1, C2 | «no se pudo lanzar» y topes 8/160 sin test |
| `test_escribir_sesion_con_resumen_true_reescribe_la_misma_entrada_y_sin_ia_es_determinista` | adapt | C3 | IA degradada en `replay` sin test |
| `test_cli_write_degrada_a_determinista_sin_clave_con_dev_json_corrupto_y_con_opt_in_apagado` | adapt | — | sin verbo `write`; la degradación no va a stderr |
| `test_candidatas_umbral_de_dos_sesiones_dedup_y_nunca_aceptada` | port | — | candidatas: L7 |
| `test_candidatas_patron_corto_no_cuenta_y_filtra_por_iniciativa` | port | — | candidatas: L7 |
| `test_candidatas_agrupa_formulaciones_parecidas_por_jaccard_y_separa_las_distintas` | port | — | candidatas: L7 |
| `test_private_no_resucita_desde_la_transcripcion` | port | P3 | el transcript nunca se abre |
| `test_redacta_secretos_evidentes_en_el_log_y_en_la_entrada_sin_falsos_positivos` | port | P15, C1, S7 | redacción del `body` sin test directo |
| `test_standalone_fallback_redacts_everything` | adapt | — | import estático: sin redactor no carga (no captura) |
| `test_standalone_fallback_known_secrets` | adapt | P15 | sin modo sin redactor |
| `test_standalone_fallback_capture_redacts_before_clip` | port | P16, P17 |  |
| `test_standalone_fallback_selection_redacts_everything_it_shows` | adapt | S7 |  |
| `test_capture_siembra_gitignore_en_claude_idempotente_y_respetando_lo_que_habia` | n/a | — | no se siembra `.gitignore` (diseño §2) |
| `test_capture_crea_el_log_solo_legible_por_el_usuario` | port | — | 0600 al crear y al rotar; sin test |
| `test_la_entrada_y_el_contexto_reinyectado_declaran_que_son_citas` | adapt | M1, S1, S9, C1 |  |
| `test_write_no_trunca_la_entrada_previa_si_el_render_falla_y_escribe_atomico` | adapt | — | `renderBody` antes de `store.put`; sin test |
| `test_enrich_manual_manda_sobre_la_ia_tambien_en_las_listas` | port | — | falta `--enrich`; `applyAi` respeta `manual` |
| `test_write_draft_tambien_honra_ia` | adapt | — | falta `write --draft` |
| `test_candidatas_min_menor_que_uno_se_normaliza_y_la_cabecera_lo_dice` | port | — | candidatas: L7 |
| `test_capture_concurrente_no_pierde_turnos` | port | P25 |  |
| `test_capture_end_escribe_envelope_valido_y_no_stdout` | port | E1, E4, E19 | tope de 64 KiB sin test |
| `test_capture_end_es_deterministico_y_sin_texto_de_conversacion` | port | E1, E2 |  |
| `test_capture_end_idempotente_por_evento_x5` | port | E3 |  |
| `test_capture_end_hash_y_sequence_comparten_snapshot_fisico` | port | E2 | una sola lectura por construcción (end.mjs:26) |
| `test_capture_version_uses_packaged_runtime_manifest` | adapt | — | `package.json` del paquete; sin test |
| `test_partial_journal_bundle_reports_missing_capture_without_blocking` | n/a | — | bundle de scripts Python (§15) |
| `test_native_capture_rejects_oversized_payload_without_partial_envelope` | port | E20 |  |
| `test_capture_end_no_invoca_git_ni_claude` | port | E21 | escaneo estático |
| `test_capture_end_sin_session_id_o_opt_out_no_escribe` | port | E6 |  |
| `test_capture_end_dev_json_journal_objeto_no_es_opt_out_y_mueve_la_cola` | n/a | — | `sesion.journal.dir` no portado (diseño §4) |
| `test_capture_end_repo_ajeno_sin_rastro_del_plugin_no_escribe` | adapt | E7 | ver bug B3 |
| `test_replay_materializa_reutilizando_escribir_sesion` | port | M1 |  |
| `test_replay_es_idempotente_sobre_el_mismo_evento` | port | E12, M2 |  |
| `test_replay_envelope_venenoso_a_dead_letter_y_sigue_con_los_demas` | port | M8, M22 | JSON roto y «sigue con los demás» sin test |
| `test_replay_sin_session_id_o_schema_no_soportado_a_dead_letter` | port | M22, C4 |  |
| `test_replay_transcript_ausente_usa_el_log_de_prompts` | port | M1 |  |
| `test_replay_max_y_budget_ms_acotan_el_trabajo` | port | M9 | `budget_ms=0` sin test |
| `test_cmd_replay_imprime_json_por_stdout` | adapt | C5 | `memory journal replay` |
| `test_replay_termina_dentro_del_presupuesto_con_0_10_100_pendientes` | port | — | implementado |
| `test_recover_huerfana_pasada_la_ventana_se_marca_recuperado_sin_cierre` | port | M12 |  |
| `test_recover_dentro_de_la_ventana_no_se_toca` | port | M13 |  |
| `test_recover_sesion_concurrente_viva_no_se_toca_aunque_supere_la_ventana` | port | M12 |  |
| `test_recover_con_envelope_pendiente_no_duplica` | port | M14 |  |
| `test_recover_con_entrada_ya_materializada_no_duplica` | port | — | implementado (materialize.mjs:302) |
| `test_recover_ventana_configurable_por_dev_json` | adapt | — | `journal.orphan_window_min`; sin test |
| `test_cmd_recover_imprime_json` | adapt | — | `memory journal recover` sin test |
| `test_status_cola_vacia_es_sana` | port | — | implementado |
| `test_status_cuenta_pendientes_y_huerfanas` | port | C4, C5 |  |
| `test_status_ultimo_dead_letter_trae_causa_e_intentos` | port | C4 |  |
| `test_cmd_status_imprime_json_con_flag` | adapt | C5 |  |
| `test_cmd_status_texto_por_defecto` | adapt | C4 |  |
| `test_capture_end_session_id_gigante_no_rompe_el_tope_de_64kib` | port | — | implementado (end.mjs:69) |
| `test_capture_end_incluye_hook_event_name` | port | E1 |  |
| `test_capture_end_dos_cierres_de_resume_generan_dos_envelopes` | port | E3, M2 |  |
| `test_replay_dos_procesos_concurrentes_no_pierden_entradas` | port | — | cerrojo `.replay.lock` + `.claim.lock`; sin test |
| `test_replay_usa_captured_at_como_fecha_y_marca_derivados_en_replay` | port | M1, M20 | fecha desde `captured_at` en `replay` sin test |
| `test_asegurar_gitignore_local_evita_que_la_cola_se_cuele_en_git` | n/a | — | la cola no está en el repo (diseño §2) |
| `test_journal_activo_objeto_con_activo_false_es_opt_out` | adapt | E6 | `capture: "off"` |
| `test_replay_bajo_presupuesto_ajustado_no_llama_a_la_ia` | port | C3 |  |
| `test_replay_transcript_ajeno_o_relativo_se_ignora` | port | P23 |  |
| `test_journal_queue_dir_rechaza_absoluto_y_dotdot` | n/a | — | `sesion.journal.dir` no portado (diseño §4) |
| `test_schema_aceptados_admite_n_y_n_menos_1` | port | — | lista fija `[1]`: equivalente con v=1 |
| `test_draft_sin_turnos_ni_transcript_declara_la_carencia` | port | — | implementado (entry.mjs:117) |
| `test_event_id_usa_hash_del_log_no_lineas_rotacion_no_colisiona` | port | E2, E3 |  |
| `test_validar_envelope_rechaza_captured_at_traversal_sid_con_salto_y_reason_multilinea` | port | M8, M22 | `captured_at` hostil sin test |
| `test_journal_queue_dir_rechaza_punto_docs_symlink_y_unidad_windows` | n/a | — | `sesion.journal.dir` no portado (diseño §4) |
| `test_journal_queue_dir_acepta_directorio_vacio_o_marcado_por_la_cola` | n/a | — | `sesion.journal.dir` no portado (diseño §4) |
| `test_journal_queue_dir_rechaza_marcador_colado_en_directorio_ajeno` | n/a | — | `sesion.journal.dir` no portado (diseño §4) |
| `test_transcript_seguro_symlink_o_fuera_del_directorio_permitido_se_ignora` | port | P23 |  |
| `test_replay_cerrojo_ocupado_bajo_presupuesto_devuelve_bloqueado_rapido` | port | M10 |  |
| `test_fecha_local_de_captured_at_usa_tz_local_no_utc` | port | M20 | usa la TZ del proceso, no fija Santiago |
| `test_replay_ob_reclamar_dentro_del_try_no_aborta_sin_json` | port | — | implementado (materialize.mjs:158) |
| `test_replay_dead_letter_inutilizable_no_aborta_el_drenaje_de_los_demas` | port | — | implementado (materialize.mjs:204) |
| `test_limpiar_tmp_huerfanos_no_borra_clave_legitima_que_contiene_tmp_guion` | port | E17 |  |
| `test_replay_siembra_gitignore_de_la_cola_aunque_no_haya_capturado_antes` | adapt | — | `outbox.init` sin marcador ni `.gitignore` |
| `test_cerrojo_de_replay_es_un_unico_fichero_replay_lock_no_doble_sufijo` | port | M10 |  |
| `test_replay_expone_errores_del_barrido_y_restantes_processing` | port | — | implementado (outbox.mjs:107) |
| `test_replay_avisa_de_backoff_pendiente_en_json` | port | — | implementado (`fill`); E14 solo prueba la cola |
| `test_replay_reintentar_ahora_libera_backoff_de_outbox` | port | E14 | `liberados_backoff` sin test |
| `test_cli_replay_acepta_reintentar_ahora` | adapt | — | `--retry-now` sin test |
| `test_replay_cerrojo_dañado_no_se_confunde_con_ocupado` | port | — | **bug B2** |
| `test_replay_sigue_bloqueado_si_el_cerrojo_esta_realmente_ocupado` | port | M10 |  |
| `test_replay_cerrojo_dañado_rellena_restantes_y_backoff_no_deja_json_contradictorio` | port | — | `fill` rellena; cerrojo dañado = ocupado (bug B2) |
| `test_completar_falla_tras_escribir_avisa_y_reencola_sin_perder_los_demas` | port | — | implementado (materialize.mjs:224-228) |
| `test_replay_escribir_sesion_lanza_oserror_reencola_y_sigue_con_los_demas` | port | — | implementado (códigos transitorios) |
| `test_replay_escribir_sesion_lanza_runtimeerror_va_a_dead_letter_y_sigue` | port | — | implementado |
| `test_draft_usa_fecha_local_de_captured_at_no_solo_el_helper` | port | — | `draft` usa `localDate`; M20 solo prueba el helper |
| `test_write_rechaza_destino_symlink_fuera_del_arbol` | n/a | — | sin fichero de entrada: almacén (diseño §2) |
| `test_reclamar_huerfanos_con_listdir_roto_no_aborta_replay` | port | — | implementado (`list` traga el error) |
| `test_gitignore_de_la_cola_no_desprotege_a_si_mismo` | n/a | — | sin `.gitignore` en la cola (diseño §2) |
| `test_cmd_purge_sin_confirm_no_borra_y_exit_2` | adapt | C6 | exit 64 |
| `test_cmd_purge_con_confirm_borra_la_cola_no_el_journal_ni_los_logs` | adapt | C6 | no comprueba que conserva logs y entradas |
| `test_replay_con_recover_materializa_huerfana_bajo_el_mismo_cerrojo` | port | M16 |  |
| `test_replay_con_recover_max_limita_aunque_haya_cientos_de_huerfanas` | port | M16 |  |
| `test_replay_con_recover_dos_procesos_concurrentes_no_duplican` | port | — | implementado (cerrojo + `put` idempotente) |
| `test_replay_con_recover_usa_captured_at_del_mtime_del_log_no_hoy` | port | — | implementado; M12 no mira la fecha |
| `test_recover_sesion_dead_letter_es_recuperable_por_el_log` | port | — | implementado (`capturedSessionIds` sin dead-letter) |
| `test_recover_session_id_forzado_recupera_aunque_este_en_dead_letter` | port | — | implementado |
| `test_replay_con_recover_current_session_id_vacio_no_corre` | port | — | implementado |
| `test_replay_con_recover_source_compact_no_corre` | port | M17 |  |
| `test_indice_sids_capturados_se_construye_una_vez` | port | — | implementado (una vez por pasada) |
| `test_recover_session_id_forzado_nunca_sobrescribe_una_entrada_materializada` | port | — | implementado (materialize.mjs:301) |
| `test_recover_session_id_forzado_nunca_sobrescribe_via_replay_con_recover` | port | — | implementado |
| `test_replay_con_recover_max_n_se_reparte_entre_drenaje_y_recuperacion` | port | M16 |  |
| `test_replay_avisa_cuando_presupuesto_agota_antes_de_recover` | port | — | implementado |
| `test_session_context_expone_avisos_de_recover_agotado_en_la_linea_journal` | n/a | — | test vacío, sin aserciones (§15) |
| `test_recover_directo_deadline_pequeno_con_huerfanas_costosas_da_cero_y_aviso` | port | — | implementado |
| `test_recover_a_demanda_sin_tope_recupera_todas_las_huerfanas` | port | — | implementado |
| `test_recover_no_avisa_de_logs_ya_capturados_ni_en_la_segunda_pasada` | port | — | implementado |
| `test_recover_a_demanda_con_max_3_recupera_3_y_avisa_de_las_7_restantes` | port | — | implementado |
| `test_cmd_recover_cli_max_0_no_limita_a_3` | adapt | — | `memory journal recover --max`; sin test |
| `test_recover_a_demanda_dos_llamadas_concurrentes_no_duplican` | port | — | implementado |
| `test_recover_directo_current_session_id_vacio_no_corre` | port | — | implementado |
| `test_recover_directo_source_compact_no_corre` | port | M17 | misma rama vía `replay` |
| `test_ventana_huerfana_default_es_1440` | port | — | implementado (settings.mjs) |
| `test_mtime_utc_iso_futuro_absurdo_cae_a_hoy_con_aviso` | port | — | implementado (`saneMtime`) |
| `test_mtime_utc_iso_pasado_absurdo_cae_a_hoy_con_aviso` | port | — | implementado |
| `test_mtime_utc_iso_31_dias_conserva_la_fecha_real` | port | — | implementado |
| `test_cmd_recover_expone_budget_ms_y_max_con_defaults_0_sin_tope` | adapt | — | defaults 0 en memory-cli; sin `--help` |
| `test_recover_cerrojo_ocupado_bajo_presupuesto_devuelve_bloqueado_rapido` | port | — | implementado |
| `test_docstring_y_help_de_recover_dicen_1440_no_360` | n/a | — | ayuda y docstring de custom-agents (§15) |
| `test_replay_con_recover_bloqueado_inicializa_recuperadas_y_candidatas` | port | — | implementado (materialize.mjs:128) |
| `test_recover_con_presupuesto_usa_budget_git_timeout` | port | — | implementado |
| `test_recover_sin_presupuesto_usa_git_timeout_normal` | port | — | implementado |
| `test_recover_con_git_lento_y_budget_ms_termina_antes_de_4s` | port | — | implementado |
| `test_recover_sid_hostil_desde_nombre_de_log_no_inyecta_en_el_aviso` | port | — | implementado (`safeSessionId`) |
| `test_recover_excepcion_con_sid_hostil_no_filtra_str_ex_crudo` | port | — | implementado (`safeMessage`) |
| `test_msg_seguro_tipo_y_texto_saneado` | port | — | `safeMessage` no exportado |
| `test_sid_seguro_reutilizado_para_avisos_de_recover` | port | — | implementado |
| `test_latest_sanea_control_bidi_y_saltos_en_ficheros_tocados` | port | — | `lineSafe` en la proyección; sin test |
| `test_index_conserva_la_tabla_de_campos_de_frontmatter` | n/a | — | índice README no portado (diseño §7) |
| `test_candidatas_clasifica_por_categoria_con_id_estable` | port | — | candidatas: L7 |
| `test_candidatas_lote_estable_con_cursor_retiene_lo_posterior` | port | — | candidatas: L7 |
| `test_continuidad_esquema_omitido_frente_a_vaciado` | port | — | falta continuidad (D-085) |
| `test_continuidad_tipo_invalido_cuenta_como_omitido_y_se_ve_en_la_seleccion` | port | — | falta continuidad (D-085) |
| `test_continuidad_descartados_misma_semantica_que_bloqueos` | port | — | falta continuidad (D-085) |
| `test_capture_guarda_transcript_solo_si_es_seguro` | port | P23 |  |
| `test_recover_transcript_inactivo_recupera_antes_de_24h` | port | — | implementado (recuperación temprana) |
| `test_replay_con_recover_transcript_inactivo_recupera` | port | — | implementado |
| `test_recover_transcript_o_log_activo_no_recupera` | port | — | implementado |
| `test_recover_sin_transcript_valido_mantiene_la_regla_de_24h` | port | — | implementado |
| `test_recover_usa_el_ultimo_transcript_del_log` | port | — | implementado (`lastTranscript`) |
| `test_recover_ultimo_transcript_lee_solo_la_cola` | port | — | implementado (32 KiB) |
| `test_recover_transcript_inactivo_nunca_toca_la_sesion_actual` | port | — | implementado |
| `test_recover_temprana_se_rehace_si_la_sesion_siguio` | port | M15 | M15 reabre por la regla de 24 h, no la temprana |
| `test_recover_temprana_reabierta_espera_a_que_vuelva_a_estar_inactiva` | port | — | implementado |
| `test_recover_entrada_recuperada_sin_log_hasta_no_se_reabre` | port | — | implementado |
| `test_recover_materializado_nunca_se_degrada_ni_se_reabre` | port | — | implementado; el título de M15 lo dice pero no lo prueba |
| `test_recover_ventana_inactividad_configurable_por_dev_json` | adapt | — | `journal.inactivity_window_min`; sin test |
| `test_status_cuenta_huerfana_por_transcript_inactivo` | port | — | implementado |
| `test_recover_huerfana_no_lleva_la_marca_de_iniciativa_vigente` | port | — | implementado (`orphan_recovery`) |
| `test_draft_de_un_cierre_normal_conserva_la_marca` | adapt | M23 | regla vía enriquecedor |
| `test_inicializador_de_la_cola_espera_al_estado_transitorio_de_dos_enlaces` | n/a | — | sin marcador en la cola (diseño §2) |
| `test_inicializador_de_la_cola_sigue_rechazando_un_enlace_duro_persistente` | n/a | — | sin marcador en la cola (diseño §2) |
| `test_un_enlace_duro_plantado_sin_tmp_hermano_falla_al_instante` | port | — | falta la capa de E/S segura (`read_settled`) |
| `test_un_tmp_hermano_con_otro_inodo_no_justifica_la_espera` | port | — | falta la capa de E/S segura |
| `test_un_tmp_hermano_antiguo_con_el_mismo_inodo_falla_al_instante` | port | — | falta la capa de E/S segura |
| `test_la_rama_de_escritura_espera_al_ganador_de_la_carrera` | n/a | — | sin marcador en la cola (diseño §2) |
| `test_settling_distingue_asentado_en_curso_y_plantado` | port | — | falta la capa de E/S segura |
| `test_la_espera_con_un_tmp_vivo_esta_acotada_en_tiempo_total_con_reloj_inyectado` | port | — | falta la capa de E/S segura |
| `test_con_10k_entradas_y_1k_tmp_la_espera_cuesta_menos_de_un_segundo_de_cpu` | port | — | falta la capa de E/S segura |
| `test_el_listado_de_un_directorio_enorme_tambien_esta_acotado_por_el_tope_total` | port | — | falta la capa de E/S segura |
| `test_el_tope_total_de_la_espera_es_de_medio_segundo_para_caber_en_los_800_ms_de_sessionend` | port | — | falta la capa de E/S segura |
| `test_una_inicializacion_viva_de_menos_de_medio_segundo_sigue_leyendo_bien` | port | — | falta la capa de E/S segura |
| `test_una_inicializacion_que_pasa_de_medio_segundo_agota_el_tope_con_unsafe_state` | port | — | falta la capa de E/S segura |
| `test_un_atasco_de_e_s_en_session_end_deja_la_captura_pendiente_en_vez_de_perderla` | adapt | E8, M11 | atasco = `elapsed()` > 350 ms |
| `test_tras_un_atasco_de_e_s_el_arranque_siguiente_lo_dice_en_la_linea_del_journal` | adapt | — | aviso → línea Journal; sin test de extremo a extremo |
| `test_una_captura_pendiente_por_atasco_no_se_duplica_si_session_end_luego_escribe` | port | — | materializa 1, pero con aviso espurio (bug B1) |
| `test_con_la_cola_aun_en_atasco_la_captura_pendiente_se_conserva_y_se_avisa` | port | — | se conserva, pero falta el aviso «pendiente(s)» |
| `test_una_captura_pendiente_con_nombre_ajeno_se_ignora_sin_tocarla` | port | — | implementado (patrón `^[0-9a-f]{16}\.json$`) |
| `test_ante_un_atasco_el_plazo_de_produccion_de_la_e_s_del_journal_sigue_en_5_s` | port | — | falta el plazo de 5 s por escritura |
| `test_dos_atascos_del_mismo_cierre_dejan_una_sola_captura_pendiente` | port | E11 |  |
| `test_si_ni_la_captura_pendiente_cabe_tras_un_atasco_se_omite_sin_lanzar` | port | — | implementado (end.mjs:94, 104) |
| `test_sin_carpeta_claude_utilizable_no_hay_capturas_pendientes_por_atasco` | adapt | — | `pending/` ilegible → nada |
| `test_atasco_con_la_cola_ya_inicializada_deja_la_captura_pendiente_y_session_start_lo_dice` | adapt | M11 |  |
| `test_el_pendiente_existe_antes_de_la_e_s_lenta_y_sobrevive_si_el_proceso_muere` | port | — | implementado por orden (end.mjs:94 antes de :98) |
| `test_un_kill_real_del_proceso_a_mitad_de_la_e_s_deja_el_pendiente` | port | — | implementado por orden; sin test |
| `test_camino_feliz_no_deja_pendiente_aunque_lo_cree_por_adelantado` | port | E9 |  |
| `test_cualquier_fallo_de_publicacion_deja_el_pendiente_sin_comparar_cadenas` | port | E10 |  |
| `test_un_pendiente_invalido_reciente_no_va_a_cuarentena_porque_puede_estar_escribiendose` | port | — | implementado (5 s) |
| `test_pendientes_invalidos_van_a_cuarentena_con_aviso_y_status_los_cuenta_aparte` | adapt | M11 | aviso sin rutas; recuento de `status` sin test |
| `test_status_no_da_por_valido_un_pendiente_invalido` | port | — | implementado (`classifyPending`) |
| `test_un_pendiente_que_es_un_enlace_va_a_cuarentena_sin_tocar_su_destino` | port | — | implementado (`lstat`) |
| `test_guardar_pendiente_no_da_por_guardado_un_pendiente_invalido_con_el_mismo_nombre` | port | E11 | vacío y directorio sin test |
| `test_pending_directory_permission_error_does_not_hide_other_io_failures` | port | — | desviación: EPERM/EACCES se traga (end.mjs:51) |
| `test_si_el_envelope_ya_esta_publicado_el_pendiente_se_borra_sin_aviso` | port | — | **bug B1** |
| `test_la_reposicion_respeta_max_n_y_lo_que_no_cabe_queda_para_el_proximo_arranque` | port | — | implementado |
| `test_la_reposicion_respeta_el_presupuesto_de_tiempo` | port | — | implementado |
| `test_un_write_ahead_a_medias_no_deja_un_pendiente_truncado_y_la_captura_sigue` | port | — | implementado (end.mjs:59) |
| `test_la_cuarentena_nunca_pisa_un_nombre_existente_ni_borra_nada` | port | — | implementado (`-1`…`-99`) |
| `test_replay_no_adopta_el_pendiente_valido_de_un_session_end_que_aun_publica` | port | — | implementado |
| `test_un_pendiente_que_hace_fallar_la_validacion_va_a_cuarentena_y_status_no_lanza` | port | — | implementado |
| `test_captura_sin_texto_crudo_solo_extraccion_minima` | port | P1 |  |
| `test_captura_private_y_opt_outs_sin_texto_crudo` | port | P3, P9, P11 |  |
| `test_resumen_sin_texto_crudo_no_copia_el_primer_turno_ni_el_transcript` | port | M1, M19 |  |
| `test_resumen_ia_sin_texto_crudo_recibe_solo_lo_extraido` | port | C1 |  |
| `test_replay_retira_el_estado_tras_confirmar_el_journal_sin_texto_crudo` | port | M1, M18 |  |
| `test_replay_fallo_de_escritura_conserva_el_estado_y_el_reintento_no_duplica` | port | — | implementado (error transitorio → reencola) |
| `test_replay_corte_entre_journal_y_retirada_no_duplica_turnos` | port | — | no duplica, pero reencola con error (bug B4) |
| `test_recover_huerfana_reanudada_integra_turnos_sin_perder_ni_duplicar` | port | M15 |  |
| `test_recover_convierte_logs_heredados_sin_texto_crudo` | n/a | — | logs heredados con `prompt` (§15) |
| `test_recover_log_heredado_se_conserva_si_la_conversion_falla` | n/a | — | logs heredados con `prompt` (§15) |
| `test_pendiente_de_un_cierre_atascado_no_lleva_texto_crudo` | port | E1, M11 |  |
| `test_recover_convierte_lineas_heredadas_tras_registros_nuevos` | n/a | — | logs heredados con `prompt` (§15) |
| `test_captura_heredada_id_aleatorio_persistido_sin_texto_crudo` | n/a | — | logs heredados con `prompt` (§15) |
| `test_captura_heredada_sin_convertir_no_se_consume` | n/a | — | logs heredados con `prompt` (§15) |
| `test_captura_journal_apagado_retira_los_logs_sin_texto_crudo` | adapt | P9 | `replay`/`recover` sin test; SessionStart no purga (bug B8) |
| `test_captura_desactivada_purga_los_logs_caducados` | adapt | P11 |  |
| `test_la_documentacion_avisa_de_que_apagar_el_journal_no_es_una_pausa` | n/a | — | documentación de custom-agents (§15); replicado en diseño §4 |

### `test_journal_selection.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_absent_and_valid_empty_are_distinct` | adapt | S4 | almacén sin carpeta: solo `empty` |
| `test_latest_is_filtered_by_exact_initiative` | adapt | — | implementado (comparación exacta) |
| `test_explicit_missing_never_falls_back` | adapt | S4 | solo `session_id` |
| `test_entry_is_exact_basename_not_path` | adapt | S4 | `entry` = id `km_…` del almacén |
| `test_bom_crlf_and_unicode` | n/a | — | parser de frontmatter desaparece (diseño §7) |
| `test_session_collisions_and_runtime_unknown` | adapt | — | falta `ambiguous`; `runtime` ausente en vez de `null` |
| `test_explicit_file_cross_checks_all_filters` | adapt | — | implementado |
| `test_malformed_is_not_missing` | n/a | — | parser de frontmatter desaparece (diseño §7) |
| `test_invalid_encoding_is_not_missing` | n/a | — | parser de frontmatter desaparece (diseño §7) |
| `test_directory_and_total_byte_limits_do_not_certify_absence` | adapt | — | `max_entries` implementado; falta `max_total_bytes` |
| `test_all_visible_fields_redacted_sanitized_and_bounded` | adapt | S7 | < 12 000 bytes sin test; ver bug B6 |
| `test_broad_selection_skips_substanceless_placeholder` | adapt | S6 |  |
| `test_read_only_does_not_use_capture_git_meter_or_network` | adapt | — | solo lee el almacén (escribe su caché de índice) |
| `test_selected_cli_is_structured` | adapt | C5 |  |
| `test_directed_latest_does_not_reveal_other_initiative` | adapt | — | `latest` sin `--initiative`; `select --initiative` sin test |
| `test_utf8_output_budget_includes_all_fields_and_diagnostics` | adapt | — | `publicText` acota por campo; total sin test |
| `test_invalid_filter_or_limit_is_explicit` | adapt | S4 |  |
| `test_unknown_metadata_and_body_never_become_context` | adapt | — | implementado (proyección por lista blanca) |
| `test_redacted_identity_is_not_resolvable_from_projection` | adapt | — | implementado; S7 no lo afirma |
| `test_truncated_summary_does_not_invalidate_intact_identity` | adapt | — | implementado |
| `test_invalid_utf8_consumes_corpus_budget` | n/a | — | sin lector de ficheros: almacén (diseño §7) |
| `test_unquoted_simple_text_is_still_supported` | n/a | — | parser de frontmatter desaparece (diseño §7) |

### `test_journal_io_deadline.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_sin_escala_un_fsync_de_6_s_agota_el_plazo_por_defecto` | port | — | falta el plazo de 5 s por escritura |
| `test_con_escala_inyectada_el_fsync_lento_cabe_en_el_plazo` | port | — | falta el plazo de 5 s por escritura |
| `test_update_tambien_usa_el_plazo_inyectado` | port | — | falta el plazo de 5 s por escritura |
| `test_una_escala_invalida_o_menor_que_1_vale_el_plazo_por_defecto` | port | — | falta el plazo de 5 s por escritura |
| `test_la_escala_se_acota_a_60` | port | — | falta el plazo de 5 s por escritura |
| `test_fuera_de_pytest_la_escala_no_actua` | port | — | falta el plazo de 5 s por escritura |

### `test_journal_payloads_redactados.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_hay_muestras_de_claude_y_de_codex_para_cada_evento_investigado` | port | — | faltan las muestras de payload |
| `test_cada_muestra_declara_su_fuente_oficial_y_que_no_es_una_sesion_real` | port | — | faltan las muestras de payload |
| `test_ninguna_muestra_lleva_rutas_locales_correos_ni_secretos` | port | — | faltan las muestras de payload |
| `test_la_marca_declarada_coincide_con_los_campos_del_payload` | port | — | faltan las muestras de payload |
| `test_un_agent_type_sin_agent_id_no_es_un_subagente` | port | P6 |  |
| `test_los_parsers_actuales_leen_el_identificador_de_sesion_de_cada_muestra` | port | — | faltan las muestras de payload |
| `test_el_ledger_cita_cada_caso_con_su_marca_o_su_ausencia_y_las_opciones` | n/a | — | ledger de custom-agents (§15) |

### `test_journal_plazo_desde_el_arranque_del_proceso.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_el_modulo_marca_el_arranque_del_proceso_al_importarse` | adapt | — | `performance.now()` ya mide desde el arranque |
| `test_el_plazo_se_mide_desde_el_arranque_no_desde_la_primera_espera` | adapt | E8 | el port no espera: corta tras el pendiente |
| `test_un_plazo_ya_agotado_por_el_arranque_solo_espera_el_minimo` | adapt | — | sin esperas: no hay mínimo de 0,10 s |
| `test_el_arranque_lento_no_omite_una_inicializacion_legitima_corta` | adapt | — | sin esperas: sin equivalente |
| `test_la_segunda_espera_comparte_el_plazo_ya_agotado` | adapt | — | sin esperas: sin equivalente |
| `test_queue_recorre_siempre_las_primeras_255_entradas_aunque_el_plazo_este_agotado` | adapt | — | sin listado de validación de la cola |
| `test_el_minimo_no_amplia_el_recorrido_de_queue` | adapt | — | sin listado de validación de la cola |
| `test_sin_origen_el_plazo_sigue_empezando_en_la_primera_espera` | adapt | — | sin esperas: sin equivalente |
| `test_el_main_de_la_captura_ancla_el_plazo_al_arranque_del_proceso` | adapt | — | hook.mjs usa `elapsed` por defecto; sin test |
| `test_el_capture_end_de_journal_py_ancla_el_plazo_al_arranque_del_proceso` | n/a | — | sin CLI `capture-end` aparte del hook (§15) |
| `test_capture_end_pasa_el_origen_al_presupuesto` | adapt | E8 | `elapsed` inyectable |
| `test_una_inicializacion_legitima_corta_se_espera_y_se_lee_con_el_presupuesto_real` | adapt | — | sin esperas: sin equivalente |
| `test_una_inicializacion_que_dura_mas_que_el_plazo_restante_se_omite_y_la_recupera_recover` | adapt | E8, M11 | fuera de plazo queda el pendiente |

### `test_journal_espera_minima_desde_la_primera_espera_real.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_una_llamada_que_no_espera_no_gasta_el_minimo` | adapt | — | sin esperas: sin equivalente |
| `test_queue_no_gasta_el_minimo_en_el_marcador` | adapt | — | sin esperas ni marcador |
| `test_el_minimo_tambien_vale_para_update_en_su_primera_espera_real` | adapt | — | sin esperas: sin equivalente |
| `test_una_sola_cifra_coherente_en_el_codigo_y_la_documentacion` | adapt | — | `PROCESS_BUDGET_MS = 350` (end.mjs:15); sin mínimo |

### `test_journal_presupuesto_por_proceso_de_la_captura.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_el_presupuesto_del_proceso_es_de_0_35_s_y_el_tope_de_una_llamada_suelta_sigue_en_0_5_s` | adapt | — | 350 ms sí; tope de 0,5 s no existe |
| `test_el_presupuesto_del_proceso_se_comparte_entre_dos_esperas` | adapt | — | sin esperas: sin equivalente |
| `test_sin_presupuesto_cada_llamada_conserva_su_propio_tope` | adapt | — | sin esperas: sin equivalente |
| `test_end_budget_reinicia_el_plazo_para_la_siguiente_captura` | adapt | — | un proceso por hook |
| `test_queue_con_muchas_entradas_esta_acotada_por_el_presupuesto` | adapt | — | sin listado de validación de la cola |
| `test_queue_sin_presupuesto_recorre_entera_como_antes` | adapt | — | sin listado de validación de la cola |
| `test_capture_end_con_cola_configurada_y_reserva_en_estado_transitorio_espera_un_solo_plazo` | n/a | — | cola configurada: `journal.dir` no portado |
| `test_una_captura_normal_despues_de_una_omitida_recibe_un_plazo_nuevo` | adapt | — | un proceso por hook |

### `test_journal_curation_handoff.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_candidates_keep_legacy_state_and_evidence_but_name_the_current_decisor` | port | — | candidatas: L7 |
| `test_entry_guidance_requires_candidate_handoff_before_approved_doctrine` | adapt | M1 | nombra `knowledge-curator`; sin `propose`/`approved/` |
| `test_generated_index_explains_the_same_handoff_without_creating_memory` | n/a | — | índice README no portado (diseño §7) |

### `test_journal_filtro_de_sesiones.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_un_turno_dentro_de_un_subagente_no_se_registra` | port | P6 |  |
| `test_el_mismo_turno_fuera_de_un_subagente_si_se_registra` | port | P6 |  |
| `test_un_agent_type_sin_agent_id_no_descarta_la_sesion` | port | P6 | envelope con `agent_type` sin test |
| `test_un_agent_id_vacio_o_que_no_es_texto_no_cuenta_como_marca` | port | P6 | `null` y `7` sin test |
| `test_el_cierre_de_un_subagente_no_deja_envelope` | port | E6 |  |
| `test_las_muestras_de_la_investigacion_se_filtran_como_documenta_el_informe` | port | — | faltan las muestras de payload |
| `test_la_captura_y_el_cierre_no_lanzan_git_ni_abren_red` | port | E21 |  |
| `test_una_sesion_de_un_turno_sin_ficheros_tocados_no_crea_entrada_y_se_completa_su_cierre` | port | M3 |  |
| `test_una_sesion_sin_turnos_ni_cambios_la_peticion_interna_de_la_app_tampoco_crea_entrada` | port | M4 |  |
| `test_el_motivo_de_cada_descarte_queda_en_el_resultado_sin_texto_del_turno` | port | M3 |  |
| `test_una_sesion_de_un_turno_con_un_fichero_tocado_se_conserva` | port | M5 |  |
| `test_una_sesion_corta_sin_cambios_pero_con_una_decision_extraida_se_conserva` | port | M11 |  |
| `test_una_sesion_de_varios_turnos_sin_cambios_se_conserva` | port | M1 |  |
| `test_sin_git_no_se_puede_saber_si_hubo_cambios_y_la_sesion_se_conserva_con_su_motivo` | port | M6 |  |
| `test_la_escritura_manual_de_una_entrada_no_se_filtra` | adapt | — | falta escritura manual |
| `test_un_resultado_sin_descartes_conserva_sus_claves_de_siempre` | port | M1 |  |
| `test_con_la_captura_apagada_no_se_conocen_los_turnos_y_la_sesion_se_conserva_con_su_motivo` | adapt | M7 | `journal.turns: false` |
| `test_una_sesion_reanudada_cuenta_los_turnos_de_todos_sus_tramos` | port | M3 |  |
| `test_el_descarte_no_repite_el_escaneo_completo_del_journal` | adapt | — | un `findBySource` por sesión (materialize.mjs:112) |
| `test_al_purgar_el_envelope_de_una_sesion_descartada_se_purga_tambien_su_log` | port | — | implementado (orden de purgas) |
| `test_una_sesion_descartada_cuyo_envelope_se_purgo_no_resucita_con_el_arbol_sucio_de_otra` | port | — | implementado |
| `test_un_log_reciente_de_una_sesion_descartada_se_conserva_para_poder_reanudarla` | port | M3 |  |
| `test_materializar_una_sesion_no_vuelve_a_leer_las_entradas_que_ya_leyo` | adapt | — | índice del almacén en caché |
| `test_una_entrada_reescrita_se_ve_en_la_lectura_siguiente` | adapt | T6, T15 |  |

### `test_journal_resumen_sin_cita.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_una_sesion_sin_iniciativa_y_con_cambios_se_resume_con_turnos_y_ficheros` | port | M5 |  |
| `test_el_resumen_nunca_contiene_texto_literal_del_turno` | port | M1, M19 |  |
| `test_una_sesion_con_iniciativa_se_resume_con_recuentos_sin_la_decision` | port | M23 |  |
| `test_con_mas_de_tres_ficheros_el_resumen_cuenta_el_resto` | port | M19 |  |
| `test_el_estado_del_propio_plugin_no_cuenta_como_fichero_tocado_en_el_resumen` | port | M19 |  |
| `test_un_turno_privado_no_aporta_ni_turnos_ni_texto_al_resumen` | port | P3 | sin test conjunto con el resumen |
| `test_la_entrada_escrita_no_contiene_el_texto_del_turno_en_el_resumen` | port | M1 |  |

### `test_journal_depuracion.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_sin_apply_lista_las_candidatas_y_no_borra_nada` | adapt | — | `depurar`: L4, lista blanca §10.4 |
| `test_con_apply_borra_solo_las_candidatas_y_conserva_las_de_resumen_real` | adapt | — | `depurar`: L4 |
| `test_con_apply_el_indice_deja_de_listar_lo_borrado` | n/a | — | índice README no portado (diseño §7) |
| `test_depurar_dos_veces_con_apply_no_encuentra_mas` | adapt | — | `depurar`: L4 |
| `test_cada_candidata_dice_su_fichero_su_fecha_y_el_motivo` | adapt | — | `depurar`: L4 |
| `test_la_salida_de_texto_explica_como_confirmar_y_no_borra` | adapt | — | `depurar`: L4 |
| `test_el_resultado_conserva_el_recuento_de_lo_que_se_queda` | adapt | — | `depurar`: L4 |
| `test_un_journal_sin_entradas_no_falla` | adapt | — | `depurar`: L4 |
| `test_no_toca_ficheros_que_no_son_entradas` | n/a | — | sin ficheros: almacén (diseño §2) |
| `test_una_entrada_del_formato_anterior_sin_turnos_ni_resumen_por_no_es_candidata_ni_se_borra` | adapt | — | `depurar`: L4 |
| `test_una_entrada_a_la_que_le_falta_uno_de_los_dos_campos_no_es_candidata` | adapt | — | `depurar`: L4 |
| `test_una_entrada_conservada_con_la_captura_apagada_no_se_borra_al_reactivarla` | adapt | — | `depurar`: L4 |
| `test_la_decision_de_depurar_no_depende_de_la_configuracion_de_ahora` | adapt | — | `depurar`: L4 |
| `test_cualquier_marca_de_conservada_por_duda_excluye_la_entrada` | adapt | — | `depurar`: L4 |
| `test_la_marca_de_conservada_se_lee_de_la_entrada_aunque_no_sea_el_primer_aviso` | adapt | — | `depurar`: L4 |
| `test_una_entrada_basura_sin_marca_se_depura_con_la_captura_apagada_si_ella_dice_que_es_basura` | n/a | — | defecto de `depurar` no se porta (§15) |
| `test_un_resumen_manual_o_enriquecido_nunca_se_borra` | adapt | — | `depurar`: L4 |

### `test_journal_capture_refuses_shared_paths_and_keeps_every_capture.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_default_queue_cannot_follow_a_junction` | port | — | `ensureDir` rechaza la carpeta enlazada; ancestros sin comprobar |
| `test_recovered_claiming_counter_is_a_recognized_queue_control_file` | port | — | `write` no valida el contenido de la cola |
| `test_capture_does_not_append_to_hardlinked_gitignore` | n/a | — | no se siembra `.gitignore` (diseño §2) |
| `test_materialization_cannot_follow_journal_parent_junction` | n/a | — | sin carpeta del journal en el repo (diseño §2) |
| `test_unowned_readme_is_preserved_before_materialization` | n/a | — | índice README no portado (diseño §7) |
| `test_entry_reader_is_bounded_and_rejects_hardlinks` | n/a | — | sin ficheros de entrada: almacén (diseño §2) |
| `test_prompt_reader_does_not_follow_a_shared_log` | port | — | implementado (prompt.mjs:195) |
| `test_journal_capture_cli_materializes_a_durable_envelope` | port | E19 |  |
| `test_concurrent_first_prompts_both_survive_ignore_initialization` | n/a | — | no se siembra `.gitignore` (diseño §2) |
| `test_capture_does_not_walk_completed_queue_history` | port | — | por construcción (`write` no lista `done/`) |
| `test_queue_claim_does_not_touch_a_shared_envelope` | port | — | implementado (`nlink === 1`) |
| `test_guarded_outbox_file_sync_failure_publishes_and_reports_degradation` | port | — | implementado (`writeFileDurable`) |
| `test_outbox_console_setup_precedes_runtime_initialization` | n/a | — | detalle del intérprete Python (§15) |
| `test_non_outbox_metadata_still_requires_file_sync` | adapt | — | `store.append` propaga el fallo de `fsync` |
| `test_first_prompts_survive_the_atomic_link_publication_window` | n/a | — | no se siembra `.gitignore` (diseño §2) |
| `test_temporary_entry_lock_keeps_envelope_retryable` | adapt | — | almacén ocupado → `transient` → reencola |
| `test_journal_read_distinguishes_io_unavailability_from_invalid_state` | port | — | falta la capa de E/S segura |

### `test_journal_initiative_at_capture.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_an_old_envelope_without_initiative_uses_the_longer_threshold` | adapt | — | umbral de 24 h implementado (entry.mjs:112) |
| `test_the_startup_block_says_when_it_omits_history` | adapt | — | falta la línea «omitida(s)» |

### `test_journal_single_current_initiative_rule.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_capture_reads_no_ledger_and_scans_no_roadmap` | port | — | por construcción (end.mjs no lee el repo) |
| `test_without_a_marker_the_single_rule_decides_at_0_2_and_14_hours` | n/a | — | regla de iniciativa: custom-agents (diseño §5) |
| `test_an_open_marker_is_the_initiative_even_if_the_work_moves_before_the_replay` | n/a | — | regla de iniciativa: custom-agents (diseño §5) |
| `test_a_folder_with_accent_or_space_goes_to_the_single_rule_not_to_dead_letter` | adapt | M25 | slug inválido del enriquecedor se ignora |
| `test_an_old_envelope_with_an_invalid_slug_is_not_dead_lettered` | adapt | M25 | el envelope ya no lleva `iniciativa` |
| `test_capture_does_no_per_initiative_work_with_one_or_five_hundred_initiatives` | port | — | por construcción |

### `test_memory_local_recovery.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_barrier_real_sharing_conflict_does_not_bypass_identity` | n/a | — | arnés de test de custom-agents (§15) |
| `test_restore_preserves_bytes_authority_queries_and_queue_states` | n/a | — | arnés de backup/restore (§15) |
| `test_cache_rebuild_and_readonly_view` | n/a | — | knowledge-find, no es del journal (§15) |
| `test_cut_before_capture_publish_is_unconfirmed_and_log_recoverable` | port | — | implementado; sin test de corte |
| `test_confirmed_capture_survives_cut_and_restart_once` | port | E13, E15 | sin test de corte real |
| `test_manifest_failure_visible_then_restored_replay_idempotent` | port | — | implementado |
| `test_torn_or_tampered_backup_rejected_before_destination_mutation` | n/a | — | arnés de backup/restore (§15) |
| `test_candidate_exclusion_legacy_authority_and_collision_after_restore` | n/a | — | knowledge-find, no es del journal (§15) |
| `test_view_status_are_readonly_offline_and_missing_outbox_is_degraded` | adapt | — | `status` crea carpetas de la cola (bug B9) |
| `test_project_scope_private_turn_and_redaction_survive_restore` | port | P3, P15 | el restore es arnés |

### `test_memory_recovery_protocol.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_first_publication_failure_is_infrastructure_with_original_cause` | n/a | — | arnés de test de custom-agents (§15) |
| `test_existing_temporary_is_preserved_and_classified_at_open` | n/a | — | arnés de test de custom-agents (§15) |
| `test_child_finally_propagates_first_audit_failure_without_second_write` | n/a | — | arnés de test de custom-agents (§15) |

### `test_memory_local_recovery_protocol.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_reject_path_alias_before_mutation` | n/a | — | arnés de test de custom-agents (§15) |

### `test_session_context.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_failed_memory_service_stdout_is_not_a_success` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_composition_restores_process_state_and_never_spawns` | adapt | S1 | replay en proceso; git y enriquecedores al materializar |
| `test_partial_installation_omits_unavailable_services` | n/a | — | línea del kit de custom-agents (§15) |
| `test_in_process_composition_keeps_memory_history_and_reentry` | adapt | S1 | historial = últimas entradas, sin iniciativa |
| `test_in_process_due_replay_never_spawns_another_python` | adapt | S1 |  |
| `test_native_output_matches_shell_golden` | n/a | — | golden de custom-agents (§15) |
| `test_golden_del_contexto_cubre_los_30_casos` | n/a | — | golden de custom-agents (§15) |
| `test_log_de_prompts_del_fixture_igual_en_todas_las_plataformas` | port | — | LF por construcción (prompt.mjs:165) |
| `test_el_golden_caza_un_cambio_de_composicion` | n/a | — | golden de custom-agents (§15) |
| `test_memoria_consulta_primero_la_iniciativa_en_curso` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_memoria_con_origen_y_fecha` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_memoria_titulos_largos_conserva_un_acierto` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_pie_de_memoria_sin_ruta_absoluta` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_session_start_de_claude_reinyecta_tras_clear` | port | — | matcher con `clear` (hooks/hooks.json:5); sin test |
| `test_compose_con_ledgers_grandes_y_dos_activas_reinyecta_el_journal` | n/a | — | ledgers de custom-agents (diseño §5) |
| `test_memoria_agrupa_al_final_solo_las_completas_de_verdad` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_memoria_no_desaparece_si_la_en_curso_no_tiene_aciertos` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_ningun_documento_cita_el_matcher_sin_clear` | n/a | — | documentación de custom-agents (§15) |
| `test_compose_lee_cada_ledger_y_usage_state_una_sola_vez` | n/a | — | ledgers y usage-meter de custom-agents (diseño §5) |
| `test_compose_lee_el_corpus_de_la_memoria_una_sola_vez` | n/a | — | memoria técnica: `memory context` (§15) |
| `test_lazy_loading_imports_only_the_services_the_project_has` | adapt | — | hook.mjs importa por evento; sin test |

### `test_hook_network_egress.py`

| Fila original | Clase | Cubierta por | Nota |
|---|---|---|---|
| `test_identidades_del_launcher_son_las_del_launcher` | n/a | — | launcher Python de custom-agents (§15) |
| `test_el_recorrido_alcanza_de_verdad_los_scripts_de_los_hooks` | adapt | E21 | escaneo estático solo de módulos de captura |
| `test_toda_cita_de_script_desde_un_hook_resuelve_a_un_fichero_real` | adapt | — | falta escáner de alcanzabilidad |
| `test_context_dependencies_are_scanned_for_egress` | adapt | — | context.mjs y materialize.mjs no se escanean |
| `test_unreviewed_context_loader_change_fails_closed` | n/a | — | huellas del escáner de custom-agents (§15) |
| `test_ningun_script_alcanzable_desde_hooks_toca_la_red` | adapt | E21 | parcial; ver bug B5 |
| `test_ningun_hook_pasa_intent_ni_backends_dir_a_knowledge_find` | n/a | — | knowledge-find de custom-agents (§15) |
| `test_el_cli_claude_p_desde_un_script_alcanzable_no_pasa_la_puerta` | adapt | — | solo ai.mjs lanza `claude`; sin escáner |
| `test_el_egress_del_journal_es_una_excepcion_nominal_y_condicionada` | adapt | C3 | condición `ai_summary` + presupuesto |
| `test_journal_sin_la_condicion_sesion_resumen_rompe_la_excepcion` | adapt | C3 |  |
| `test_una_copia_del_journal_sin_guardia_pierde_la_excepcion` | adapt | — | sin escáner |
| `test_las_citas_por_nombre_del_repo_estan_declaradas_una_a_una` | n/a | — | huellas del escáner de custom-agents (§15) |
| `test_ningun_hook_fuerza_ia_on_tampoco_con_continuacion` | adapt | C3 | **bug B5**: con `budget_ms: 5000` SessionStart llama a la IA |
| `test_el_espia_de_adaptadores_si_salta_cuando_se_pasa_intent` | n/a | — | knowledge-find de custom-agents (§15) |
| `test_el_argv_real_del_hook_no_carga_ningun_adaptador` | n/a | — | knowledge-find de custom-agents (§15) |
| `test_hook_scan_capture_and_native_guard_paths_resolve` | n/a | — | launcher Python de custom-agents (§15) |
