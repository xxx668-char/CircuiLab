"""Planar, fixed-time differential drive plant. Internal units are SI."""
from dataclasses import dataclass
from math import cos, sin, sqrt, isfinite, copysign
from random import Random

# Estimates for a prototype, not measurements. See README for scope.
MODEL = dict(massKg=.42, comXMm=-22.303571, casterXMm=-91, nominalStaticFriction=.80,
             wheelInertiaKgM2=.000022, stallNm=.105, noLoadRadS=.50/.030,
             deadBand=.05, longitudinalNsM=16., sensorHeightMm=5.,
             opticalEdgeMm=2.5, opticalNoise=.018, nominalThreshold=.5,
             whiteReflectance=.87, blackReflectance=.11)
DEFAULTS = dict(probeMm=50, trackMm=120, wheelMm=60, pitchMm=10,
                speedMmS=250, controlGain=.16)
LIMITS = dict(probeMm=(40,80), trackMm=(116,160), wheelMm=(54,70),
              pitchMm=(10,10), speedMmS=(120,340), controlGain=(.08,.25))


def config_for(values):
    if not isinstance(values, dict) or values.keys() - DEFAULTS.keys():
        raise ValueError("unsupported vehicle parameter")
    cfg = {**DEFAULTS, **values}
    for key, (lo, hi) in LIMITS.items():
        v = cfg[key]
        if type(v) not in (int, float) or not isfinite(v) or not lo <= v <= hi:
            raise ValueError(f"{key} must be in [{lo}, {hi}]")
    return cfg


def clamp(x, limit):
    return min(limit, max(-limit, x))


def validate_cad(cfg, metrics):
    if metrics is None:
        return None

    def scalar(v):
        if type(v) not in (int, float) or not isfinite(v):
            raise ValueError('nonfinite CAD metric')
        return v
    def check(actual, required):
        if abs(scalar(actual)-required) > .0001:
            raise ValueError('CAD revision and simulation inputs differ')

    if not isinstance(metrics, dict):
        raise ValueError("invalid CAD data")
    try:
        check(metrics['overall'][0], 117+cfg['probeMm'])
        check(metrics['overall'][1], 24+cfg['trackMm'])
        check(metrics['travelPerTurn'], 3.141592653589793*cfg['wheelMm'])
        check(metrics['sensorHeight'], MODEL['sensorHeightMm'])
        if len(metrics['samples']) != 5:
            raise ValueError("expected five optical points")
        for i, (x,y,z) in enumerate(metrics['samples']):
            check(x, cfg['probeMm'])
            check(y, (2-i)*cfg['pitchMm'])
            check(z, MODEL['sensorHeightMm'])
        mass = scalar(metrics['totalG'])/1000.
        dx = scalar(metrics['centerOfMass'][0])/1000.
        check(metrics['centerOfMass'][1], 0.)
        ic = scalar(metrics['yawInertiaKgM2'])
        if not (.15 <= mass <= .9 and -.06 < dx <= 0. and .0005 <= ic <= .02):
            raise ValueError('unsupported mass or inertia')
        return dict(massKg=mass,comXM=dx,inertiaAxleKgM2=ic + mass*dx**2)
    except (TypeError, IndexError, KeyError) as exc:
        raise ValueError('malformed CAD metrics') from exc


@dataclass(frozen=True)
class Case:
    track: str
    offset: float = 0.
    seed: int = 42
    group: str = "baseline"
    factor: float = 1.
    fault: str = "none"


