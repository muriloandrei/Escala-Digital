-- Executar como ESCALAINT, depois da migration 20261217_funcionario_orfao_rm.sql e antes de compilar
-- compilar_pk_escala_inteligente_orfaos_20261217.sql. Grants DIRETOS (role nao vale dentro de package).
-- Informe o schema dono de PK_ESCALA_INTELIGENTE quando o cliente pedir DONO_PACKAGE.
set define on

grant select, insert on SGN_ESC_FUNC_ORFAO_RM to &&DONO_PACKAGE;
grant select on SGN_ESC_FUNC_ORFAO_RM_SEQ to &&DONO_PACKAGE;
grant select, update, delete on SGN_ESC_FUNCIONARIO to &&DONO_PACKAGE;
grant select, delete on SGN_ESC_AUSENCIA to &&DONO_PACKAGE;
grant select on SGN_ESC_PROG to &&DONO_PACKAGE;
grant select on SGN_ESC_RM_ENVIO to &&DONO_PACKAGE;
grant select on SGN_ESC_RM_LOG to &&DONO_PACKAGE;
grant select on SGN_ESC_EVENTO to &&DONO_PACKAGE;
grant select on SGN_ESC_FIXO_ESCALA to &&DONO_PACKAGE;
grant select on SGN_ESC_PENDENCIA_FUNC to &&DONO_PACKAGE;
grant select on SGN_ESC_REGIME_FUNC to &&DONO_PACKAGE;
grant select on SGN_ESC_HORARIO_BASE_MES to &&DONO_PACKAGE;
grant select on SGN_ESC_TRANSFER_SUB to &&DONO_PACKAGE;
grant select on SGN_ESC_SIM_12X36 to &&DONO_PACKAGE;
grant select on SGN_ESC_V2_OPERACAO to &&DONO_PACKAGE;
grant select on SGN_ESC_V2_SESSAO_REV to &&DONO_PACKAGE;
