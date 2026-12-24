"""Read-only judge. Coordinates only flow into this module, never into firmware."""
import hashlib
import json
from math import ceil, hypot, isfinite
from pathlib import Path
from random import Random
from .physics import Case

PROTOCOL_FILE = Path(__file__).with_name('criteria.json')
RULES = json.loads(PROTOCOL_FILE.read_text(encoding='utf-8'))
RULE_HASH = hashlib.sha256(PROTOCOL_FILE.read_text(encoding='utf-8').encode()).hexdigest()
CYCLE_MS = RULES['cycleMs']


def benchmark_cases():
    for track in RULES['tracks']:
        for offset in RULES['baseline']['offsetsMm']:
            yield Case(track, offset)
    stress = RULES['stress']
    # Seeded Latin hypercube, one point in each 4% band per group.
    for track in RULES['tracks']:
        for group in stress['categories']:
            for i, seed in enumerate(stress['seeds']):
                draw = Random(f"{group}/{track}/{seed}").random()
                factor = 1 + stress['range']*(2*(i+draw)/len(stress['seeds'])-1)
                yield Case(track, seed=seed, group=group, factor=factor)


def verdict(rows):
    """Do not pass on a subset, duplicates or a good overall count alone."""
    required = list(benchmark_cases())
    if len(rows) != len(required) or any(row['case'] != vars(case)
                                          for row, case in zip(rows, required)):
        raise ValueError('incomplete or mismatched evaluation set')
    base_count = sum(row['ok'] for row in rows if row['case']['group']=='baseline')
    stress = RULES['stress']
    passed = base_count == RULES['baseline']['required']
    passed &= all(not row['critical'] for row in rows)
    counts = {}
    for track in RULES['tracks']:
        counts[track] = {}
        for group in stress['categories']:
            count = sum(row['ok'] for row in rows if row['case']['group']==group and
                        row['case']['track']==track)
            passed &= count >= stress['requiredPerGroup']
            counts[track][group] = count
        passed &= sum(counts[track].values()) >= stress['requiredPerTrack']
    total = sum(sum(g.values()) for g in counts.values())
    return dict(ok=passed, baseline=base_count, stress=total, groups=counts)


class Judge:
    def __init__(self, course, case, speed_mm_s):
        self.case, self.course = case, course
        self.final_time_ms = course.length*1e6*RULES['timeFactor']/speed_mm_s
        self.index = self.current_loss_ms = self.max_loss_ms = 0
        self.high_water = self.distance = 0.
        self.next_point = RULES['checkpointMm']/1000.
        self.previous = None
        self.errors = []
        self.turn_variation = 0.
        self.last_turn = None
        self.reason = None
        self.critical = False

    def stop(self, reason, critical=False):
        if not self.critical:
            self.reason, self.critical = reason, critical

    def observe(self, sample, wall_contact, lateral_ratio):
        """Evaluate the independent track projection of the centre sensor."""
        t, x, y = sample['t'], sample['probeX']/1000., sample['probeY']/1000.
        bits = sample['bits']
        if self.reason:
            raise ValueError("cannot append to a completed run")
        if not all(isfinite(z) for z in (x, y, t, sample['left'], sample['right'])):
            raise ValueError("nonfinite sensor trace")
        if abs(1000*t - self.index*CYCLE_MS) > 1e-6 or type(bits) is not int or not 0<=bits<=31:
            raise ValueError("invalid trace timestamp or channels")
        position, distance = self.course.project(x, y)
        length = self.course.length
        if self.course.loop:
            # Unwrap about the last accepted arc length, never from the finish alone.
            position += round((self.distance-position)/length)*length
        if self.previous is not None:
            jump = hypot(x-self.previous[0], y-self.previous[1])
            if max(jump, abs(position-self.distance)) > RULES['maxTravelPerSampleMm']/1000.:
                self.stop('TRACE_JUMP', True)
        elif abs(x) > 1e-8 or abs(y-self.case.offset/1000.) > 1e-8:
            self.stop('WRONG_START', True)
        if position < self.high_water - RULES['backtrackMm']/1000.:
            self.stop('REVERSED')
        self.previous = x, y
        self.high_water = max(self.high_water, position)
        self.distance = position
        self.index += 1
        self.errors.append(abs(distance)*1000)
        if not bits:
            self.current_loss_ms += CYCLE_MS
        else:
            self.current_loss_ms = 0
        self.max_loss_ms = max(self.max_loss_ms, self.current_loss_ms)
        if wall_contact:
            self.stop('WALL_COLLISION', True)
        if lateral_ratio > 1:
            self.stop('LATERAL_LIMIT', True)
        turn = sample['right']-sample['left']
        if self.last_turn is not None:
            self.turn_variation += abs(turn-self.last_turn)
        self.last_turn = turn
        if not self.reason and t*1000 > self.final_time_ms:
            self.stop('TIMEOUT')
        if not self.reason and position >= self.next_point:
            if abs(distance) > .030:
                self.stop('MISSED_CHECKPOINT')
            self.next_point += RULES['checkpointMm']/1000.
        if not self.reason and position >= length-1e-10:
            if self.next_point < length or abs(distance) > .030:
                self.stop('MISSED_FINISH')
            else:
                self.stop('FINISHED')
        return distance*1000, position*1000

    def report(self):
        if not self.reason or not self.errors:
            raise ValueError("incomplete run")
        p95 = sorted(self.errors)[ceil(.95*len(self.errors))-1]
        limits = RULES['baseline' if self.case.group=='baseline' else 'stress']
        code = self.reason
        if code=='FINISHED':
            if self.max_loss_ms > limits['maxLostMs']:
                code = 'LINE_LOSS'
            elif p95 > limits['maxP95Mm']:
                code = 'CROSS_TRACK'
        return dict(case=vars(self.case), ok=code=='FINISHED', code=code, critical=self.critical,
                    elapsedMs=(self.index-1)*CYCLE_MS, distanceMm=round(self.distance*1000, 3),
                    lengthMm=round(self.course.length*1000, 3), p95Mm=round(p95, 4),
                    maxMm=round(max(self.errors), 4), lostMs=self.max_loss_ms,
                    turnVariation=round(self.turn_variation, 6), samples=self.index)
