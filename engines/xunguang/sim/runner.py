"""Closed loop. The controller receives the 5-bit reading and nothing else."""
from hashlib import sha256
from json import dumps
from struct import pack
from .course import Course
from .physics import Vehicle
from .evaluation import Judge, RULES, CYCLE_MS


def run(controller, cfg, case, on_frame=None, step_us=RULES['stepUs'], cad=None):
    vehicle, course = Vehicle(cfg, case, cad), Course(case.track)
    judge = Judge(course, case, cfg['speedMmS'])
    controller.reset()
    trace_hash = sha256()
    mcu = getattr(controller, 'mode', None)=='mcu'
    if mcu:
        if controller.cpu.elf_digest != controller.info['sha256']['follower.elf']:
            raise ValueError('SIM_MCU_IMAGE_MISMATCH')
        wave_hash, pulse_evidence = sha256(), []
    index = 0
    first_fault = None
    stop_position = None
    at_fault = None
    stopped_ms = None
    while True:
        time_ms = index*CYCLE_MS
        sensed, raw = vehicle.sense(course, RULES['lineWidthMm']/1000.)
        bits = sensed
        fault_active = case.fault=='reverse' or (case.fault!='none' and time_ms>=500)
        if fault_active:
            if at_fault is None:
                at_fault = time_ms
                stop_position = vehicle.x
            if case.fault=='reverse':
                bits = int(f"{bits:05b}"[::-1], 2)
            elif case.fault=='white':
                bits = 0
            elif case.fault!='cut':
                raise ValueError("unknown fault injection")
        out_left, out_right = controller.step(bits)
        # Check even the final control sample, which does not advance the plant.
        vehicle.effective_duty(out_left)
        vehicle.effective_duty(out_right)
        left, right = (0., 0.) if fault_active and case.fault=='cut' else (out_left, out_right)
        px, py = vehicle.probe()
        frame = dict(t=time_ms/1000., x=vehicle.x*1000., y=vehicle.y*1000., yaw=vehicle.yaw,
                     probeX=px*1000., probeY=py*1000., speedMmS=vehicle.v*1000.,
                     bits=bits, physicalBits=sensed, raw=raw, left=left, right=right,
                     commandLeft=out_left, commandRight=out_right, omega=vehicle.omega,
                     wheelL=vehicle.wl, wheelR=vehicle.wr)
        if mcu:
            timing = controller.cpu.last
            if (not timing or timing['mask'] != bits
                    or timing['t0'] != time_ms*1000000
                    or timing['t1'] != (time_ms+CYCLE_MS)*1000000):
                raise ValueError("SIM_MCU_CYCLE_MISMATCH")
            wave_hash.update(dumps(timing,sort_keys=True,separators=(',',':')).encode()+b'\n')
            frame['waveform'] = timing
            if index in (0,1):
                pulse_evidence.append(timing)
        error, progress = judge.observe(frame, vehicle.wall_contact(course.bounds),
                                        vehicle.max_lateral)
        frame.update(errorMm=error, progressMm=progress)
        trace_hash.update(pack('<I2B12d', index, bits, sensed, vehicle.x, vehicle.y,
                               vehicle.yaw, left, right, out_left, out_right, *raw))
        if fault_active and first_fault is None:
            first_fault = dict(frame)
        if fault_active and stopped_ms is None and abs(vehicle.v)<.001 and not left and not right:
            stopped_ms = time_ms
        if on_frame:
            on_frame(frame)
        if judge.reason:
            break
        vehicle.advance(left, right, CYCLE_MS*1000, step_us)
        index += 1
    row = judge.report()
    row.update(peakTraction=round(vehicle.peak_utilization, 6),
               peakLateral=round(vehicle.max_lateral, 6),
               saturatedMs=round(vehicle.saturation_s*1000, 3),
               terminalSpeedMmS=round(vehicle.v*1000, 3),
               stepUs=step_us, traceHash=trace_hash.hexdigest())
    if mcu:
        row.update(virtualTarget='Unicorn Cortex-M4 + GPIO/TIM3/SysTick model',
                   waveformHash=wave_hash.hexdigest(), firstCycles=pulse_evidence)
    if first_fault:
        row.update(firstFault=first_fault, stopMs=stopped_ms,
                   driftMm=round((vehicle.x-stop_position)*1000, 3))
    return row