class Vehicle:
    """Drive axle frame, +X forward, +Y left, +yaw counterclockwise."""
    def __init__(self, cfg, case, cad=None):
        self.lookahead = cfg['probeMm']/1000.
        self.pitch = cfg['pitchMm']/1000.
        self.radius = cfg['wheelMm']/2000.
        self.half_track = cfg['trackMm']/2000.
        self.x, self.y, self.yaw = -self.lookahead, case.offset/1000., 0.
        self.v = self.omega = self.wl = self.wr = self.alpha = 0.
        self.mass = MODEL['massKg']
        self.d = MODEL['comXMm']/1000
        self.half_width = self.half_track + .012
        self.rear = .106
        self.front = self.lookahead + .011
        self.inertia = self.mass * (((self.front+self.rear)**2 +
                        (2*self.half_width)**2)/12. + self.d**2)
        if cad is not None:
            self.mass, self.d, self.inertia = cad['massKg'], cad['comXM'], cad['inertiaAxleKgM2']
        self.mu = MODEL['nominalStaticFriction'] * (case.factor if case.group == 'friction' else 1.)
        self.normal = .5*9.80665*self.mass * (1.-self.d*1000./MODEL['casterXMm'])
        self.gain = case.factor if case.group == 'motorGain' else 1.
        self.threshold = MODEL['nominalThreshold'] * (case.factor if case.group == 'threshold' else 1.)
        self.noise = Random(case.seed)
        self.peak_utilization = self.saturation_s = 0.
        self.max_lateral = 0.

    def probe(self):
        return self.x + self.lookahead*cos(self.yaw), self.y + self.lookahead*sin(self.yaw)

    def sense(self, course, width_m):
        """Five optical spots, finite transition width, seeded additive noise."""
        px, py = self.probe()
        u, v = -self.pitch*sin(self.yaw), self.pitch*cos(self.yaw)
        white, black = MODEL['whiteReflectance'], MODEL['blackReflectance']
        edge = MODEL['opticalEdgeMm']/1000.
        noise = MODEL['opticalNoise']
        bits, analog = 0, []
        for i in range(5):
            _, lateral = course.project(px+(2-i)*u, py+(2-i)*v)
            fraction = .5 + .5*clamp((abs(lateral)-width_m*.5)/edge, 1.)
            intensity = black + fraction*(white-black) + self.noise.uniform(-noise, noise)
            analog.append(round(intensity, 6))
            if intensity < self.threshold:
                bits |= 1 << i
        return bits, analog

    def wall_contact(self, bounds):
        # Conservative oriented bounding rectangle encloses the deck, bracket and wheels.
        x0, y0, x1, y1 = bounds
        u, v = cos(self.yaw), sin(self.yaw)
        arm = (self.front-self.rear)*.5
        half = (self.front+self.rear)*.5
        x, y = self.x + arm*u, self.y + arm*v
        w, h = half*abs(u)+self.half_width*abs(v), half*abs(v)+self.half_width*abs(u)
        return x-w <= x0 or x+w >= x1 or y-h <= y0 or y+h >= y1

    @staticmethod
    def effective_duty(duty):
        if type(duty) not in (int, float) or not isfinite(duty) or abs(duty)>1.:
            raise ValueError("missing or out-of-range drive duty")
        db = MODEL['deadBand']
        return copysign(max(abs(duty)-db, 0.)/(1.-db), duty)

    def advance(self, left, right, cycle_us=10000, step_us=1000):
        """Implicit wheel update with slip stiffness and a friction ellipse.
        Integrate body momentum separately; zero duty applies electric braking.
        """
        if step_us not in (500,1000) or cycle_us % step_us:
            raise ValueError("non-integral simulation clock")
        dt = step_us/1e6
        r, b, mass, d = self.radius, self.half_track, self.mass, self.d
        rated = MODEL['stallNm']
        t_left = rated*self.effective_duty(left)*self.gain
        t_right = rated*self.effective_duty(right)
        k = MODEL['longitudinalNsM'] * self.mu/MODEL['nominalStaticFriction']
        j_dt = MODEL['wheelInertiaKgM2']/dt
        drag = j_dt + rated/MODEL['noLoadRadS']
        coupling = drag + k*r*r
        max_force = self.mu*self.normal
        v, yaw_rate = self.v, self.omega
        wl, wr = self.wl, self.wr
        for _ in range(cycle_us//step_us):
            lateral = .5*mass*abs(v*yaw_rate + d*self.alpha)
            self.max_lateral = max(self.max_lateral, lateral/max_force)
            available = sqrt(max(0., max_force*max_force - lateral*lateral))
            vl, vr = v-b*yaw_rate, v+b*yaw_rate
            tl, tr = j_dt*wl + t_left, j_dt*wr + t_right
            # Solve J dw/dt = tau_motor - r*F and F = k*(r*w-v) together.
            fl = clamp(k*(r*tl-drag*vl)/coupling, available)
            fr = clamp(k*(r*tr-drag*vr)/coupling, available)
            wl, wr = (tl-r*fl)/drag, (tr-r*fr)/drag
            peak = max(abs(fl), abs(fr))
            self.peak_utilization = max(self.peak_utilization, peak/max_force)
            if peak >= available:
                self.saturation_s += dt
            acc = (fl+fr)/mass + d*yaw_rate*yaw_rate
            self.alpha = (b*(fr-fl) - mass*d*v*yaw_rate)/self.inertia
            # Midpoint integration of the axle in world coordinates.
            vm, wm = v + .5*acc*dt, yaw_rate + .5*self.alpha*dt
            angle = self.yaw + .5*wm*dt
            self.x += dt*vm*cos(angle)
            self.y += dt*vm*sin(angle)
            self.yaw += dt*wm
            v += acc*dt
            yaw_rate += self.alpha*dt
        self.v, self.omega, self.wl, self.wr = v, yaw_rate, wl, wr
