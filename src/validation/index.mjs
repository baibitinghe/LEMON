// `lemon validate` sub-command dispatch.

import { log as L, color } from '../util.mjs';
import { bankReport } from './bank.mjs';
import { writeArms } from './arms.mjs';
import { runArms } from './run.mjs';
import { scoreAll, printScore } from './score.mjs';
import { runInjection } from './inject.mjs';
import { runNli } from './nli.mjs';
import { runCitationAudit } from './citation.mjs';

export async function runValidationCommand(cfg, args) {
  const sub = args._[1];
  if (!sub || sub === 'help') {
    L.info(`${color.bold('lemon validate')} <bank|arms|run|score|inject|nli|citations>`);
    return 0;
  }

  switch (sub) {
    case 'bank': {
      const { report, out } = bankReport(cfg);
      L.info(`bank items: ${report.n}`);
      L.info(`options = 5: ${report.options_ok}/${report.n}; exactly one correct: ${report.one_correct}/${report.n}`);
      L.info(`correct-letter distribution: ${JSON.stringify(report.correct_letter_distribution)}`);
      L.info(`position chi-square: ${report.position_chi2} (df=${report.position_chi2_df}, critical .05=${report.position_chi2_critical_05})`);
      L.info(`best fixed-option baseline: ${(report.best_fixed_option_baseline * 100).toFixed(1)}%`);
      if (report.errors.length) {
        L.err(`${report.errors.length} bank error(s):`);
        report.errors.slice(0, 20).forEach((e) => L.err('  ' + e));
        return 1;
      }
      L.ok(`bank is structurally valid; report: ${out}`);
      return 0;
    }

    case 'arms': {
      const { arms, report, file } = writeArms(cfg);
      L.info(`built ${arms.length} items x 4 arms`);
      L.info(`mean chars: A ${report.mean_chars.A} · E ${report.mean_chars.E} · G ${report.mean_chars.G} · K ${report.mean_chars.K}`);
      L.info(`G−K length difference: ${report.G_K_diff_pct}%; E−K: ${report.E_K_diff_pct}%`);
      L.ok(`prompts: ${file}`);
      return 0;
    }

    case 'run': {
      const runs = await runArms(cfg);
      for (const r of runs) L.ok(`${r.label}: ${r.n_items} items -> ${r.file}`);
      return 0;
    }

    case 'score': {
      const { report, file, md } = scoreAll(cfg);
      printScore(report);
      L.info('');
      L.ok(`score report: ${file}`);
      L.info(`markdown: ${md}`);
      return 0;
    }

    case 'inject': {
      const { report, file } = runInjection(cfg);
      L.info(`injected ${report.injected}; detected ${report.detected} (rate ${(report.detection_rate * 100).toFixed(1)}%)`);
      L.info(`true records checked ${report.true_records_checked}; false alarms ${report.false_alarms} (${(report.false_alarm_rate * 100).toFixed(2)}%)`);
      L.ok(`injection report: ${file}`);
      return 0;
    }

    case 'nli': {
      const report = await runNli(cfg);
      L.info(`judge: ${report.judge}`);
      for (const [arm, x] of Object.entries(report.by_arm)) {
        L.info(`  ${arm}: n=${x.n} entails=${(x.entailment_rate * 100).toFixed(1)}% contradicts=${(x.contradiction_rate * 100).toFixed(1)}%`);
      }
      if (report.controls) L.info(`  controls: ${report.controls.correct}/${report.controls.n}`);
      L.ok('NLI report written');
      return 0;
    }

    case 'citations': {
      const online = args.online === true || args.online === 'true';
      const report = await runCitationAudit(cfg, { online });
      for (const m of report.models) {
        for (const [arm, x] of Object.entries(m.arms)) {
          L.info(`  ${m.model} ${arm}: DOI-bearing items ${x.items_with_doi}/${x.items} (ETS ${x.ets})`
            + (online ? `, unresolvable ${x.unresolvable_rate}` : ''));
        }
      }
      L.ok(`citation report written (${online ? 'Crossref-resolved' : 'offline extraction only'})`);
      return 0;
    }

    default:
      L.err(`unknown validate sub-command: ${sub}`);
      return 2;
  }
}
