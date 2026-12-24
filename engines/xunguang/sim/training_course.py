"""Training lane paint and directed referee. Neither is accessible to the C code."""
import json
from math import pi, cos
from pathlib import Path

from .course import Course, Segment
from .evaluation import Judge

PROTOCOL = json.loads(Path(__file__).with_name('training.json').read_text('utf8'))
TRACKS = tuple(PROTOCOL['tracks'])


class Lane(Course):
    """Open directed route. Additional painted arms can confuse the optical array."""
    def __init__(self, name):
        self.loop = False
        self.name = name
        self.gap = None
        self.arms = []
        self.gates = []
        if name == 'curves':
            profile = [(.20,0),(.23,.58),(.30,-.82),(.27,.24),(.17,0)]
        elif name == 'junction':
            profile = [(.84,0)]
            self.arms = [Segment((.41,-.20,pi/2),.40)]
            self.gates = [.36,.46]
        elif name == 'ring':
            # Enter from the west. Pass a radial spur, take the tangent west exit.
            # The west return straight does not overlap the eastbound approach.
            r = .29
            profile = [(.24,0),(r*pi/2,pi/2),(r*pi/2,pi/2),(.24,0)]
            self.arms = [Segment((.24+r,r,0),.22)]
            self.gates = [.20,.24+r*pi/2+.05,.24+r*pi+.06]
        elif name == 'gap':
            profile = [(.90,0)]
            self.gap = (.397,.415)
        elif name == 'lights':
            profile = [(.23,0),(.21,.42),(.21,-.42),(.20,0)]
        elif name == 'mixed':
            profile = [(.58,0),(.28,-.60),(.28,.60),(.29,0)]
            self.gap = (.420,.436)
            self.arms = [Segment((.24,-.16,pi/2),.32)]
            self.gates = [.18,.30,.58]
        elif name == 'calibration':
            profile = [(.27,0),(.37,.70),(.24,-.55),(.22,0)]
        else:
            raise ValueError('UNKNOWN_TRAINING_TRACK')
        self.parts = []
        self.length = 0.
        point = (0.,0.,0.)
        for length,turn in profile:
            seg = Segment(point,length,turn)
            self.parts.append((self.length,seg))
            self.length += length
            point = seg.at(length)
        points = self.samples()
        self.bounds = tuple(f(p[ax]/1000 for p in points)+delta for f,delta in
                            ((min,-.30),(max,.30)) for ax in (0,1))

    def project(self,x,y):
        """Nominal centreline, including reference through gaps. For the judge only."""
        if len(self.parts)==1:
            return self.parts[0][1].project(x,y)
        return super().project(x,y)

    def wrong_exit(self,x,y):
        return any(abs(arm.project(x,y)[1]) < .014 for arm in self.arms)

    def snapshot(self):
        return dict(routeMm=self.samples(), gatesMm=[round(s*1000,2) for s in self.gates],
                    gapMm=[v*1000 for v in self.gap] if self.gap else None,
                    alternativesMm=[[[round(z*1000,2) for z in arm.at(s)[:2]]
                                     for s in (0,arm.length)] for arm in self.arms])


class Paint:
    def __init__(self,lane):
        self.lane = lane

    def project(self,x,y):
        # Sensor sees paint on the intended and unintended branch equally.
        s,d = self.lane.project(x,y)
        if self.lane.gap and self.lane.gap[0] <= s < self.lane.gap[1]:
            d = 1.
        for arm in self.lane.arms:
            alt = arm.project(x,y)[1]
            if abs(alt)<abs(d):
                d = alt
        return s,d


class RouteJudge(Judge):
    def __init__(self,lane,case):
        super().__init__(lane,case,PROTOCOL['targetMmS'])
        self.final_time_ms = lane.length * 1e6 * PROTOCOL['timeoutFactor']/PROTOCOL['targetMmS']
        self.gate = self.unplanned = self.longest = self.recovery = 0
        self.gap_lost = False
        self.recovered = None

    def observe(self,frame,wall,lateral):
        err,progress = super().observe(frame,wall,lateral)
        lane = self.course
        px,py = self.previous
        def reject(reason):
            if not self.critical:
                self.stop(reason)
        if abs(err) > PROTOCOL['maxBranchDistanceMm']:
            reject('WRONG_EXIT' if lane.wrong_exit(px,py) else 'OFF_ROUTE')
        if self.gate < len(lane.gates) and self.distance >= lane.gates[self.gate]:
            tangent = lane.at(self.distance)[2]
            if abs(err) > 18 or cos(frame['yaw']-tangent) < .70:
                reject('GATE_DIRECTION')
            else:
                self.gate += 1
        planned = lane.gap and lane.gap[0] <= self.distance < lane.gap[1]
        if not frame['bits'] and planned:
            self.gap_lost = True
        if self.gap_lost and self.recovered is None and self.distance>=lane.gap[1]:
            if frame['bits']:
                self.recovered = self.recovery
            else:
                self.recovery += PROTOCOL['sampleMs']
                if self.recovery>PROTOCOL['maxPlannedRecoveryMs']:
                    reject('MISSED_REACQUISITION')
        self.unplanned = (self.unplanned+PROTOCOL['sampleMs']) if not frame['bits'] and not planned else 0
        self.longest = max(self.longest,self.unplanned)
        if self.reason=='FINISHED' and (self.gate!=len(lane.gates) or
                self.gap_lost and self.recovered is None):
            reject('MISSING_GATE')
        return err,progress

    def report(self):
        row = super().report()
        # Do not let a planned, short gap count as an unexpected dropout.
        if self.reason=='FINISHED':
            row['code'] = ('LINE_LOSS' if self.longest>PROTOCOL['maxUnplannedLossMs'] else
                           'CROSS_TRACK' if row['p95Mm']>PROTOCOL['maxP95Mm'] else 'FINISHED')
            row['ok'] = row['code']=='FINISHED'
        row.update(passedGates=self.gate,requiredGates=len(self.course.gates),
                   unplannedLostMs=self.longest,recoveryMs=self.recovered)
        return row
