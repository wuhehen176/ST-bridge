import { execFileSync } from 'node:child_process'
import { globSync } from 'node:fs'

const files = ['index.js', 'client.js', ...globSync(['client/**/*.js', 'lib/**/*.js', 'test/**/*.mjs'])]
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit', windowsHide: true })
}
console.log(`Syntax checked for ${files.length} files`)
