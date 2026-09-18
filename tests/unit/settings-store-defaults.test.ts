import { describe, it, expect } from 'vitest';

/**
 * M36 — /admin/api-settings 改进：每个字段显示默认值，让用户看到
 * "我改过没"。本文件测试 settings-store 暴露的 TUNABLE_DEFAULTS
 * 常量。
 *
 * 这不是 env 解析的回归测试（env.test.ts 已经覆盖）；只是确认
 * 9 个 tunable 都有默认值且格式是字符串（前端能直接显示）。
 */
describe('settings-store tunables', () => {
  it('exports TUNABLE_DEFAULTS for every TUNABLE_KEY', async () => {
    const { TUNABLE_KEYS } = await import(
      '@/lib/config/settings-store'
    );
    const { TUNABLE_DEFAULTS } = await import(
      '@/lib/config/tunable-defaults'
    );
    for (const k of TUNABLE_KEYS) {
      expect(TUNABLE_DEFAULTS, `TUNABLE_DEFAULTS missing ${k}`).toHaveProperty(
        k,
      );
      expect(typeof TUNABLE_DEFAULTS[k]).toBe('string');
      expect(TUNABLE_DEFAULTS[k].length).toBeGreaterThan(0);
    }
  });

  it('TUNABLE_DEFAULTS matches env defaults when .env is empty', async () => {
    // 清掉所有 tunable 然后 import env — 应该用 schema default
    const tunableList = [
      'SCHEDULER_TICK_MS',
      'SCHEDULER_BATCH_SIZE',
      'NIGHTLY_SWEEP_INTERVAL_MS',
      'SCHEDULER_CORE_SWEEP_HOURS',
      'SCHEDULER_RELEASES_SWEEP_HOURS',
      'SCHEDULER_BRANCHES_SWEEP_HOURS',
      'TOKEN_AUTO_DISABLE_THRESHOLD',
      'PUBLIC_LOOKUP_RATE_PER_MIN',
      'PUBLIC_REPO_RATE_PER_HOUR',
      'GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS',
    ];
    const saved: Record<string, string | undefined> = {};
    for (const k of tunableList) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    // delay env reload
    const { invalidateEnvCache } = await import('@/lib/config/env');
    invalidateEnvCache();

    try {
      const { env } = await import('@/lib/config/env');
      const { TUNABLE_DEFAULTS } = await import(
        '@/lib/config/tunable-defaults'
      );
      for (const k of tunableList) {
        const envValue = String(env[k as keyof typeof env]);
        // env 返回的是数字或 boolean，store 是字符串。比较数字字符串
        expect(
          TUNABLE_DEFAULTS[k as keyof typeof TUNABLE_DEFAULTS],
          `default mismatch for ${k}`,
        ).toBe(envValue);
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v !== undefined) process.env[k] = v;
      }
      invalidateEnvCache();
    }
  });

  it('specific well-known defaults', async () => {
    const { TUNABLE_DEFAULTS } = await import(
      '@/lib/config/tunable-defaults'
    );
    // 关键默认值是产品文档承诺的
    expect(TUNABLE_DEFAULTS.SCHEDULER_RELEASES_SWEEP_HOURS).toBe('24');
    expect(TUNABLE_DEFAULTS.SCHEDULER_BRANCHES_SWEEP_HOURS).toBe('24');
    expect(TUNABLE_DEFAULTS.SCHEDULER_CORE_SWEEP_HOURS).toBe('168');
    expect(TUNABLE_DEFAULTS.SCHEDULER_TICK_MS).toBe('60000');
    expect(TUNABLE_DEFAULTS.PUBLIC_LOOKUP_RATE_PER_MIN).toBe('30');
    expect(TUNABLE_DEFAULTS.PUBLIC_REPO_RATE_PER_HOUR).toBe('50000');
    expect(TUNABLE_DEFAULTS.TOKEN_AUTO_DISABLE_THRESHOLD).toBe('3');
    expect(TUNABLE_DEFAULTS.GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS).toBe('1800000');
  });
});