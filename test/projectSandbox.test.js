import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  getProjectPath,
  listFiles,
  readFile,
  resolveProjectPath,
  writeFile
} from '../server/fileManager.js';
import { buildTerminalEnv } from '../server/terminal.js';

// Unique project so parallel test files never collide; cleaned up after.
const PROJECT = `sandbox-test-${process.pid}`;
const projectDir = getProjectPath(PROJECT);
const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildora-outside-'));

test.before(() => {
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside');
  fs.symlinkSync(outsideDir, path.join(projectDir, 'escape-link'));
  fs.mkdirSync(path.join(projectDir, 'real'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'real', 'ok.txt'), 'inside');
  fs.symlinkSync(path.join(projectDir, 'real'), path.join(projectDir, 'inside-link'));
});

test.after(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

test('symlink escape is refused for read and write paths', () => {
  assert.throws(
    () => resolveProjectPath(PROJECT, 'escape-link/secret.txt'),
    /escapes the project directory/
  );
  assert.throws(
    () => resolveProjectPath(PROJECT, 'escape-link/new-file.txt'),
    /escapes the project directory/
  );
  assert.equal(fs.existsSync(path.join(outsideDir, 'new-file.txt')), false);
});

test('normal and in-project symlink paths still work', () => {
  const deep = resolveProjectPath(PROJECT, 'real/nested/deep.txt');
  writeFile(deep, 'hello');
  assert.equal(readFile(deep), 'hello');

  const viaLink = resolveProjectPath(PROJECT, 'inside-link/ok.txt');
  assert.equal(readFile(viaLink), 'inside');
});

test('listing never exposes files outside the project', () => {
  const paths = listFiles(projectDir, projectDir).map(entry => entry.path);
  assert.ok(paths.includes('real/ok.txt'));
  assert.ok(!paths.some(p => p.includes('secret.txt')), paths.join(','));
  assert.ok(!paths.includes('escape-link'), paths.join(','));
});

test('terminal env carries no server secrets', () => {
  const env = buildTerminalEnv({
    PATH: '/usr/bin',
    HOME: '/home/user',
    LANG: 'en_US.UTF-8',
    LC_TIME: 'C',
    AI_API_KEY: 'sk-secret',
    BUILDORA_ACCESS_TOKEN: 'token-secret',
    SOME_OTHER_SECRET: 'nope'
  });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.HOME, '/home/user');
  assert.equal(env.LC_TIME, 'C');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.AI_API_KEY, undefined);
  assert.equal(env.BUILDORA_ACCESS_TOKEN, undefined);
  assert.equal(env.SOME_OTHER_SECRET, undefined);
});

test('terminal env passthrough is explicit and cannot re-add reserved secrets', () => {
  const env = buildTerminalEnv({
    PATH: '/usr/bin',
    MY_TOOL_FLAG: '1',
    AI_API_KEY: 'sk-secret',
    BUILDORA_TERMINAL_ENV_PASSTHROUGH: 'MY_TOOL_FLAG, AI_API_KEY'
  });
  assert.equal(env.MY_TOOL_FLAG, '1');
  assert.equal(env.AI_API_KEY, undefined);
  assert.equal(env.BUILDORA_TERMINAL_ENV_PASSTHROUGH, undefined);
});
