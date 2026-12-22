// Only the fixed installed verifier can release the exact bytes it rechecked.
// No caller-supplied command, script path, file path, or raw assistant content.
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { upstreamError } from './errors.js'

const execute = promisify(execFile)
const home = homedir()
const python = process.platform === 'win32' ? join(home,'miniconda3','python.exe') : '/usr/bin/python3'
const verifier = join(home,'.dsh','skills','moss-layout-spec','scripts','moss_native.py')

export async function resolveLayoutAnswer(delivery,answer,cwd) {
  const receipt = answer.trim()
  if (!/^MOSS_OK:[a-f0-9]{16}$/.test(receipt) || !/^[a-f0-9]{64}$/.test(delivery.id)) {
    throw upstreamError('本轮缺少有效的 MOSS 成品回执，请重新校验后提交。','layout_receipt_invalid')
  }
  try {
    if (!cwd || await realpath(cwd)!==delivery.cwd || await realpath(verifier)!==verifier) throw Error()
    const {stdout}=await execute(python,['-I','-S','-B','-X','utf8',verifier,delivery.id,receipt],{
      cwd:delivery.cwd,windowsHide:true,timeout:15000,maxBuffer:2100000,encoding:'utf8',
    })
    if (!stdout.trim()) throw Error()
    return stdout
  } catch {
    throw upstreamError('MOSS 本轮成品复验失败。检查本机 Python、安装版校验器、工作区与回执，勿使用旧成品。','layout_delivery_failed')
  }
}
