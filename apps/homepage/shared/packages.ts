// scripts/build-demos.mjs loads this file with Node's type stripping, so it may only use erasable syntax and
// imports with explicit .ts extensions; scripts/check-seo.py parses it, so entries stay flat with single-quoted values.
export const packages = [
  { id: 'net', description: 'netDescription', demo: 'netplay', hint: 'netplayHint' },
  { id: 'lockstep', description: 'lockstepDescription', demo: 'lockstep', hint: 'lockstepHint' },
  { id: 'determinism', description: 'determinismDescription', demo: 'determinism' },
  { id: 'grid', description: 'gridDescription', demo: 'grid' },
  { id: 'three', description: 'threeDescription', demo: 'three' },
] as const

export const repository = 'https://github.com/baijunjie/pocketrts'
