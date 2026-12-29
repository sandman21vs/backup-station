const {test} = require('node:test');
const assert = require('node:assert');
const {lastSlot, nextSlot} = require('../src/schedule');
const iso = (t) => new Date(t).toISOString();
const week = {every: 'week', weekday: 0, hour: 4, minute: 0, tz: 'Europe/Zurich'};

test('weekly, in local time', () => {
	const now = Date.parse('2026-12-29T12:00:00Z');
	assert.equal(iso(lastSlot(week, now)), '2026-12-27T03:00:00.000Z');
	assert.equal(iso(nextSlot(week, now)), '2027-01-03T03:00:00.000Z');
});
test('follows daylight saving time', () => {
	assert.equal(iso(nextSlot(week, Date.parse('2026-03-28T12:00:00Z'))), '2026-03-29T02:00:00.000Z');
	assert.equal(iso(lastSlot(week, Date.parse('2026-10-25T12:00:00Z'))), '2026-10-25T03:00:00.000Z');
});
test('daily, exactly at the time and far from UTC', () => {
	const day = {every: 'day', weekday: 0, hour: 23, minute: 30, tz: 'Pacific/Auckland'};
	const slot = Date.parse('2026-12-29T10:30:00Z');
	assert.equal(lastSlot(day, slot), slot);
	assert.equal(nextSlot(day, slot), slot + 86400000);
});
