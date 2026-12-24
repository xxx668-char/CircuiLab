"""Differential drive training. Only a digital mask, counters and rate reach the controller."""
from hashlib import sha256
from math import pi
from random import Random
from struct import pack
from firmware.racebuild import COUNTS
from .evaluation import CYCLE_MS
from .physics import Vehicle, Case
from .training_course import PROTOCOL, TRACKS, Lane, Paint, RouteJudge


def scenarios(suite):
    # The independent judge and the F407 SysTick configuration both use 10 ms.
    if PROTOCOL['sampleMs'] != CYCLE_MS or CYCLE_MS != 10:
        raise ValueError('TRAINING_CLOCK_MISMATCH')
    if suite == 'smoke':
        for name in TRACKS:
            yield Case(name,offset=0,seed=PROTOCOL['developmentSeed'],group='development')
        return
    if suite!='full':
        raise ValueError('TRAINING_SUITE')
    for name in TRACKS:
        for offset in PROTOCOL['offsetsMm']:
            for seed in PROTOCOL['seeds']:
                yield Case(name,offset=offset,seed=seed,group='heldout')


def attempt(ctl, cfg, case, mode, cad=None, policy=3, emit=None, step_us=1000):
    vehicle = Vehicle(cfg,case,cad)
    lane = Lane(case.track)
    paint = Paint(lane)
    judge = RouteJudge(lane,case)
    disturbance = Random('train-v2/'+str(case.seed))
    vehicle.gain = disturbance.uniform(.90,1.10)
    vehicle.mu *= disturbance.uniform(.94,1.06)
    threshold = vehicle.threshold * disturbance.uniform(.94,1.06)
    yaw_bias = disturbance.uniform(-23,23)
    ctl.reset(mode)
    part = [0.,0.]
    imu_samples = active_pi = cross = halts = peak_yaw = 0
    ctrl_hash, inputs, outputs = sha256(),sha256(),sha256()
    wheel_error, steering_sat = 0.,0
    if emit:
        emit(dict(type='lane',track=case.track,**lane.snapshot()))
    while not judge.reason:
        ms = judge.index * PROTOCOL['sampleMs']
        dark = case.track in ('lights','mixed') and 380 <= (ms%1260) <= 940
        vehicle.threshold = threshold * (.84 if dark else 1.)
        bits, _ = vehicle.sense(paint,PROTOCOL['lineWidthMm']/1000)
        counts = [round(v) & 0xffff for v in part]
        gyro = round(1000*vehicle.omega + yaw_bias + disturbance.uniform(-5,5))
        imu_ready = int(judge.index%53 != 4)
        inp = (bits,*counts,gyro,imu_ready,policy)
        cmd = ctl.step(*inp)
        left,right,state,used,target_l,target_r,vel_l,vel_r,encoder_fault = cmd
        inputs.update(pack('<6i',*inp))
        outputs.update(pack('<9i',*cmd))
        imu_samples += used
        cross += state==1
        halts += state==3
        peak_yaw = max(peak_yaw,abs(gyro))
        active_pi += policy>0 and (target_l>0 or target_r>0)
        wheel_error += abs(target_l-vel_l)+abs(target_r-vel_r)
        steering_sat += left==1000 or right==1000
        px,py = vehicle.probe()
        frame = dict(t=ms/1000,probeX=px*1000,probeY=py*1000,bits=bits,left=left/1000,
                     right=right/1000,yaw=vehicle.yaw)
        error,progress = judge.observe(frame,vehicle.wall_contact(lane.bounds),vehicle.max_lateral)
        if encoder_fault or state==3:
            judge.stop('ENCODER_FAULT' if encoder_fault else 'PROTECTIVE_HALT')
        ctrl_hash.update(pack('<I7d',ms,vehicle.x,vehicle.y,vehicle.yaw,vehicle.v,
                              vehicle.omega,vehicle.wl,vehicle.wr))
        if emit:
            emit(dict(type='sample',timeMs=ms,track=case.track,probeX=round(px*1000,4),
                      probeY=round(py*1000,4),errorMm=round(error,4),progressMm=round(progress,3),
                      bits=bits,encLeft=counts[0],encRight=counts[1],gyroMradS=gyro if imu_ready else None,
                      pwmLeft=left,pwmRight=right,targetL=target_l,targetR=target_r,
                      speedL=vel_l,speedR=vel_r,state=state))
        before = [vehicle.wl,vehicle.wr]
        if not judge.reason:
            vehicle.advance(left/1000,right/1000,PROTOCOL['sampleMs']*1000,step_us)
            for i,rate in enumerate([vehicle.wl,vehicle.wr]):
                part[i] += (before[i]+rate)*.5*PROTOCOL['sampleMs']/1000*COUNTS/(2*pi)
    row = judge.report()
    row.update(mode=mode,track=case.track,policy=policy,timeMs=row['elapsedMs'],stepUs=step_us,
               imuSamples=imu_samples,intersectionSamples=cross,feedbackSamples=active_pi,
               peakYawMradS=peak_yaw,haltSamples=halts,saturatedMs=steering_sat*PROTOCOL['sampleMs'],
               wheelMaeMmS=round(wheel_error/(2*row['samples']),3),
               motorFactor=round(vehicle.gain,5),friction=round(vehicle.mu,5),threshold=round(threshold,5),
               yawBiasMradS=round(yaw_bias,5),inputHash=inputs.hexdigest(),outputHash=outputs.hexdigest(),
               traceHash=ctrl_hash.hexdigest())
    return row
