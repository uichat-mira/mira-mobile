'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { evaluateGate, expectedResults } = require('./evaluate-mobile-gate.cjs');

const baseNeeds = {
  quality: { result: 'success' },
  android: { result: 'success' },
  'android-maestro': { result: 'skipped' },
  'android-release': { result: 'skipped' },
  ios: { result: 'success' },
  'publish-dev-release': { result: 'skipped' },
  'publish-prod-release': { result: 'skipped' },
};

test('pull request requires quality and platform builds while release jobs are not applicable', () => {
  const result = evaluateGate({
    eventName: 'pull_request',
    ref: 'refs/pull/42/merge',
    needs: baseNeeds,
  });
  assert.equal(result.ok, true);
});

test('test push observes successful Android Maestro as non-blocking evidence', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-maestro'].result = 'success';

  const result = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/test',
    needs,
  });
  assert.equal(result.ok, true);
});

test('test push does not let skipped or failed Android Maestro block the gate', () => {
  const skipped = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/test',
    needs: baseNeeds,
  });
  assert.equal(skipped.ok, true);

  const needs = structuredClone(baseNeeds);
  needs['android-maestro'].result = 'failure';
  const failed = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/test',
    needs,
  });
  assert.equal(failed.ok, true);
  assert.equal(
    failed.checks.find(check => check.job === 'android-maestro')?.expected,
    'informational',
  );
});

test('Mira Gate still rejects a missing Android Maestro dependency', () => {
  const needs = structuredClone(baseNeeds);
  delete needs['android-maestro'];
  const result = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/test',
    needs,
  });
  assert.equal(result.ok, false);
  assert.match(result.failures.join('\n'), /android-maestro/);
});

test('dev push requires signed Android release and dev publication', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-release'].result = 'success';
  needs['publish-dev-release'].result = 'success';

  const result = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/dev',
    needs,
  });
  assert.equal(result.ok, true);
});

test('prod push requires signed Android release and production publication', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-release'].result = 'success';
  needs['publish-prod-release'].result = 'success';

  const result = evaluateGate({
    eventName: 'push',
    ref: 'refs/heads/prod',
    needs,
  });
  assert.equal(result.ok, true);
});

test('workflow dispatch observes Android Maestro without making it required', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-maestro'].result = 'success';

  const result = evaluateGate({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/feat/mob-059-android-maestro',
    needs,
  });
  assert.equal(result.ok, true);
});

test('workflow dispatch on dev requires signed release while Maestro stays informational', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-release'].result = 'success';
  needs['android-maestro'].result = 'success';

  const result = evaluateGate({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/dev',
    needs,
  });
  assert.equal(result.ok, true);
});

test('required failure makes the gate fail', () => {
  const needs = structuredClone(baseNeeds);
  needs.quality.result = 'failure';

  const result = evaluateGate({
    eventName: 'pull_request',
    ref: 'refs/pull/42/merge',
    needs,
  });
  assert.equal(result.ok, false);
  assert.match(result.failures.join('\n'), /quality/);
});

test('required skip is not accepted as success', () => {
  const needs = structuredClone(baseNeeds);
  needs.android.result = 'skipped';

  const result = evaluateGate({
    eventName: 'pull_request',
    ref: 'refs/pull/42/merge',
    needs,
  });
  assert.equal(result.ok, false);
});

test('a not-applicable release job unexpectedly running is rejected', () => {
  const needs = structuredClone(baseNeeds);
  needs['android-release'].result = 'success';

  const result = evaluateGate({
    eventName: 'pull_request',
    ref: 'refs/pull/42/merge',
    needs,
  });
  assert.equal(result.ok, false);
});

test('an unclassified future dependency is required by default', () => {
  const needs = structuredClone(baseNeeds);
  needs['future-required-job'] = { result: 'failure' };

  const result = evaluateGate({
    eventName: 'pull_request',
    ref: 'refs/pull/42/merge',
    needs,
  });
  assert.equal(result.ok, false);
  assert.match(result.failures.join('\n'), /future-required-job/);
});

test('stage policy is explicit for dev and prod publication', () => {
  assert.equal(
    expectedResults('push', 'refs/heads/dev')['publish-dev-release'],
    'success',
  );
  assert.equal(
    expectedResults('push', 'refs/heads/dev')['publish-prod-release'],
    'skipped',
  );
  assert.equal(
    expectedResults('push', 'refs/heads/prod')['publish-prod-release'],
    'success',
  );
  assert.equal(
    expectedResults('workflow_dispatch', 'refs/heads/dev')['publish-dev-release'],
    'skipped',
  );
  assert.equal(
    expectedResults('push', 'refs/heads/test')['android-maestro'],
    'informational',
  );
  assert.equal(
    expectedResults('push', 'refs/heads/dev')['android-maestro'],
    'informational',
  );
  assert.equal(
    expectedResults('workflow_dispatch', 'refs/heads/dev')['android-maestro'],
    'informational',
  );
});


test('workflow graph keeps Maestro non-blocking while Mira Gate still observes it', () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, '..', 'workflows', 'mobile-ci.yml'),
    'utf8',
  );

  const publishDev = workflow.slice(
    workflow.indexOf('  publish-dev-release:'),
    workflow.indexOf('  publish-prod-release:'),
  );
  assert.doesNotMatch(publishDev, /\n\s+- android-maestro\s*\n/u);

  const maestro = workflow.slice(
    workflow.indexOf('  android-maestro:'),
    workflow.indexOf('  android-release:'),
  );
  assert.match(maestro, /\n\s+continue-on-error: true\s*\n/u);

  const miraGate = workflow.slice(workflow.indexOf('  mira-gate:'));
  assert.match(miraGate, /\n\s+- android-maestro\s*\n/u);
});
