export type ErrorCode = 'bad_request' | 'consent' | 'invalid' | 'not_a_repo' | 'not_found' | 'conflict' | 'external';

const STATUS = {
  bad_request: 400,
  consent: 428,
  invalid: 422,
  not_a_repo: 400,
  not_found: 404,
  conflict: 409,
  external: 502,
} as const satisfies Record<ErrorCode, number>;

export class PrbuddyError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PrbuddyError';
  }

  get status(): (typeof STATUS)[ErrorCode] {
    return STATUS[this.code];
  }
}
