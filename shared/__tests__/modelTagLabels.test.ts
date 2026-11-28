import { describe, it, expect } from 'vitest'
import { modelCapabilities, detailLine, formatQuantizations, formatContext } from '../models/modelCapabilities'

const keys = (r: Parameters<typeof modelCapabilities>[0]) => modelCapabilities(r).map(c => c.key)

describe('modelCapabilities (labels from a search result\'s tags)', () => {
  it('labels a vision and moe model, in rule order', () => {
    expect(keys({ id: 'a/b', tags: ['moe', 'image-text-to-text', 'gguf'] })).toEqual(['vision', 'moe'])
  })
  it('matches tags case-insensitively (MTP)', () => {
    expect(keys({ id: 'a/b', tags: ['MTP'] })).toEqual(['mtp'])
  })
  it('returns an empty list when no tag matches', () => {
    expect(modelCapabilities({ id: 'a/b', tags: [] })).toEqual([])
    expect(modelCapabilities({ id: 'a/b' })).toEqual([])
  })
  it('ignores unknown tags and the model name', () => {
    expect(keys({ id: 'org/vision-moe-mtp', tags: ['conversational', 'license:apache-2.0'] })).toEqual([])
  })
  it('gives each entry a tooltip saying it may be incomplete', () => {
    for (const c of modelCapabilities({ tags: ['vision', 'moe', 'mtp'] })) expect(c.tooltip).toMatch(/incomplete/)
  })
})

import { modelCreated, modelLicense, modelPageUrl } from '../models/modelCapabilities'

describe('model facts for a search result', () => {
  it('links to the model page', () => {
    expect(modelPageUrl('unsloth/Qwen3.8-27B-GGUF')).toBe('https://huggingface.co/unsloth/Qwen3.8-27B-GGUF')
  })
  it('reads the license from its tag, or null when absent', () => {
    expect(modelLicense({ tags: ['gguf', 'license:apache-2.0'] })).toBe('apache-2.0')
    expect(modelLicense({ tags: ['gguf'] })).toBeNull()
    expect(modelLicense({ tags: [], license: 'mit' })).toBe('mit')
  })
  it('formats the created date as month and year, or null', () => {
    expect(modelCreated('2026-08-13T08:28:40.000Z', 'en-US')).toBe('Aug 2026')
    expect(modelCreated(undefined)).toBeNull()
    expect(modelCreated('nonsense')).toBeNull()
  })
})

