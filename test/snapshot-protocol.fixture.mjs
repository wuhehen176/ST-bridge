import assert from 'node:assert/strict'
import test from 'node:test'

export function registerSnapshotTests(start, postDsh, dsh) {
  test('snapshot diff trims identical blocks after a successful turn', async () => {
    const app = await start()
    try {
      const marker = '9F3C7A1E5B2D'
      const B = `<<<STB-${marker}:B>>>`
      const E = `<<<STB-${marker}:E>>>`
      app.engine.config.snapshotDiff = { enabled: true, mode: 'marker', marker, clients: ['shujuku'], onDivergence: 'full' }
      const body = (middle, target, id) => ({
        model: 'dsh-default',
        messages: [
          { role: 'system', content: `${B}\nFIXED_A\n${E}\n${B}\n${middle}\n${E}\n${B}\nFIXED_B\n${E}` },
          { role: 'user', content: target },
        ],
        dsh_session: dsh({ client_id: 'shujuku', task_id: 'database', chat_id: 'snap-chat', request_id: id }),
      })
      const first = await postDsh(app.base, body('OLD_MIDDLE', 'target one', 'snap-1'))
      assert.equal(first.response.status, 200, first.text)
      assert.equal(first.json.bridge.dynamic_diff.status, 'no-snapshot')

      const second = await postDsh(app.base, body('NEW_MIDDLE', 'target two', 'snap-2'))
      assert.equal(second.response.status, 200, second.text)
      assert.equal(second.json.bridge.dynamic_diff.status, 'trimmed')
      assert.equal(second.json.bridge.dynamic_diff.trimmed_blocks, 2)
      assert.equal(second.json.dsh_session.session_id, first.json.dsh_session.session_id)
    } finally { await app.close() }
  })

  test('content diff sends moved history once and keeps inline system and repeated user instruction', async () => {
    const app = await start()
    try {
      app.engine.config.snapshotDiff = { enabled: true, matchContent: true, mode: 'auto', clients: [] }
      for (const id of ['first', 'second']) {
        const result = await postDsh(app.base, {
          model: 'dsh-default',
          messages: [
            { role: 'system', content: 'SYSTEM_HEADER' },
            { role: 'user', content: id === 'first' ? 'OLD_A\n\nOLD_B' : 'OLD_B\n\nOLD_A' },
            { role: 'system', content: 'INLINE_RULE' },
            { role: 'user', content: 'GO_AGAIN' },
          ],
          dsh_session: dsh({ client_id: 'shujuku', task_id: 'database', chat_id: 'move', request_id: id }),
        })
        assert.equal(result.response.status, 200, result.text)
        if (id === 'second') assert.equal(result.json.bridge.dynamic_diff.trimmed_blocks, 2)
      }
      const prompt = [...app.sessions.values()][0].prompts.at(-1)
      assert.match(prompt, /INLINE_RULE[\s\S]*GO_AGAIN/)
      assert.doesNotMatch(prompt, /OLD_A|OLD_B|SYSTEM_HEADER/)
    } finally { await app.close() }
  })

  test('auto paragraph mode trims a database-style message without markers', async () => {
    const app = await start()
    try {
      app.engine.config.snapshotDiff = { enabled: true, mode: 'auto', maxBlockChars: 2000, clients: ['shujuku'], onDivergence: 'full' }
      const body = (middle, target, id) => ({
        model: 'dsh-default',
        messages: [
          { role: 'system', content: `FIXED_A\n\n${middle}\n\nFIXED_B` },
          { role: 'user', content: target },
        ],
        dsh_session: dsh({ client_id: 'shujuku', task_id: 'database', chat_id: 'auto-chat', request_id: id }),
      })
      const first = await postDsh(app.base, body('OLD_MIDDLE', 'target one', 'auto-1'))
      assert.equal(first.response.status, 200, first.text)
      assert.equal(first.json.bridge.dynamic_diff.status, 'no-snapshot')
      const second = await postDsh(app.base, body('NEW_MIDDLE', 'target two', 'auto-2'))
      assert.equal(second.response.status, 200, second.text)
      assert.equal(second.json.bridge.dynamic_diff.status, 'trimmed')
      assert.equal(second.json.bridge.dynamic_diff.mode, 'auto')
      assert.equal(second.json.bridge.dynamic_diff.trimmed_blocks, 2)
    } finally { await app.close() }
  })
}
