#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOB_CONFIG, PROJECT_ROOT } from './config.mjs';

const PORT = Number(process.env.BOSS_CDP_PORT || 9223);
const HOST = `http://127.0.0.1:${PORT}`;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.BOSS_HISTORY_FILE || path.join(PROJECT_ROOT, 'data', 'history.json');
const DETAIL_CACHE_FILE = process.env.BOSS_DETAIL_CACHE_FILE || path.join(PROJECT_ROOT, 'data', 'detail-cache.json');
const DETAIL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_DETAIL_MAX = 8;
const KEYWORDS = JOB_CONFIG.keywords;
const BASE = 'https://www.zhipin.com/web/geek/jobs';
const LOGIN_URL = 'https://www.zhipin.com/';
const PR_EXCLUSION_PATTERN = /\b(?:KOL|KOC)\b|PR相关|PR工作|公关(?:传播|活动|维护|对接|资源|工作)?|(?:达人|博主|网红|主播)(?:合作|投放|对接|筛选|矩阵|资源|种草|邀约|维护)|媒介(?:合作|投放|对接|策略|资源)/i;
const AI_SHORT_DRAMA_PATTERN = /AIGC.{0,8}(?:短剧|漫剧)|AI.{0,8}(?:短剧|漫剧|编导)|(?:短剧|漫剧).{0,8}(?:AI|AIGC)/i;
const LIVE_RELATED_PATTERN = /直播|直播间|主播|带货|场控/g;
const FILTERS = JOB_CONFIG.platformFilters;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomBetween = (min, max) => Math.floor(min + Math.random() * (max - min + 1));
const sleepRandom = (min, max) => sleep(randomBetween(min, max));
const argValue = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.json();
}

function rpc(wsUrl) {
  const pending = new Map();
  let id = 0;
  let opened = false;
  const ws = new WebSocket(wsUrl);
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result);
  });
  return new Promise((resolve, reject) => {
    const fail = () => {
      const error = new Error('devtools_connection_closed');
      for (const waiter of pending.values()) waiter.reject(error);
      pending.clear();
      if (!opened) reject(error);
    };
    ws.addEventListener('error', fail);
    ws.addEventListener('close', fail);
    ws.addEventListener('open', () => {
      opened = true;
      resolve({
        send(method, params = {}) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('devtools_connection_closed'));
          }
          const requestId = ++id;
          ws.send(JSON.stringify({ id: requestId, method, params }));
          return new Promise((resolve, reject) => pending.set(requestId, { resolve, reject }));
        },
        close: () => ws.close(),
      });
    });
  });
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return result?.result?.value;
}

async function waitForPage(client, timeoutMs = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await evaluate(client, 'document.readyState');
    if (state === 'complete' || state === 'interactive') {
      await sleep(1200);
      return;
    }
    await sleep(300);
  }
  throw new Error('page_timeout');
}

async function waitForLocation(client, predicateExpression, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const matched = await evaluate(client, `(() => Boolean(${predicateExpression}))()`);
    if (matched) return true;
    await sleep(300);
  }
  return false;
}

async function waitForJobs(client, timeoutMs = 25000) {
  const started = Date.now();
  let page = null;
  while (Date.now() - started < timeoutMs) {
    page = await evaluate(client, listExtractor);
    // Ignore the single recommendation/header link that BOSS renders before the result list.
    if (page?.jobs?.length >= 2) return page;
    if (classifyFailure(page || {})) return page;
    await sleep(700);
  }
  return page || { jobs: [] };
}

const authExtractor = String.raw`(async () => {
  try {
    const response = await fetch('/wapi/zpuser/wap/getUserInfo.json', {
      credentials: 'include',
      cache: 'no-store'
    });
    const payload = await response.json();
    return {
      code: payload?.code ?? null,
      message: String(payload?.message || payload?.msg || '').trim()
    };
  } catch (error) {
    return { code: null, message: String(error?.message || error) };
  }
})()`;

