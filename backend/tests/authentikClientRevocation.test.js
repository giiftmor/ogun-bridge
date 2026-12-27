import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { authentikClient } from '../src/services/authentikClient.js'

let spy

function listingEndpointCalls() {
  return spy.mock.calls.filter(([endpoint, options = {}]) => options.method !== 'DELETE')
}

function deleteCalls() {
  return spy.mock.calls.filter(([endpoint, options = {}]) => options.method === 'DELETE')
}

beforeEach(() => {
  spy = vi.spyOn(authentikClient, 'request')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('revokeUserSessions', () => {
  it('pages through the full listing and deletes only after every page is collected', async () => {
    spy.mockImplementation(async (endpoint, options = {}) => {
      if (options.method === 'DELETE') return { success: true }
      if (endpoint.includes('page=2')) {
        return { results: [{ uuid: 'c' }], next: null }
      }
      return {
        results: [{ uuid: 'a' }, { uuid: 'b' }],
        next: '/api/v3/core/authenticated_sessions/?user=9&page=2',
      }
    })

    const r = await authentikClient.revokeUserSessions(9)

    expect(r).toEqual({ revoked: 3, failed: 0 })
    expect(listingEndpointCalls()).toHaveLength(2)
    const deletes = deleteCalls().map(([endpoint]) => endpoint)
    expect(deletes).toEqual([
      '/api/v3/core/authenticated_sessions/a/',
      '/api/v3/core/authenticated_sessions/b/',
      '/api/v3/core/authenticated_sessions/c/',
    ])

    // Every listing happens before the first delete — deleting while paging
    // would shift subsequent pages.
    const order = spy.mock.calls.map(([endpoint, options = {}]) =>
      options.method === 'DELETE' ? 'DELETE' : 'LIST')
    expect(order).toEqual(['LIST', 'LIST', 'DELETE', 'DELETE', 'DELETE'])
  })

  it('tolerates a bare array response', async () => {
    spy.mockImplementation(async (endpoint, options = {}) => {
      if (options.method === 'DELETE') return { success: true }
      return [{ uuid: 'x' }]
    })

    const r = await authentikClient.revokeUserSessions(9)
    expect(r).toEqual({ revoked: 1, failed: 0 })
    expect(listingEndpointCalls()).toHaveLength(1)
  })

  it('continues past a failed delete and reports revoked/failed counts', async () => {
    spy.mockImplementation(async (endpoint, options = {}) => {
      if (options.method === 'DELETE') {
        if (endpoint.includes('/b/')) throw new Error('Authentik API error: 404')
        return { success: true }
      }
      return { results: [{ uuid: 'a' }, { uuid: 'b' }, { uuid: 'c' }], next: null }
    })

    const r = await authentikClient.revokeUserSessions(9)

    expect(r).toEqual({ revoked: 2, failed: 1 })
    expect(deleteCalls()).toHaveLength(3)
  })

  it('lets a listing failure propagate', async () => {
    spy.mockRejectedValueOnce(new Error('listing down'))

    await expect(authentikClient.revokeUserSessions(9)).rejects.toThrow('listing down')
    expect(deleteCalls()).toHaveLength(0)
  })
})
