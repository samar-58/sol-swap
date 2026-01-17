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

  describe("Edge Cases and Error Conditions", () => {
    it("should fail to make offer with insufficient balance", async () => {
      const newMaker = Keypair.generate();
      svm.airdrop(newMaker.publicKey, BigInt(10_000_000_000));
      
      const newMintA = createMint(svm, payer);
      const newMintB = createMint(svm, payer);
      
      // Don't fund the maker's account with token A
      const offerId = new BN(999);
      const insufficientAmount = new BN(1000_000_000); // More than 0 balance
      
      const ix = buildMakeOfferIx(
        newMaker.publicKey,
        newMintA.publicKey,
        newMintB.publicKey,
        offerId,
        insufficientAmount,
        new BN(500_000_000)
      );

      const tx = new Transaction().add(ix);
      const result = sendTx(svm, tx, [newMaker]);
      
      expect(result).to.be.instanceOf(FailedTransactionMetadata);
    });

    it("should fail to take offer with insufficient balance", async () => {
      const newMaker = Keypair.generate();
      const newTaker = Keypair.generate();
      svm.airdrop(newMaker.publicKey, BigInt(10_000_000_000));
      svm.airdrop(newTaker.publicKey, BigInt(10_000_000_000));
      
      const newMintA = createMint(svm, payer);
      const newMintB = createMint(svm, payer);
      
      // Maker creates offer
      const makerAtaA = createAndFundAta(svm, payer, newMintA.publicKey, newMaker.publicKey, BigInt(100_000_000));
      const offerId = new BN(888);
      
      const makeOfferIx = buildMakeOfferIx(
        newMaker.publicKey,
        newMintA.publicKey,
        newMintB.publicKey,
        offerId,
        new BN(100_000_000),
        new BN(500_000_000)
      );
      
      const makeTx = new Transaction().add(makeOfferIx);
      sendTx(svm, makeTx, [newMaker]);
      
      // Taker doesn't have enough token B
      // Setup taker accounts
      const takerAtaA = getAssociatedTokenAddressSync(newMintA.publicKey, newTaker.publicKey);
      const createTakerAtaAIx = createAssociatedTokenAccountInstruction(
        newTaker.publicKey,
        takerAtaA,
        newTaker.publicKey,
        newMintA.publicKey
      );
      
      const makerAtaB = getAssociatedTokenAddressSync(newMintB.publicKey, newMaker.publicKey);
      const createMakerAtaBIx = createAssociatedTokenAccountInstruction(
        newTaker.publicKey,
        makerAtaB,
        newMaker.publicKey,
        newMintB.publicKey
      );
      
      const setupTx = new Transaction().add(createTakerAtaAIx, createMakerAtaBIx);
      sendTx(svm, setupTx, [newTaker]);
      
      // Try to take offer - should fail due to insufficient balance
      const takeOfferIx = buildTakeOfferIx(
        newTaker.publicKey,
        newMaker.publicKey,
        newMintA.publicKey,
        newMintB.publicKey,
        offerId,
        new BN(500_000_000)
      );
      
      const tx = new Transaction().add(takeOfferIx);
      const result = sendTx(svm, tx, [newTaker]);
      
      expect(result).to.be.instanceOf(FailedTransactionMetadata);
    });

    it("should fail to take non-existent offer", async () => {
      const nonExistentOfferId = new BN(999999);
      
      // Setup accounts even though offer doesn't exist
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
        nonExistentOfferId,
        TOKEN_B_WANTED
      );
      
      const tx = new Transaction().add(takeOfferIx);
      const result = sendTx(svm, tx, [taker]);
      
      expect(result).to.be.instanceOf(FailedTransactionMetadata);
    });
  });

  describe("Multiple Offers", () => {
    let maker2: Keypair;
    let taker2: Keypair;
    let mintC: Keypair;
    let mintD: Keypair;

    before(() => {
      maker2 = Keypair.generate();
      taker2 = Keypair.generate();
      svm.airdrop(maker2.publicKey, BigInt(10_000_000_000));
      svm.airdrop(taker2.publicKey, BigInt(10_000_000_000));
      
      mintC = createMint(svm, payer);
      mintD = createMint(svm, payer);
    });

    it("should handle multiple concurrent offers", () => {
      // Maker2 creates multiple offers
      const maker2AtaC = createAndFundAta(svm, payer, mintC.publicKey, maker2.publicKey, BigInt(200_000_000));
      
      const offerId1 = new BN(101);
      const offerId2 = new BN(102);
      
      // First offer: 100 tokens C for 75 tokens D
      const makeOffer1Ix = buildMakeOfferIx(
        maker2.publicKey,
        mintC.publicKey,
        mintD.publicKey,
        offerId1,
        new BN(100_000_000),
        new BN(75_000_000)
      );
      
      // Second offer: 50 tokens C for 25 tokens D  
      const makeOffer2Ix = buildMakeOfferIx(
        maker2.publicKey,
        mintC.publicKey,
        mintD.publicKey,
        offerId2,
        new BN(50_000_000),
        new BN(25_000_000)
      );
      
      const tx1 = new Transaction().add(makeOffer1Ix);
      const tx2 = new Transaction().add(makeOffer2Ix);
      
      const result1 = sendTx(svm, tx1, [maker2]);
      const result2 = sendTx(svm, tx2, [maker2]);
      
      expect(result1).to.not.be.instanceOf(FailedTransactionMetadata);
      expect(result2).to.not.be.instanceOf(FailedTransactionMetadata);
    });

    it("should allow different takers to take different offers", () => {
      // Taker2 takes first offer
      const taker2AtaC = getAssociatedTokenAddressSync(mintC.publicKey, taker2.publicKey);
      const taker2AtaD = getAssociatedTokenAddressSync(mintD.publicKey, taker2.publicKey);
      const maker2AtaD = getAssociatedTokenAddressSync(mintD.publicKey, maker2.publicKey);
      
      const setupIx = createAssociatedTokenAccountInstruction(
        taker2.publicKey,
        taker2AtaC,
        taker2.publicKey,
        mintC.publicKey
      );
      const setupIx2 = createAssociatedTokenAccountInstruction(
        taker2.publicKey,
        taker2AtaD,
        taker2.publicKey,
        mintD.publicKey
      );
      const setupIx3 = createAssociatedTokenAccountInstruction(
        taker2.publicKey,
        maker2AtaD,
        maker2.publicKey,
        mintD.publicKey
      );
      
      const setupTx = new Transaction().add(setupIx, setupIx2, setupIx3);
      sendTx(svm, setupTx, [taker2]);
      
      // Taker2 funds their D account
      createAndFundAta(svm, payer, mintD.publicKey, taker2.publicKey, BigInt(100_000_000));
      
      const takeOffer1Ix = buildTakeOfferIx(
        taker2.publicKey,
        maker2.publicKey,
        mintC.publicKey,
        mintD.publicKey,
        new BN(101),
        new BN(75_000_000)
      );
      
      const tx = new Transaction().add(takeOffer1Ix);
      const result = sendTx(svm, tx, [taker2]);
      
      expect(result).to.not.be.instanceOf(FailedTransactionMetadata);
    });
  });

  describe("Token Amount Precision", () => {
    it("should handle offers with different decimal precisions", () => {
      // Create mints with different decimals
      const mintWith2Decimals = createMint(svm, payer, 2);
      const mintWith9Decimals = createMint(svm, payer, 9);
      
      const maker3 = Keypair.generate();
      const taker3 = Keypair.generate();
      svm.airdrop(maker3.publicKey, BigInt(10_000_000_000));
      svm.airdrop(taker3.publicKey, BigInt(10_000_000_000));
      
      // Fund accounts with appropriate amounts
      const maker3Ata2 = createAndFundAta(svm, payer, mintWith2Decimals.publicKey, maker3.publicKey, BigInt(10000)); // 100.00
      const taker3Ata9 = createAndFundAta(svm, payer, mintWith9Decimals.publicKey, taker3.publicKey, BigInt(500000000000)); // 500.000000000
      
      const offerId = new BN(200);
      
      // Make offer: 100.00 of 2-decimal token for 500.000000000 of 9-decimal token
      const makeOfferIx = buildMakeOfferIx(
        maker3.publicKey,
        mintWith2Decimals.publicKey,
        mintWith9Decimals.publicKey,
        offerId,
        new BN(10000), // 100.00
        new BN(500000000000) // 500.000000000
      );
      
      const tx = new Transaction().add(makeOfferIx);
      const result = sendTx(svm, tx, [maker3]);
      
      expect(result).to.not.be.instanceOf(FailedTransactionMetadata);
    });

    it("should handle very small token amounts", () => {
      const smallMint = createMint(svm, payer, 6);
      const largeMint = createMint(svm, payer, 6);
      
      const maker4 = Keypair.generate();
      const taker4 = Keypair.generate();
      svm.airdrop(maker4.publicKey, BigInt(10_000_000_000));
      svm.airdrop(taker4.publicKey, BigInt(10_000_000_000));
      
      // Fund with small amounts
      const maker4Ata = createAndFundAta(svm, payer, smallMint.publicKey, maker4.publicKey, BigInt(1000)); // 0.001 tokens
      const taker4Ata = createAndFundAta(svm, payer, largeMint.publicKey, taker4.publicKey, BigInt(2000)); // 0.002 tokens
      
      const offerId = new BN(300);
      
      // Make offer: 0.001 for 0.002
      const makeOfferIx = buildMakeOfferIx(
        maker4.publicKey,
        smallMint.publicKey,
        largeMint.publicKey,
        offerId,
        new BN(1000),
        new BN(2000)
      );
      
      const tx = new Transaction().add(makeOfferIx);
      const result = sendTx(svm, tx, [maker4]);
      
      expect(result).to.not.be.instanceOf(FailedTransactionMetadata);
    });
  });

  describe("State Verification", () => {
    it("should verify token balances after successful trade", () => {
      const testMaker = Keypair.generate();
      const testTaker = Keypair.generate();
      svm.airdrop(testMaker.publicKey, BigInt(10_000_000_000));
      svm.airdrop(testTaker.publicKey, BigInt(10_000_000_000));
      
      const testMintA = createMint(svm, payer);
      const testMintB = createMint(svm, payer);
      
      // Initial balances
      const initialMakerA = 200_000_000;
      const initialTakerB = 100_000_000;
      
      const makerAtaA = createAndFundAta(svm, payer, testMintA.publicKey, testMaker.publicKey, BigInt(initialMakerA));
      const takerAtaB = createAndFundAta(svm, payer, testMintB.publicKey, testTaker.publicKey, BigInt(initialTakerB));
      
      // Maker offers 150A for 75B
      const offerAmount = 150_000_000;
      const wantAmount = 75_000_000;
      
      const makeOfferIx = buildMakeOfferIx(
        testMaker.publicKey,
        testMintA.publicKey,
        testMintB.publicKey,
        new BN(400),
        new BN(offerAmount),
        new BN(wantAmount)
      );
      
      const makeTx = new Transaction().add(makeOfferIx);
      sendTx(svm, makeTx, [testMaker]);
      
      // Setup taker accounts
      const takerAtaA = getAssociatedTokenAddressSync(testMintA.publicKey, testTaker.publicKey);
      const makerAtaB = getAssociatedTokenAddressSync(testMintB.publicKey, testMaker.publicKey);
      
      const setupIx1 = createAssociatedTokenAccountInstruction(
        testTaker.publicKey, takerAtaA, testTaker.publicKey, testMintA.publicKey
      );
      const setupIx2 = createAssociatedTokenAccountInstruction(
        testTaker.publicKey, makerAtaB, testMaker.publicKey, testMintB.publicKey
      );
      
      const setupTx = new Transaction().add(setupIx1, setupIx2);
      sendTx(svm, setupTx, [testTaker]);
      
      // Take offer
      const takeOfferIx = buildTakeOfferIx(
        testTaker.publicKey,
        testMaker.publicKey,
        testMintA.publicKey,
        testMintB.publicKey,
        new BN(400),
        new BN(wantAmount)
      );
      
      const takeTx = new Transaction().add(takeOfferIx);
      const result = sendTx(svm, takeTx, [testTaker]);
      
      expect(result).to.not.be.instanceOf(FailedTransactionMetadata);
      
      // Verify final balances
      const makerAccountA = svm.getAccount(makerAtaA);
      const takerAccountA = svm.getAccount(takerAtaA);
      const makerAccountB = svm.getAccount(makerAtaB);
      const takerAccountB = svm.getAccount(takerAtaB);
      
      // Maker should have: initial - offered + received
      // Taker should have: initial - received + offered
      expect(BigInt(makerAccountA.data.readBigUInt64LE(64))).to.equal(BigInt(initialMakerA - offerAmount));
      expect(BigInt(takerAccountA.data.readBigUInt64LE(64))).to.equal(BigInt(offerAmount));
      expect(BigInt(makerAccountB.data.readBigUInt64LE(64))).to.equal(BigInt(wantAmount));
      expect(BigInt(takerAccountB.data.readBigUInt64LE(64))).to.equal(BigInt(initialTakerB - wantAmount));
    });
  });
});
