import { delay, generateQuery, getFrame, getMountElement } from './utils';
import { HCAPTCHA_LOAD_FN_NAME, MAX_RETRIES, RETRY_DELAY, SCRIPT_ERROR, SENTRY_TAG } from './constants';
import { initSentry } from './sentry';
import { fetchScript } from './script';

import type { ILoaderParams, LoaderContext, SentryHub } from './types';

interface LoadOperation {
  sentry: SentryHub;
  startedAt: number;
  failureStage: 'loader_setup' | 'script_setup' | 'script_error';
  scriptOrigin: LoaderContext['script_origin'];
  reasonType: string;
}

// Share the full load operation, including retries, within each window.
export const hCaptchaScripts = [];

// Generate hCaptcha API script
export function hCaptchaApi(params: ILoaderParams = { cleanup: false }, operation: LoadOperation): Promise<any> {

  operation.failureStage = 'loader_setup';
  operation.scriptOrigin = 'unknown';

  try {

    operation.sentry.addBreadcrumb({
      category: SENTRY_TAG,
      message: 'hCaptcha loader params',
      data: params,
    });

    const element = getMountElement(params.scriptLocation);
    const frame: any = getFrame(element);
    operation.failureStage = 'script_setup';

    const promise = new Promise(
      // eslint-disable-next-line no-async-promise-executor
      async (resolve: (value: any) => void, reject: (value: Error) => void) => {
        try {

          // Create global onload callback for the hCaptcha library to call
          frame.window[HCAPTCHA_LOAD_FN_NAME] = () => {
            operation.sentry.addBreadcrumb({
              category: SENTRY_TAG,
              message: 'hCaptcha script called onload function',
            });

            // Resolve loader once hCaptcha library says its ready
            resolve(frame.window.hcaptcha);
          };

          const query = generateQuery({
            custom: params.custom,
            render: params.render,
            sentry: params.sentry,
            assethost: params.assethost,
            imghost: params.imghost,
            reportapi: params.reportapi,
            endpoint: params.endpoint,
            host: params.host,
            recaptchacompat: params.recaptchacompat,
            hl: params.hl,
            uj: params.uj,
          });

          await fetchScript(
            { query, ...params },
            (src) => {
              operation.failureStage = 'script_error';
              try {
                const url = frame.document.createElement('a');
                url.href = src;
                if (url.protocol === 'https:' || url.protocol === 'http:') {
                  const origin = `${url.protocol}//${url.host}`;
                  operation.scriptOrigin = origin === 'https://js.hcaptcha.com' || origin === 'https://hcaptcha.com'
                    ? origin : 'custom';
                }
              } catch {
                // Diagnostics must not prevent the failed load from settling.
              }
              operation.sentry.captureRequest({
                url: src,
                method: 'GET',
              });
            });

          operation.sentry.addBreadcrumb({
            category: SENTRY_TAG,
            message: 'hCaptcha loaded',
          });

        } catch(error) {
          operation.sentry.addBreadcrumb({
            category: SENTRY_TAG,
            message: 'hCaptcha failed to load',
          });


          operation.reasonType = error === null ? 'null' : typeof error;

          reject(new Error(SCRIPT_ERROR));
        }
      }
    );

    return promise;
  } catch (error) {
    operation.reasonType = error === null ? 'null' : typeof error;
    return Promise.reject(new Error(SCRIPT_ERROR));
  }
}

export async function loadScript(
  params: ILoaderParams,
  operation: LoadOperation,
  retries = 0
): Promise<any> {
  const maxRetries = params.maxRetries ?? MAX_RETRIES;
  const retryDelay = params.retryDelay ?? RETRY_DELAY;
  const message = retries < maxRetries ? 'Retry loading hCaptcha Api' : 'Exceeded maximum retries';
  const context = {
    attempt: retries + 1,
    max_retries: typeof maxRetries === 'number' && isFinite(maxRetries) ? maxRetries : undefined,
    retry_delay_ms: typeof retryDelay === 'number' && isFinite(retryDelay) ? retryDelay : undefined,
  };

  try {
    const result = await hCaptchaApi(params, operation);
    if (retries > 0) {
      operation.sentry.addBreadcrumb({
        category: SENTRY_TAG,
        message: 'hCaptcha load recovered',
        data: {
          ...context,
          outcome: 'recovered',
          elapsed_ms: Math.max(0, Date.now() - operation.startedAt),
        },
      });
    }
    return result;
  } catch (error) {
    const failure: LoaderContext = {
      ...context,
      outcome: retries >= maxRetries ? 'failed' : 'retrying',
      elapsed_ms: Math.max(0, Date.now() - operation.startedAt),
      failure_stage: operation.failureStage,
      script_origin: operation.scriptOrigin,
      reason_type: operation.reasonType,
    };

    operation.sentry.addBreadcrumb({
      category: SENTRY_TAG,
      message,
      data: failure,
    });

    if (retries >= maxRetries) {
      operation.sentry.captureException(error, failure);
      return Promise.reject(error);
    } else {
      operation.sentry.addBreadcrumb({
        category: SENTRY_TAG,
        message: `Waiting ${retryDelay}ms before retry attempt ${retries + 1}`,
      });

      await delay(retryDelay);
      retries += 1;

      return loadScript(params, operation, retries);
    }
  }
}

export async function hCaptchaLoader(params: ILoaderParams = {}) {
  const sentry = initSentry(params.sentry);
  const operation: LoadOperation = {
    sentry,
    startedAt: Date.now(),
    failureStage: 'loader_setup',
    scriptOrigin: 'unknown',
    reasonType: 'unknown',
  };
  let frame;
  try {
    frame = getFrame(getMountElement(params.scriptLocation));
  } catch {
    // Keep setup failures within the same retry and final reporting path.
    return loadScript(params, operation);
  }

  const script = hCaptchaScripts.find(({ scope }) => scope === frame.window);
  if (script) {
    sentry.addBreadcrumb({ category: SENTRY_TAG, message: 'hCaptcha already loaded' });
    return script.promise;
  }

  const promise = loadScript(params, operation);
  const entry = { promise, scope: frame.window, operation };
  hCaptchaScripts.push(entry);
  try {
    return await promise;
  } catch (error) {
    const index = hCaptchaScripts.indexOf(entry);
    if (index !== -1) {
      hCaptchaScripts.splice(index, 1);
    }
    throw error;
  }
}
