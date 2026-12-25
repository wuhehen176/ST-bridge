import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, TOOL_POLICIES } from '../lib/defaults.js'

const defaults = { MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, TOOL_POLICIES }
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modules = ['theme.js', 'helpers.js', 'endpoints.js', 'tools.js', 'sessions.js', 'context.js', 'panel.js', 'index.js']
const check = process.argv.includes('--check')

const parts = modules.map(name => {
  // Compact leading indentation in the generated bundle, preserving multiline literals.
  const input = readFileSync(join(root, 'client', name), 'utf8')
  const multiline = input.split('\n').some(line => (line.split('`').length - 1) % 2)
  const source = multiline ? input : input.replace(/^ {2,}/gm, ' ')
  return `    __modules[${JSON.stringify(`./${name}`)}] = function (module, exports, require) {\n${source}\n    }`
})

const output = `window.__ModuleLoader__.load({
  id: 'ST-bridge',
  factory(require) {
    const __modules = {}
    const __cache = { './defaults.js': { exports: ${JSON.stringify(defaults)} } }
${parts.join('\n')}
    function __localRequire(id) {
      if (__cache[id]) return __cache[id].exports
      if (!__modules[id]) return require(id)
      const module = { exports: {} }
      __cache[id] = module
      __modules[id](module, module.exports, __localRequire)
      return module.exports
    }
    return __localRequire('./index.js')
  },
})
`

const target = join(root, 'client.js')
if (check) {
  const current = readFileSync(target, 'utf8')
  if (current !== output) {
    console.error('client.js is stale; run npm run build:client')
    process.exit(1)
  }
  console.log('client.js is up to date')
} else {
  writeFileSync(target, output)
  console.log(`wrote client.js (${Buffer.byteLength(output)} bytes)`)
}
