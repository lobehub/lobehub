import { describe, expect, it } from 'vitest';

import {
  BlockedPageError,
  HTTPStatusError,
  InvalidUrlError,
  isFetchNetworkError,
  isRetryableCrawlError,
  NetworkConnectionError,
  PageNotFoundError,
  TimeoutError,
  toFetchError,
  UnsupportedContentError,
} from '../errorType';

describe('errorType', () => {
  describe('PageNotFoundError', () => {
    it('should create error with correct message and name', () => {
      const message = 'Page not found';
      const error = new PageNotFoundError(message);

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(PageNotFoundError);
      expect(error.message).toBe(message);
      expect(error.name).toBe('PageNotFoundError');
    });
  });

  describe('NetworkConnectionError', () => {
    it('should create error with default message and correct name', () => {
      const error = new NetworkConnectionError();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(NetworkConnectionError);
      expect(error.message).toBe('Network connection error');
      expect(error.name).toBe('NetworkConnectionError');
    });
  });

  describe('TimeoutError', () => {
    it('should create error with correct message and name', () => {
      const message = 'Request timeout after 30 seconds';
      const error = new TimeoutError(message);

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(TimeoutError);
      expect(error.message).toBe(message);
      expect(error.name).toBe('TimeoutError');
    });
  });

  describe('error inheritance', () => {
    it('should be distinguishable by instanceof', () => {
      const pageError = new PageNotFoundError('404');
      const networkError = new NetworkConnectionError();
      const timeoutError = new TimeoutError('timeout');

      expect(pageError).toBeInstanceOf(PageNotFoundError);
      expect(pageError).not.toBeInstanceOf(NetworkConnectionError);
      expect(pageError).not.toBeInstanceOf(TimeoutError);

      expect(networkError).toBeInstanceOf(NetworkConnectionError);
      expect(networkError).not.toBeInstanceOf(PageNotFoundError);
      expect(networkError).not.toBeInstanceOf(TimeoutError);

      expect(timeoutError).toBeInstanceOf(TimeoutError);
      expect(timeoutError).not.toBeInstanceOf(PageNotFoundError);
      expect(timeoutError).not.toBeInstanceOf(NetworkConnectionError);
    });

    it('should be distinguishable by name property', () => {
      const pageError = new PageNotFoundError('404');
      const networkError = new NetworkConnectionError();
      const timeoutError = new TimeoutError('timeout');

      expect(pageError.name).toBe('PageNotFoundError');
      expect(networkError.name).toBe('NetworkConnectionError');
      expect(timeoutError.name).toBe('TimeoutError');

      // Names should be unique
      const names = [pageError.name, networkError.name, timeoutError.name];
      const uniqueNames = [...new Set(names)];
      expect(uniqueNames).toHaveLength(names.length);
    });
  });

  describe('isFetchNetworkError', () => {
    it('should return true for TypeError with "fetch failed" message', () => {
      expect(isFetchNetworkError(new TypeError('fetch failed'))).toBe(true);
    });

    it('should return false for plain Error with "fetch failed" message', () => {
      expect(isFetchNetworkError(new Error('fetch failed'))).toBe(false);
    });

    it('should return false for TypeError with different message', () => {
      expect(isFetchNetworkError(new TypeError('something else'))).toBe(false);
    });

    it('should return false for non-error values', () => {
      expect(isFetchNetworkError('fetch failed')).toBe(false);
      expect(isFetchNetworkError(null)).toBe(false);
      expect(isFetchNetworkError(undefined)).toBe(false);
    });
  });

  describe('toFetchError', () => {
    it('should return NetworkConnectionError for fetch network errors', () => {
      const result = toFetchError(new TypeError('fetch failed'));
      expect(result).toBeInstanceOf(NetworkConnectionError);
    });

    it('should return TimeoutError as-is', () => {
      const timeout = new TimeoutError('Request timeout after 10000ms');
      expect(toFetchError(timeout)).toBe(timeout);
    });

    it('should return unknown errors unchanged', () => {
      const unknown = new Error('something unexpected');
      expect(toFetchError(unknown)).toBe(unknown);
    });
  });
});

describe('isRetryableCrawlError', () => {
  it('should never retry authoritative failures', () => {
    expect(isRetryableCrawlError(new PageNotFoundError('Not Found'))).toBe(false);
    expect(isRetryableCrawlError(new PageNotFoundError('Gone', 410))).toBe(false);
    expect(isRetryableCrawlError(new InvalidUrlError('bad'))).toBe(false);
    expect(isRetryableCrawlError(new UnsupportedContentError('svg'))).toBe(false);
    expect(isRetryableCrawlError(new BlockedPageError())).toBe(false);
  });

  it('should not retry provider 4xx rejections except 408/429', () => {
    expect(isRetryableCrawlError(new HTTPStatusError('400', 400))).toBe(false);
    expect(isRetryableCrawlError(new HTTPStatusError('401', 401))).toBe(false);
    expect(isRetryableCrawlError(new HTTPStatusError('422', 422))).toBe(false);
    expect(isRetryableCrawlError(new HTTPStatusError('408', 408))).toBe(true);
    expect(isRetryableCrawlError(new HTTPStatusError('429', 429))).toBe(true);
  });

  it('should retry transient failures', () => {
    expect(isRetryableCrawlError(new HTTPStatusError('502', 502))).toBe(true);
    expect(isRetryableCrawlError(new NetworkConnectionError())).toBe(true);
    expect(isRetryableCrawlError(new TimeoutError('timeout'))).toBe(true);
    expect(isRetryableCrawlError(new Error('unknown'))).toBe(true);
    expect(isRetryableCrawlError(undefined)).toBe(true);
  });
});
