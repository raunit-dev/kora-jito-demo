/**
 * Kora + Jito Bundle Demo
 * 
 * This demo shows how to:
 * 1. Build a gasless transaction with Kora
 * 2. Include a Jito tip (paid by Kora fee payer)
 * 3. Sign with user + Kora
 * 4. Send via Jito block engine
 */

import { KoraClient } from "@solana/kora";
import {
    createKeyPairSignerFromBytes,
    getBase58Encoder,
    createNoopSigner,
    address,
    getBase64EncodedWireTransaction,
    partiallySignTransactionMessageWithSigners,
    Blockhash,
    Base64EncodedWireTransaction,
    partiallySignTransaction,
    TransactionVersion,
    Instruction,
    KeyPairSigner,
    pipe,
    createTransactionMessage,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    MicroLamports,
    appendTransactionMessageInstructions,
} from "@solana/kit";
import { getAddMemoInstruction } from "@solana-program/memo";
import { updateOrAppendSetComputeUnitLimitInstruction, updateOrAppendSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { VersionedTransaction, PublicKey, SystemProgram } from "@solana/web3.js";
import dotenv from "dotenv";
import path from "path";

import {
    sendSignedBundleViaJito,
    JITO_TIP_ACCOUNTS,
    JITO_DEFAULT_TIP_LAMPORTS,
} from "./jito";

dotenv.config({ path: path.join(process.cwd(), "..", ".env") });

// ============================================================================
// Configuration
// ============================================================================

const CONFIG = {
    computeUnitLimit: 200_000,
    computeUnitPrice: 1_000_000n as MicroLamports,
    transactionVersion: 0,
    // Mainnet RPC - use a paid RPC for production
    solanaRpcUrl: "https://api.mainnet-beta.solana.com",
    koraRpcUrl: "http://localhost:8080/",
    // Jito tip amount (paid by Kora fee payer)
    jitoTipLamports: JITO_DEFAULT_TIP_LAMPORTS,
};

// ============================================================================
// Helper Functions
// ============================================================================

async function getEnvKeyPair(envKey: string) {
    if (!process.env[envKey]) {
        throw new Error(`Environment variable ${envKey} is not set`);
    }
    const base58Encoder = getBase58Encoder();
    const b58SecretEncoded = base58Encoder.encode(process.env[envKey]);
    return await createKeyPairSignerFromBytes(b58SecretEncoded);
}

function getJitoEndpoint(): string {
    const endpoint = process.env.JITO_BUNDLE_ENDPOINT;
    if (!endpoint) {
        throw new Error("JITO_BUNDLE_ENDPOINT environment variable is not set");
    }
    return endpoint;
}

function getRandomJitoTipAccount(): PublicKey {
    const idx = Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length);
    return new PublicKey(JITO_TIP_ACCOUNTS[idx]);
}

/**
 * Create Jito tip instruction (SOL transfer from Kora fee payer to Jito)
 */
function createJitoTipInstruction(koraFeePayer: string, tipLamports: number): Instruction {
    const fromPubkey = new PublicKey(koraFeePayer);
    const toPubkey = getRandomJitoTipAccount();

    // Create the SystemProgram transfer instruction
    const solanaInstruction = SystemProgram.transfer({
        fromPubkey,
        toPubkey,
        lamports: tipLamports,
    });

    // Convert to @solana/kit Instruction format
    return {
        programAddress: address("11111111111111111111111111111111"),
        accounts: solanaInstruction.keys.map((key: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }) => ({
            address: address(key.pubkey.toBase58()),
            role: key.isSigner
                ? (key.isWritable ? 3 : 2)  // SIGNER_WRITABLE : SIGNER_READONLY
                : (key.isWritable ? 1 : 0), // WRITABLE : READONLY
        })),
        data: new Uint8Array(solanaInstruction.data),
    };
}

// ============================================================================
// Main Demo Steps
// ============================================================================

async function initializeClients() {
    console.log("\n[1/7] Initializing clients");
    console.log("  → Kora RPC:", CONFIG.koraRpcUrl);
    console.log("  → Solana RPC:", CONFIG.solanaRpcUrl);
    console.log("  → Jito Endpoint:", getJitoEndpoint().slice(0, 50) + "...");

    const client = new KoraClient({
        rpcUrl: CONFIG.koraRpcUrl,
    });

    return { client };
}

