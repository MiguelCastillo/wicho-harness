// Best-effort labels for a model search result, read from the uploader's tags.
// Tags are supplied by whoever uploaded the model, so a missing tag proves
// nothing. Each rule is one entry in CAPABILITY_RULES; later layers (GGUF
// header reading, tools/context) can add rules here.

export interface Capability {
  key: string
  label: string
  tooltip: string
}

/** The compact details the server builds for a search result (see backend/models/modelDetails.ts). */
export interface ModelDetails {
  sidecars?: string[]
  architecture?: string
  contextLength?: number
  parameters?: string
  quantizations?: string[]
  tools?: boolean
  thinking?: boolean
  /** Input kinds a downloaded model's server entry lists ("text", "image", "video"). */
  inputs?: string[]
  /** Size on disk in bytes, for a downloaded model. */
  sizeBytes?: number
}

export interface CapabilityRule extends Capability {
  /** Lowercase tags that trigger this rule. */
  tags: string[]
  /** Input kinds (from a downloaded model's server entry) that also trigger it. */
  inputs?: string[]
  /** Sidecar file kinds (from the repo's file names) that also trigger it. */
  sidecars?: string[]
  /** A true yes/no value in `details` that also triggers it. */
  flag?: 'tools' | 'thinking'
}

const NOTE = "Taken from the uploader's tags, so it may be incomplete."
const FILES = "Found from the file names in the repository, so it may be incomplete."
const SERVER = "For a downloaded model, this is what your llama server lists for it."
const TEMPLATE = "Found by reading the model's chat template, so it may be incomplete."

export const CAPABILITY_RULES: CapabilityRule[] = [
  { key: 'vision', label: 'Vision', tags: ['vision', 'multimodal', 'image-text-to-text'], sidecars: ['mmproj'], inputs: ['image'], tooltip: `Can read images. ${NOTE} ${FILES} ${SERVER}` },
  { key: 'video', label: 'Video', tags: [], inputs: ['video'], tooltip: `Can read video. ${SERVER}` },
  { key: 'moe', label: 'MoE', tags: ['moe'], tooltip: `Mixture of experts: only part of the model runs for each token. ${NOTE}` },
  { key: 'mtp', label: 'MTP', tags: ['mtp'], sidecars: ['mtp'], tooltip: `Multi-token prediction, which can speed up generation. ${NOTE} ${FILES}` },
  { key: 'dflash', label: 'DFlash', tags: ['dflash'], sidecars: ['dflash'], tooltip: `A small drafting model that can speed up generation. ${NOTE} ${FILES}` },
  { key: 'tools', label: 'Tools', tags: [], flag: 'tools', tooltip: `The chat template mentions tool calls. ${TEMPLATE}` },
  { key: 'thinking', label: 'Thinking', tags: [], flag: 'thinking', tooltip: `The chat template mentions a thinking mode. ${TEMPLATE}` },
]

/** Labels for a search result, in rule order. The model name is never looked at. */
export function modelCapabilities(
  result: { tags?: string[]; id?: string; details?: ModelDetails },
  rules: CapabilityRule[] = CAPABILITY_RULES,
): Capability[] {
  const tags = new Set((result.tags ?? []).map(t => String(t).toLowerCase()))
  const sidecars = new Set(result.details?.sidecars ?? [])
  const inputs = new Set(result.details?.inputs ?? [])
  return rules
    .filter(r =>
      r.tags.some(t => tags.has(t)) ||
      (r.inputs ?? []).some(k => inputs.has(k)) ||
      (r.sidecars ?? []).some(k => sidecars.has(k)) ||
      (r.flag !== undefined && result.details?.[r.flag] === true))
    .map(({ key, label, tooltip }) => ({ key, label, tooltip }))
}

/** "262,144 tokens", or null when unknown. */
export function formatContext(n?: number, locale?: string): string | null {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? `${n.toLocaleString(locale)} tokens` : null
}

/** "Q4_K_M, Q8_0 +3 more": the first few names, then how many are left; null when there are none. */
export function formatQuantizations(names?: string[], shown = 4): string | null {
  if (!names || names.length === 0) return null
  const head = names.slice(0, shown).join(', ')
  return names.length > shown ? `${head} +${names.length - shown} more` : head
}

/** "27B" from a parameter count, or null when unknown. */
export function formatParameters(n?: number): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const units: [number, string][] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']]
  for (const [size, letter] of units) {
    if (n >= size) return `${Number((n / size).toFixed(n / size >= 10 ? 0 : 1))}${letter}`
  }
  return String(n)
}

