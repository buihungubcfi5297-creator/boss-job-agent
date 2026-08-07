#!/usr/bin/env node

const PORT = Number(process.env.BOSS_CDP_PORT || 9223);
const HOST = `http://127.0.0.1:${PORT}`;
const DEFAULT_URL =
  'https://www.zhipin.com/web/geek/jobs?city=101210100&salary=405&scale=303,304,305,306&stage=801,803,804,805,806,807,808&query=%E6%96%B0%E5%AA%92%E4%BD%93%E8%BF%90%E8%90%A5';

function usage() {
  console.log(`Usage:
  node BOSS岗位分析工具/boss-cdp.mjs doctor
  node BOSS岗位分析工具/boss-cdp.mjs diag
  node BOSS岗位分析工具/boss-cdp.mjs collect [--max 20]
  node BOSS岗位分析工具/boss-cdp.mjs scrape [--max 20]
  node BOSS岗位分析工具/boss-cdp.mjs details [--max 20]

Expected Chrome launch:
  First install the persistent bridge once:
  zsh BOSS岗位分析工具/install-boss-browser-bridge.sh

  Temporary fallback:
  /Applications/Google\\ Chrome.app/Contents/MacOS/Google\\ Chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=${PORT} --user-data-dir="$HOME/Library/Application Support/BossCodexChrome" --no-first-run --new-window "${DEFAULT_URL}"
`);
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}: ${url}`);
  }
  return res.json();
}

async function targets() {
  return fetchJson(`${HOST}/json/list`);
}

async function findBossTarget() {
  const list = await targets();
  return list.find((t) => t.type === 'page' && /zhipin\.com/.test(t.url || '')) ||
    list.find((t) => t.type === 'page');
}

function wsRpc(wsUrl) {
  let nextId = 1;
  const pending = new Map();
  const ws = new WebSocket(wsUrl);

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  });

  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
        },
        close() {
          ws.close();
        },
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function evaluate(client, expression, timeoutMs = 15000) {
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`evaluate timeout after ${timeoutMs}ms`)), timeoutMs)
  );
  return Promise.race([
    client.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: timeoutMs,
    }),
    timeout,
  ]);
}

const extractorSource = String.raw`
(() => {
  const salaryGlyphs = {
    '\uE031': '0',
    '\uE032': '1',
    '\uE033': '2',
    '\uE034': '3',
    '\uE035': '4',
    '\uE036': '5',
    '\uE037': '6',
    '\uE038': '7',
    '\uE039': '8',
    '\uE03A': '9'
  };
  const decode = (s) => String(s || '').replace(/[\uE031-\uE03A]/g, (ch) => salaryGlyphs[ch] || ch);
  const clean = (s) => decode(s).replace(/\s+/g, ' ').trim();
  const abs = (href) => {
    try { return new URL(href, location.href).href; } catch { return href || ''; }
  };
  const selectors = [
    '.job-card-wrap',
    'li.job-card-box',
    '.card-area',
    '.job-card-wrapper',
    '.job-card-body',
    '.job-list-box li',
    '[class*="job-card"]',
    '[class*="jobCard"]'
  ];
  let cardNodes = [];
  for (const sel of selectors) {
    const nodes = Array.from(document.querySelectorAll(sel));
    const good = nodes.filter((el) => /K|薪|经验|学历|运营|内容|媒体|杭州|北京|上海/.test(clean(el.innerText || el.textContent)));
    if (good.length > cardNodes.length) cardNodes = good;
  }
  const cards = cardNodes.slice(0, 40).map((el, index) => {
    const link = el.querySelector('a[href*="/job_detail/"], a.job-name[href], a[href]') || el.closest('a[href]');
    const text = clean(el.innerText || el.textContent);
    const lines = text.split(/(?=\d{1,2}-\d{1,2}K|\d{1,2}K|\[|经验|学历|杭州|北京|上海)/).map(clean).filter(Boolean);
    return {
      index,
      text,
      lines,
      href: link ? abs(link.getAttribute('href')) : '',
      visible: (() => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
      })(),
    };
  });

  const detailSelectors = [
    '.job-detail',
    '.job-detail-section',
    '.job-detail-body',
    '.detail-content',
    '.job-detail-op',
    '.job-detail-info',
    '.job-detail-container',
    '.job-detail-box',
    '.job-sec-text',
    '[class*="job-detail"]',
    '[class*="jobDetail"]'
  ];
  const details = [];
  for (const sel of detailSelectors) {
    for (const el of Array.from(document.querySelectorAll(sel)).slice(0, 5)) {
      const text = clean(el.innerText || el.textContent);
      if (text.length > 50) details.push({ selector: sel, text: text.slice(0, 5000) });
    }
  }

  const body = clean(document.body ? document.body.innerText : '');
  return {
    title: document.title,
    url: location.href,
    readyState: document.readyState,
    cardCount: cards.length,
    cards,
    details,
    bodySample: body.slice(0, 2000),
  };
})()
`;

async function doctor() {
  try {
    const version = await fetchJson(`${HOST}/json/version`);
    const list = await targets();
    const boss = list.filter((t) => /zhipin\.com/.test(t.url || ''));
    console.log(JSON.stringify({ ok: true, version, pages: list.length, boss }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({
      ok: false,
      error: error.message,
      next: `Open dedicated Chrome with --remote-debugging-port=${PORT}, then log in to BOSS.`,
    }, null, 2));
    process.exitCode = 1;
  }
}

async function collect() {
  const maxArgIndex = process.argv.indexOf('--max');
  const max = maxArgIndex >= 0 ? Number(process.argv[maxArgIndex + 1]) || 20 : 20;
  const target = await findBossTarget();
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error(`No Chrome page found at ${HOST}. Run doctor first.`);
  }
  const client = await wsRpc(target.webSocketDebuggerUrl);
  try {
    await client.send('Runtime.enable');
    const result = await evaluate(client, extractorSource, 15000);
    const value = result?.result?.value || {};
    value.cards = (value.cards || []).slice(0, max);
    console.log(JSON.stringify(value, null, 2));
  } finally {
    client.close();
  }
}

function scrapeSource(max) {
  return String.raw`
