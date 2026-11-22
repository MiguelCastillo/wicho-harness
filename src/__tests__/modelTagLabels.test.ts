import { describe, it, expect } from 'vitest'
import { modelCapabilities } from '../modelCapabilities'

const keys = (r: { tags?: string[]; id?: string }) => modelCapabilities(r).map(c => c.key)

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

import { modelCreated, modelLicense, modelPageUrl } from '../modelCapabilities'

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
