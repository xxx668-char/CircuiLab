"""Continuous centre lines in metres. No controller has access to this geometry."""
from math import atan2, cos, hypot, pi, sin, tau


class Segment:
    def __init__(self, start, length, turn=0.0):
        self.x, self.y, self.a = start
        self.length = length
        self.turn = turn
        self.cos, self.sin = cos(self.a), sin(self.a)
        if turn:
            self.r = length / turn
            self.cx = self.x - self.r * self.sin
            self.cy = self.y + self.r * self.cos

    def at(self, s):
        if not self.turn:
            return self.x + self.cos*s, self.y + self.sin*s, self.a
        angle = self.a + s / self.r
        return self.cx + self.r*sin(angle), self.cy - self.r*cos(angle), angle

    def project(self, x, y):
        if not self.turn:
            along = (x-self.x)*self.cos + (y-self.y)*self.sin
        else:
            # Find the closest angle in an arc no longer than a quarter turn.
            dx, dy = x-self.cx, y-self.cy
            sign = 1 if self.r > 0 else -1
            rel = (atan2(sign*dx, -sign*dy) - self.a + pi) % tau - pi
            along = self.r * rel
            if along < 0 and abs(rel) > pi/2:
                ex, ey, _ = self.at(self.length)
                if hypot(x-ex, y-ey) < hypot(x-self.x, y-self.y):
                    along = self.length
        s = min(self.length, max(0., along))
        px, py, angle = self.at(s)
        dx, dy = x-px, y-py
        dist = hypot(dx, dy)
        return s, dist if dy*cos(angle)-dx*sin(angle) >= 0 else -dist


class Course:
    def __init__(self, name):
        if name not in ("straight", "s", "circle", "cal-left", "cal-right"):
            raise ValueError("track must be straight, s or circle")
        self.name = name
        self.loop = name == "circle"
        self.parts = []
        pos = (0., 0., 0.)
        if name in ("cal-left", "cal-right"):
            # Different radii, turn angles and lengths from every reserved lane.
            a = pi/3 if name == 'cal-left' else -pi/3
            r = .36 if name == 'cal-left' else .63
            specification = [(.15, 0), (r*abs(a), a), (.1, 0),
                             (r*abs(a), -a), (.2, 0)]
        elif name == "s":
            arc = .4*pi/4
            turns = [(arc, k*pi/4) for k in (1, -1, -1, 1)]
            specification = [(.25, 0), *turns, (.25, 0)]
        elif self.loop:
            specification = [(.5*pi/2, pi/2)]*4
        else:
            specification = [(2., 0)]
        self.length = 0.
        for length, turn in specification:
            seg = Segment(pos, length, turn)
            self.parts.append((self.length, seg))
            self.length += length
            pos = seg.at(length)
        self.end = pos
        # Empty floor with four walls 0.30 m outside the path bounding box.
        # Axis extrema of these three specific paths all occur at segment ends.
        pts = [seg.at(0) for _, seg in self.parts] + [pos]
        self.bounds = (min(p[0] for p in pts)-.3, min(p[1] for p in pts)-.3,
                       max(p[0] for p in pts)+.3, max(p[1] for p in pts)+.3)

    def at(self, distance):
        s = max(0., min(distance, self.length))
        for base, seg in reversed(self.parts):
            if s >= base:
                return seg.at(s-base)

    def samples(self):
        count = int(self.length/.01)+1
        return [[round(v*1000, 3) for v in self.at(self.length*i/count)[:2]]
                for i in range(count+1)]

    def project(self, x, y):
        """Arc length and signed distance. A rounded end cap covers the finish line."""
        if self.loop:
            return (.5*(atan2(x, .5-y) % tau), .5-hypot(x, .5-y))
        if self.name == "straight":
            return self.parts[0][1].project(x, y)
        position, distance = 0., float('inf')
        for base, seg in self.parts:
            s, d = seg.project(x, y)
            if abs(d) < abs(distance):
                position, distance = base+s, d
        return position, distance
