#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JOB_CONFIG, PROJECT_ROOT } from './config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const TASK_STATE_FILE = path.join(DATA_DIR, 'ego-task.json');
const STATE_FILE = path.join(DATA_DIR, 'history.json');
const DETAIL_CACHE_FILE = path.join(DATA_DIR, 'detail-cache.json');
const DETAIL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TASK_NAME = JOB_CONFIG.taskName;
const HOST = JOB_CONFIG.host;
const DEFAULT_KEYWORDS = JOB_CONFIG.keywords;
function configuredKeywords() {
  try {
    const keywords = JSON.parse(process.env.BOSS_KEYWORDS || 'null');
    if (!Array.isArray(keywords)) return DEFAULT_KEYWORDS;
    const valid = [...new Set(keywords.map((item) => String(item).trim()).filter((item) => item && item.length <= 30))];
    return valid.length ? valid : DEFAULT_KEYWORDS;
  } catch {
    return DEFAULT_KEYWORDS;
  }
}
const KEYWORDS = configuredKeywords();
const FILTERS = JOB_CONFIG.platformFilters;
const PR_EXCLUSION_PATTERN = /\b(?:KOL|KOC)\b|PR相关|PR工作|公关(?:传播|活动|维护|对接|资源|工作)?|(?:达人|博主|网红|主播)(?:.{0,10})(?:合作|投放|对接|筛选|矩阵|资源|种草|邀约|维护|建立)|(?:合作|投放|对接|筛选|矩阵|资源|种草|邀约|维护|建立)(?:.{0,10})(?:达人|博主|网红|主播)|协助(?:.{0,10})(?:达人|博主|网红|主播)|媒介(?:合作|投放|对接|策略|资源)/i;
const AI_SHORT_DRAMA_PATTERN = /AIGC.{0,8}(?:短剧|漫剧)|AI.{0,8}(?:短剧|漫剧|编导)|(?:短剧|漫剧).{0,8}(?:AI|AIGC)/i;
const LIVE_RELATED_PATTERN = /直播|直播间|主播|带货|场控/g;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const argValue = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function taskId() {
  return readJson(TASK_STATE_FILE, {}).taskId || null;
}

function searchUrl(keyword) {
  return `${HOST}/web/geek/jobs?${new URLSearchParams({ ...FILTERS, query: keyword })}`;
}

export function egoScript(command) {
  const id = JSON.stringify(taskId());
  const name = JSON.stringify(TASK_NAME);
  const maxPerQuery = Number(argValue('--max-per-query', 30));
  const detailMax = Math.max(0, Math.min(Number(argValue('--detail-max', 15)), 15));
  const link = JSON.stringify(argValue('--link', ''));
  return `(async () => {
const taskId = ${id};
const task = await useOrCreateTaskSpace(taskId || ${name});
${command === 'auth' ? 'await takeOverTaskSpace(task.id);' : ''}
const emit = (value) => cliLog('BOSS_RESULT:' + JSON.stringify({ taskId: task.id, ...value }));
const auth = async () => {
  const payload = await js(String.raw\`(async () => {
    try {
      const response = await fetch('/wapi/zpuser/wap/getUserInfo.json', { credentials: 'include', cache: 'no-store' });
      const data = await response.json();
      return { code: data?.code ?? null, message: String(data?.message || data?.msg || '').trim() };
    } catch (error) { return { code: null, message: String(error?.message || error) }; }
  })()\`);
  return payload;
};
const authOutcome = (result, pageUrl) => {
  const evidence = { ...result, pageUrl };
  if (result?.code === 0) {
    return { status: 'ok', auth: evidence, action: '登录已通过服务端校验，可以开始搜索。' };
  }
  if (result?.code === 7) {
    return { status: 'error', reason: 'login_required', auth: evidence, action: 'BOSS 已明确要求重新登录，请在 Ego Lite 的 BOSS 页面完成登录。' };
  }
  return {
    status: 'error',
    reason: 'auth_check_failed',
    auth: evidence,
    action: '无法完成 BOSS 登录校验，未确认登录失效。请保持 Ego Lite 已打开、BOSS 页面可访问且网络稳定；下次采集会重试，无需重复登录。'
  };
};
const listPage = async () => await js(String.raw\`(async () => {
  const glyphs = {'\\uE031':'0','\\uE032':'1','\\uE033':'2','\\uE034':'3','\\uE035':'4','\\uE036':'5','\\uE037':'6','\\uE038':'7','\\uE039':'8','\\uE03A':'9'};
  const clean = (s) => String(s || '').replace(/[\\uE031-\\uE03A]/g, c => glyphs[c] || c).replace(/\\s+/g, ' ').trim();
  const anchors = [...document.querySelectorAll('a[href*="/job_detail/"]')];
  const jobs = anchors.map((a) => {
    const el = a.closest('li.job-card-box, .job-card-wrap, .job-card-wrapper, .card-area, .job-list-box li') || a.parentElement || a;
    return {
      title: clean(a.innerText || el.querySelector('.job-name, [class*="job-name"]')?.innerText),
      salary: clean(el.querySelector('.job-salary, [class*="salary"]')?.innerText),
      tags: clean(el.querySelector('.tag-list, [class*="tag-list"]')?.innerText),
      companyAndArea: clean(el.querySelector('.job-card-footer, [class*="job-card-footer"]')?.innerText),
      cardText: clean(el.innerText),
      link: new URL(a.getAttribute('href'), location.href).href
    };
  }).filter(j => j.title && j.link);
  const body = clean(document.body?.innerText);
  const pageAuth = await (async () => {
    try { const r = await fetch('/wapi/zpuser/wap/getUserInfo.json', { credentials: 'include', cache: 'no-store' }); const d = await r.json(); return { authCode: d?.code ?? null, authMessage: clean(d?.message || d?.msg) }; }
    catch { return { authCode: null, authMessage: '' }; }
  })();
  return { title: document.title, url: location.href, body: body.slice(0, 1800), jobs, diagnostics: { jobLinks: document.querySelectorAll('a[href*="/job_detail/"]').length, ...pageAuth } };
})()\`);
const detailPage = async () => await js(String.raw\`(async () => {
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const selectors = ['.job-detail-container','.job-detail-box','.job-detail-body','.job-detail','[class*="job-detail"]'];
  let detail = '';
  for (const selector of selectors) {
    detail = [...document.querySelectorAll(selector)].map(n => clean(n.innerText)).find(t => t.length > 120 && /职位描述|职责|任职|要求|工作内容/.test(t)) || '';
    if (detail) break;
  }
  const body = clean(document.body?.innerText);
  const pageAuth = await (async () => {
    try { const r = await fetch('/wapi/zpuser/wap/getUserInfo.json', { credentials: 'include', cache: 'no-store' }); const d = await r.json(); return { authCode: d?.code ?? null, authMessage: clean(d?.message || d?.msg) }; }
    catch { return { authCode: null, authMessage: '' }; }
  })();
  return { url: location.href, detail: detail || body.slice(0, 1200), ...pageAuth };
})()\`);
const classify = (page) => {
  const text = String(page?.title || '') + ' ' + String(page?.body || page?.detail || '');
  const url = String(page?.url || '');
  if (/安全验证|验证码|访问异常|访问风险|风险控制|请完成验证/.test(text) || /security|verify|captcha/i.test(url)) return 'risk_control';
  if (page?.diagnostics?.authCode === 7 || page?.authCode === 7 || /\\/login|sign-in/i.test(url)) return 'login_required';
  return null;
};
if (${JSON.stringify(command)} === 'login') {
  await openOrReuseTab(${JSON.stringify(HOST + '/web/user/')}, { wait: true, timeout: 30 });
  const info = await pageInfo();
  emit({ status: 'waiting_for_user', pageUrl: info.url, action: '请在 Ego Lite 的 BOSS 页面完成登录，然后回复“已登录”。' });
  await handOffTaskSpace(task.id);
} else if (${JSON.stringify(command)} === 'auth') {
  await ensureRealTab();
  const result = await auth();
  const info = await pageInfo();
  emit(authOutcome(result, info.url || null));
} else if (${JSON.stringify(command)} === 'open') {
  await ensureRealTab();
  await gotoAndWait(${link}, { timeout: 30, settle: 3 });
  const pageUrl = (await pageInfo()).url;
  emit({ status: 'ok', opened: ${link}, pageUrl });
  await handOffTaskSpace(task.id);
} else if (${JSON.stringify(command)} === 'daily') {
  const gate = await auth();
  if (gate.code !== 0) {
    const info = await pageInfo();
    emit(authOutcome(gate, info.url || null));
  } else {
    const collected = [], failures = [], details = {};
    for (const keyword of ${JSON.stringify(KEYWORDS)}) {
      const url = ${JSON.stringify(HOST + '/web/geek/jobs')};
      const params = new URLSearchParams(${JSON.stringify(FILTERS)});
      params.set('query', keyword);
      try {
        await gotoAndWait(url + '?' + params.toString(), { timeout: 30, settle: 4 });
        await wait(2);
        const page = await listPage();
        const failure = classify(page);
        const expected = page.url.includes('/web/geek/jobs') && new URL(page.url).searchParams.get('query') === keyword;
        if (failure || !expected || page.jobs.length < 2) {
          failures.push({ keyword, reason: failure || (!expected ? 'navigation_mismatch' : 'page_structure_changed'), pageTitle: page.title, pageUrl: page.url, diagnostics: page.diagnostics });
          if (failure === 'risk_control' || failure === 'login_required') break;
          continue;
        }
        collected.push(...page.jobs.slice(0, ${maxPerQuery}).map(job => ({ ...job, keyword })));
        await wait(8);
      } catch (error) {
        failures.push({ keyword, reason: 'ego_browser_error', message: String(error?.message || error) });
      }
    }
    const priority = (job) => { const text = job.title + ' ' + job.cardText; return ['内容运营','新媒体','小红书','抖音','公众号','内容策划','脚本','AI','数据'].reduce((n,w)=>n+(text.includes(w)?2:0),0) - ['实习','应届','设计师','剪辑师','短剧导演','项目监制'].reduce((n,w)=>n+(text.includes(w)?3:0),0); };
    const unique = new Map();
    for (const job of collected) { const id = job.link.match(/job_detail\\/([^.?/]+)/)?.[1] || job.link; if (!unique.has(id)) unique.set(id, { ...job, id, matchedKeywords: [job.keyword] }); else unique.get(id).matchedKeywords.push(job.keyword); }
    const detailCandidates = [...unique.values()].filter(j => /(\\d+(?:\\.\\d+)?)\\s*[-–—]\\s*(\\d+(?:\\.\\d+)?)\\s*K/i.test(j.salary)).sort((a,b)=>priority(b)-priority(a)).slice(0, ${detailMax});
    for (const job of detailCandidates) {
      try {
        await gotoAndWait(job.link, { timeout: 30, settle: 3 });
        const page = await detailPage();
        const failure = classify(page);
        if (failure) { failures.push({ keyword: job.title, reason: failure, pageUrl: page.url }); if (failure === 'risk_control' || failure === 'login_required') break; }
        else details[job.id] = page.detail;
      } catch (error) { failures.push({ keyword: job.title, reason: 'detail_collection_failed', message: String(error?.message || error) }); }
      await wait(4);
    }
    emit({ status: failures.length ? 'partial' : 'ok', collected, details, failures });
  }
}
})().catch((error) => { cliLog('BOSS_RESULT:' + JSON.stringify({ status: 'error', reason: 'ego_script_error', action: String(error?.stack || error) })); });
`;
}

async function runEgoScript(command) {
  // Ego Lite may still be starting when a scheduled run fires. Retry only login,
  // before any job collection can begin.
  const attempts = command === 'login' ? 2 : 1;
  let failure;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const output = [];
    child.stdout.on('data', (chunk) => output.push(String(chunk)));
    child.stderr.on('data', (chunk) => output.push(String(chunk)));
    child.stdin.end(egoScript(command));
    const code = await new Promise((resolve) => child.on('close', resolve));
    const text = output.join('');
    const line = text.split(/\r?\n/).reverse().find((item) => item.includes('BOSS_RESULT:'));
    if (line) return JSON.parse(line.slice(line.indexOf('BOSS_RESULT:') + 'BOSS_RESULT:'.length));
    failure = new Error(`ego_browser_failed:${code}:${text.slice(-1200)}`);
    if (attempt < attempts && /ego_cli bootstrap|connect/i.test(failure.message)) await sleep(1500);
    else break;
  }
  throw failure;
}

function salaryWithinRange(salary, min = 9) {
  const match = String(salary || '').match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*K/i);
  return Boolean(match && Number(match[1]) >= min);
}

function jobId(link) { return link.match(/job_detail\/([^.?/]+)/)?.[1] || link; }
function hardExclusionReason(job) {
  const text = `${job.title || ''} ${job.cardText || ''} ${job.detail || ''}`;
  if (AI_SHORT_DRAMA_PATTERN.test(text)) return 'ai_short_drama';
  if (PR_EXCLUSION_PATTERN.test(text)) return 'pr_koc_kol';
  return (text.match(LIVE_RELATED_PATTERN) || []).length >= 2 ? 'live_streaming' : null;
}
function priority(job) {
  const text = `${job.title || ''} ${job.cardText || ''}`;
  return ['内容运营','新媒体','小红书','抖音','公众号','内容策划','脚本','AI','数据'].reduce((n,w)=>n+(text.includes(w)?2:0),0) - ['实习','应届','设计师','剪辑师','短剧导演','项目监制'].reduce((n,w)=>n+(text.includes(w)?3:0),0);
}

