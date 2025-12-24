/**
 * Jito Bundle Types
 */

export interface JitoBundleConfig {
    tipLamports?: number;
    timeoutMs?: number;
    pollIntervalMs?: number;
    waitBeforePollMs?: number;
}

export interface JitoBundleResult {
    success: boolean;
    bundleId: string;
    signatures: string[];
    error?: string;
}

export interface JitoRpcResponse<T> {
    jsonrpc: string;
    id: number;
    result?: T;
    error?: {
        code: number;
        message: string;
    };
}

export interface JitoInflightBundleStatus {
    bundle_id: string;
    status: 'Invalid' | 'Pending' | 'Landed' | 'Failed';
    landed_slot: number | null;
}

export interface JitoInflightBundleStatusesResult {
    context: { slot: number };
    value: JitoInflightBundleStatus[];
}
