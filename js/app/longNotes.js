export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function bound(values, target, inclusive = false) {
    let left = 0, right = values.length;
    while (left < right) {
        const middle = (left + right) >>> 1;
        if (values[middle] < target || (inclusive && values[middle] === target)) left = middle + 1;
        else right = middle;
    }
    return left;
}

function addRow(rows, time, index) {
    if (!rows.has(time)) rows.set(time, []);
    rows.get(time).push(index);
}

const difference = (lanes, lane) => [...lanes].some(other => other !== lane);
const gaps = times => times.slice(1).map((time, i) => time - times[i]);

export function analyzeLongNotes({ notes, keyCount, timingPoints, totalTime }) {
    const holds = new Set();
    const heads = new Map(), tails = new Map();
    const lanes = Array.from({ length: keyCount }, () => []);
    notes.forEach((note, i) => {
        addRow(heads, note.time, i);
        lanes[note.column].push(i);
        if (note.isHold && note.holdEnd > note.time) {
            holds.add(i);
            addRow(tails, note.holdEnd, i);
        }
    });
    if (!holds.size) return { hold_count: 0, dominant: null, patterns: {} };

    const headTimes = [...heads.keys()].sort((a, b) => a - b);
    const tailTimes = [...tails.keys()].sort((a, b) => a - b);
    const timingTimes = timingPoints.map(point => point[0]);
    const fallbackBeat = headTimes.length > 1 ? 4 * median(gaps(headTimes)) : 500;
    const beatAt = time => timingPoints[Math.max(0, bound(timingTimes, time, true) - 1)]?.[1] ?? fallbackBeat;
    const matched = { Release: new Map(), Inverse: new Map(), Shield: new Map(), LNStream: new Map() };
    const inverseCandidates = new Map();
    const shieldGaps = [];
    const markShield = (i, start, end) => {
        matched.Shield.set(i, [start, end]);
        shieldGaps.push([start, end]);
    };

    for (const lane of lanes) {
        for (let k = 1; k < lane.length; k++) {
            const i = lane[k - 1], j = lane[k];
            const a = notes[i], b = notes[j];
            const beat = beatAt(b.time), tolerance = Math.min(3, beat * 0.03);
            const gap = b.time - a.holdEnd;
            const limit = beat * 0.25 + tolerance;
            if (holds.has(i) && holds.has(j)) {
                if (gap >= -tolerance && gap <= limit && gap <= (a.holdEnd - a.time) * 1.05) {
                    inverseCandidates.set(i, j);
                }
            } else if (holds.has(i) && !b.isHold && gap >= -tolerance && gap <= limit) {
                markShield(i, a.holdEnd, b.time);
            } else if (!a.isHold && holds.has(j) && b.time - a.time > tolerance && b.time - a.time <= limit) {
                markShield(j, a.time, b.time);
            }
        }
    }

    const inverseTimes = [...inverseCandidates.keys()].map(i => notes[i].holdEnd).sort((a, b) => a - b);
    const starts = [...holds].map(i => notes[i].time);
    const localCount = (times, center, radius) =>
        bound(times, center + radius, true) - bound(times, center - radius);
    for (const [i, j] of inverseCandidates) {
        const a = notes[i], b = notes[j];
        const end = a.holdEnd, radius = beatAt(end) * 1.5;
        const candidates = localCount(inverseTimes, end, radius);
        const lenA = end - a.time, lenB = b.holdEnd - b.time;
        if (candidates >= 3 && candidates >= localCount(starts, end, radius) * 0.44) {
            matched.Inverse.set(i, [end, b.time]);
        } else if (Math.max(lenA, lenB) >= 3 * Math.min(lenA, lenB) && b.time - end <= beatAt(end) * 0.125 + 2) {
            markShield(lenA < lenB ? i : j, end, b.time);
        }
    }

    const active = new Set();
    for (const time of [...new Set([...headTimes, ...tailTimes])].sort((a, b) => a - b)) {
        const ending = tails.get(time) || [];
        ending.forEach(i => active.delete(i));
        if (ending.length) {
            const beat = beatAt(time), tolerance = Math.min(3, beat * 0.03);
            const close = headTimes.slice(bound(headTimes, time - tolerance), bound(headTimes, time + tolerance, true));
            const pressing = new Set(close.flatMap(at => heads.get(at)).map(i => notes[i].column));
            const next = tailTimes[bound(tailTimes, time + tolerance, true)];
            const previous = tailTimes[bound(tailTimes, time - tolerance) - 1];
            const nearby = [previous, next].filter(at => Math.abs(at - time) <= beat * 0.375);
            const staggered = new Set(nearby.flatMap(at => tails.get(at)).map(i => notes[i].column));
            const stillHeld = new Set([...active].map(i => notes[i].column));
            for (const i of ending) {
                if (matched.Inverse.has(i)) continue;
                const lane = notes[i].column;
                const held = difference(stillHeld, lane), pressed = difference(pressing, lane);
                if ((difference(staggered, lane) && (held || pressed)) || (held && pressed)) {
                    matched.Release.set(i, [time, time]);
                }
            }
        }
        for (const i of heads.get(time) || []) {
            if (holds.has(i)) active.add(i);
        }
    }

    const flowTimes = [], flowRows = [];
    for (const time of headTimes) {
        if (flowTimes.length && time - flowTimes.at(-1) <= Math.min(2, beatAt(time) * 0.025)) {
            flowRows.at(-1).push(...heads.get(time));
        } else {
            flowTimes.push(time);
            flowRows.push([...heads.get(time)]);
        }
    }
    const rowLanes = flowRows.map(row => new Set(row.map(i => notes[i].column)));
    for (let i = 0; i + 4 < flowTimes.length; i++) {
        const intervals = gaps(flowTimes.slice(i, i + 5));
        const longest = Math.max(...intervals);
        if (longest > Math.min(...intervals) * 1.45 || longest > beatAt(flowTimes[i + 2]) * 0.5 + 2) continue;
        const rows = rowLanes.slice(i, i + 5);
        if (rows.filter(row => row.size >= 2).length < 2) continue;
        const repeats = rows.slice(1).filter((row, j) =>
            [...row].filter(lane => rows[j].has(lane)).length * 2 >= row.size + rows[j].size - 1).length;
        if (repeats > 1) continue;
        const holdRows = flowRows.slice(i, i + 5)
            .map(row => row.filter(j => holds.has(j) && !matched.Inverse.has(j)))
            .filter(row => row.length);
        const ids = holdRows.flat();
        if (holdRows.length < 2 || new Set(ids.map(j => notes[j].column)).size < 2) continue;
        for (const j of ids) matched.LNStream.set(j, [notes[j].time, notes[j].time]);
    }

    const round = n => Math.round(n * 10) / 10;
    const patterns = Object.fromEntries(Object.entries(matched).map(([name, marks]) => {
        const ranges = [];
        const locations = name === "Shield" ? shieldGaps : [...marks.values()];
        for (const [head, tail] of locations.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
            const beat = beatAt(head);
            const start = Math.max(0, head - beat / 8);
            const end = Math.min(totalTime, Math.max(tail, start) + beat / 8);
            if (end <= start) continue;
            const last = ranges.at(-1);
            if (last && start - last[1] <= Math.min(beat / 8, 60)) last[1] = Math.max(end, last[1]);
            else ranges.push([start, end]);
        }
        return [name, { count: marks.size, ratio: round(marks.size * 100 / holds.size),
            ranges: ranges.map(([a, b]) => [round(a), round(b)]) }];
    }));
    let primary = patterns.Release.count >= patterns.Inverse.count ? "Release" : "Inverse";
    if (patterns[primary].ratio < 20) {
        primary = Object.keys(patterns).reduce((a, b) => patterns[a].count >= patterns[b].count ? a : b);
    } else if (patterns.Shield.ratio >= patterns[primary].ratio + 10) {
        primary = "Shield";
    } else if (patterns.LNStream.ratio >= patterns[primary].ratio + 30) {
        primary = "LNStream";
    }
    return { hold_count: holds.size, dominant: patterns[primary].count ? primary : null, patterns };
}
