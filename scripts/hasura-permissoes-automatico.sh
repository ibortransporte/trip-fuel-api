#!/usr/bin/env bash
# Troca no Hasura de produção só as permissões do manager das 3 tabelas do
# modo automático (sql/automatico.sql), sem `hasura metadata apply`: o apply
# manda a pasta inteira do repositório hs. Igual aos yaml do hs:
#   trip_fuel_vinculo_liberado: insert e select (origem, justificativa)
#   trip_fuel_arla_liberado:    insert e select (origem)
#   trip_fuel_view_vinculos:    select (opcoes)
# O admin secret é lido do ~/Desktop/ibor/hs/.env e não aparece na tela nem
# na lista de processos.
set -euo pipefail

HS_ENV="$HOME/Desktop/ibor/hs/.env"
URL="https://hs.ibor.com.br/v1/metadata"

SECRET="$(grep '^HASURA_GRAPHQL_ADMIN_SECRET' "$HS_ENV" | cut -d= -f2- | tr -d '"')"
if [ -z "$SECRET" ]; then
  echo "HASURA_GRAPHQL_ADMIN_SECRET não encontrado em $HS_ENV" >&2
  exit 1
fi

BODY='{
  "type": "bulk",
  "args": [
    {"type": "mssql_drop_insert_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "vinculo_liberado"}, "role": "manager"}},
    {"type": "mssql_create_insert_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "vinculo_liberado"}, "role": "manager", "permission": {
      "check": {"_or": [{"origem": {"_eq": "manual"}}, {"origem": {"_eq": "excecao"}}]},
      "set": {"user_uuid": "x-hasura-User-Id"},
      "columns": ["id_abaposto", "justificativa", "origem", "user_name", "viagem_abastecimento_id"]
    }}},
    {"type": "mssql_drop_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "vinculo_liberado"}, "role": "manager"}},
    {"type": "mssql_create_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "vinculo_liberado"}, "role": "manager", "permission": {
      "columns": ["viagem_abastecimento_id", "id_abaposto", "user_uuid", "user_name", "liberado_em", "status", "erro", "processado_em", "lancamento_id", "origem", "justificativa"],
      "filter": {}
    }}},

    {"type": "mssql_drop_insert_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "arla_liberado"}, "role": "manager"}},
    {"type": "mssql_create_insert_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "arla_liberado"}, "role": "manager", "permission": {
      "check": {"_or": [{"origem": {"_eq": "manual"}}, {"origem": {"_eq": "excecao"}}]},
      "set": {"user_uuid": "x-hasura-User-Id"},
      "columns": ["id_abaposto", "origem", "user_name"]
    }}},
    {"type": "mssql_drop_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "arla_liberado"}, "role": "manager"}},
    {"type": "mssql_create_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "arla_liberado"}, "role": "manager", "permission": {
      "columns": ["id_abaposto", "user_uuid", "user_name", "liberado_em", "status", "erro", "processado_em", "plano", "origem"],
      "filter": {}
    }}},

    {"type": "mssql_drop_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "view_vinculos"}, "role": "manager"}},
    {"type": "mssql_create_select_permission", "args": {"source": "INTEGRATION", "table": {"schema": "trip_fuel", "name": "view_vinculos"}, "role": "manager", "permission": {
      "columns": ["viagem_abastecimento_id", "viagem_id", "placa", "numviag", "sequencia", "posto_id", "nome_posto", "litros_previsto", "odometro_previsto", "odometro_ajustado", "id_abaposto", "data_abastecimento", "posto_id_realizado", "litros_realizado", "odometro_realizado", "dif_km", "dif_litros", "candidatos", "viagens_abertas", "decisao", "motivo", "dry_run", "created_at", "verificado_em", "status_legado", "id_abaposto_legado", "comparacao", "opcoes"],
      "filter": {}
    }}}
  ]
}'

curl -s "$URL" \
  -H @<(printf 'x-hasura-admin-secret: %s\n' "$SECRET") \
  -H 'content-type: application/json' \
  -d "$BODY"
echo
