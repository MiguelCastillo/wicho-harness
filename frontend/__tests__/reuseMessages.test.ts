import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../../shared/types/index';
import { reuseMessages, sameValue } from '../state/reuseMessages'

// What the server's copy looks like after parsing: the same words, new objects.
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

const list = (): ChatMessage[] => [
  { role: 'user', content: 'hello' },
  { role: 'assistant', content: 'hi', toolCalls: [{ id: 'a', name: 'read_file', arguments: '{"path":"x"}' }] } as ChatMessage,
  { role: 'tool', content: 'file text', toolCallId: 'a' } as ChatMessage,
]

describe('sameValue', () => {
  it('compares content, not identity', () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false)
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false)
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false)
  })

  it('treats an undefined key as missing', () => {
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(true)
    expect(sameValue({ a: 1, b: undefined }, { a: 1, c: 2 })).toBe(false)
  })
})

describe('reuseMessages', () => {
  it('keeps the old list itself when nothing changed', () => {
    const old = list()
    expect(reuseMessages(old, copy(old))).toBe(old)
  })

  it('keeps the old objects for unchanged messages and takes the changed one', () => {
    const old = list()
    const next = copy(old)
    next[1].content = 'hi there'
    const out = reuseMessages(old, next)
    expect(out).not.toBe(old)
    expect(out[0]).toBe(old[0])
    expect(out[1]).toBe(next[1])
    expect(out[2]).toBe(old[2])
  })

  it('takes a message that was added, and keeps the rest', () => {
    const old = list()
    const next = [...copy(old), { role: 'user', content: 'more' } as ChatMessage]
    const out = reuseMessages(old, next)
    expect(out).toHaveLength(4)
    expect(out.slice(0, 3).every((m, i) => m === old[i])).toBe(true)
    expect(out[3]).toBe(next[3])
  })

  it('does not hand back the old list when the new one is shorter', () => {
    const old = list()
    const out = reuseMessages(old, copy(old).slice(0, 2))
    expect(out).toHaveLength(2)
    expect(out).not.toBe(old)
    expect(out[0]).toBe(old[0])
  })

  it('never changes either list', () => {
    const old = list()
    const next = copy(old)
    next[0].content = 'changed'
    const oldBefore = JSON.stringify(old)
    const nextBefore = JSON.stringify(next)
    reuseMessages(old, next)
    expect(JSON.stringify(old)).toBe(oldBefore)
    expect(JSON.stringify(next)).toBe(nextBefore)
  })
})
