// Read-only/rejection smoke against an explicitly selected local account.
// No vendor calls, new users, project writes, or paid operations.
import assert from 'node:assert/strict';

const base = process.env.TEST_API_BASE || 'http://localhost:3001/api/v1';
assert(['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname), 'Smoke script is restricted to localhost');
assert(process.env.TEST_EMAIL && process.env.TEST_PASSWORD, 'Set TEST_EMAIL and TEST_PASSWORD');
const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.TEST_EMAIL, password: process.env.TEST_PASSWORD }) });
assert.equal(login.status, 201);
const session = await login.json();
assert.equal(typeof session.accessToken, 'string');
const headers = { Authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' };
let checks = 0;
const ok = (name) => { checks++; console.log(`PASS ${name}`); };
assert.equal((await fetch(`${base}/workstation/projects`)).status, 401); ok('unauthenticated project access rejected');
const projects = await (await fetch(`${base}/workstation/projects`, { headers })).json();
const tasks = await (await fetch(`${base}/workstation/tasks`, { headers })).json();
assert(Array.isArray(projects) && Array.isArray(tasks)); ok('authenticated project and task lists');
const task = tasks.find((item) => item.title.startsWith('验收示例'));
assert(task, 'Create a clearly labeled browser acceptance task first');
const detailResponse = await fetch(`${base}/workstation/tasks/${task.id}`, { headers });
assert.equal(detailResponse.status, 200);
const detail = await detailResponse.json();
assert.equal(detail.projectId, detail.project.id);
assert(detail.artifacts.length > 0); ok('task references its persisted project and artifacts');
const activityResponse = await fetch(`${base}/workstation/tasks/${task.id}/activity`, { headers });
assert.equal(activityResponse.status, 200);
assert(activityResponse.headers.get('cache-control')?.includes('no-store'));
const activity = await activityResponse.json();
assert.equal(activity.taskVersion, detail.version);
assert.equal(activity.projectVersion, detail.project.version);
assert.equal(typeof activity.hasActiveImages, 'boolean');
assert(Array.isArray(activity.imageJobs) && activity.imageJobs.length <= 20);
assert.equal('artifacts' in activity, false);
assert.equal('project' in activity, false);
ok('lightweight no-store activity omits artifact history and project facts');
assert.equal((await fetch(`${base}/workstation/tasks/${task.id}/activity`)).status, 401);
assert.equal((await fetch(`${base}/workstation/tasks/00000000-0000-4000-8000-000000000000/activity`, { headers })).status, 404);
ok('activity rejects unauthenticated and unknown task access');
for (const format of ['json', 'markdown']) {
  const response = await fetch(`${base}/workstation/tasks/${task.id}/export?format=${format}`, { headers });
  assert.equal(response.status, 200);
  assert(response.headers.get('content-disposition')?.includes('attachment'));
  const text = await response.text();
  if (format === 'json') assert.equal(JSON.parse(text).id, task.id);
  else assert(text.includes(detail.project.facts) && text.includes(detail.title));
  ok(`authenticated ${format} export with original task context`);
}
assert.equal((await fetch(`${base}/workstation/tasks/${task.id}`, { method: 'PATCH', headers, body: JSON.stringify({ expectedVersion: -1, goal: 'must not save' }) })).status, 400); ok('invalid version rejected before mutation');
assert.equal((await fetch(`${base}/workstation/tasks/00000000-0000-4000-8000-000000000000`, { headers })).status, 404); ok('unknown task rejected');
const miaoda = await (await fetch(`${base}/workstation-apps/miaoda/status`, { headers })).json();
assert.equal(typeof miaoda.available, 'boolean');
if (!miaoda.available) {
  assert.equal((await fetch(`${base}/workstation-apps/miaoda/run`, { method: 'POST', headers, body: JSON.stringify({ taskId: task.id, expectedVersion: detail.version }) })).status, 503);
  ok('unconfigured Miaoda blocks external submission');
}
const image = await (await fetch(`${base}/image/provider`, { headers })).json();
assert.equal(typeof image.demo, 'boolean');
if (image.demo) {
  assert.equal((await fetch(`${base}/image/jobs`, { method: 'POST', headers, body: JSON.stringify({ taskId: task.id, featureCode: 'v03_compose_scene', inputs: { prompt: 'rejection test, no provider call' } }) })).status, 400);
  ok('demo media cannot masquerade as a real task delivery');
}
const finalTask = await (await fetch(`${base}/workstation/tasks/${task.id}`, { headers })).json();
assert.equal(finalTask.version, detail.version); ok('rejected operations left the task unchanged');
console.log(`${checks} HTTP checks passed; vendorCalls=0`);
