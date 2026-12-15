import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// One Details per event: claimed sites show only the top right control from SiteBackBar.
describe('claimed site Details', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../ClaimedSite.jsx'), 'utf8')
  it('renders Details once, inside the back bar', () => {
    const uses = src.match(/<Details\s/g) || []
    expect(uses.length).toBe(1)
    expect(src).toMatch(/<SiteBackBar details=\{[^}]*<Details\s/)
  })
  it('does not pass a second Details into DesignedSite', () => {
    expect(src).not.toMatch(/detailsNode=/)
  })
})
