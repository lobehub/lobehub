import type { OIDCClientAccessDenial } from '@/business/server/oidcClientAccess';

type SubmittedCodeError = Exclude<OIDCClientAccessDenial, 'codeRequired'>;

/** Every denial a submitted code can get; a new denial fails to compile until it is listed. */
const SUBMITTED_CODE_ERRORS = {
  codeExhausted: true,
  codeInvalid: true,
  codeOwn: true,
} as const satisfies Record<SubmittedCodeError, true>;

const isSubmittedCodeError = (value: string): value is SubmittedCodeError =>
  Object.hasOwn(SUBMITTED_CODE_ERRORS, value);

/**
 * The error of the code the user just submitted. The consent route sends a rejected code back as
 * `?accessError=`; `codeRequired` (no code yet) and unknown values show no error.
 */
export const accessCodeErrorOf = (submitted: string | null): SubmittedCodeError | undefined =>
  submitted && isSubmittedCodeError(submitted) ? submitted : undefined;
