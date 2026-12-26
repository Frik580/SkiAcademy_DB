// CA-OPS-01: Cloud Run accepts 60 service writes per minute and region. Firebase CLI starts every
// Function at once, so a whole-fleet release ran into that quota, and the guard forbids the
// repeated write with which the CLI would answer it. Functions are therefore released in batches:
// the next one starts a full quota minute after every Function of the previous one has finished.
// Even two writes per Function keep a batch below the quota.
const { setTimeout: wait } = require('node:timers/promises');

const BATCH_SIZE = 25;
const BATCH_PAUSE_MS = 60000;

function createBatches({ total, size = BATCH_SIZE, pauseMs = BATCH_PAUSE_MS, pause = wait, log }) {
  const count = Math.ceil(total / size);
  const batches = [];
  let started = 0;
  const open = (index) => {
    const batch = { left: size };
    const finished = new Promise((resolve) => (batch.finish = resolve));
    batch.finished = finished;
    batch.ready = index
      ? batches[index - 1].finished.then(async () => {
          log?.(`Functions batch ${index} of ${count} finished. Next one in ${pauseMs / 1000} s.`);
          await pause(pauseMs);
        })
      : Promise.resolve();
    return batch;
  };
  return async (task) => {
    const index = Math.floor(started++ / size);
    const batch = (batches[index] ??= open(index));
    await batch.ready;
    try {
      return await task();
    } finally {
      // A failed Function does not hold back the others, as in Firebase CLI itself.
      if (--batch.left === 0) batch.finish();
    }
  };
}

module.exports = { BATCH_SIZE, BATCH_PAUSE_MS, createBatches };
