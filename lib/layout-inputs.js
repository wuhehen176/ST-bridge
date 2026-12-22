// Optional, file-only transport. No shell commands or caller-supplied paths.
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { badRequest, conflict } from './errors.js'

const hash = data => createHash('sha256').update(data).digest('hex')
const invalid = () => { throw badRequest('柏宝绘本轮输入格式或指纹错误', 'invalid_layout_inputs') }
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value)>max || value.includes('\0')) invalid()
  return value
}

export function layoutIdentity(input, action, skill, target) {
  if (input === undefined) return
  if (!plain(input) || input.version!==1 || action!=='generate' || skill!=='moss-layout-spec' || !target) invalid()
  const { source, available, turn, atlas, library } = input
  if (Object.keys(input).some(k=>!['version','source','available','turn','atlas','library'].includes(k))) invalid()
  if (!plain(turn) || Object.keys(turn).some(k=>!['mode','size','min-images','max-images','allow-fallback','style'].includes(k))) invalid()
  if (!['manga','single'].includes(turn.mode) || ![undefined,'portrait','landscape'].includes(turn.size)
      || ![undefined,'anime','3d','live'].includes(turn.style) || typeof turn['allow-fallback']!=='boolean'
      || (turn.mode==='single' && turn['allow-fallback'])) invalid()
  const min=turn['min-images'], max=turn['max-images']
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min<0 || max<min) invalid()
  if (!/⟦P[1-9]\d*⟧\s*$/u.test(text(source, 2_000_000))) invalid()
  const markers=[...source.matchAll(/⟦P([1-9]\d*)⟧[ \t]*\r?$/gm)]
  if (!markers.length || new Set(markers.map(m=>m[1])).size!==markers.length) invalid()
  const lines=text(available, 64000).split('\n')
  if (lines.length!==2 || !lines[0].startsWith('竖版（portrait）：') || !lines[1].startsWith('横版（landscape）：')) invalid()
  for (const part of [atlas,library]) {
    if (!plain(part) || typeof part.hash!=='string' || !/^[a-f0-9]{64}$/.test(part.hash)) invalid()
    if (part.text!==undefined && hash(text(part.text, 2_000_000))!==part.hash) invalid()
  }
  return { version:1, source:hash(source), available:hash(available), turn:hash(JSON.stringify(turn)),
    atlas:atlas.hash, library:library.hash }
}

async function folder(parent,name) {
  const path=join(parent,name)
  try { await mkdir(path,{mode:0o700}) } catch (err) { if (err.code!=='EEXIST') throw err }
  const stat=await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(path))!==path) invalid()
  return path
}

async function read(path) {
  try {
    const stat=await lstat(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size>2_000_000) invalid()
    return await readFile(path,'utf8')
  } catch (err) {
    if (err.code!=='ENOENT') throw err
  }
}

async function saveStatic(root,name,part) {
  const dir=await folder(root,part.hash)
  const path=join(dir,name+'.txt')
  const current=await read(path)
  if (current!==undefined && hash(current)===part.hash) return current
  if (!part.text) throw conflict('请重发本轮图册及角色库','layout_inputs_required')
  const temp=await mkdtemp(join(root,'.tmp-'))
  try {
    await writeFile(join(temp,'data'),part.text,{flag:'wx',mode:0o600})
    await rename(join(temp,'data'),path)
  } finally {
    await rm(join(temp,'data'),{force:true})
    await rmdir(temp)
  }
  return part.text
}

export async function layoutHint(input,{cwd,scope,chatId,requestId,requestHash,target,skill,messages,onDelivery,report=()=>{}}) {
  const fallback = status => {
    report(status)
    return '\n【MOSS 本轮】未生成输入包（'+status+'），按原生格式返回完整响应，勿取旧包或发送回执。'
  }
  if (!input) return fallback('missing_payload')
  const identity=layoutIdentity(input,'generate',skill?.id,target)
  if (!cwd) return fallback('workspace_mismatch')
  const base=await realpath(resolve(cwd))
  // A present declaration always wins, including explicit opt-out and invalid versions.
  const config=await read(join(base,'moss_capabilities.json'))
  let direct=false
  if (config===undefined) {
    if (!skill.text?.includes('--bundle')) return fallback('unsupported')
  } else {
    let capability
    try {
      const declared=JSON.parse(config.replace(/^\uFEFF/,''))
      capability=declared?.layout_inputs
      direct=scope.clientId==='baibaohui' && skill?.id==='moss-layout-spec' && skill.text?.includes('MOSS 直交 v1')
        && declared?.layout_delivery?.enabled===true && declared.layout_delivery.version===1 && Boolean(onDelivery)
    }
    catch { return fallback('unsupported') }
    if (capability?.version!==1 || capability.enabled!==true) return fallback('unsupported')
  }
  if (!(await read(join(base,'moss_turn.py')))) return fallback('tool_missing')
  const matches=(role,content)=>messages.some(m=>m.role===role && m.text.includes(content))
  if (input.library.text && !matches('user',input.library.text)) return fallback('content_mismatch')
  if (!matches('user',input.source) || !messages.some(m=>m.text.includes(input.available))) return fallback('content_mismatch')
  const key=hash(JSON.stringify([scope.scopeKey,scope.clientId,scope.sourceChatId,chatId]))
  const root=await folder(base,'.moss')
  const atlas=await saveStatic(await folder(root,'atlas'),'atlas',input.atlas)
  if (!/^(portrait|landscape)\(/m.test(atlas) || !atlas.includes('；槽位 ')) invalid()
  const libraries=await folder(await folder(root,'library'),key)
  const library=await saveStatic(libraries,'library',input.library)
  if (!matches('user',library) || !messages.some(m=>m.role==='user' && m.text.includes(input.source) && m.text.includes(library))) return fallback('content_mismatch')
  const manifest=JSON.stringify({...identity,...(direct?{delivery:1,attempt:randomBytes(16).toString('hex')}:{}),scope:key,request:hash(JSON.stringify([requestId,requestHash,target]))})
  const id=hash(manifest)
  const files={'turn.json':JSON.stringify(input.turn),'source.txt':input.source,'available.txt':input.available,'manifest.json':manifest}
  const turns=await folder(root,'turns')
  const temp=await mkdtemp(join(turns,'.tmp-'))
  try {
    for (const [name,data] of Object.entries(files)) await writeFile(join(temp,name),data,{flag:'wx',mode:0o600})
    try { await rename(temp,join(turns,id)) }
    catch (e) { if (!['EEXIST','ENOTEMPTY','EPERM'].includes(e.code)) throw e }
    const dir=await folder(turns,id)
    for (const [name,data] of Object.entries(files)) if (await read(join(dir,name))!==data) invalid()
  } finally {
    for (const name of Object.keys(files)) await rm(join(temp,name),{force:true})
    try { await rmdir(temp) } catch (e) { if (e.code!=='ENOENT') throw e }
  }
  report('ready')
  const heading='\n【MOSS 本轮本地输入】turn:'+id
  if (!direct) return heading+'\n未启用直交，按原生格式返回完整响应，勿仅发送回执。'
  onDelivery({id,cwd:base})
  return heading+'\n【MOSS 直交 v1】将完整原生响应写入 .moss/turns/'+id+'/response.txt。'
    +'\n执行 python moss_turn.py check --bundle turn:'+id+' --publish --brief'
    +'\n修正必要问题后重查，成功只回复末行 MOSS_OK 回执，不回读或重写全文。'
}
