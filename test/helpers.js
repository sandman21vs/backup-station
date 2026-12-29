// Shared by the test suites
const fs = require('fs');
const crypto = require('crypto');
const APP = 'http://app:3000';
let cookie = '';
let bad = 0;
const ok = (name, pass, detail = '') => {
	if (!pass) bad++;
	console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${pass ? '' : ` -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, url, body, headers = {'content-type': 'application/json'}) {
	const r = await fetch(APP + url, {method, headers: {...(method === 'GET' ? {} : headers), cookie}, body: method === 'GET' ? undefined : JSON.stringify(body ?? {})});
	if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
	return {status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer())};
}
const state = async () => (await call('GET', '/api/state')).body;
const plan = async (id) => (await state()).plans.find((p) => p.id === id);
async function done(id, limit = 40) {
	for (let i = 0; i < limit * 4; i++) {
		const s = await state();
		const p = s.plans.find((x) => x.id === id);
		if (s.job?.planId !== id && !s.queue.includes(id) && p.runs.length) return p.runs[0];
		await sleep(250);
	}
	return {status: 'timeout'};
}
const again = async (id) => {
	const before = (await plan(id)).runs[0]?.start;
	await call('POST', `/api/plans/${id}/run`);
	for (let i = 0; i < 160; i++) {
		const run = await done(id);
		if (run.start !== before) return run;
		await sleep(250);
	}
	return {status: 'timeout'};
};
const finish = () => (console.log(bad ? `${bad} FAILED` : 'ALL PASSED'), process.exit(bad ? 1 : 0));
const cookies = (value) => (cookie = value);
module.exports = {fs, crypto, APP, ok, sleep, call, state, plan, done, again, finish, cookies};
