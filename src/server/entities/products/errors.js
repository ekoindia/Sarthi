'use strict';

// Error shape matches docs/specs/api-contract.md §0.6.
class ApiError extends Error {
  constructor(status, code, message, fieldErrors) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors || null;
  }

  toBody() {
    const error = { code: this.code, message: this.message };
    if (this.fieldErrors && this.fieldErrors.length) error.field_errors = this.fieldErrors;
    return { error };
  }
}

const badRequest = (message, fieldErrors) => new ApiError(400, 'bad_request', message, fieldErrors);
const unauthorized = (message = 'No/invalid/expired session') => new ApiError(401, 'unauthorized', message);
const forbidden = (message = 'Not permitted') => new ApiError(403, 'forbidden', message);
const notFound = (message = 'Not found') => new ApiError(404, 'not_found', message);
const conflict = (message, fieldErrors) => new ApiError(409, 'conflict', message, fieldErrors);
const unprocessable = (message, fieldErrors) => new ApiError(422, 'validation_error', message, fieldErrors);

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable };
