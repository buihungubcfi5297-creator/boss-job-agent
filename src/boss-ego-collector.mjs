#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JOB_CONFIG, PROJECT_ROOT } from './config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const RESULT_FILE = path.join(PROJECT_ROOT, 'data', 'collector-result.json');
const REQUEST_FILE = path.join(PROJECT_ROOT, 'data', 'collector-request.json');
const AGENT_FILE = path.join(ROOT, 'boss-agent.mjs');

function runAgent(command, args = [], env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [AGENT_FILE, command, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(String(chunk)));
    child.stderr.on('data', (chunk) => stderr.push(String(chunk)));
    child.on('error', (error) => resolve({ status: 'error', reason: 'collector_spawn_failed', action: String(error) }));
    child.on('close', (code) => {
      const text = stdout.join('').trim();
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({
          status: 'error',
          reason: 'collector_agent_output_invalid',
          exitCode: code,
          action: `${stderr.join('').trim()}\n${text}`.trim().slice(-2000),
        });
      }
    });
  });
}

function consumeRequest() {
  try {
    const request = JSON.parse(fs.readFileSync(REQUEST_FILE, 'utf8'));
    const keywords = [...new Set((request.keywords || []).map((item) => String(item).trim()).filter((item) => item && item.length <= 30))];
    fs.unlinkSync(REQUEST_FILE);
    return keywords.length ? { keywords, requestedAt: request.requestedAt || null } : null;
  } catch {
    return null;
  }
}

function save(result) {
  fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
  const temp = `${RESULT_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(result, null, 2)}\n`);
  fs.renameSync(temp, RESULT_FILE);
}

const startedAt = new Date().toISOString();
const request = consumeRequest();
const collectorEnv = request ? { ...process.env, BOSS_KEYWORDS: JSON.stringify(request.keywords) } : process.env;
const auth = await runAgent('auth', [], collectorEnv);
let result;

if (auth.status === 'ok') {
  const daily = await runAgent('daily', ['--max-per-query', '30', '--detail-max', '15'], collectorEnv);
  result = {
    version: 1,
    source: 'ego-lite-local-collector',
    query: request || { keywords: JOB_CONFIG.keywords, requestedAt: null },
    startedAt,
    completedAt: new Date().toISOString(),
    status: daily.status,
    auth,
    daily,
  };
} else if (auth.reason === 'login_required') {
  const login = await runAgent('login', [], collectorEnv);
  result = {
    version: 1,
    source: 'ego-lite-local-collector',
    query: request || { keywords: JOB_CONFIG.keywords, requestedAt: null },
    startedAt,
    completedAt: new Date().toISOString(),
    status: 'login_required',
    auth,
    login,
    action: '请在 Ego Lite 的 BOSS 页面登录后重新运行本机采集器。',
  };
} else {
  result = {
    version: 1,
    source: 'ego-lite-local-collector',
    query: request || { keywords: JOB_CONFIG.keywords, requestedAt: null },
    startedAt,
    completedAt: new Date().toISOString(),
    status: 'error',
    auth,
    action: auth.action || 'Ego Lite 本机采集器无法完成登录校验。',
  };
}

save(result);
console.log(JSON.stringify({ status: result.status, completedAt: result.completedAt, resultFile: RESULT_FILE }));
