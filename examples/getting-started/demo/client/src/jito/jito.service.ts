/**
 * Jito Bundle Service
 * 
 * Provides functionality to send transactions via Jito block engine for
 * MEV protection and reliable transaction landing.
 */

import {
    PublicKey,
    SystemProgram,
    TransactionInstruction,
    VersionedTransaction,
} from '@solana/web3.js';

import {
    JITO_TIP_ACCOUNTS,
    JITO_MINIMUM_TIP_LAMPORTS,
    DEFAULT_JITO_CONFIG,
    JITO_MAX_TRANSACTIONS_PER_BUNDLE,
} from './constants';
import type {
    JitoBundleConfig,
    JitoBundleResult,
    JitoRpcResponse,
    JitoInflightBundleStatusesResult,
} from './types';

// ============================================================================
// Jito Helper Functions
// ============================================================================

/**
 * Get a random Jito tip account
 */
export function getRandomJitoTipAccount(): PublicKey {
    const randomIndex = Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length);
    return new PublicKey(JITO_TIP_ACCOUNTS[randomIndex]);
}

/**
 * Create a Jito tip instruction
 * @param fromPubkey - The account paying the tip (Kora fee payer)
 * @param tipLamports - Amount of tip in lamports
 */
export function createJitoTipInstruction(
    fromPubkey: PublicKey,
    tipLamports: number = JITO_MINIMUM_TIP_LAMPORTS
): TransactionInstruction {
    const tip = Math.max(tipLamports, JITO_MINIMUM_TIP_LAMPORTS);
    return SystemProgram.transfer({
        fromPubkey,
        lamports: tip,
        toPubkey: getRandomJitoTipAccount(),
    });
}

/**
 * Poll Jito bundle status until confirmed or timeout
 */
export async function pollJitoBundleStatus(
    bundleId: string,
    jitoEndpoint: string,
    config: Required<JitoBundleConfig>
): Promise<{ success: boolean; error?: string }> {
    const startTime = Date.now();

    while (Date.now() - startTime < config.timeoutMs) {
        try {
            const response = await fetch(jitoEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'getInflightBundleStatuses',
                    params: [[bundleId]],
                }),
            });

            if (!response.ok) {
                console.warn('Jito status check HTTP error', { status: response.status });
                await new Promise((r) => setTimeout(r, config.pollIntervalMs));
                continue;
            }

            const result = (await response.json()) as JitoRpcResponse<JitoInflightBundleStatusesResult>;

            if (result.error) {
                console.warn('Bundle status check RPC error', { bundleId, error: result.error });
                await new Promise((r) => setTimeout(r, config.pollIntervalMs));
                continue;
            }

            const statuses = result.result?.value;
            if (!statuses || statuses.length === 0) {
                console.log('No bundle status found yet', { bundleId });
                await new Promise((r) => setTimeout(r, config.pollIntervalMs));
                continue;
            }

            const bundleStatus = statuses[0];
            const status = bundleStatus?.status;

            console.log('Bundle status:', { bundleId, status, landedSlot: bundleStatus?.landed_slot });

            if (status === 'Landed') {
                console.log('✓ Jito bundle landed!', { bundleId, landedSlot: bundleStatus.landed_slot });
                return { success: true };
            }

            if (status === 'Failed') {
                return { success: false, error: 'Bundle failed' };
            }

            if (status === 'Invalid') {
                return {
                    success: false,
                    error: 'Bundle invalid - transaction simulation failed',
                };
            }

            // Status is 'Pending', keep polling
            await new Promise((r) => setTimeout(r, config.pollIntervalMs));
        } catch (error) {
            console.warn('Error checking bundle status', {
                bundleId,
                error: error instanceof Error ? error.message : String(error),
            });
            await new Promise((r) => setTimeout(r, config.pollIntervalMs));
        }
    }

    return { success: false, error: 'Bundle confirmation timeout' };
}

// ============================================================================
// Main Jito Send Function
// ============================================================================

/**
 * Send signed transactions to Jito block engine
 * 
 * @param signedTransactions - Array of fully signed VersionedTransactions
 * @param jitoEndpoint - Jito block engine endpoint URL
 * @param config - Bundle configuration options
 */
export async function sendSignedBundleViaJito(
    signedTransactions: VersionedTransaction[],
    jitoEndpoint: string,
    config: JitoBundleConfig = {}
): Promise<JitoBundleResult> {
    const mergedConfig = { ...DEFAULT_JITO_CONFIG, ...config } as Required<JitoBundleConfig>;

    if (signedTransactions.length === 0) {
        return { success: false, bundleId: '', signatures: [], error: 'No transactions to send' };
    }

    if (signedTransactions.length > JITO_MAX_TRANSACTIONS_PER_BUNDLE) {
        return {
            success: false,
            bundleId: '',
            signatures: [],
            error: `Too many transactions: ${signedTransactions.length}. Max is ${JITO_MAX_TRANSACTIONS_PER_BUNDLE}`,
        };
    }

    // Extract signatures from all transactions
    const signatures = signedTransactions.map((tx) => {
        if (!tx.signatures || tx.signatures.length === 0 || tx.signatures[0].every((b: number) => b === 0)) {
            throw new Error('Transaction is not signed');
        }
        // bs58 encode the signature
        const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
        let sig = tx.signatures[0];
        let result = '';
        let digits = [0];
        for (let i = 0; i < sig.length; i++) {
            let carry = sig[i];
            for (let j = 0; j < digits.length; j++) {
                carry += digits[j] << 8;
                digits[j] = carry % 58;
                carry = (carry / 58) | 0;
            }
            while (carry) {
                digits.push(carry % 58);
                carry = (carry / 58) | 0;
            }
        }
        for (let i = 0; sig[i] === 0 && i < sig.length - 1; i++) result += alphabet[0];
        for (let i = digits.length - 1; i >= 0; i--) result += alphabet[digits[i]];
        return result;
    });

    // Encode transactions as base64
    const encodedTransactions = signedTransactions.map((tx) =>
        Buffer.from(tx.serialize()).toString('base64')
    );

    console.log('Sending bundle to Jito', {
        transactionCount: signedTransactions.length,
        signatures,
    });

    try {
        const response = await fetch(jitoEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'sendBundle',
                params: [encodedTransactions, { encoding: 'base64' }],
            }),
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Jito bundle submission failed', { status: response.status, error: errorText });
            return {
                success: false,
                bundleId: '',
                signatures,
                error: `Jito API error: ${response.status} - ${errorText}`,
            };
        }

        const result = (await response.json()) as JitoRpcResponse<string>;

        if (result.error) {
            console.error('Jito bundle error', { error: result.error });
            return {
                success: false,
                bundleId: '',
                signatures,
                error: result.error.message,
            };
        }

        const bundleId = result.result;
        if (!bundleId) {
            return {
                success: false,
                bundleId: '',
                signatures,
                error: 'No bundle ID returned from Jito',
            };
        }

        console.log('Jito bundle submitted', { bundleId, signatures });

        // Wait before polling
        await new Promise((r) => setTimeout(r, mergedConfig.waitBeforePollMs));

        // Poll for confirmation
        const confirmationResult = await pollJitoBundleStatus(bundleId, jitoEndpoint, mergedConfig);

        return {
            success: confirmationResult.success,
            bundleId,
            signatures,
            error: confirmationResult.error,
        };
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error('Failed to send Jito bundle', { error: errorMessage });
        return {
            success: false,
            bundleId: '',
            signatures,
            error: errorMessage,
        };
    }
}
