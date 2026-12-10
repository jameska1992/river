import { useEffect, useState } from 'react'
import { api } from '../api'

export interface RequestAvailability {
  radarr: boolean
  sonarr: boolean
  enabled: boolean
}

// The sidebar remounts on every page, so cache the availability answer per
// server — otherwise the Request / Calendar items would pop in after each
// navigation.
const cache = new Map<string, RequestAvailability>()

// Whether Radarr / Sonarr are configured on the current server. null until
// the first answer arrives (or while the server is unreachable), so callers
// can keep request-only UI hidden until it's confirmed available.
export function useRequestAvailability(): RequestAvailability | null {
  const base = api.apiBaseURL
  const [availability, setAvailability] = useState(() => cache.get(base) ?? null)
  useEffect(() => {
    if (cache.has(base)) return
    let alive = true
    api.getRequestAvailability()
      .then(a => {
        cache.set(base, a)
        if (alive) setAvailability(a)
      })
      // Hidden until confirmed available; don't cache so the next page retries.
      .catch(() => {})
    return () => { alive = false }
  }, [base])
  return availability
}