const listExtractor = String.raw`(async () => {
  const glyphs = {'\uE031':'0','\uE032':'1','\uE033':'2','\uE034':'3','\uE035':'4','\uE036':'5','\uE037':'6','\uE038':'7','\uE039':'8','\uE03A':'9'};
  const clean = (s) => String(s || '').replace(/[\uE031-\uE03A]/g, c => glyphs[c] || c).replace(/\s+/g, ' ').trim();
  const anchors = [...document.querySelectorAll('a[href*="/job_detail/"]')];
  const jobs = anchors.map((a) => {
    const el = a.closest('li.job-card-box, .job-card-wrap, .job-card-wrapper, .card-area, .job-list-box li') || a.parentElement || a;
    const link = a ? new URL(a.getAttribute('href'), location.href).href : '';
    return {
      title: clean(a?.innerText || el.querySelector('.job-name, [class*="job-name"]')?.innerText),
      salary: clean(el.querySelector('.job-salary, [class*="salary"]')?.innerText),
      tags: clean(el.querySelector('.tag-list, [class*="tag-list"]')?.innerText),
      companyAndArea: clean(el.querySelector('.job-card-footer, [class*="job-card-footer"]')?.innerText),
      cardText: clean(el.innerText),
      link
    };
  }).filter(j => j.title && j.link);
  const body = clean(document.body?.innerText);
  const isVisible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
  };
  const loginNodes = [...document.querySelectorAll('.login-register, .sign-form, [class*="login-dialog"]')];
  let authCode = null;
  let authMessage = '';
  try {
    const response = await fetch('/wapi/zpuser/wap/getUserInfo.json', {
      credentials: 'include',
      cache: 'no-store'
    });
    const payload = await response.json();
    authCode = payload?.code ?? null;
    authMessage = clean(payload?.message || payload?.msg);
  } catch {}
  return {
    title: document.title,
    url: location.href,
    body: body.slice(0, 1800),
    jobs,
    diagnostics: {
      jobLinks: document.querySelectorAll('a[href*="/job_detail/"]').length,
      loginForm: loginNodes.some(isVisible),
      loginFormNodes: loginNodes.length,
      authCode,
      authMessage,
      emptyState: Boolean(document.querySelector('.job-list-empty, .empty-page, [class*="job-empty"]'))
    }
  };
})()`;

const detailExtractor = String.raw`(async () => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isVisible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
  };
  const selectors = ['.job-detail-container','.job-detail-box','.job-detail-body','.job-detail','[class*="job-detail"]'];
  let detail = '';
  for (const selector of selectors) {
    detail = [...document.querySelectorAll(selector)].map(n => clean(n.innerText)).find(t => t.length > 120 && /职位描述|职责|任职|要求|工作内容/.test(t)) || '';
    if (detail) break;
  }
  const body = clean(document.body?.innerText);
  let authCode = null;
  let authMessage = '';
  try {
    const response = await fetch('/wapi/zpuser/wap/getUserInfo.json', {
      credentials: 'include',
      cache: 'no-store'
    });
    const payload = await response.json();
    authCode = payload?.code ?? null;
    authMessage = clean(payload?.message || payload?.msg);
  } catch {}
  return {
    title: document.title,
    url: location.href,
    detail: detail.slice(0, 7000),
    bodySample: body.slice(0, 1200),
    diagnostics: {
      loginForm: [...document.querySelectorAll('.login-register, .sign-form, [class*="login-dialog"]')].some(isVisible),
      authCode,
      authMessage
    }
  };
})()`;

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { version: 1, recommended: {} }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function loadDetailCache() {
  try { return JSON.parse(fs.readFileSync(DETAIL_CACHE_FILE, 'utf8')); }
  catch { return { version: 1, jobs: {} }; }
}

function saveDetailCache(cache) {
  fs.mkdirSync(path.dirname(DETAIL_CACHE_FILE), { recursive: true });
  fs.writeFileSync(DETAIL_CACHE_FILE, `${JSON.stringify(cache, null, 2)}\n`);
}

