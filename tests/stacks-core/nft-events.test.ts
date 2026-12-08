import { strict as assert } from 'node:assert';
import { cvToHex, uintCV } from '@stacks/transactions';
import { DbSipNumber } from '../../src/pg/types.js';
import { cycleMigrations } from '@stacks/api-toolkit';
import { PgStore, MIGRATIONS_DIR } from '../../src/pg/pg-store.js';
import {
  insertAndEnqueueTestContractWithTokens,
  markAllJobsAsDone,
  TestTransactionBuilder,
  TestBlockBuilder,
  SIP_009_ABI,
  setupEnv,
} from '../helpers.js';
import { StacksCoreBlockProcessor } from '../../src/stacks-core/stacks-core-block-processor.js';
import { afterEach, beforeEach, describe, test } from 'node:test';

describe('nft events', () => {
  let db: PgStore;
  let processor: StacksCoreBlockProcessor;

  beforeEach(async () => {
    setupEnv();
    db = await PgStore.connect({ skipMigrations: true });
    await cycleMigrations(MIGRATIONS_DIR);
    processor = new StacksCoreBlockProcessor({ db: db.core });
  });

  afterEach(async () => {
    await db.close();
  });

  test('NFT mint enqueues metadata fetch', async () => {
    const address = 'SP1K1A1PMGW2ZJCNF46NWZWHG8TS1D23EGH1KNK60';
    const contractId = `${address}.friedger-pool-nft`;
    await insertAndEnqueueTestContractWithTokens(db, contractId, DbSipNumber.sip009, 3n);
    await markAllJobsAsDone(db);

    // Get 4th token via mint
    await processor.processBlock(
      new TestBlockBuilder({
        block_height: 2,
        index_block_hash: '0x000002',
        parent_index_block_hash: '0x000001',
      })
        .addTransaction(
          new TestTransactionBuilder({ tx_id: '0x01', sender: address })
            .addNftMintEvent(`${contractId}::friedger-nft`, address, cvToHex(uintCV(4)))
            .build()
        )
        .build()
    );

    const jobs = await db.getPendingJobBatch({ limit: 1 });
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].token_id, 4);
    assert.notStrictEqual(await db.getToken({ id: 4 }), undefined);
  });

  test('NFT contract can start with zero tokens', async () => {
    const address = 'SP1K1A1PMGW2ZJCNF46NWZWHG8TS1D23EGH1KNK60';
    const contractName = 'friedger-pool-nft';
    const contractId = `${address}.${contractName}`;
    await processor.processBlock(
      new TestBlockBuilder({
        block_height: 2,
        index_block_hash: '0x000002',
        parent_index_block_hash: '0x000001',
      })
        .addTransaction(
          new TestTransactionBuilder({ tx_id: '0x01', sender: address })
            .setSmartContractPayload(contractName, SIP_009_ABI)
            .build()
        )
        .build()
    );
    await db.core.updateSmartContractTokenCount({ id: 1, count: 0n });
    await markAllJobsAsDone(db);

    await processor.processBlock(
      new TestBlockBuilder({
        block_height: 3,
        index_block_hash: '0x000003',
        parent_index_block_hash: '0x000002',
      })
        .addTransaction(
          new TestTransactionBuilder({ tx_id: '0x01', sender: address })
            .addNftMintEvent(`${contractId}::crashpunks-v2`, address, cvToHex(uintCV(1)))
            .build()
        )
        .build()
    );

    const jobs = await db.getPendingJobBatch({ limit: 1 });
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].token_id, 1);
    assert.notStrictEqual(await db.getToken({ id: 1 }), undefined);
  });

  test('NFT mint with uint128 token ID exceeding bigint range enqueues metadata fetch', async () => {
    const address = 'SP1K1A1PMGW2ZJCNF46NWZWHG8TS1D23EGH1KNK60';
    const contractId = `${address}.friedger-pool-nft`;
    await insertAndEnqueueTestContractWithTokens(db, contractId, DbSipNumber.sip009, 1n);
    await markAllJobsAsDone(db);

    const largeTokenId = 55340232225423622143n;
    const maxUint128TokenId = 340282366920938463463374607431768211455n;
    await processor.processBlock(
      new TestBlockBuilder({
        block_height: 2,
        index_block_hash: '0x000002',
        parent_index_block_hash: '0x000001',
      })
        .addTransaction(
          new TestTransactionBuilder({ tx_id: '0x01', sender: address })
            .addNftMintEvent(`${contractId}::friedger-nft`, address, cvToHex(uintCV(largeTokenId)))
            .addNftMintEvent(
              `${contractId}::friedger-nft`,
              address,
              cvToHex(uintCV(maxUint128TokenId))
            )
            .build()
        )
        .build()
    );

    const jobs = await db.getPendingJobBatch({ limit: 10 });
    assert.strictEqual(jobs.length, 2);
    const token2 = await db.getToken({ id: 2 });
    const token3 = await db.getToken({ id: 3 });
    assert.deepStrictEqual(
      [token2?.token_number, token3?.token_number].sort(),
      [largeTokenId.toString(), maxUint128TokenId.toString()].sort()
    );
  });

  test('NFT mint is ignored if contract does not exist', async () => {
    const address = 'SP1K1A1PMGW2ZJCNF46NWZWHG8TS1D23EGH1KNK60';
    const contractId = `${address}.friedger-pool-nft`;

    await processor.processBlock(
      new TestBlockBuilder({
        block_height: 2,
        index_block_hash: '0x000002',
        parent_index_block_hash: '0x000001',
      })
        .addTransaction(
          new TestTransactionBuilder({ tx_id: '0x01', sender: address })
            .addNftMintEvent(`${contractId}::crashpunks-v2`, address, cvToHex(uintCV(1)))
            .build()
        )
        .build()
    );

    const jobs = await db.getPendingJobBatch({ limit: 1 });
    assert.strictEqual(jobs.length, 0);
    assert.strictEqual(await db.getToken({ id: 1 }), undefined);
  });
});
