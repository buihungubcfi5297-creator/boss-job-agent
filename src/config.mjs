import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const defaults = {
  taskName: 'boss-job-search',
  host: 'https://www.zhipin.com',
  keywords: ['AI内容运营', '新媒体运营', '小红书运营'],
  platformFilters: {
    city: '101210100',
    salary: '0',
    scale: '303,304,305,306',
    stage: '803,804,805,806,807,808'
  },
  displayFilters: {
    city: '杭州',
    salary: '最低 9K，不设上限',
    companyScale: '100 人以上',
    financingStage: 'A 轮至上市或不需要融资'
  }
};

function readConfig() {
  const file = process.env.BOSS_CONFIG_FILE || path.join(PROJECT_ROOT, 'config', 'job-search.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    return {
      ...defaults,
      ...parsed,
      keywords: Array.isArray(parsed.keywords) && parsed.keywords.length ? parsed.keywords : defaults.keywords,
      platformFilters: { ...defaults.platformFilters, ...parsed.platformFilters },
      displayFilters: { ...defaults.displayFilters, ...parsed.displayFilters }
    };
  } catch {
    return defaults;
  }
}

export const JOB_CONFIG = readConfig();