function cachedDetail(cache, id) {
  const item = cache.jobs?.[id];
  if (!item?.detail || !item?.fetchedAt) return null;
  return Date.now() - Date.parse(item.fetchedAt) <= DETAIL_CACHE_TTL_MS ? item.detail : null;
}

function jobId(link) {
  return link.match(/job_detail\/([^.?/]+)/)?.[1] || link;
}

function salaryWithinRange(salary, min = 9) {
  const match = String(salary || '').match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*K/i);
  if (!match) return false;
  const low = Number(match[1]);
  return low >= min;
}

function searchUrl(keyword) {
  const params = new URLSearchParams({ ...FILTERS, query: keyword });
  return `${BASE}?${params}`;
}

function classifyFailure(page) {
  const text = `${page.title || ''} ${page.body || page.bodySample || ''}`;
  const url = page.url || '';
  if (/安全验证|验证码|访问异常|请完成验证/.test(text) || /security|verify|captcha/i.test(url)) return 'risk_control';
  if (
    page.diagnostics?.authCode === 7 ||
    page.diagnostics?.loginForm ||
    /\/login|sign-in/i.test(url) ||
    /扫码登录\s*手机号登录/.test(text)
  ) return 'login_required';
  if (/验证码|安全验证|访问异常|访问风险|风险控制|请完成验证/.test(text)) return 'risk_control';
  return null;
}

function emptyReason(page) {
  if (page?.diagnostics?.emptyState || /暂无相关职位|没有找到相关职位|换个关键词试试/.test(page?.body || '')) return 'no_matching_jobs';
  if (page?.diagnostics?.jobLinks > 0) return 'page_structure_changed';
  return 'jobs_not_loaded';
}

