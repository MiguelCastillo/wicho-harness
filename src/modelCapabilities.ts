// Best-effort labels for a model search result, read from the uploader's tags.
// Tags are supplied by whoever uploaded the model, so a missing tag proves
// nothing. Each rule is one entry in CAPABILITY_RULES; later layers (GGUF
// header reading, tools/context) can add rules here.

export interface Capability {
  key: string
  label: string
  tooltip: string
}

export interface CapabilityRule extends Capability {
  /** Lowercase tags that trigger this rule. */
  tags: string[]
}

const NOTE = "Taken from the uploader's tags, so it may be incomplete."

export const CAPABILITY_RULES: CapabilityRule[] = [
  { key: 'vision', label: 'Vision', tags: ['vision', 'multimodal', 'image-text-to-text'], tooltip: `Can read images. ${NOTE}` },
  { key: 'moe', label: 'MoE', tags: ['moe'], tooltip: `Mixture of experts: only part of the model runs for each token. ${NOTE}` },
  { key: 'mtp', label: 'MTP', tags: ['mtp'], tooltip: `Multi-token prediction, which can speed up generation. ${NOTE}` },
]

/** Labels for a search result, in rule order. The model name is never looked at. */
export function modelCapabilities(
  result: { tags?: string[]; id?: string },
  rules: CapabilityRule[] = CAPABILITY_RULES,
): Capability[] {
  const tags = new Set((result.tags ?? []).map(t => String(t).toLowerCase()))
  return rules
    .filter(r => r.tags.some(t => tags.has(t)))
    .map(({ key, label, tooltip }) => ({ key, label, tooltip }))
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
