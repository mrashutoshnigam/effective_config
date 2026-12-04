/** A command-line flag and its value. */
export interface FlagArg {
  /** Flag name without dashes, e.g. `server.port`. */
  name: string;
  /** Its value; `true` for a bare boolean flag. */
  value: string;
}

/**
 * Reads flags as pflag and Go's `flag` package accept them: `--name=value`, `-name=value`, `--name value`
 * (when the next argument is not a flag), and a bare `--name` meaning `true`. Positional arguments are
 * skipped and `--` ends flag parsing.
 * @param args Command-line arguments in order.
 * @returns The flags in order; a repeated flag appears each time, the last winning when merged.
 */
export function parseFlagArgs(args: readonly string[]): FlagArg[] {
  const flags: FlagArg[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      break;
    }
    const match = /^--?([^-=][^=]*)(?:=(.*))?$/s.exec(arg);
    if (!match) {
      continue;
    }
    const [, name, inline] = match;
    if (inline !== undefined) {
      flags.push({ name, value: inline });
    } else if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
      flags.push({ name, value: args[++i] });
    } else {
      flags.push({ name, value: 'true' });
    }
  }
  return flags;
}
