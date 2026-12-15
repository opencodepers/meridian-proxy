'use strict';
const { EventEmitter } = require('node:events');
const { parseRecordBuffer } = require('./pipe-channel-core');
class PipeChannel extends EventEmitter {
  constructor(proxyBase, target, options = {}) {
    super();
    this.proxyBase = proxyBase;
    this.target = target;
    this.options = options;
    this.sid = null;
    this.reader = null;
    this.abort = null;
    this.recordState = { buf: Buffer.alloc(0) };
    this.closed = false;
    this.polling = Boolean(options.poll);
    this.pollTimer = null;
    this.streamResponse = null;
  }

  url(op) {
    const base =
      this.proxyBase +
      '/__p/pipe/' +
      this.target.host +
      ':' +
      this.target.port +
      (this.target.path || '/');
    const sep = base.includes('?') ? '&' : '?';
    let out = base + sep + 'op=' + op + '&tls=' + (this.target.secure ? '1' : '0');
    if (this.sid) out += '&sid=' + encodeURIComponent(this.sid);
    return out;
  }

  handleRecord(type, payload) {
    if (type === 1) {
      if (this.options.onData) {
        this.options.onData(payload);
      }
      this.emit('data', payload);
    } else if (type === 2) {
      this.emit('heartbeat');
    } else if (type === 3) {
      let detail = 'pipe_error';
      try {
        detail = JSON.parse(payload.toString('utf8')).detail || detail;
      } catch {
        /* keep default */
      }
      const error = new Error(detail);
      if (this.listenerCount('error')) this.emit('error', error);
      this.emit('close', { code: 1011, reason: detail, error: true });
    } else if (type === 4) {
      let info = {};
      try {
        info = JSON.parse(payload.toString('utf8'));
      } catch {
        info = {};
      }
      this.emit('close', info);
    }
  }

  async open() {
    const response = await fetch(this.url('open'), {
      method: 'POST',
      cache: 'no-store',
      body: Buffer.alloc(0),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.id) {
      throw new Error('pipe open failed: ' + (body.detail || body.error || response.status));
    }
    this.sid = body.id;
    if (this.polling) {
      this.pollLoop();
    } else if (!this.options.deferStream) {
      await this.startStreaming();
    }
    return this;
  }

  async startStreaming() {
    if (this.reader || this.polling) return;
    this.abort = new AbortController();
    const stream = await fetch(this.url('stream'), { signal: this.abort.signal, cache: 'no-store' });
    if (!stream.ok || !stream.body) {
      throw new Error('pipe stream failed: ' + stream.status);
    }
    this.streamResponse = stream;
    this.reader = stream.body.getReader();
    this.readLoop();
    return this;
  }

  async readLoop() {
    try {
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) {
          this.emit('streamEnd');
          break;
        }
        parseRecordBuffer(this.recordState, Buffer.from(value), (type, payload) =>
          this.handleRecord(type, payload)
        );
      }
    } catch (error) {
      if (!this.abort || !this.abort.signal.aborted) {
        if (this.listenerCount('error')) this.emit('error', error);
      }
    }
  }

  pollLoop() {
    if (this.closed) return;
    fetch(this.url('poll'), { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('poll failed: ' + response.status);
        const buffer = Buffer.from(await response.arrayBuffer());
        parseRecordBuffer(this.recordState, buffer, (type, payload) => this.handleRecord(type, payload));
        if (!this.closed) this.pollTimer = setTimeout(() => this.pollLoop(), 0);
      })
      .catch((error) => {
        if (!this.closed) {
          if (this.listenerCount('error')) this.emit('error', error);
        }
      });
  }

  async send(buffer) {
    const response = await fetch(this.url('send'), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: buffer,
      cache: 'no-store',
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error('pipe send failed: ' + (body.error || response.status));
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    let closeUrl = null;
    try {
      if (this.sid) closeUrl = this.url('close');
    } catch {
      closeUrl = null;
    }
    if (this.abort) {
      try {
        this.abort.abort();
      } catch {
        /* ignore */
      }
    }
    if (closeUrl) {
      await fetch(closeUrl, { method: 'POST', cache: 'no-store', body: Buffer.alloc(0) }).catch(() => {});
    }
  }
}
module.exports = { PipeChannel };
