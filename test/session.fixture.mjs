import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BridgeEngine } from '../lib/engine.js'
import { createBridgeServer } from '../lib/server.js'
import { BridgeStore } from '../lib/store.js'
import { PairingService } from '../lib/pairing.js'
import { inject } from '../index.js'

class MockAgent {
  constructor(sessionId) {
    this.session = { id: sessionId, snapshotEvents: () => this.events }
    this.events = []
    const hidden = new Set()
    Object.defineProperty(this.session, 'surface', { configurable:true, value: {
      get nodes() { return agent.events.flatMap((event,index)=>!hidden.has(index) && ['system/message','user/message','assistant/message'].includes(event.type) ? [index] : []) },
    } })
    const agent = this
    this.session.eventAt = index => this.events[index]
    this.session.append = (type,data,options) => {
      const current=this.session.surface.nodes,op=options.surfaceOp
      if (type==='system/message') assert.ok(data.turn > 0, 'format v4 system/message turn must be positive')
      if (op==='append') { this.events.push({type,data});return }
      const start=current.indexOf(op.startSeq),end=current.indexOf(op.endSeq)
      assert.ok(start>=0 && end>=start)
      if (start===0 && this.events[current[0]].type==='system/message') assert.equal(end,0)
      for(const index of current.slice(start,end+1)) hidden.add(index)
      this.events.push({type,data})
    }
    this.turn = 0
    this.prompts = []
    this.contents = []
    this.failMode = null
  }

  followup(message) {
    const prompt = message?.content?.filter(part => part?.type === 'text').map(part => part.text).join('\n') ?? ''
    this.prompts.push(prompt)
    this.contents.push(message?.content ?? [])
    const turn = ++this.turn
    setTimeout(() => {
      this.events.push({ type: 'turn/start', data: { turn } })
      if (this.failMode === 'transient') {
        this.failMode = null
        this.events.push({ type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'rate_limit_exceeded', message: '429 rate limit' } } } })
        return
      }
      if (this.failMode === 'context') {
        this.failMode = null
        this.events.push({ type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'model_error', message: 'context length exceeded: maximum context is 200000 tokens' } } } })
        return
      }
      if (this.failMode === 'blocked') {
        this.failMode = null
        this.events.push({ type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'model_error', message: 'qoder: Session blocked, Please clear context try again (406/model_error)' } } } })
        return
      }
      this.events.push({ type: 'user/message', data: { id: message.id, source: message.source } })
      this.events.push({
        type: 'assistant/message',
        data: {
          turn,
          message: { content: [{ type: 'text', text: this.reply?.(prompt) ?? `OK:${prompt.slice(-24)}` }] },
          usage: { prompt_tokens: 12, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 3 } },
        },
      })
      this.events.push({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
    }, 10)
  }
}

function makeHost() {
  const sessions = new Map()
  const host = {
    sessions,
    agents: {
      async create(options) {
        if (sessions.has(options.sessionId)) throw new Error(`session ${options.sessionId} already exists`)
        const agent = new MockAgent(options.sessionId)
        sessions.set(options.sessionId, agent)
        await options.setup?.({ on: () => {} }, agent)
        return { agent, dispose: async () => {} }
      },
      get(id) {
        return sessions.get(id)
      },
      async resume(options) {
        const agent = sessions.get(options.resumeSessionId)
        if (!agent) throw new Error(`session ${options.resumeSessionId} not found`)
        await options.setup?.({ on: () => {} }, agent)
        return { agent, dispose: async () => {} }
      },
      withoutInitiator(operation) {
        return operation()
      },
    },
    services: {
      agentDefaultModel: { currentSelection: () => ({ provider: 'mock', model: 'mock-model' }) },
      agentPresets: {
        mount: async () => {},
        acquireScope: async () => ({ key: {}, [Symbol.asyncDispose]: async () => {} }),
      },
      sessionController: {
        inspect: async sessionId => {
          const agent = sessions.get(sessionId)
          if (!agent) throw new Error(`session ${sessionId} not found`)
          return { events: agent.events }
        },
      },
      sessionTitle: { rename: () => {} },
      workspaceRegistry: { list: () => [{ path: process.cwd(), attachSession: async () => {} }] },
    },
    get(name) {
      return this.services[name]
    },
    logger: () => ({ info: () => {}, error: () => {} }),
  }
  return host
}

function makeConfig(cwd) {
  return {
    host: '127.0.0.1',
    port: 0,
    cwd,
    agentPreset: 'test-preset',
    provider: '',
    model: '',
    maxTokens: undefined,
    requestTimeoutMs: 8_000,
    maxBodyBytes: 2 * 1024 * 1024,
    authToken: '',
    corsOrigins: undefined,
    allowExtensionOrigins: true,
    allowNullOrigin: false,
    allowLegacyPlain: false,
  }
}

async function start(hostPatch = {}, configPatch = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bbh-session-'))
  // Cordis rejects undeclared service reads; plain object mocks hid this in production.
  const host = new Proxy(Object.assign(makeHost(), hostPatch), {
    get(target, key, receiver) {
      if (['skills', 'attachments'].includes(key) && !inject.includes(key)) {
        throw new Error(`cannot get property "${key}" without inject`)
      }
      return Reflect.get(target, key, receiver)
    },
  })
  const cfg = { ...makeConfig(dir), ...configPatch }
  const store = new BridgeStore(join(dir, 'state.json'))
  const engine = new BridgeEngine(host, cfg, store, () => {})
  const pairing = new PairingService({ file: join(dir, 'devices.json') })
  const bridge = createBridgeServer({ engine, config: cfg, log: () => {}, pairing })
  const port = await bridge.listen()
  return {
    base: `http://127.0.0.1:${port}`,
    engine,
    host,
    pairing,
    sessions: host.sessions,
    close: async () => {
      await bridge.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function postDsh(base, body) {
  const response = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { response, json, text }
}

function dsh(extra) {
  return { protocol_version: 1, ...extra }
}

function fixedMessages() {
  return [
    { role: 'system', content: 'PREFIX_SECRET' },
    { role: 'system', content: 'SPEC_SECRET' },
    { role: 'user', content: 'dynamic target' },
  ]
}

export { start, postDsh, dsh, fixedMessages, MockAgent }
