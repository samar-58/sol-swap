import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createInitializeMint2Instruction,
  createAssociatedTokenAccountInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import BN from "bn.js";
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROGRAM_ID = new PublicKey("BK8PFTkAGSWj41nndYVfpQY4rnWU5j6FFXX6tHkZUMEH");

function sendTx(svm: LiteSVM, tx: Transaction, signers: Keypair[]) {
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  return svm.sendTransaction(tx);
}

function createMint(svm: LiteSVM, payer: Keypair, decimals: number = 6): Keypair {
  const mint = Keypair.generate();
  const rentExempt = 82; 
  const lamports = svm.minimumBalanceForRentExemption(BigInt(rentExempt));

  const tx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: mint.publicKey,
      lamports: Number(lamports),
      space: rentExempt,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMint2Instruction(mint.publicKey, decimals, payer.publicKey, null)
  );

  sendTx(svm, tx, [payer, mint]);
  return mint;
}

function createAndFundAta(
  svm: LiteSVM,
  payer: Keypair,
  mint: PublicKey,
  owner: PublicKey,
  amount: bigint
): PublicKey {
  const ata = getAssociatedTokenAddressSync(mint, owner);

  const createAtaIx = createAssociatedTokenAccountInstruction(payer.publicKey, ata, owner, mint);
  const mintToIx = createMintToInstruction(mint, ata, payer.publicKey, amount);

  const tx = new Transaction().add(createAtaIx, mintToIx);
  sendTx(svm, tx, [payer]);

  return ata;
}

function encodeU64(num: BN): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(num.toString()));
  return buf;
}

