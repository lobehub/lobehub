export interface S3OrphanCleanupOptions {
  /** Delete the orphans found; without it the run only lists them. */
  apply: boolean;
  /** Objects younger than this are skipped, so an upload still being registered is never touched. */
  minAgeHours: number;
}

const DEFAULT_MIN_AGE_HOURS = 24;

export const parseS3OrphanCleanupOptions = (args: readonly string[]): S3OrphanCleanupOptions => {
  let apply = false;
  let confirmed = false;
  let minAgeHours = DEFAULT_MIN_AGE_HOURS;

  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    switch (argument) {
      case '--apply': {
        apply = true;
        break;
      }
      case '--yes': {
        confirmed = true;
        break;
      }
      case '--min-age-hours': {
        const value = Number(args[++index]);
        if (!Number.isFinite(value) || value < 1) {
          throw new Error('--min-age-hours takes a number of hours, at least 1');
        }
        minAgeHours = value;
        break;
      }
      default: {
        throw new Error(`Unknown argument: ${argument}`);
      }
    }
  }

  if (apply && !confirmed) {
    throw new Error('--apply requires --yes after reviewing the dry-run list');
  }
  if (confirmed && !apply) throw new Error('--yes only confirms --apply');

  return { apply, minAgeHours };
};
