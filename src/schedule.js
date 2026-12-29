// When a plan is due. Times are wall-clock times in the time zone of the person who made the plan.
const DAY = 86400000;

function parts(time, tz) {
	const format = new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'});
	return Object.fromEntries(format.formatToParts(time).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
}

const offset = (time, tz) => {
	const p = parts(time, tz);
	return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(time / 1000) * 1000;
};

function toUtc(day, hour, minute, tz) {
	const wall = day + (hour * 60 + minute) * 60000;
	const guess = wall - offset(wall, tz);
	return wall - offset(guess, tz);
}

function slots(schedule, now) {
	const {every, weekday, hour, minute, tz} = schedule;
	const p = parts(now, tz);
	const today = Date.UTC(p.year, p.month - 1, p.day);
	const found = [];
	for (let i = -8; i <= 8; i++) {
		const day = today + i * DAY;
		if (every === 'week' && new Date(day).getUTCDay() !== weekday) continue;
		found.push(toUtc(day, hour, minute, tz));
	}
	return found;
}

exports.lastSlot = (schedule, now = Date.now()) => Math.max(...slots(schedule, now).filter((t) => t <= now));
exports.nextSlot = (schedule, now = Date.now()) => Math.min(...slots(schedule, now).filter((t) => t > now));
