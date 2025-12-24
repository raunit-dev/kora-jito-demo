/**
 * Jito Bundle Constants
 */

// Jito tip accounts - randomly select one for each bundle
export const JITO_TIP_ACCOUNTS = [
    '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
    'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
    'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
    'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
    'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
    'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
    'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
    '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];

// Minimum tip to ensure bundle gets processed
export const JITO_MINIMUM_TIP_LAMPORTS = 1_000;

// Default tip amount (0.00001 SOL)
export const JITO_DEFAULT_TIP_LAMPORTS = 10_000;

// Maximum transactions per Jito bundle
export const JITO_MAX_TRANSACTIONS_PER_BUNDLE = 5;

// Default Jito bundle configuration
export const DEFAULT_JITO_CONFIG = {
    tipLamports: JITO_DEFAULT_TIP_LAMPORTS,
    timeoutMs: 60_000,
    pollIntervalMs: 2_000,
    waitBeforePollMs: 5_000,
};