(async () => {
  const salaryGlyphs = {
    '\uE031': '0',
    '\uE032': '1',
    '\uE033': '2',
    '\uE034': '3',
    '\uE035': '4',
    '\uE036': '5',
    '\uE037': '6',
    '\uE038': '7',
    '\uE039': '8',
    '\uE03A': '9'
  };
  const decode = (s) => String(s || '').replace(/[\uE031-\uE03A]/g, (ch) => salaryGlyphs[ch] || ch);
  const clean = (s) => decode(s).replace(/\s+/g, ' ').trim();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const abs = (href) => {
    try { return new URL(href, location.href).href; } catch { return href || ''; }
  };
  const readCards = () => {
    const primary = Array.from(document.querySelectorAll('li.job-card-box'));
    const fallback = Array.from(document.querySelectorAll('.job-card-wrap, .card-area'));
    const nodes = primary.length ? primary : fallback;
    const seen = new Set();
    return nodes.map((el) => {
      const link = el.querySelector('a.job-name[href], a[href*="/job_detail/"]');
      const href = link ? abs(link.getAttribute('href')) : '';
      const title = clean(el.querySelector('.job-name')?.innerText || link?.innerText || '');
      const salary = clean(el.querySelector('.job-salary')?.innerText || '');
      const tags = clean(el.querySelector('.tag-list')?.innerText || '');
      const footer = clean(el.querySelector('.job-card-footer')?.innerText || '');
      const text = clean(el.innerText || el.textContent);
      return { el, href, title, salary, tags, footer, text };
    }).filter((item) => {
      const key = item.href || [item.title, item.footer, item.salary].join('|');
      if (!item.title || seen.has(key)) return false;
      seen.add(key);
      return /运营|内容|媒体|编导|IP|小红书|抖音/.test(item.text);
    });
  };
  const detailSelectors = [
    '.job-detail-container',
    '.job-detail-box',
    '.job-detail-body',
    '.job-detail',
    '[class*="job-detail"]'
  ];
  const readDetail = () => {
    for (const sel of detailSelectors) {
      const node = Array.from(document.querySelectorAll(sel))
        .map((el) => clean(el.innerText || el.textContent))
        .find((text) => text.length > 80 && /职位描述|岗位|职责|任职|要求/.test(text));
      if (node) return node.slice(0, 6000);
    }
    return clean(document.body?.innerText || '').slice(0, 6000);
  };

  const max = ${Number(max) || 20};
  let cards = readCards();
  const list = document.querySelector('.job-list-container, .rec-job-list, [class*="job-list"]');
  let lastCount = cards.length;
  for (let i = 0; cards.length < max && list && i < 8; i++) {
    list.scrollTop = list.scrollTop + list.clientHeight * 0.8;
    await sleep(700);
    cards = readCards();
    if (cards.length === lastCount) break;
    lastCount = cards.length;
  }

  const results = [];
  for (const item of cards.slice(0, max)) {
    item.el.scrollIntoView({ block: 'center' });
    await sleep(250);
    item.el.click();
    await sleep(1000);
    results.push({
      title: item.title,
      salary: item.salary,
      tags: item.tags,
      companyAndArea: item.footer,
      link: item.href,
      cardText: item.text,
      detail: readDetail()
    });
  }
  return {
    title: document.title,
    url: location.href,
    count: results.length,
    jobs: results
  };
})()
`;
}

async function scrape() {
  const maxArgIndex = process.argv.indexOf('--max');
  const max = maxArgIndex >= 0 ? Number(process.argv[maxArgIndex + 1]) || 20 : 20;
  const target = await findBossTarget();
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error(`No Chrome page found at ${HOST}. Run doctor first.`);
  }
  const client = await wsRpc(target.webSocketDebuggerUrl);
  try {
    await client.send('Runtime.enable');
    const result = await evaluate(client, scrapeSource(max), Math.max(45000, max * 2500));
    console.log(JSON.stringify(result?.result?.value || {}, null, 2));
  } finally {
    client.close();
  }
}

const diagSource = String.raw`
(async () => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const all = Array.from(document.querySelectorAll('*'));
  const classHits = [];
  for (const el of all) {
    const cls = String(el.className || '');
    if (/job|geek|list|card|empty|security|captcha|verify/i.test(cls)) {
      classHits.push({
        tag: el.tagName,
        className: cls.slice(0, 180),
        text: clean(el.innerText || el.textContent).slice(0, 300),
      });
    }
    if (classHits.length >= 80) break;
  }
  const resources = [];
  try {
    for (const r of performance.getEntriesByType('resource')) {
      if (/zhipin|boss|job|geek|security|captcha|recommend|search/i.test(r.name)) {
        resources.push({
          name: r.name,
          initiatorType: r.initiatorType,
          transferSize: r.transferSize,
          duration: Math.round(r.duration),
        });
      }
      if (resources.length >= 80) break;
    }
  } catch {}
  let auth = { code: null, message: '' };
  try {
    const response = await fetch('/wapi/zpuser/wap/getUserInfo.json', {
      credentials: 'include',
      cache: 'no-store'
    });
    const payload = await response.json();
    auth = {
      code: payload?.code ?? null,
      message: clean(payload?.message || payload?.msg)
    };
  } catch {}
  return {
    title: document.title,
    url: location.href,
    readyState: document.readyState,
    bodyText: clean(document.body ? document.body.innerText : '').slice(0, 3000),
    auth,
    counts: {
      all: all.length,
      links: document.querySelectorAll('a[href]').length,
      jobLinks: document.querySelectorAll('a[href*="/job_detail/"]').length,
      jobCardWrapper: document.querySelectorAll('.job-card-wrapper').length,
      jobCardBody: document.querySelectorAll('.job-card-body').length,
      jobListLi: document.querySelectorAll('.job-list-box li').length,
      empty: document.querySelectorAll('[class*="empty"], .empty').length,
      captcha: document.body ? /验证码|安全|验证|captcha|请稍候|异常/.test(document.body.innerText || '') : false,
    },
    classHits,
    resources,
    htmlStart: document.documentElement.outerHTML.slice(0, 3000),
  };
})()
`;

const linksSource = String.raw`
(() => {
  const salaryGlyphs = {
    '\uE031': '0',
    '\uE032': '1',
    '\uE033': '2',
    '\uE034': '3',
    '\uE035': '4',
    '\uE036': '5',
    '\uE037': '6',
    '\uE038': '7',
    '\uE039': '8',
    '\uE03A': '9'
  };
  const decode = (s) => String(s || '').replace(/[\uE031-\uE03A]/g, (ch) => salaryGlyphs[ch] || ch);
  const clean = (s) => decode(s).replace(/\s+/g, ' ').trim();
  const abs = (href) => {
    try { return new URL(href, location.href).href; } catch { return href || ''; }
  };
  const nodes = Array.from(document.querySelectorAll('li.job-card-box'));
  const seen = new Set();
  return nodes.map((el) => {
    const link = el.querySelector('a.job-name[href], a[href*="/job_detail/"]');
    const href = link ? abs(link.getAttribute('href')) : '';
    const title = clean(el.querySelector('.job-name')?.innerText || link?.innerText || '');
    const salary = clean(el.querySelector('.job-salary')?.innerText || '');
    const tags = clean(el.querySelector('.tag-list')?.innerText || '');
    const companyAndArea = clean(el.querySelector('.job-card-footer')?.innerText || '');
    const text = clean(el.innerText || el.textContent);
    return { title, salary, tags, companyAndArea, link: href, cardText: text };
  }).filter((job) => {
    if (!job.link || !job.title || seen.has(job.link)) return false;
    seen.add(job.link);
    return true;
  });
})()
`;

const detailPageSource = String.raw`
(() => {
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const selectors = [
    '.job-detail-container',
    '.job-detail-box',
    '.job-detail-body',
    '.job-detail',
    '[class*="job-detail"]',
    'body'
  ];
  let detail = '';
  for (const sel of selectors) {
    const hit = Array.from(document.querySelectorAll(sel))
      .map((el) => clean(el.innerText || el.textContent))
      .find((text) => text.length > 120 && /职位描述|岗位|职责|任职|要求|工作内容/.test(text));
    if (hit) {
      detail = hit;
      break;
    }
  }
  return {
    title: document.title,
    url: location.href,
    detail: detail.slice(0, 8000),
    bodySample: clean(document.body ? document.body.innerText : '').slice(0, 1500)
  };
})()
`;

async function diag() {
  const target = await findBossTarget();
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error(`No Chrome page found at ${HOST}. Run doctor first.`);
  }
  const client = await wsRpc(target.webSocketDebuggerUrl);
  try {
    await client.send('Runtime.enable');
    const result = await evaluate(client, diagSource, 15000);
    console.log(JSON.stringify(result?.result?.value || {}, null, 2));
  } finally {
    client.close();
  }
}

async function details() {
  const maxArgIndex = process.argv.indexOf('--max');
  const max = maxArgIndex >= 0 ? Number(process.argv[maxArgIndex + 1]) || 20 : 20;
  const target = await findBossTarget();
  if (!target || !target.webSocketDebuggerUrl) {
    throw new Error(`No Chrome page found at ${HOST}. Run doctor first.`);
  }
  const client = await wsRpc(target.webSocketDebuggerUrl);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    const original = target.url;
    const linkResult = await evaluate(client, linksSource, 15000);
    const links = (linkResult?.result?.value || []).slice(0, max);
    const jobs = [];
    for (const job of links) {
      await client.send('Page.navigate', { url: job.link });
      await sleep(2500);
      const detailResult = await evaluate(client, detailPageSource, 20000);
      jobs.push({ ...job, ...(detailResult?.result?.value || {}) });
    }
    if (original && /zhipin\.com/.test(original)) {
      await client.send('Page.navigate', { url: original });
    }
    console.log(JSON.stringify({ count: jobs.length, jobs }, null, 2));
  } finally {
    client.close();
  }
}

const command = process.argv[2];
if (!command || command === '--help' || command === '-h') {
  usage();
} else if (command === 'doctor') {
  await doctor();
} else if (command === 'collect') {
  await collect().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  });
} else if (command === 'diag') {
  await diag().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  });
} else if (command === 'scrape') {
  await scrape().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  });
} else if (command === 'details') {
  await details().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  });
} else {
  usage();
  process.exitCode = 1;
}
