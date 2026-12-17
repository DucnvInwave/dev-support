// Error codes follow PerfScope design section 8. Messages are shown to the user as-is.
export class PerfError extends Error {
  constructor(code, message, { retryable = false, help = '' } = {}) {
    super(message);
    this.code = code; this.retryable = retryable; this.help = help;
  }
}
export const perfError = (code, message, options) => new PerfError(code, message, options);
export const errorBody = error => ({ error: error.message, code: error.code || undefined, help: error.help || undefined, retryable: error.retryable || undefined });
