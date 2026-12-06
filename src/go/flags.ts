/** A command-line flag and its value. */
export interface FlagArg {
  /** Flag name without dashes, e.g. `server.port`. */
  name: string;
  /** Its value; `true` for a bare boolean flag. */
  value: string;
}

/** A dash followed by a digit, or by a dot and a digit, starts a negative number such as `-1`, `-0.5` or `-1.5s`. */
const NEGATIVE_NUMBER = /^-\.?\d/;

/**
 * Tells whether an argument is a flag rather than a value. Negative numbers are values: Go accepts
 * `-flag -1` for a non-boolean flag, and no flag name starts with a digit.
 * @param arg The argument.
 * @returns True when the argument starts with a dash and is not a negative number.
 */
function isFlag(arg: string): boolean {
  return arg.startsWith('-') && !NEGATIVE_NUMBER.test(arg);
}

/**
 * Reads flags as pflag and Go's `flag` package accept them: `--name=value`, `-name=value`, `--name value`
 * (when the next argument is not a flag; a negative number such as `-1` is a value), and a bare `--name`
 * meaning `true`. Positional arguments are skipped and `--` ends flag parsing.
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
    } else if (i + 1 < args.length && !isFlag(args[i + 1])) {
      flags.push({ name, value: args[++i] });
    } else {
      flags.push({ name, value: 'true' });
    }
  }
  return flags;
}
