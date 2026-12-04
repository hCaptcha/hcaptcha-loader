export interface IScriptParams {
    scriptLocation?: HTMLElement;
    secureApi?: boolean;
    scriptSource?: string;
    apihost?: string;
    loadAsync?: boolean;
    cleanup?: boolean;
    query?: string;
    crossOrigin?: string;
    uj?: boolean;
}

export interface ILoaderParams extends IScriptParams {
    render?: 'explicit';
    sentry?: boolean;
    custom?: boolean;
    assethost?: string;
    imghost?: string;
    reportapi?: string;
    endpoint?: string;
    host?: string;
    recaptchacompat?: string;
    hl?: string;
    cleanup?: boolean;
    uj?: boolean;
    maxRetries?: number;
    retryDelay?: number;
}

export interface LoaderContext {
    outcome: 'failed' | 'retrying';
    attempt: number;
    max_retries?: number;
    retry_delay_ms?: number;
    elapsed_ms: number;
    failure_stage: 'loader_setup' | 'script_setup' | 'script_error';
    script_origin: 'https://js.hcaptcha.com' | 'https://hcaptcha.com' | 'custom' | 'unknown';
    reason_type: string;
}

export interface SentryHub {
    addBreadcrumb: (breadcrumb: object) => void;
    captureException: (error: any, context?: LoaderContext) => void;
    captureRequest: (context: RequestContext) => void;
}

export interface ScopeTag {
    key: string;
    value: string;
}

export interface BrowserContext {
    name: string;
    version?: string;
}

export interface OperatingSystemContext {
    name: string;
    version?: string;
}

export interface DeviceContext {
    device: string;
    model: string;
    family: string;
}

export interface RequestContext {
    method: string;
    url: string;
    headers?: string[];
}