async function createTarget(url) {
  const response = await fetch(`${HOST}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`target_create_failed:${response.status}`);
  return response.json();
}

async function waitForTarget(match, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const target = await findBossTarget(match);
    if (target?.webSocketDebuggerUrl) return target;
    await sleep(300);
  }
  return null;
}

async function connectTarget(target) {
  const client = await rpc(target.webSocketDebuggerUrl);
  await client.send('Runtime.enable');
  await client.send('Page.enable');
  await client.send('Page.bringToFront');
  return client;
}

async function openSession() {
  let targets = [];
  try {
    targets = (await fetchJson(`${HOST}/json/list`)).filter((item) => item.type === 'page' && /zhipin\.com/.test(item.url || ''));
  } catch {}
  for (const target of targets) {
    try {
      const client = await connectTarget(target);
      const page = await evaluate(client, listExtractor);
      if (/\/web\/geek\/jobs/.test(target.url || '') && page?.jobs?.length >= 2) return { target, client };
      client.close();
    } catch {}
  }
  let target = targets[0];
  if (!target?.webSocketDebuggerUrl) target = await createTarget(LOGIN_URL);
  return { target, client: await connectTarget(target) };
}

async function replaceSession(session, url) {
  session.client?.close();
  const rebound = await waitForTarget((target) => (target.url || '').includes('zhipin.com'));
  session.target = rebound || await createTarget(url);
  session.client = await connectTarget(session.target);
}

async function navigateSession(session, url) {
  try {
    const navigation = await session.client.send('Page.navigate', { url });
    if (navigation?.errorText) throw new Error(navigation.errorText);
  } catch (error) {
    if (!/closed|navigated|target/i.test(String(error?.message || error))) throw error;
    // Chrome may replace the inspected target during navigation. Rebind once without closing the tab ourselves.
    await replaceSession(session, url);
  }
}

async function collectKeyword(session, keyword, maxPerQuery) {
  const url = searchUrl(keyword);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await navigateSession(session, url);
      const encodedKeyword = JSON.stringify(keyword);
      const arrived = await waitForLocation(
        session.client,
        `location.pathname === '/web/geek/jobs' && new URL(location.href).searchParams.get('query') === ${encodedKeyword}`,
        15000,
      );
      const page = arrived ? await waitForJobs(session.client) : await evaluate(session.client, listExtractor);
      const failure = classifyFailure(page);
      const expectedPage = arrived && page?.url?.includes('/web/geek/jobs') && new URL(page.url).searchParams.get('query') === keyword;
      const hasJobs = page.jobs?.length >= 2;
      if (failure || hasJobs || attempt === 2) {
        return { page, failure: failure || (hasJobs ? null : (expectedPage ? emptyReason(page) : 'navigation_mismatch')), attempt };
      }
      await replaceSession(session, url);
    } catch (error) {
      if (attempt === 2) {
        return {
          page: { jobs: [], title: '', url },
          failure: /closed|navigated/i.test(String(error?.message || error)) ? 'devtools_target_closed' : 'collection_failed',
          attempt
        };
      }
      await replaceSession(session, url);
    }
    await sleep(12000);
  }
}

async function collectDetail(session, job) {
  let lastFailure = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await navigateSession(session, job.link);
      const expectedId = JSON.stringify(job.id);
      const arrived = await waitForLocation(
        session.client,
        `location.pathname.includes('/job_detail/') && location.pathname.includes(${expectedId})`,
        15000,
      );
      if (!arrived) {
        lastFailure = { keyword: job.title, reason: 'detail_navigation_mismatch', attempts: attempt, expectedUrl: job.link, pageUrl: await evaluate(session.client, 'location.href') };
      } else {
        await waitForPage(session.client, 15000);
        await sleep(700);
        const page = await evaluate(session.client, detailExtractor);
        const failure = classifyFailure(page);
        if (failure) {
          lastFailure = { keyword: job.title, reason: failure, attempts: attempt, pageUrl: page.url };
          if (failure === 'login_required' || failure === 'risk_control') return { page: null, failure: lastFailure };
        } else if (jobId(page.url) === job.id) {
          return { page, failure: null };
        } else {
          lastFailure = { keyword: job.title, reason: 'detail_identity_mismatch', attempts: attempt, expectedUrl: job.link, pageUrl: page.url };
        }
      }
    } catch (error) {
      lastFailure = {
        keyword: job.title,
        reason: /closed|navigated/i.test(String(error?.message || error)) ? 'devtools_target_closed' : 'detail_collection_failed',
        attempts: attempt,
        expectedUrl: job.link
      };
      if (attempt === 1) await replaceSession(session, job.link);
    }
    if (attempt === 1) await sleepRandom(12000, 20000);
  }
  return { page: null, failure: lastFailure };
}

function priority(job) {
  const text = `${job.title} ${job.cardText}`;
  let score = 0;
  for (const word of ['内容运营','新媒体','小红书','抖音','公众号','内容策划','脚本','AI','AIGC','数据']) {
    if (text.includes(word)) score += 2;
  }
  for (const word of ['实习','应届','设计师','剪辑师','短剧导演','项目监制']) {
    if (text.includes(word)) score -= 3;
  }
  return score;
}

function hardExclusionReason(job) {
  const text = `${job.title || ''} ${job.cardText || ''} ${job.detail || ''}`;
  if (AI_SHORT_DRAMA_PATTERN.test(text)) return 'ai_short_drama';
  if (PR_EXCLUSION_PATTERN.test(text)) return 'pr_koc_kol';
  return (text.match(LIVE_RELATED_PATTERN) || []).length >= 2 ? 'live_streaming' : null;
}

async function daily() {
  const maxPerQuery = Number(argValue('--max-per-query', 30));
  const requestedDetailMax = Number(argValue('--detail-max', 15));
  const detailMax = Math.min(requestedDetailMax, SAFE_DETAIL_MAX);
  const authGate = await checkAuth();
  if (authGate.status !== 'ok') {
    return {
      ...authGate,
      action: '请先运行 login 打开 BOSS 登录页，登录成功并明确通知后再运行 daily。'
    };
  }
  let session;
  try {
    session = await openSession();
  } catch {
    return { status: 'error', reason: 'chrome_unavailable', action: 'BOSS 浏览器桥接未运行或页面目标不可用，请检查专用 Chrome。' };
  }
  const collected = [];
  const failures = [];
  let stoppedEarly = null;
  {
    for (let keywordIndex = 0; keywordIndex < KEYWORDS.length; keywordIndex++) {
      const keyword = KEYWORDS[keywordIndex];
      const { page, failure, attempt } = await collectKeyword(session, keyword, maxPerQuery);
      if (failure || !page.jobs?.length) {
        failures.push({
          keyword,
          reason: failure || emptyReason(page),
          attempts: attempt,
          pageTitle: page.title,
          pageUrl: page.url,
          diagnostics: page.diagnostics,
        });
        if (failure === 'risk_control' || failure === 'login_required') {
          stoppedEarly = failure;
          break;
        }
        continue;
      }
      for (const job of page.jobs.slice(0, maxPerQuery)) collected.push({ ...job, keyword });
      if (keywordIndex < KEYWORDS.length - 1) await sleepRandom(8000, 15000);
    }

    const unique = new Map();
    for (const job of collected) {
      const id = jobId(job.link);
      if (!unique.has(id)) unique.set(id, { ...job, id, matchedKeywords: [job.keyword] });
      else unique.get(id).matchedKeywords.push(job.keyword);
    }
    const conditionMatched = [...unique.values()].filter((job) => salaryWithinRange(job.salary));
    const state = loadState();
    const unseen = conditionMatched.filter((job) => !state.recommended[job.id]);
    const detailCache = loadDetailCache();
    detailCache.jobs ||= {};
    let detailCacheDirty = false;
    let detailCacheHits = 0;
    for (const job of unseen) {
      const detail = cachedDetail(detailCache, job.id);
      if (detail) {
        job.detail = detail;
        detailCacheHits++;
      }
    }
    const detailCandidates = unseen.filter((job) => !job.detail).sort((a, b) => priority(b) - priority(a)).slice(0, detailMax);
    for (let detailIndex = 0; !stoppedEarly && detailIndex < detailCandidates.length; detailIndex++) {
      const job = detailCandidates[detailIndex];
      if (detailIndex > 0) await sleepRandom(4000, 8000);
      const { page: detailPage, failure: detailFailure } = await collectDetail(session, job);
      if (!detailPage) {
        failures.push(detailFailure);
        if (detailFailure?.reason === 'login_required' || detailFailure?.reason === 'risk_control') {
          stoppedEarly = detailFailure.reason;
          break;
        }
        continue;
      }
      job.detail = detailPage.detail || detailPage.bodySample;
      detailCache.jobs[job.id] = { detail: job.detail, fetchedAt: new Date().toISOString(), link: job.link };
      detailCacheDirty = true;
    }
    if (detailCacheDirty) saveDetailCache(detailCache);
    const excludedJobs = unseen
      .map((job) => ({ job, reason: hardExclusionReason(job) }))
      .filter((item) => item.reason);
    const excludedIds = new Set(excludedJobs.map((item) => item.job.id));
    const eligibleUnseen = unseen.filter((job) => !excludedIds.has(job.id));
    session.client?.close();
    return {
      status: failures.length ? 'partial' : 'ok',
      checkedAt: new Date().toISOString(),
      filters: {
        ...JOB_CONFIG.displayFilters,
        keywords: KEYWORDS,
        raw: FILTERS,
      },
      collectedCount: collected.length,
      uniqueCount: unique.size,
      conditionMatchedCount: conditionMatched.length,
      conditionRejectedCount: unique.size - conditionMatched.length,
      newCount: eligibleUnseen.length,
      hardExcludedCount: excludedJobs.length,
      hardExcludedJobs: excludedJobs.map(({ job, reason }) => ({
        id: job.id,
        title: job.title,
        link: job.link,
        reason
      })),
      detailRequestedMax: requestedDetailMax,
      detailEffectiveMax: detailMax,
      detailCacheHits,
      stoppedEarly,
      failures,
      newJobs: eligibleUnseen,
    };
  }
}

async function findBossTarget() {
  let targets;
  try { targets = await fetchJson(`${HOST}/json/list`); }
  catch { return null; }
  const matcher = typeof arguments[0] === 'function' ? arguments[0] : null;
  return targets.find((item) => item.type === 'page' && /zhipin\.com/.test(item.url || '') && (!matcher || matcher(item))) ||
    targets.find((item) => item.type === 'page' && /zhipin\.com/.test(item.url || '')) ||
    targets.find((item) => item.type === 'page') ||
    null;
}

async function ensureBossTarget() {
  const existing = await findBossTarget();
  if (existing?.webSocketDebuggerUrl) return existing;
  try {
    const response = await fetch(`${HOST}/json/new?${encodeURIComponent(LOGIN_URL)}`, {
      method: 'PUT'
    });
    if (!response.ok) return null;
    const created = await response.json();
    await sleep(1000);
    return created?.webSocketDebuggerUrl ? created : findBossTarget();
  } catch {
    return null;
  }
}

async function prepareLogin() {
  const target = await ensureBossTarget();
  if (!target?.webSocketDebuggerUrl) {
    return {
      status: 'error',
      reason: 'chrome_unavailable',
      action: 'BOSS 浏览器桥接未运行。请按 README 的可选 Chrome 桥接说明完成配置。'
    };
  }
  const client = await rpc(target.webSocketDebuggerUrl);
  try {
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Page.bringToFront');
    const isLoginLanding = /^https:\/\/www\.zhipin\.com\/?(?:[?#].*)?$/.test(target.url || '');
    if (!isLoginLanding) {
      const navigation = await client.send('Page.navigate', { url: LOGIN_URL });
      if (navigation?.errorText) {
        return {
          status: 'error',
          reason: 'navigation_failed',
          action: `BOSS 登录页打开失败：${navigation.errorText}`
        };
      }
    }
    const arrived = await waitForLocation(
      client,
      `location.hostname === 'www.zhipin.com' && location.pathname === '/'`,
      15000
    );
    if (!arrived) {
      return {
        status: 'error',
        reason: 'navigation_mismatch',
        pageUrl: await evaluate(client, 'location.href'),
        action: 'BOSS 登录页未能打开，请检查专用窗口是否被验证页拦截。'
      };
    }
    await waitForPage(client, 15000);
    const auth = await evaluate(client, authExtractor);
    if (auth?.code !== 0) {
      await evaluate(client, String.raw`(() => {
        const visible = (el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 &&
            style.display !== 'none' && style.visibility !== 'hidden';
        };
        const node = [...document.querySelectorAll('a,button,div,span')]
          .find((el) => visible(el) && /^(登录\/注册|立即登录|登录)$/.test((el.innerText || '').trim()));
        if (node) node.click();
        return Boolean(node);
      })()`);
    }
    return {
      status: 'waiting_for_user',
      auth,
      pageUrl: await evaluate(client, 'location.href'),
      action: '请在已置前的 BOSS 专用窗口完成或确认登录，然后回复“已登录”。收到明确通知前不会搜索岗位。'
    };
  } finally {
    client.close();
  }
}

async function checkAuth() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const target = await findBossTarget();
    if (!target?.webSocketDebuggerUrl) {
      return {
        status: 'error',
        reason: 'chrome_unavailable',
        action: 'BOSS 浏览器桥接未运行。'
      };
    }
    const client = await rpc(target.webSocketDebuggerUrl);
    try {
      await client.send('Runtime.enable');
      await client.send('Page.bringToFront');
      await waitForPage(client, 10000);
      const auth = await evaluate(client, authExtractor);
      return auth?.code === 0
        ? { status: 'ok', auth, action: '登录已通过服务端校验，可以开始搜索。' }
        : { status: 'error', reason: 'login_required', auth, action: '登录尚未通过服务端校验，请在专用窗口重新登录。' };
    } catch (error) {
      if (!/navigated|closed|context/i.test(String(error?.message || error)) || attempt === 3) {
        return {
          status: 'error',
          reason: 'auth_check_failed',
          action: `登录校验失败：${error?.message || error}`
        };
      }
      await sleep(1000);
    } finally {
      client.close();
    }
  }
}

function mark() {
  const links = [];
  for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === '--link' && process.argv[i + 1]) links.push(process.argv[i + 1]);
  const state = loadState();
  const markedAt = new Date().toISOString();
  for (const link of links) state.recommended[jobId(link)] = { link, markedAt };
  saveState(state);
  return { status: 'ok', marked: links.length, markedAt };
}

async function openJob() {
  const link = argValue('--link');
  if (!link || !/^https:\/\/(?:www\.)?zhipin\.com\/job_detail\//.test(link)) {
    return { status: 'error', reason: 'invalid_job_link', action: '请提供有效的 BOSS 岗位详情链接。' };
  }
  let targets;
  try { targets = await fetchJson(`${HOST}/json/list`); }
  catch {
    return { status: 'error', reason: 'chrome_unavailable', action: 'BOSS 浏览器桥接未运行。请按 README 完成可选 Chrome 桥接后重试。' };
  }
  const target = targets.find((item) => item.type === 'page' && /zhipin\.com/.test(item.url || ''));
  if (!target?.webSocketDebuggerUrl) {
    return { status: 'error', reason: 'chrome_unavailable', action: 'BOSS 浏览器桥接未运行。请按 README 完成可选 Chrome 桥接后重试。' };
  }
  const client = await rpc(target.webSocketDebuggerUrl);
  try {
    await client.send('Page.enable');
    await client.send('Page.navigate', { url: link });
    const expectedId = JSON.stringify(jobId(link));
    const arrived = await waitForLocation(
      client,
      `location.pathname.includes('/job_detail/') && location.pathname.includes(${expectedId})`,
      15000,
    );
    const pageUrl = await evaluate(client, 'location.href');
    return arrived
      ? { status: 'ok', opened: link, pageUrl }
      : { status: 'error', reason: 'navigation_mismatch', expectedUrl: link, pageUrl };
  } finally {
    client.close();
  }
}

const command = process.argv[2];
// Ego Lite is the default browser backend; CDP remains an explicit fallback.
const useEgo = process.env.BOSS_BROWSER_BACKEND !== 'cdp' && command !== 'mark';
if (useEgo && ['login', 'auth', 'daily', 'open'].includes(command)) {
  try {
    const { runEgoCommand } = await import('./boss-ego-adapter.mjs');
    console.log(JSON.stringify(await runEgoCommand(command), null, 2));
  } catch (error) {
    console.log(JSON.stringify({
      status: 'error',
      reason: 'ego_browser_unavailable',
      action: `Ego Lite 浏览器桥接未就绪：${error?.message || error}\n请退出并重新打开 Ego Lite 后重试 login；登录阶段已自动重试一次。`
    }, null, 2));
    process.exitCode = 1;
  }
} else if (command === 'login') console.log(JSON.stringify(await prepareLogin(), null, 2));
else if (command === 'auth') console.log(JSON.stringify(await checkAuth(), null, 2));
else if (command === 'daily') console.log(JSON.stringify(await daily(), null, 2));
else if (command === 'mark') console.log(JSON.stringify(mark(), null, 2));
else if (command === 'open') console.log(JSON.stringify(await openJob(), null, 2));
else {
  console.error('Usage: node boss-agent.mjs login | auth | daily [--max-per-query 30] [--detail-max 15] | mark --link URL | open --link URL');
  process.exitCode = 1;
}
