import { format } from 'date-fns';
import {
  conferirLancamento,
  desfazerLancamento,
} from '../services/vinculo/desfazer';

// ----------------------------------------------------------------------
// Desfaz um vínculo gravado pelo bot (trip_fuel.lancamento).
//
//   npm run desfazer -- <id do lançamento>                mostra o que faria
//   BOT_DRY_RUN=false npm run desfazer -- <id> --confirmar  desfaz de verdade
//
// Sem --confirmar só lê. Com --confirmar ainda exige BOT_DRY_RUN=false.
// ----------------------------------------------------------------------

const id = Number(process.argv[2]);
const confirmar = process.argv.includes('--confirmar');

(async () => {
  if (!Number.isInteger(id) || id <= 0) {
    console.error('Uso: npm run desfazer -- <id do lançamento> [--confirmar]');
    process.exit(1);
  }

  const { lancamento, problemas } = await conferirLancamento(id);
  const { plano } = lancamento;

  console.log(
    `Lançamento ${lancamento.id} (${lancamento.status}), gravado em ${format(lancamento.createdAt, 'dd/MM/yyyy HH:mm')}`,
  );
  console.log(
    `  ${plano.abastec.placa} · viagem ${plano.abastec.numviag} · previsto ${plano.viagemAbastecimentoId} (${plano.sequencia}º) · abastecimento ${plano.idAbaposto}`,
  );
  console.log('O desfazer vai:');
  console.log(
    `  - apagar a despesa ${plano.desppos.numdespp} (FROTA.desppos) e o abastecimento ${plano.abastec.numaba} (FROTA.abastec) da viagem`,
  );
  console.log(
    `  - apagar a linha ${lancamento.detalheId ?? '-'} do ViagemAbastecDetalhes`,
  );
  console.log(
    `  - voltar o previsto ${plano.viagemAbastecimentoId} para PENDENTE`,
  );
  for (const r of lancamento.recriados) {
    console.log(
      `  - mudar o odômetro previsto do ${r.novo}${r.antigo !== r.novo ? ` (era ${r.antigo} antes do bot)` : ''} em ${plano.difKm > 0 ? '' : '+'}${-plano.difKm} km`,
    );
  }

  if (problemas.length > 0) {
    console.log('\nNão dá para desfazer:');
    for (const p of problemas) console.log(`  - ${p}`);
    process.exit(1);
  }

  if (!confirmar) {
    console.log('\nTudo confere. Nada foi alterado: rode com --confirmar.');
    process.exit(0);
  }

  await desfazerLancamento(id);
  console.log('\nDesfeito.');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