function egoDaily(raw) {
  const state = readJson(STATE_FILE, { version: 1, recommended: {} });
  const cache = readJson(DETAIL_CACHE_FILE, { version: 1, jobs: {} });
  cache.jobs ||= {};
  const unique = new Map();
  for (const job of raw.collected || []) {
    const id = jobId(job.link);
    if (!unique.has(id)) unique.set(id, { ...job, id, matchedKeywords: [job.keyword] });
    else unique.get(id).matchedKeywords.push(job.keyword);
  }
  const conditionMatched = [...unique.values()].filter((job) => salaryWithinRange(job.salary));
  const unseen = conditionMatched.filter((job) => !state.recommended[job.id]);
  let detailCacheHits = 0;
  for (const job of unseen) {
    if (raw.details?.[job.id]) {
      job.detail = raw.details[job.id];
      cache.jobs[job.id] = { detail: job.detail, fetchedAt: new Date().toISOString(), link: job.link };
    } else {
      const cached = cache.jobs?.[job.id];
      if (cached?.detail && Date.now() - Date.parse(cached.fetchedAt) <= DETAIL_CACHE_TTL_MS) { job.detail = cached.detail; detailCacheHits++; }
    }
  }
  writeJson(DETAIL_CACHE_FILE, cache);
  const excludedJobs = unseen.map(job => ({ job, reason: hardExclusionReason(job) })).filter(x => x.reason);
  const excludedIds = new Set(excludedJobs.map(x => x.job.id));
  const newJobs = unseen.filter(job => !excludedIds.has(job.id));
  return { status: raw.status, taskId: raw.taskId, checkedAt: new Date().toISOString(), failures: raw.failures || [], filters: { ...JOB_CONFIG.displayFilters, keywords: KEYWORDS, raw: FILTERS }, collectedCount: raw.collected?.length || 0, uniqueCount: unique.size, conditionMatchedCount: conditionMatched.length, conditionRejectedCount: unique.size - conditionMatched.length, newCount: newJobs.length, hardExcludedCount: excludedJobs.length, hardExcludedJobs: excludedJobs.map(({job,reason})=>({id:job.id,title:job.title,link:job.link,reason})), detailRequestedMax: Number(argValue('--detail-max',15)), detailEffectiveMax: Math.max(0, Math.min(Number(argValue('--detail-max',15)),15)), detailCacheHits, newJobs };
}

export async function runEgoCommand(command) {
  if (command === 'daily') {
    const raw = await runEgoScript(command);
    if (raw.status === 'error') return raw;
    return egoDaily(raw);
  }
  const result = await runEgoScript(command);
  if (result.taskId) writeJson(TASK_STATE_FILE, { taskId: result.taskId, taskName: TASK_NAME, updatedAt: new Date().toISOString() });
  return result;
}
