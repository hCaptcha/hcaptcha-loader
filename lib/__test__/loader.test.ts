import { afterEach, afterAll, beforeAll, describe, it, jest, expect } from '@jest/globals';
import { waitFor } from '@testing-library/dom';
import { Sentry } from '@hcaptcha/sentry';

import { fetchScript } from '../src/script';
import { hCaptchaLoader, hCaptchaScripts } from '../src/loader';
import { HCAPTCHA_LOAD_FN_NAME, SCRIPT_COMPLETE, SCRIPT_ERROR } from '../src/constants';

jest.mock('@hcaptcha/sentry', () => ({
  Sentry: {
    init: jest.fn(),
    captureException: jest.fn(),
    scope: {
      addBreadcrumb: jest.fn(),
      setTag: jest.fn(),
      setContext: jest.fn(),
      setRequest: jest.fn(),
    },
  },
}));

jest.mock('../src/script');

const mockFetchScript = fetchScript as jest.MockedFunction<typeof fetchScript>;

function cleanupScripts() {
  let i = hCaptchaScripts.length;
  while (--i > -1) {
    hCaptchaScripts.splice(i, 1);
  }
}

describe('hCaptchaLoader', () => {

  describe('script success', () => {

    beforeAll(() => {
      (window as any).hcaptcha = 'hcaptcha-test';
    });

    afterEach(() => {
      jest.resetAllMocks();
    });

    afterAll(() => {
      cleanupScripts();
    });

    it('should fetch script by default', async () => {
      mockFetchScript.mockResolvedValueOnce(SCRIPT_COMPLETE);

      const promise = hCaptchaLoader({ sentry: false });

      await waitFor(() => {
        expect(mockFetchScript).toHaveBeenCalledTimes(1);

        // Trigger script onload callback to resolve promise
        window[HCAPTCHA_LOAD_FN_NAME]();
        expect(promise).resolves.toEqual((window as any).hcaptcha);
      });
    });

    it('should not fetch script since it was already loaded', async () => {
      const result = await hCaptchaLoader({ sentry: false });
      expect(result).toEqual((window as any).hcaptcha);
      expect(mockFetchScript).not.toHaveBeenCalled();
    });
  });

  describe('script retry', () => {

    beforeAll(() => {
      (window as any).hcaptcha = 'hcaptcha-test';
    });

    afterEach(() => {
      jest.resetAllMocks();
      cleanupScripts();
    });

    it('should retry and load after fetch script error', async () => {
      mockFetchScript.mockRejectedValueOnce(SCRIPT_ERROR);
      mockFetchScript.mockResolvedValueOnce(SCRIPT_COMPLETE);

      const promise = hCaptchaLoader({ retryDelay: 0 });
      const joined = [hCaptchaLoader({ retryDelay: 0 }), hCaptchaLoader({ retryDelay: 0 })];

      await waitFor(() => {
        expect(mockFetchScript).toHaveBeenCalledTimes(2);

        // Trigger script onload callback to resolve promise
        window[HCAPTCHA_LOAD_FN_NAME]();
        expect(promise).resolves.toEqual((window as any).hcaptcha);
      });
      await expect(Promise.all([promise, ...joined])).resolves.toEqual(Array(3).fill((window as any).hcaptcha));
      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(Sentry.scope.addBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({
        message: 'hCaptcha load recovered',
        data: expect.objectContaining({ outcome: 'recovered', attempt: 2 }),
      }));
    });

    it('should try loading 2 times and succeed on final try', async () => {
      mockFetchScript.mockRejectedValueOnce(SCRIPT_ERROR);
      mockFetchScript.mockRejectedValueOnce(SCRIPT_ERROR);
      mockFetchScript.mockResolvedValueOnce(SCRIPT_COMPLETE);

      const promise = hCaptchaLoader({ sentry: false, retryDelay: 0 });

      await waitFor(() => {
        expect(mockFetchScript).toHaveBeenCalledTimes(3);

        // Trigger script onload callback to resolve promise
        window[HCAPTCHA_LOAD_FN_NAME]();
        expect(promise).resolves.toEqual((window as any).hcaptcha);
      });
    });

    it('should try loading 3 times and throw', async () => {
      mockFetchScript.mockRejectedValue('test error');

      try {
        await hCaptchaLoader({ sentry: false, cleanup: true, retryDelay: 0 });
      } catch (error) {
        expect(mockFetchScript).toBeCalledTimes(3);
        expect(error.message).toBe(SCRIPT_ERROR);
      }
    });

    it('should wait retryDelay milliseconds between retry attempts', (done) => {
      mockFetchScript.mockRejectedValue('test error');

      const retryDelay = 100;
      const startTime = Date.now();

      hCaptchaLoader({ sentry: false, retryDelay }).catch(() => {
        const elapsed = Date.now() - startTime;

        // With 2 retries and 100ms delay each, then it should take at least 200ms
        expect(elapsed).toBeGreaterThanOrEqual(200);
        expect(mockFetchScript).toBeCalledTimes(3);
        
        done();
      });
    });

    it('should respect custom maxRetries value', (done) => {
      mockFetchScript.mockRejectedValue('test error');

      hCaptchaLoader({ sentry: false, maxRetries: 5, retryDelay: 0 }).catch((error: Error) => {
        // 1 initial + 5 retries = 6 total calls
        expect(mockFetchScript).toBeCalledTimes(6);
        expect(error.message).toBe(SCRIPT_ERROR);

        done();
      });
    });
  });

  describe('script error', () => {

    afterEach(() => {
      cleanupScripts();
      jest.resetAllMocks();
    });

    it('should reject with script-error when error while loading occurs', async () => {
      mockFetchScript.mockRejectedValue(SCRIPT_ERROR);

      try {
        await hCaptchaLoader({ sentry: false, retryDelay: 0 });
      } catch(error) {
        expect(error.message).toEqual(SCRIPT_ERROR);
      }
    });

  });


  describe('failure reporting', () => {
    afterEach(() => {
      cleanupScripts();
      jest.restoreAllMocks();
      jest.resetAllMocks();
    });

    it.each([
      ['https://private-user:private-pass@cdn.example.com/private-path/api.js?secret=private-query#private-fragment', 'custom'],
      ['https://private-user:private-pass@js.hcaptcha.com:443/1/api.js?secret=private-query#private-fragment', 'https://js.hcaptcha.com'],
      ['https://hcaptcha.com/1/api.js', 'https://hcaptcha.com'],
      ['https://js.hcaptcha.com.attacker.example.test/1/api.js', 'custom'],
      ['https://private-tenant.internal.example.test/1/api.js', 'custom'],
      ['http://127.0.0.1:8770/1/api.js', 'custom'],
    ])('adds bounded origin, stage, and retry context: %s', async (source, origin) => {
      mockFetchScript.mockImplementation((_params, onError) => {
        onError?.(source);
        return Promise.reject(new Event('error'));
      });

      await expect(hCaptchaLoader({ maxRetries: 1, retryDelay: 0 })).rejects.toThrow(SCRIPT_ERROR);

      expect(mockFetchScript).toHaveBeenCalledTimes(2);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      const context = (Sentry.scope.setContext as jest.Mock).mock.calls.find(([name]) => name === 'loader')?.[1];
      expect(context).toEqual({
        loader_version: process.env.VERSION || 'unknown',
        script_origin: origin,
        failure_stage: 'script_error',
        reason_type: 'object',
        outcome: 'failed',
        attempt: 2,
        max_retries: 1,
        retry_delay_ms: 0,
        elapsed_ms: expect.any(Number),
      });
      expect(JSON.stringify(context)).not.toContain('private-');
    });

    it('reports a shared terminal script failure once and allows a fresh operation', async () => {
      mockFetchScript.mockRejectedValue(new Event('error'));

      const results = await Promise.allSettled([
        hCaptchaLoader({ retryDelay: 0 }),
        hCaptchaLoader({ retryDelay: 0 }),
        hCaptchaLoader({ retryDelay: 0 }),
      ]);

      expect(results.map(result => result.status)).toEqual(['rejected', 'rejected', 'rejected']);
      expect(mockFetchScript).toHaveBeenCalledTimes(3);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(hCaptchaScripts).toHaveLength(0);

      await expect(hCaptchaLoader({ retryDelay: 0 })).rejects.toThrow(SCRIPT_ERROR);
      expect(mockFetchScript).toHaveBeenCalledTimes(6);
      expect(Sentry.captureException).toHaveBeenCalledTimes(2);
    });

    it.each([[false, true, 0], [true, false, 1], [false, false, 0]])('respects Sentry settings for shared callers: %j, %j', async (first, second, reports) => {
      mockFetchScript.mockRejectedValue(new Event('error'));

      await Promise.allSettled([
        hCaptchaLoader({ sentry: first as boolean, retryDelay: 0 }),
        hCaptchaLoader({ sentry: second as boolean, retryDelay: 0 }),
      ]);

      expect(mockFetchScript).toHaveBeenCalledTimes(3);
      expect(Sentry.captureException).toHaveBeenCalledTimes(reports as number);
    });

    it.each([
      { maxRetries: '0', retryDelay: 0 },
      { maxRetries: 1, retryDelay: 'CANARY_DELAY_EMAIL' },
      { maxRetries: 1, retryDelay: { toJSON: () => 'CANARY_DELAY_TOKEN' } },
      { maxRetries: 1, retryDelay: NaN },
    ])('omits nonnumeric or nonfinite retry metadata: %j', async params => {
      mockFetchScript.mockRejectedValue(new Event('error'));
      await expect(hCaptchaLoader(params as any)).rejects.toThrow(SCRIPT_ERROR);
      const context = (Sentry.scope.setContext as jest.Mock).mock.calls.find(([name]) => name === 'loader')?.[1] as any;
      for (const field of ['max_retries', 'retry_delay_ms']) {
        expect(context[field] === undefined || (typeof context[field] === 'number' && isFinite(context[field]))).toBe(true);
      }
      expect(JSON.stringify(context)).not.toContain('CANARY_');
    });

    it('uses the first concurrent caller retry settings', async () => {
      mockFetchScript.mockRejectedValue(new Event('error'));
      const results = await Promise.allSettled([
        hCaptchaLoader({ maxRetries: 0 }),
        hCaptchaLoader({ maxRetries: 5, retryDelay: 0 }),
      ]);
      expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
      expect(mockFetchScript).toHaveBeenCalledTimes(1);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it('settles when reading diagnostic origin is inaccessible', async () => {
      const createElement = document.createElement.bind(document);
      jest.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        if (tag === 'a') throw new Error('diagnostic origin unavailable');
        return createElement(tag);
      });
      mockFetchScript.mockImplementation((_params, onError) => {
        onError?.('https://cdn.example.com/1/api.js');
        return Promise.reject(new Event('error'));
      });
      await expect(hCaptchaLoader({ maxRetries: 0 })).rejects.toThrow(SCRIPT_ERROR);
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(Sentry.scope.setContext).toHaveBeenCalledWith('loader', expect.objectContaining({
        script_origin: 'unknown',
        failure_stage: 'script_error',
      }));
    });

    it('reports setup failure only after exhausting retries', async () => {
      const scriptLocation = document.createElement('div');
      Object.defineProperty(scriptLocation, 'ownerDocument', {
        get: () => { throw new Error('private-setup-error'); },
      });

      await expect(hCaptchaLoader({ scriptLocation, retryDelay: 0 })).rejects.toThrow(SCRIPT_ERROR);

      expect(mockFetchScript).not.toHaveBeenCalled();
      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(Sentry.scope.setContext).toHaveBeenCalledWith('loader', expect.objectContaining({
        failure_stage: 'loader_setup',
        reason_type: 'object',
        script_origin: 'unknown',
        outcome: 'failed',
        attempt: 3,
      }));
    });

    it('reports independent frame failures separately', async () => {
      mockFetchScript.mockRejectedValue(new Event('error'));
      const iframe = document.createElement('iframe');
      document.body.appendChild(iframe);
      try {
        await Promise.allSettled([
          hCaptchaLoader({ maxRetries: 0 }),
          hCaptchaLoader({ scriptLocation: iframe.contentDocument.head, maxRetries: 0 }),
        ]);
        expect(mockFetchScript).toHaveBeenCalledTimes(2);
        expect(Sentry.captureException).toHaveBeenCalledTimes(2);
      } finally {
        iframe.remove();
      }
    });
  });

});
