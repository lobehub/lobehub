export const handleAnthropicError = (error: any): { errorResult: any; message?: string } => {
  if (!error) {
    return { errorResult: { message: 'Unknown error' }, message: 'Unknown error' };
  }

  let errorResult: any;

  if (error.error) {
    errorResult = error.error;

    // The body can be a primitive (e.g. a JSON string), where `in` would throw.
    if (typeof errorResult === 'object' && 'error' in errorResult) {
      errorResult = errorResult.error;
    }
  } else {
    errorResult = { headers: error.headers, stack: error.stack, status: error.status };
  }

  return { errorResult, message: error.message || errorResult?.message };
};
