'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const EMPTY_STATE = {
  bookmarks: [],
  history: [],
  securityObservations: [],
  auditEvents: []
};

function createStore(dataDir) {
  const filePath = path.join(dataDir, 'state.json');
  let state = structuredClone(EMPTY_STATE);
  let queue = Promise.resolve();

  async function persist() {
    const snapshot = JSON.stringify(state, null, 2);
    queue = queue.then(async () => {
      const temporaryPath = `${filePath}.tmp`;
      await fs.writeFile(temporaryPath, snapshot, { mode: 0o600 });
      await fs.rename(temporaryPath, filePath);
    });
    return queue;
  }

  async function init() {
    await fs.mkdir(dataDir, { recursive: true });
    try {
      const saved = JSON.parse(await fs.readFile(filePath, 'utf8'));
      state = { ...structuredClone(EMPTY_STATE), ...saved };
      for (const key of Object.keys(EMPTY_STATE)) {
        if (!Array.isArray(state[key])) state[key] = [];
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Cannot read ${filePath}: ${error.message}`);
      await persist();
    }
  }

  async function mutate(callback) {
    callback(state);
    await persist();
  }

  function read() {
    return structuredClone(state);
  }

  return { init, mutate, read };
}

module.exports = { createStore };