function buildMakeOfferIx(
  maker: PublicKey,
  tokenMintA: PublicKey,
  tokenMintB: PublicKey,
  id: BN,
  tokenAOfferedAmount: BN,
  tokenBWantedAmount: BN
): TransactionInstruction {
  const makerTokenAccountA = getAssociatedTokenAddressSync(tokenMintA, maker);

  const [offer] = PublicKey.findProgramAddressSync(
    [Buffer.from("offer"), maker.toBuffer(), id.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  );
  

  const vault = getAssociatedTokenAddressSync(tokenMintA, offer, true);

  const discriminator = Buffer.from([214, 98, 97, 35, 59, 12, 44, 178]);
  const data = Buffer.concat([
    discriminator,
    encodeU64(id),
    encodeU64(tokenAOfferedAmount),
    encodeU64(tokenBWantedAmount),
  ]);

  return new TransactionInstruction({
    keys: [
      { pubkey: maker, isSigner: true, isWritable: true },
      { pubkey: tokenMintA, isSigner: false, isWritable: false },
      { pubkey: tokenMintB, isSigner: false, isWritable: false },
      { pubkey: makerTokenAccountA, isSigner: false, isWritable: true },
      { pubkey: offer, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data,
  });
}

function buildTakeOfferIx(
  taker: PublicKey,
  maker: PublicKey,
  tokenMintA: PublicKey,
  tokenMintB: PublicKey,
  offerId: BN,
  tokenBWantedAmount: BN
): TransactionInstruction {
  const [offer] = PublicKey.findProgramAddressSync(
    [Buffer.from("offer"), maker.toBuffer(), offerId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  );

  const vault = getAssociatedTokenAddressSync(tokenMintA, offer, true);
  const takerTokenAccountA = getAssociatedTokenAddressSync(tokenMintA, taker);
  const takerTokenAccountB = getAssociatedTokenAddressSync(tokenMintB, taker);
  const makerTokenAccountB = getAssociatedTokenAddressSync(tokenMintB, maker);

  const discriminator = Buffer.from([128, 156, 242, 207, 237, 192, 103, 240]);
  const data = Buffer.concat([discriminator, encodeU64(tokenBWantedAmount)]);

  return new TransactionInstruction({
    keys: [
      { pubkey: taker, isSigner: true, isWritable: true },
      { pubkey: maker, isSigner: false, isWritable: true },
      { pubkey: tokenMintA, isSigner: false, isWritable: false },
      { pubkey: tokenMintB, isSigner: false, isWritable: false },
      { pubkey: takerTokenAccountA, isSigner: false, isWritable: true },
      { pubkey: takerTokenAccountB, isSigner: false, isWritable: true },
      { pubkey: makerTokenAccountB, isSigner: false, isWritable: true },
      { pubkey: offer, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data,
  });
}

describe("sol-swap", () => {
  let svm: LiteSVM;
  let payer: Keypair;
  let maker: Keypair;
  let taker: Keypair;
  let mintA: Keypair;
  let mintB: Keypair;

  const OFFER_ID = new BN(1);
  const TOKEN_A_OFFERED = new BN(100_000_000); 
  const TOKEN_B_WANTED = new BN(50_000_000);  

  before(() => {
    const programPath = path.join(__dirname, "../target/deploy/sol_swap.so");
    const programBytes = fs.readFileSync(programPath);

    svm = new LiteSVM()
      .withSysvars()
      .withBuiltins()
      .withSigverify(false)
      .withDefaultPrograms();

    svm.addProgram(PROGRAM_ID, programBytes);

    payer = Keypair.generate();
    maker = Keypair.generate();
    taker = Keypair.generate();

    svm.airdrop(payer.publicKey, BigInt(10_000_000_000));
    svm.airdrop(maker.publicKey, BigInt(10_000_000_000));
    svm.airdrop(taker.publicKey, BigInt(10_000_000_000));
  });

  it("should create mints and fund accounts", () => {
    mintA = createMint(svm, payer);
    mintB = createMint(svm, payer);

    createAndFundAta(svm, payer, mintA.publicKey, maker.publicKey, BigInt(TOKEN_A_OFFERED.toString()));

    createAndFundAta(svm, payer, mintB.publicKey, taker.publicKey, BigInt(TOKEN_B_WANTED.toString()));

    const makerAtaA = getAssociatedTokenAddressSync(mintA.publicKey, maker.publicKey);
    const takerAtaB = getAssociatedTokenAddressSync(mintB.publicKey, taker.publicKey);

    const makerAccountA = svm.getAccount(makerAtaA);
    const takerAccountB = svm.getAccount(takerAtaB);

    expect(makerAccountA).to.not.be.null;
    expect(takerAccountB).to.not.be.null;
  });

  it("should make an offer", () => {
    const ix = buildMakeOfferIx(
      maker.publicKey,
      mintA.publicKey,
      mintB.publicKey,
      OFFER_ID,
      TOKEN_A_OFFERED,
      TOKEN_B_WANTED
    );

    const tx = new Transaction().add(ix);
    const result = sendTx(svm, tx, [maker]);

    if (result instanceof FailedTransactionMetadata) {
      throw new Error(`Transaction failed: ${result.toString()}`);
    }

    const [offerPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("offer"), maker.publicKey.toBuffer(), OFFER_ID.toArrayLike(Buffer, "le", 8)],
      PROGRAM_ID
    );

    const offerAccount = svm.getAccount(offerPda);
    expect(offerAccount).to.not.be.null;

    const vault = getAssociatedTokenAddressSync(mintA.publicKey, offerPda, true);
    const vaultAccount = svm.getAccount(vault);
    expect(vaultAccount).to.not.be.null;
  });

  it("should take an offer", () => {
    const takerAtaA = getAssociatedTokenAddressSync(mintA.publicKey, taker.publicKey);
    const createTakerAtaAIx = createAssociatedTokenAccountInstruction(
      taker.publicKey,
      takerAtaA,
      taker.publicKey,
      mintA.publicKey
    );

    const makerAtaB = getAssociatedTokenAddressSync(mintB.publicKey, maker.publicKey);
    const createMakerAtaBIx = createAssociatedTokenAccountInstruction(
      taker.publicKey,
      makerAtaB,
      maker.publicKey,
      mintB.publicKey
    );

    const setupTx = new Transaction().add(createTakerAtaAIx, createMakerAtaBIx);
    sendTx(svm, setupTx, [taker]);

    const takeOfferIx = buildTakeOfferIx(
      taker.publicKey,
      maker.publicKey,
      mintA.publicKey,
      mintB.publicKey,
      OFFER_ID,
      TOKEN_B_WANTED
    );

    const tx = new Transaction().add(takeOfferIx);
    const result = sendTx(svm, tx, [taker]);

    if (result instanceof FailedTransactionMetadata) {
      throw new Error(`Transaction failed: ${result.toString()}`);
    }

    const takerAccountA = svm.getAccount(takerAtaA);
    expect(takerAccountA).to.not.be.null;

    const makerAccountB = svm.getAccount(makerAtaB);
    expect(makerAccountB).to.not.be.null;
  });
});
