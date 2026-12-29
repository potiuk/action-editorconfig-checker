import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ExecOutput } from '@actions/exec'
import {
  FIRST_ATTESTED_VERSION,
  VerificationError,
  classifyGhFailure,
  explainUnverifiable,
  isMissingExecutable,
  verifyFile,
} from './attestation.ts'
import type { ExecFunction, VerifyAssetOptions } from './attestation.ts'

test('classifyGhFailure separates unverifiable from failed', () => {
  const cases: [string, string][] = [
    ['unknown command "verify-asset" for "gh release"', 'gh-unavailable'],
    [
      'no attestations found for tag v3.8.0 (sha1:6fa6539948897d1dceee75b6680d7e9688b5c9e9)',
      'no-attestation',
    ],
    ['release not found', 'failed'],
    ['attestation for v4.0.1 does not contain subject sha256:abc', 'failed'],
    ['HTTP 401: Bad credentials', 'failed'],
    ['', 'failed'],
  ]
  for (const [stderr, expected] of cases) {
    assert.equal(classifyGhFailure(stderr), expected, stderr)
  }
})

test('explainUnverifiable names the remedy for each reason', () => {
  assert.match(explainUnverifiable('gh-unavailable', 'v4.0.1'), /GitHub CLI/)
  assert.match(explainUnverifiable('no-attestation', 'v3.7.0'), /v3\.7\.0/)
  assert.match(
    explainUnverifiable('no-attestation', 'v3.7.0'),
    new RegExp(FIRST_ATTESTED_VERSION.replace('.', '\\.')),
  )
})

test('isMissingExecutable recognises a missing gh, not other errors', () => {
  const enoent: NodeJS.ErrnoException = new Error('spawn gh ENOENT')
  enoent.code = 'ENOENT'
  assert.equal(isMissingExecutable(enoent), true)
  assert.equal(isMissingExecutable(new Error('Unable to locate executable file: gh')), true)
  assert.equal(isMissingExecutable(new Error('HTTP 500')), false)
  assert.equal(isMissingExecutable('not an error'), false)
  assert.equal(isMissingExecutable(undefined), false)
})

function mockExec(output: Partial<ExecOutput>): ExecFunction {
  return async () => ({ exitCode: 0, stdout: '', stderr: '', ...output })
}

const OPTIONS: VerifyAssetOptions = {
  tag: 'v4.0.1',
  archivePath: '/tmp/archive.tar.gz',
  repository: 'editorconfig-checker/editorconfig-checker',
  githubToken: 'token',
  allowUnverified: false,
}

test('verifyFile reports why a release cannot be verified', async (t) => {
  const cases: [name: string, stderr: string, reason: string][] = [
    ['unattested tag', 'no attestations found for tag v3.8.0 (sha1:6fa65399)', 'no-attestation'],
    ['gh too old', 'unknown command "verify-asset" for "gh release"', 'gh-unavailable'],
  ]
  for (const [name, stderr, reason] of cases) {
    await t.test(name, async () => {
      assert.equal(await verifyFile(OPTIONS, mockExec({ exitCode: 1, stderr })), reason)
    })
  }

  await t.test('gh missing', async () => {
    const exec: ExecFunction = async () => {
      throw new Error('Unable to locate executable file: gh')
    }
    assert.equal(await verifyFile(OPTIONS, exec), 'gh-unavailable')
  })
})

test('verifyFile rejects when verification ran and failed', async (t) => {
  const cases: [name: string, stderr: string][] = [
    ['tampered archive', 'attestation for v4.0.1 does not contain subject sha256:34a6251a'],
    ['bad tag', 'release not found'],
  ]
  for (const [name, stderr] of cases) {
    await t.test(name, async () => {
      await assert.rejects(verifyFile(OPTIONS, mockExec({ exitCode: 1, stderr })), (error) => {
        assert.ok(error instanceof VerificationError)
        assert.ok(error.message.includes(stderr), error.message)
        return true
      })
    })
  }
})

test('verifyFile resolves when gh accepts the archive', async () => {
  const calls: [string, string[] | undefined][] = []
  const exec: ExecFunction = async (commandLine, args) => {
    calls.push([commandLine, args])
    return { exitCode: 0, stdout: 'verified', stderr: '' }
  }
  assert.equal(await verifyFile(OPTIONS, exec), 'verified')
  assert.deepEqual(calls, [
    [
      'gh',
      ['release', 'verify-asset', OPTIONS.tag, OPTIONS.archivePath, '--repo', OPTIONS.repository],
    ],
  ])
})