async function setupKeys(client: KoraClient) {
    console.log("\n[2/7] Setting up keypairs");

    const testSenderKeypair = await getEnvKeyPair("TEST_SENDER_KEYPAIR");
    const destinationKeypair = await getEnvKeyPair("DESTINATION_KEYPAIR");
    const { signer_address } = await client.getPayerSigner();

    console.log("  → Sender:", testSenderKeypair.address);
    console.log("  → Destination:", destinationKeypair.address);
    console.log("  → Kora fee payer:", signer_address);

    return { testSenderKeypair, destinationKeypair, signer_address };
}

async function createInstructions(
    client: KoraClient,
    testSenderKeypair: KeyPairSigner,
    _destinationKeypair: KeyPairSigner,  // Not used for USDC - Kora fee payer receives it
    koraFeePayer: string
) {
    console.log("\n[3/7] Creating demonstration instructions");

    const paymentToken = await client
        .getConfig()
        .then((config) => config.validation_config.allowed_spl_paid_tokens[0]);
    console.log("  → Payment token (USDC):", paymentToken);

    // Transfer small amount of USDC to Kora fee payer (who has an ATA)
    // This demonstrates that the sender only needs USDC, not SOL!
    const transferTokens = await client.transferTransaction({
        amount: 100, // 0.0001 USDC (6 decimals)
        token: paymentToken,
        source: testSenderKeypair.address,
        destination: koraFeePayer,  // Send to Kora fee payer (has ATA)
    });
    console.log("  ✓ USDC transfer instruction created (sender → Kora fee payer)");

    // NOTE: No SOL transfer from sender - this is a GASLESS demo!
    // The sender only needs USDC, Kora pays all SOL fees.

    // Add memo instruction
    const memoInstruction = getAddMemoInstruction({
        memo: "Kora + Jito Gasless Demo!",
    });
    console.log("  ✓ Memo instruction created");

    // Create Jito tip instruction (Kora fee payer pays the tip in SOL)
    const jitoTipInstruction = createJitoTipInstruction(koraFeePayer, CONFIG.jitoTipLamports);
    console.log(`  ✓ Jito tip instruction created (${CONFIG.jitoTipLamports} lamports from Kora fee payer)`);

    const instructions = [
        ...transferTokens.instructions,
        memoInstruction,
        jitoTipInstruction,  // Kora will sign this
    ];

    console.log(`  → Total: ${instructions.length} instructions`);
    console.log("  → Sender only needs USDC - truly gasless! ✨");
    return { instructions, paymentToken };
}

async function getPaymentInstruction(
    client: KoraClient,
    instructions: Instruction[],
    testSenderKeypair: KeyPairSigner,
    paymentToken: string
): Promise<{ paymentInstruction: Instruction }> {
    console.log("\n[4/7] Getting Kora payment instruction");

    const { signer_address } = await client.getPayerSigner();
    const noopSigner = createNoopSigner(address(signer_address));
    const latestBlockhash = await client.getBlockhash();

    console.log("  → Fee payer:", signer_address.slice(0, 8) + "...");
    console.log("  → Blockhash:", latestBlockhash.blockhash.slice(0, 8) + "...");

    const estimateTransaction = pipe(
        createTransactionMessage({ version: CONFIG.transactionVersion as TransactionVersion }),
        (tx) => setTransactionMessageFeePayerSigner(noopSigner, tx),
        (tx) => setTransactionMessageLifetimeUsingBlockhash({
            blockhash: latestBlockhash.blockhash as Blockhash,
            lastValidBlockHeight: 0n,
        }, tx),
        (tx) => updateOrAppendSetComputeUnitPriceInstruction(CONFIG.computeUnitPrice, tx),
        (tx) => updateOrAppendSetComputeUnitLimitInstruction(CONFIG.computeUnitLimit, tx),
        (tx) => appendTransactionMessageInstructions(instructions, tx),
    );

    const signedEstimateTransaction =
        await partiallySignTransactionMessageWithSigners(estimateTransaction);
    const base64EncodedWireTransaction = getBase64EncodedWireTransaction(
        signedEstimateTransaction
    );
    console.log("  ✓ Estimate transaction built");

    const paymentInstruction = await client.getPaymentInstruction({
        transaction: base64EncodedWireTransaction,
        fee_token: paymentToken,
        source_wallet: testSenderKeypair.address,
    });
    console.log("  ✓ Payment instruction received from Kora");

    return { paymentInstruction: paymentInstruction.payment_instruction };
}