/** "16.5 GB" from bytes, or null when unknown. */
export function formatBytes(n?: number): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++ }
  return `${Number(v.toFixed(v >= 100 || i === 0 ? 0 : 1))} ${units[i]}`
}

/**
 * What a downloaded model's server entry says, as details. `meta` is only sent
 * for the loaded model, so parameters (and size, when the entry has no file
 * size) are left out for the others.
 */
export function installedDetails(entry: {
  inputs?: string[]
  sidecars?: string[]
  size?: number
  meta?: { n_params?: number; size?: number }
}): ModelDetails {
  const details: ModelDetails = {}
  if (entry.inputs?.length) details.inputs = entry.inputs
  if (entry.sidecars?.length) details.sidecars = entry.sidecars
  const parameters = formatParameters(entry.meta?.n_params)
  if (parameters) details.parameters = parameters
  const size = entry.size ?? entry.meta?.size
  if (typeof size === 'number' && size > 0) details.sizeBytes = size
  return details
}

/**
 * One downloaded model's details from the llama server (what is on disk and,
 * for the loaded model, what it reported) combined with what Hugging Face says
 * about its repository.
 *
 * The server wins for everything it says. Vision, Video, MTP and DFlash come
 * only from the server's own entry (sidecars and inputs), so a Hugging Face
 * claim about a file the disk doesn't have is never shown. Hugging Face fills
 * what the server can't say for an unloaded model: parameters, quantizations,
 * the model's maximum context, and the Tools and Thinking hints. A loaded
 * model gets no Tools/Thinking hints from here (its own answer is the one to
 * use). A missing Hugging Face entry changes nothing.
 */
export function mergeInstalledDetails(server: ModelDetails | undefined, hf: ModelDetails | undefined, loaded: boolean): ModelDetails {
  const out: ModelDetails = { ...(server ?? {}) }
  if (!hf) return out
  if (!out.parameters && hf.parameters) out.parameters = hf.parameters
  if (!out.contextLength && hf.contextLength) out.contextLength = hf.contextLength
  if (!out.quantizations?.length && hf.quantizations?.length) out.quantizations = hf.quantizations
  if (!loaded) {
    if (hf.tools === true) out.tools = true
    if (hf.thinking === true) out.thinking = true
  }
  return out
}

/** "100,000 configured · 262,144 max" for a downloaded model's context; null when neither is known. */
export function contextSummary(configured?: number, max?: number, locale?: string): string | null {
  const ok = (n?: number): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
  if (ok(configured) && ok(max)) return `${configured.toLocaleString(locale)} configured · ${max.toLocaleString(locale)} max`
  if (ok(max)) return `${max.toLocaleString(locale)} max`
  return null
}

/** The plain line under a result: context, parameters, quantizations, size. Missing fields are left out; null if none. */
export function detailLine(details?: ModelDetails, locale?: string): string | null {
  if (!details) return null
  const parts = [
    formatContext(details.contextLength, locale) && `context ${formatContext(details.contextLength, locale)}`,
    details.parameters && `${details.parameters} parameters`,
    formatQuantizations(details.quantizations) && `quantizations ${formatQuantizations(details.quantizations)}`,
    formatBytes(details.sizeBytes) && `${formatBytes(details.sizeBytes)} on disk`,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/** Page address of a model on Hugging Face (the id is "owner/repo"). */
export function modelPageUrl(id: string): string {
  return `https://huggingface.co/${id}`
}

/** The license from a "license:<name>" tag (Hugging Face sends no separate field), or null. */
export function modelLicense(result: { tags?: string[]; license?: string | null }): string | null {
  const tag = (result.tags ?? []).find(t => /^license:/i.test(t))
  const raw = result.license || (tag ? tag.slice('license:'.length) : '')
  return raw ? raw : null
}

/** "Aug 2026" for an ISO date, or null if there is none or it can't be read. */
export function modelCreated(createdAt?: string | null, locale?: string): string | null {
  if (!createdAt) return null
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

// Whether a Hugging Face search result is already on the server. `installedIds`
// is the server's model list, or null while it hasn't been loaded: then we
// don't know, so the answer is false (the normal Download button stays).
// A result with a quant ("repo:Q4_K_M") counts only on an exact match; one
// without a quant ("repo") counts when any quant of that repo is installed.
export function isDownloaded(resultId: string, installedIds: readonly string[] | null): boolean {
  if (!installedIds) return false;
  const want = resultId.toLowerCase();
  const repoOf = (id: string) => id.split(":")[0];
  if (want.includes(":")) return installedIds.some((id) => id.toLowerCase() === want);
  return installedIds.some((id) => repoOf(id.toLowerCase()) === want);
}
