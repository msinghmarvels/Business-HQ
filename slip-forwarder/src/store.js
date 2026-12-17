import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

/** Small JSON file that remembers which slips were already sent, so duplicates are skipped. */
export class Store {
  constructor(file) {
    this.file = file;
    this.data = {};
    if (file && existsSync(file)) {
      try {
        this.data = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        this.data = {};
      }
    }
  }

  has(hash) {
    return Boolean(this.data[hash]);
  }

  get(hash) {
    return this.data[hash];
  }

  add(hash, info) {
    this.data[hash] = { ...info, sentAt: new Date().toISOString() };
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}
