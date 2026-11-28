#!/usr/bin/env node
/**
 * Public-hygiene gate for commits and added lines since upstream v1.13.2.
 *
 * Ensures zero private hostnames, Tailscale CGNAT addresses, internal ADR refs,
 * local filesystem roots, non-synthetic card IDs, or organization-specific
 * identifiers ever enter the public repository.
 *
 * Organization-specific tokens are matched via SHA-256 hex digests so the
 * gate itself never embeds confidential strings.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BASE_REF = process.env.HYGIENE_BASE_REF || 'v1.13.2'

// SHA-256 digests of lowercase organization-specific tokens (excluding generic dictionary words)
const BLOCKED_TOKEN_SHA256 = new Set([
  '7f454f487d0c3a02c9f79360c73f43eae07c82a5c1364922892de2376d1716bc',
  '6b9dc07ca32d0c9637b2978442bdb11e96e3329eea223f98ef1d91ea420aa0bf',
  '5cadf6e926b44b6f6ad0b5a061ec729dfbcfc066b00708cb662ed4d8065609c4',
  'a2c024cc1d084302e415bcb03f3808d77487821dea954f97ee766f909f6fff21',
  'e08c55c466d69677b2161d2bd91aae0536903e7ee3fa1d77a2626b0470d8d963',
  '4e8ff5bd7ff87fe64023989bffa734211cbe7e84488092fd621d5750e89b68c8',
  'fb6657023393c64e0af9ddeef4ca36bb5fcd7d9b7c46339d2392047b478f217e',
  '5ed259ec64f966c6f38635f83dee721d00a2f85581278cdd36ab70feca2d3b9f',
  'b196e3a127d5089bc8417173713b94151be79d6752e8042e175537591484d93b',
  '7f7d2e061b4394c913963abe66de0f513020973f2f76303fe14587cac2ecabd7',
  '4de1456cd3e4d4ed808f0848a3bbaeef7aa5a4839def1b99e3c938590695ea58',
  '216016a8050f7df7d7302341465e5746c918aeea1e49c8cab4708e5a2159f383',
  '773075bb10f009377698254d4bbdce7d96c31faa57225a70ca795936407320c0',
  '585d14ac23b8dac8cdca2af4f5651f5a9d28233d6d768061381971a1df79b3a6',
  'fad16d4ec9112e9d15215c88a747c6c80f5ed0faf0f0973b07ff716e75aa14f5',
  'ba71a45295c034bc3f25ef976e1b9d3729766d11d57ea2aeeb3105fd422eccd7',
  'cd6bd0d5fe6f666e1e619e6814bac3790765cd016395ec3484f4864f29fd0de8',
  '524c46e77845e9c136e53909ac0445504f7409b6893ac74a12bdaaa193454522'
])

// Synthetic / upstream test task IDs permitted in fixtures & upstream comments
const ALLOWED_TASK_IDS = new Set([
  't_64075faf',
  't_00000000',
  't_00000001',
  't_00000002',
  't_00000003',
  't_10000001',
  't_10000002',
  't_10000003',
  't_10000004',
  't_11223344',
  't_12345678',
  't_8d0f029e',
  't_abc12345',
  't_fb50c792',
  't_deadbeef',
  't_cafebabe'
])

const PATTERN_CHECKS = [
  { name: 'tailnet-domain', re: /\.ts\.net\b/i },
  { name: 'internal-adr-ref', re: /\bADR-\d{3,4}\b/ },
  { name: 'tailscale-cgnat-ip', re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/ },
  { name: 'windows-user-path', re: /[A-Za-z]:\\Users\\/i },
  { name: 'storage-root-path', re: /\bAI[-_]STORAGE\b/i },
  { name: 'srv-docker-path', re: /\/srv\/docker-data\b/i }
]

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function scanText(label, content, findings) {
  for (const { name, re } of PATTERN_CHECKS) {
    const m = re.exec(content)
    if (m) {
      findings.push(`${label}: matched ${name} (${m[0]})`)
    }
  }
  for (const m of content.matchAll(/\bt_[0-9a-f]{8}\b/gi)) {
    const id = m[0].toLowerCase()
    if (!ALLOWED_TASK_IDS.has(id)) {
      findings.push(`${label}: non-synthetic task id (${id})`)
    }
  }
  const tokens = content.toLowerCase().match(/[a-z0-9][a-z0-9._-]{1,62}/g) || []
  const seen = new Set()
  for (const tok of tokens) {
    if (seen.has(tok)) continue
    seen.add(tok)
    const parts = tok.includes('.') ? [tok, ...tok.split('.').filter(p => p.length >= 3)] : [tok]
    for (const cand of parts) {
      if (BLOCKED_TOKEN_SHA256.has(sha256(cand))) {
        findings.push(`${label}: matched blocked token digest (${sha256(cand).slice(0, 12)}…)`)
      }
    }
  }
}

const findings = []

// 1. Scan commit messages since BASE_REF
const logOut = git(['log', `${BASE_REF}..HEAD`, '--format=%H %B'])
if (logOut) {
  scanText(`commits(${BASE_REF}..HEAD)`, logOut, findings)
}

// 2. Scan added lines in git diff against BASE_REF (covers both committed & working tree changes)
const diffOut = git(['diff', '-U0', BASE_REF])
if (diffOut) {
  let currentFile = 'diff'
  const addedByFile = new Map()
  for (const line of diffOut.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice(6).trim()
      continue
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const prev = addedByFile.get(currentFile) || []
      prev.push(line.slice(1))
      addedByFile.set(currentFile, prev)
    }
  }
  for (const [file, lines] of addedByFile.entries()) {
    if (/\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?)$/i.test(file)) continue
    scanText(`${file} (+lines)`, lines.join('\n'), findings)
  }
}

// 3. Scan non-ignored untracked files
const untrackedFiles = git(['ls-files', '--others', '--exclude-standard'])
  .split('\n')
  .filter(Boolean)
  .filter(rel => !/\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?)$/i.test(rel))

for (const rel of untrackedFiles) {
  const full = join(ROOT, rel)
  if (!existsSync(full) || !statSync(full).isFile()) continue
  scanText(rel, readFileSync(full, 'utf8'), findings)
}

if (findings.length > 0) {
  console.error('Public hygiene check FAILED:')
  for (const f of findings) console.error('  - ' + f)
  process.exit(1)
}

console.log(`Public hygiene OK (diff against ${BASE_REF} + ${untrackedFiles.length} untracked file(s) clean)`)
