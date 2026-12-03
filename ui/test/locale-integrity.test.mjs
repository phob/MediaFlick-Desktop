import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import enCatalog from "../src/locales/en.json" with { type: "json" }
import { extractPlaceholders } from "../src/lib/i18n/translate.ts"

const SRC_ROOT = path.resolve(import.meta.dirname, "..", "src")

function collectSourceFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full))
    } else if ((entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) && !entry.name.endsWith(".gen.ts")) {
      files.push(full)
    }
  }
  return files
}

test("en.json metadata, sorting, non-empty values, placeholders, and plural pairs are valid", () => {
  assert.equal(enCatalog._locale, "en")
  const keys = Object.keys(enCatalog)
  assert.equal(keys[0], "_locale")
  const contentKeys = keys.slice(1)
  const sortedKeys = [...contentKeys].sort()
  assert.deepEqual(contentKeys, sortedKeys, "en.json keys must stay sorted after _locale")

  const oneBases = new Set()
  const otherBases = new Set()

  for (const key of contentKeys) {
    const value = enCatalog[key]
    assert.equal(typeof value, "string", `${key} must be a string`)
    assert.ok(value.trim().length > 0, `${key} must not be empty or whitespace`)

    const { malformed } = extractPlaceholders(value)
    assert.equal(malformed, false, `${key} has malformed placeholders: ${value}`)
    const withoutPlaceholders = value.replace(/\{\{[A-Za-z0-9_]+\}\}/g, "")
    assert.ok(
      !withoutPlaceholders.includes("{") && !withoutPlaceholders.includes("}"),
      `${key} has stray braces: ${value}`,
    )

    if (key.endsWith("_one")) oneBases.add(key.slice(0, -4))
    if (key.endsWith("_other")) otherBases.add(key.slice(0, -6))
  }

  assert.deepEqual([...oneBases].sort(), [...otherBases].sort(), "_one and _other plural keys must match")
  for (const base of oneBases) {
    const onePlaceholders = extractPlaceholders(enCatalog[`${base}_one`]).placeholders
    const otherPlaceholders = extractPlaceholders(enCatalog[`${base}_other`]).placeholders
    assert.deepEqual(onePlaceholders, otherPlaceholders, `plural placeholders must match for ${base}`)
  }
})

test("every UI translation call references an existing key and en.json has no unused keys", () => {
  const files = collectSourceFiles(SRC_ROOT)
  const combinedSource = files.map((file) => readFileSync(file, "utf8")).join("\n")
  const catalogKeys = new Set(Object.keys(enCatalog).filter((key) => key !== "_locale"))

  const directCall = /\b(?:i18n\.)?t\(\s*"([^"]+)"/g
  const pluralCall = /\b(?:i18n\.)?tPlural\(\s*"([^"]+)"/g

  const missingDirect = []
  const missingPlural = []

  for (const file of files) {
    const source = readFileSync(file, "utf8")
    for (const match of source.matchAll(directCall)) {
      const key = match[1]
      if (!catalogKeys.has(key)) missingDirect.push(`${path.relative(SRC_ROOT, file)}: ${key}`)
    }
    for (const match of source.matchAll(pluralCall)) {
      const base = match[1]
      if (!catalogKeys.has(`${base}_one`) || !catalogKeys.has(`${base}_other`)) {
        missingPlural.push(`${path.relative(SRC_ROOT, file)}: ${base}`)
      }
    }
  }

  assert.deepEqual(missingDirect, [], "every t() call must reference a key in en.json")
  assert.deepEqual(missingPlural, [], "every tPlural() call must have _one and _other keys in en.json")

  const unused = []
  for (const key of catalogKeys) {
    if (combinedSource.includes(`"${key}"`)) continue
    if ((key.endsWith("_one") || key.endsWith("_other")) && combinedSource.includes(`"${key.replace(/_(?:one|other)$/, "")}"`)) {
      continue
    }
    unused.push(key)
  }
  assert.deepEqual(unused, [], "en.json must not contain unreferenced keys")
})
