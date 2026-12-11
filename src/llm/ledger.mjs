// Append-only model-call ledger.
//
// One line per call, including failed calls. This is the single source of
// truth for cost, retry behaviour, and the exact model/parameters behind every
// assertion. It is never rewritten.

import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, readJsonl } from '../util.mjs';

export class Ledger {
  constructor(file) {
    this.file = file;
    this.rows = [];
    this._seq = 0;
    if (file) ensureDir(path.dirname(file));
  }

  record(entry) {
    const row = { seq: ++this._seq, ts: new Date().toISOString(), ...entry };
    this.rows.push(row);
    if (this.file) fs.appendFileSync(this.file, JSON.stringify(row) + '\n', 'utf8');
    return row;
  }

  get okCount() { return this.rows.filter((r) => r.ok).length; }
  get failCount() { return this.rows.filter((r) => !r.ok).length; }
  get totalTokensIn() { return this.rows.reduce((a, r) => a + (r.tokensIn || 0), 0); }
  get totalTokensOut() { return this.rows.reduce((a, r) => a + (r.tokensOut || 0), 0); }

  summary() {
    return {
      calls: this.rows.length,
      ok: this.okCount,
      failed: this.failCount,
      successRate: this.rows.length ? this.okCount / this.rows.length : 1,
      tokensIn: this.totalTokensIn,
      tokensOut: this.totalTokensOut,
    };
  }

  static load(file) {
    const l = new Ledger(file);
    if (file) {
      l.rows = readJsonl(file);
      l._seq = l.rows.length;
    }
    return l;
  }
}