describe('labels and line from the server\'s details', () => {
  it('adds DFlash, MTP, Vision from sidecars, in rule order', () => {
    expect(keys({ id: 'a/b', tags: [], details: { sidecars: ['mmproj', 'mtp', 'dflash'] } })).toEqual(['vision', 'mtp', 'dflash'])
  })
  it('adds Tools and Thinking only when true', () => {
    expect(keys({ id: 'a/b', details: { tools: true, thinking: true } })).toEqual(['tools', 'thinking'])
    expect(keys({ id: 'a/b', details: { tools: false, thinking: false } })).toEqual([])
  })
  it('does not repeat a label found by both tag and file', () => {
    expect(keys({ id: 'a/b', tags: ['mtp'], details: { sidecars: ['mtp'] } })).toEqual(['mtp'])
  })
  it('every tooltip says it may be incomplete', () => {
    const all = modelCapabilities({ tags: ['moe'], details: { sidecars: ['mmproj', 'mtp', 'dflash'], tools: true, thinking: true } })
    expect(all).toHaveLength(6)
    for (const c of all) expect(c.tooltip).toMatch(/incomplete/)
  })
  it('writes the line with context, parameters and quantizations', () => {
    expect(detailLine({ contextLength: 262144, parameters: '27B', quantizations: ['Q4_K_M', 'Q8_0'] }, 'en-US'))
      .toBe('context 262,144 tokens · 27B parameters · quantizations Q4_K_M, Q8_0')
  })
  it('leaves out missing fields and draws nothing when all are missing', () => {
    expect(detailLine({ parameters: '7B' })).toBe('7B parameters')
    expect(detailLine({})).toBeNull()
    expect(detailLine(undefined)).toBeNull()
    expect(formatContext(0)).toBeNull()
  })
  it('shortens many quantizations', () => {
    expect(formatQuantizations(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D +2 more')
    expect(formatQuantizations([])).toBeNull()
  })
})

import { installedDetails, formatParameters, formatBytes } from '../models/modelCapabilities'

describe('downloaded models: labels and line from the llama server\'s entry', () => {
  const loaded = installedDetails({
    inputs: ['text', 'image', 'video'],
    sidecars: ['mmproj', 'mtp', 'dflash'],
    size: 16_500_000_000,
    meta: { n_params: 27_000_000_000, size: 16_400_000_000 },
  })
  const unloaded = installedDetails({ inputs: ['text', 'image'], sidecars: ['mtp'], size: 16_500_000_000 })

  it('a loaded model gets Vision, Video, MTP, DFlash and its parameters and size', () => {
    expect(keys({ id: 'x', details: loaded })).toEqual(['vision', 'video', 'mtp', 'dflash'])
    expect(detailLine(loaded)).toBe('27B parameters · 16.5 GB on disk')
  })
  it('an unloaded model has no parameters, only what its entry lists', () => {
    expect(unloaded.parameters).toBeUndefined()
    expect(keys({ id: 'x', details: unloaded })).toEqual(['vision', 'mtp'])
    expect(detailLine(unloaded)).toBe('16.5 GB on disk')
  })
  it('a text-only model with nothing else draws nothing', () => {
    const d = installedDetails({ inputs: ['text'] })
    expect(keys({ id: 'x', details: d })).toEqual([])
    expect(detailLine(d)).toBeNull()
  })
  it('uses the loaded size when the entry has no file size', () => {
    expect(installedDetails({ meta: { size: 2_000_000_000 } }).sizeBytes).toBe(2_000_000_000)
  })
  it('formats counts and bytes, and nothing for unknown', () => {
    expect(formatParameters(7_600_000_000)).toBe('7.6B')
    expect(formatParameters(0)).toBeNull()
    expect(formatBytes(undefined)).toBeNull()
  })
})

import { mergeInstalledDetails, contextSummary } from '../models/modelCapabilities'

describe('mergeInstalledDetails (server entry plus Hugging Face)', () => {
  const hf = { parameters: '9B', quantizations: ['Q4_K_M', 'Q8_0'], contextLength: 262144, tools: true, thinking: true, sidecars: ['mmproj', 'mtp'] }

  it('fills an unloaded model from Hugging Face', () => {
    const m = mergeInstalledDetails({ sidecars: ['mmproj'], inputs: ['text', 'image'], sizeBytes: 5e9 }, hf, false)
    expect(m).toMatchObject({ parameters: '9B', quantizations: ['Q4_K_M', 'Q8_0'], contextLength: 262144, tools: true, thinking: true, sizeBytes: 5e9 })
  })

  it("lets the loaded model's own values win and adds no Tools/Thinking hints", () => {
    const m = mergeInstalledDetails({ parameters: '27B', contextLength: 131072 }, hf, true)
    expect(m.parameters).toBe('27B')
    expect(m.contextLength).toBe(131072)
    expect(m.tools).toBeUndefined()
    expect(m.thinking).toBeUndefined()
  })

  it('changes nothing without a Hugging Face entry', () => {
    const server = { sidecars: ['mmproj'], sizeBytes: 1 }
    expect(mergeInstalledDetails(server, undefined, false)).toEqual(server)
    expect(mergeInstalledDetails(undefined, undefined, false)).toEqual({})
  })

  it("never shows a sidecar Hugging Face names but the disk lacks", () => {
    const m = mergeInstalledDetails({ sidecars: [] }, hf, false)
    const keys = modelCapabilities({ id: 'a/b', details: m }).map(c => c.key)
    expect(keys).toEqual(['tools', 'thinking'])
  })

  it('writes the context next to the configured one', () => {
    expect(contextSummary(100000, 262144, 'en-US')).toBe('100,000 configured · 262,144 max')
    expect(contextSummary(undefined, 262144, 'en-US')).toBe('262,144 max')
    expect(contextSummary(100000, undefined)).toBeNull()
  })
})
