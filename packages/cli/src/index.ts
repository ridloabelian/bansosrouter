import { isSupportedHarness, SUPPORTED_HARNESSES } from './types';
import { runDoctor, runLogin, runSetup } from './commands';

const CLI_VERSION = '0.1.0';

function parseArgs(argv: string[]): {
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function printHelp(): void {
  console.log(`bansosrouter v${CLI_VERSION} - Edge AI Gateway CLI Configurator

Usage:
  bansosrouter login --url <worker-url> --key <bansos_live_...> [--combo bansos/coding]
  bansosrouter setup <harness> [--url <url>] [--key <key>] [--combo <combo>] [--dry-run] [--undo]
  bansosrouter doctor [--url <url>] [--key <key>] [--json]

Supported harnesses:
  ${SUPPORTED_HARNESSES.join(', ')}
`);
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (cmd === '--version' || flags.version) {
    console.log(CLI_VERSION);
    return;
  }

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'login') {
    const workerUrl = getStringFlag(flags, 'url');
    const apiKey = getStringFlag(flags, 'key');
    const combo = getStringFlag(flags, 'combo');
    if (!workerUrl || !apiKey) {
      throw new Error('Usage: bansosrouter login --url <worker-url> --key <bansos_live_...>');
    }
    const res = await runLogin({ workerUrl, apiKey, combo });
    console.log(`Saved BansosRouter profile to ${res.configPath}`);
    console.log(`Gateway: ${res.config.workerUrl} (v${res.healthVersion}, ${res.modelCount} models/combos)`);
    return;
  }

  if (cmd === 'setup') {
    const harness = positionals[1];
    if (!harness || !isSupportedHarness(harness)) {
      throw new Error(
        `Unsupported or missing harness '${harness ?? ''}'. Supported: ${SUPPORTED_HARNESSES.join(', ')}`
      );
    }
    const res = runSetup({
      harness,
      workerUrl: getStringFlag(flags, 'url'),
      apiKey: getStringFlag(flags, 'key'),
      combo: getStringFlag(flags, 'combo'),
      dryRun: Boolean(flags['dry-run']),
      undo: Boolean(flags.undo),
    });

    if (res.mode === 'undone') {
      console.log(`Undid ${res.harness} setup (${res.undoAction}: ${res.targetPath})`);
      return;
    }

    if (res.mode === 'dry-run' && res.plan) {
      console.log(`[DRY RUN] Target: ${res.targetPath}`);
      console.log(res.plan.summary);
      console.log('--- Preview ---');
      console.log(res.plan.afterContent);
      return;
    }

    if (res.plan) {
      console.log(res.plan.summary);
      console.log(`Written: ${res.targetPath}`);
      if (res.backupPath) {
        console.log(`Backup:  ${res.backupPath}`);
      }
      for (const note of res.plan.notes) {
        console.log(`Note:    ${note}`);
      }
    }
    return;
  }

  if (cmd === 'doctor') {
    const report = await runDoctor({
      workerUrl: getStringFlag(flags, 'url'),
      apiKey: getStringFlag(flags, 'key'),
    });
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`BansosRouter Doctor (${report.workerUrl || 'unconfigured'})`);
      for (const check of report.checks) {
        const badge = check.status === 'pass' ? '[PASS]' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
        console.log(`  ${badge} ${check.name}: ${check.detail}`);
      }
    }
    if (!report.ok) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'bansosrouter help' for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