async function buildFinalTransaction(
    client: KoraClient,
    paymentInstruction: Instruction,
    testSenderKeypair: KeyPairSigner,
    instructions: Instruction[],
    signer_address: string
): Promise<Base64EncodedWireTransaction> {
    console.log("\n[5/7] Building and signing final transaction");
    const noopSigner = createNoopSigner(address(signer_address));

    const newBlockhash = await client.getBlockhash();

    const fullTransaction = pipe(
        createTransactionMessage({ version: CONFIG.transactionVersion as TransactionVersion }),
        (tx) => setTransactionMessageFeePayerSigner(noopSigner, tx),
        (tx) => setTransactionMessageLifetimeUsingBlockhash({
            blockhash: newBlockhash.blockhash as Blockhash,
            lastValidBlockHeight: 0n,
        }, tx),
        (tx) => updateOrAppendSetComputeUnitPriceInstruction(CONFIG.computeUnitPrice, tx),
        (tx) => updateOrAppendSetComputeUnitLimitInstruction(CONFIG.computeUnitLimit, tx),
        (tx) => appendTransactionMessageInstructions([...instructions, paymentInstruction], tx),
    );

    console.log("  ✓ Final transaction built with payment + Jito tip");

    // Sign with user keypair
    const signedFullTransaction =
        await partiallySignTransactionMessageWithSigners(fullTransaction);
    const userSignedTransaction = await partiallySignTransaction(
        [testSenderKeypair.keyPair],
        signedFullTransaction
    );
    const base64EncodedWireFullTransaction = getBase64EncodedWireTransaction(
        userSignedTransaction
    );
    console.log("  ✓ Transaction signed by user");

    return base64EncodedWireFullTransaction;
}

async function signWithKora(
    client: KoraClient,
    userSignedTransaction: Base64EncodedWireTransaction,
    signer_address: string
): Promise<VersionedTransaction> {
    console.log("\n[6/7] Getting Kora signature");

    const { signed_transaction } = await client.signTransaction({
        transaction: userSignedTransaction,
        signer_key: signer_address,
    });
    console.log("  ✓ Transaction co-signed by Kora");

    // Decode base64 to VersionedTransaction
    const txBytes = Buffer.from(signed_transaction, 'base64');
    const signedTx = VersionedTransaction.deserialize(txBytes);

    return signedTx;
}

async function sendViaJito(signedTx: VersionedTransaction): Promise<string> {
    console.log("\n[7/7] Sending transaction via Jito bundle");

    const jitoEndpoint = getJitoEndpoint();
    console.log("  → Submitting to Jito block engine...");

    const result = await sendSignedBundleViaJito([signedTx], jitoEndpoint, {
        tipLamports: 0, // Tip already in transaction
    });

    if (!result.success) {
        throw new Error(`Jito bundle failed: ${result.error}`);
    }

    console.log("  ✓ Jito bundle landed successfully!");
    console.log("  → Bundle ID:", result.bundleId);

    return result.signatures[0];
}

// ============================================================================
// Main
// ============================================================================

async function main() {
    console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("KORA + JITO GASLESS TRANSACTION DEMO (MAINNET)");
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

    try {
        // Step 1: Initialize clients
        const { client } = await initializeClients();

        // Step 2: Setup keys
        const { testSenderKeypair, destinationKeypair, signer_address } =
            await setupKeys(client);

        // Step 3: Create demo instructions (including Jito tip)
        const { instructions, paymentToken } = await createInstructions(
            client,
            testSenderKeypair,
            destinationKeypair,
            signer_address
        );

        // Step 4: Get payment instruction from Kora
        const { paymentInstruction } = await getPaymentInstruction(
            client,
            instructions,
            testSenderKeypair,
            paymentToken
        );

        // Step 5: Build and sign final transaction (user signs)
        const userSignedTransaction = await buildFinalTransaction(
            client,
            paymentInstruction,
            testSenderKeypair,
            instructions,
            signer_address
        );

        // Step 6: Get Kora's signature
        const koraSignedTx = await signWithKora(
            client,
            userSignedTransaction,
            signer_address
        );

        // Step 7: Send via Jito
        const signature = await sendViaJito(koraSignedTx);

        console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.log("SUCCESS: Transaction landed via Jito bundle!");
        console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.log("\nTransaction signature:");
        console.log(signature);
        console.log("\nView on Solscan:");
        console.log(`https://solscan.io/tx/${signature}`);

    } catch (error) {
        console.error("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error("ERROR: Demo failed");
        console.error("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        console.error("\nDetails:", error);
        process.exit(1);
    }
}

main().catch((e) => console.error("Error:", e));
