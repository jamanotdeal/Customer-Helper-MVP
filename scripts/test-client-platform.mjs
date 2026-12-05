/**
 * Unit tests for src/lib/clientPlatform.ts
 * Transpiles the TypeScript module in-memory using the project's typescript compiler
 * and executes all platform/OS detection and percentage aggregation test cases.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, '../src/lib/clientPlatform.ts');
const source = readFileSync(sourcePath, 'utf8');

const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const mod = { exports: {} };
const fn = new Function('exports', 'require', 'module', transpiled);
fn(mod.exports, require, mod);

const {
  detectClientOrderContextFromSnapshot,
  computeOrderPlatformStats,
  formatOrderPlatformLabel,
  formatClientOsLabel,
} = mod.exports;

let passed = 0;
function test(name, body) {
  body();
  passed += 1;
  console.log(`PASS  ${name}`);
}

test('Capacitor Android native shell -> MOBILE_APP + android', () => {
  const res = detectClientOrderContextFromSnapshot({
    capacitorIsNative: true,
    capacitorPlatform: 'android',
    userAgent: 'Mozilla/5.0 (Linux; Android 14) JamanotApp',
  });
  assert.deepEqual(res, { orderPlatform: 'MOBILE_APP', clientOs: 'android' });
});

test('Capacitor iOS native shell -> MOBILE_APP + ios', () => {
  const res = detectClientOrderContextFromSnapshot({
    capacitorIsNative: true,
    capacitorPlatform: 'ios',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) JamanotApp',
  });
  assert.deepEqual(res, { orderPlatform: 'MOBILE_APP', clientOs: 'ios' });
});

test('Android Chrome mobile website -> WEB + android', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  });
  assert.deepEqual(res, { orderPlatform: 'WEB', clientOs: 'android' });
});

test('iPhone Safari website -> WEB + ios', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  });
  assert.deepEqual(res, { orderPlatform: 'WEB', clientOs: 'ios' });
});

test('iPadOS desktop-mode MacIntel with touch -> WEB + ios', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
    navigatorPlatform: 'MacIntel',
    maxTouchPoints: 5,
  });
  assert.deepEqual(res, { orderPlatform: 'WEB', clientOs: 'ios' });
});

test('iOS Facebook in-app browser -> WEB + ios (not misclassified as MOBILE_APP)', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21C62 [FBAN/FBIOS;FBAV/445.0.0.0]',
  });
  assert.deepEqual(res, { orderPlatform: 'WEB', clientOs: 'ios' });
});

test('iOS installed Home Screen PWA -> MOBILE_APP + ios', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    navigatorStandalone: true,
  });
  assert.deepEqual(res, { orderPlatform: 'MOBILE_APP', clientOs: 'ios' });
});

test('Android Play Store TWA -> MOBILE_APP + android', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
    referrer: 'android-app://com.jamanot.app',
  });
  assert.deepEqual(res, { orderPlatform: 'MOBILE_APP', clientOs: 'android' });
});

test('Desktop Windows Chrome -> WEB + other', () => {
  const res = detectClientOrderContextFromSnapshot({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36',
    navigatorPlatform: 'Win32',
    maxTouchPoints: 0,
  });
  assert.deepEqual(res, { orderPlatform: 'WEB', clientOs: 'other' });
});

test('computeOrderPlatformStats ignores untracked legacy orders in percentage denominators', () => {
  const stats = computeOrderPlatformStats([
    { id: '1', orderPlatform: 'MOBILE_APP', clientOs: 'android' },
    { id: '2', orderPlatform: 'MOBILE_APP', clientOs: 'android' },
    { id: '3', orderPlatform: 'MOBILE_APP', clientOs: 'ios' },
    { id: '4', orderPlatform: 'WEB', clientOs: 'ios' },
    { id: '5', orderPlatform: 'WEB', clientOs: 'other' },
    { id: '6' }, // legacy untracked
    { id: '7' }, // legacy untracked
  ]);

  assert.equal(stats.totalOrders, 7);
  assert.equal(stats.trackedPlatformCount, 5);
  assert.equal(stats.mobileAppCount, 3);
  assert.equal(stats.websiteCount, 2);
  assert.equal(stats.mobileAppPercent, 60);
  assert.equal(stats.websitePercent, 40);

  assert.equal(stats.trackedOsCount, 5);
  assert.equal(stats.androidCount, 2);
  assert.equal(stats.iosCount, 2);
  assert.equal(stats.otherOsCount, 1);
  assert.equal(stats.androidPercent, 40);
  assert.equal(stats.iosPercent, 40);
  assert.equal(stats.otherOsPercent, 20);
  assert.equal(stats.mobileOsCombinedCount, 4);
  assert.equal(stats.mobileOsCombinedPercent, 80);
});

test('computeOrderPlatformStats returns zeros when no orders are tracked', () => {
  const stats = computeOrderPlatformStats([{ id: 'legacy-1' }, { id: 'legacy-2' }]);
  assert.equal(stats.totalOrders, 2);
  assert.equal(stats.trackedPlatformCount, 0);
  assert.equal(stats.mobileAppPercent, 0);
  assert.equal(stats.websitePercent, 0);
  assert.equal(stats.trackedOsCount, 0);
  assert.equal(stats.androidPercent, 0);
  assert.equal(stats.iosPercent, 0);
  assert.equal(stats.mobileOsCombinedPercent, 0);
});

test('labels format cleanly', () => {
  assert.equal(formatOrderPlatformLabel('MOBILE_APP'), 'Mobile App');
  assert.equal(formatOrderPlatformLabel('WEB'), 'Website');
  assert.equal(formatOrderPlatformLabel(undefined), 'Untracked');
  assert.equal(formatClientOsLabel('android'), 'Android');
  assert.equal(formatClientOsLabel('ios'), 'iOS');
  assert.equal(formatClientOsLabel('other'), 'Desktop / Other');
  assert.equal(formatClientOsLabel(undefined), 'Untracked');
});

console.log(`\n${passed}/${passed} passed`);
