/** Shared defaults that would otherwise drift between host, panel and scripts. */
export const MIN_TIMEOUT_MS = 5_000
export const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000
export const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 60 * 1000
export const TOOL_POLICIES = Object.freeze({ auto: '自动识别', native: '仅使用 DSH 工具', external: '仅使用插件提供的工具' })
export const DEFAULT_PORT = 43121
export const DEFAULT_INPUT_CLEANUP_TAGS = Object.freeze(['bbi_image'])
export const SYSTEM_SNAPSHOT_MODES = Object.freeze(['native', 'filled', 'empty'])
