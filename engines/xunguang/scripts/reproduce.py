"""Offline verification and optional replay from a trusted copy of the application."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import os
import re
import stat
import sys
import subprocess
from tempfile import TemporaryDirectory
import zipfile

ROOT = Path(__file__).resolve().parents[1]
HEX = re.compile(r"[0-9a-fA-F]{64}")
RESERVED = re.compile(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", re.I)
MIB = 1 << 20
TRAINING_SOURCES = frozenset({
    'sim/training_course.py', 'sim/training_runner.py', 'sim/training.py', 'sim/training.json',
    'firmware/race.c', 'firmware/race.h', 'firmware/race_target.c', 'firmware/racebuild.py'
})


def require(ok, code):
    if not ok:
        raise ValueError(code)


def unique(items):
    obj = {}
    for key, value in items:
        require(key not in obj, "DUPLICATE_JSON_FIELD")
        obj[key] = value
    return obj


def obj(data):
    result = json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique)
    require(isinstance(result, dict), "EXPECTED_JSON_OBJECT")
    return result


def check_name(name):
    require(isinstance(name, str) and len(name) <= 640, "INVALID_PATH")
    for part in name.split('/'):
        require(part and not part.endswith(('.', ' ')) and not RESERVED.fullmatch(part)
                and not re.search(r'[\\:*?"<>|\x00-\x1f]', part), "INVALID_PATH")


def snapshot(path, external_digest=None):
    """Bounded file reader. Archive members are never extracted."""
    data, seen, size = {}, set(), 0

    def add(name, declared, read):
        nonlocal size
        check_name(name)
        require(name.casefold() not in seen, 'DUPLICATE_FILE')
        seen.add(name.casefold())
        size += declared
        require(len(data)<4096 and declared<=64*MIB and size<=256*MIB, "BUNDLE_TOO_LARGE")
        payload = read()
        require(len(payload) == declared, 'SIZE_MISMATCH')
        data[name] = payload

    require(not path.is_symlink() and not path.is_junction(), 'LINK_NOT_ALLOWED')
    if path.is_dir():
        require(external_digest is None, 'SHA256_REQUIRES_ZIP')

        def visit(folder):
            for member in folder.iterdir():
                require(not member.is_symlink() and not member.is_junction(), "LINK_NOT_ALLOWED")
                if member.is_dir():
                    visit(member)
                else:
                    require(member.is_file(), "NON_REGULAR_FILE")
                    add(member.relative_to(path).as_posix(), member.stat().st_size, member.read_bytes)
        visit(path)
        zip_hash = None
    else:
        require(path.is_file(), "BUNDLE_NOT_FOUND")
        with path.open('rb') as stream:
            digest = sha256()
            while chunk := stream.read(MIB):
                digest.update(chunk)
            zip_hash = digest.hexdigest()
            if external_digest is not None:
                require(HEX.fullmatch(external_digest) and zip_hash == external_digest.lower(),
                        "ZIP_SHA256_MISMATCH")
            stream.seek(0)
            with zipfile.ZipFile(stream) as z:
                require(len(z.infolist())<=4096, "BUNDLE_TOO_LARGE")
                for member in z.infolist():
                    mode = stat.S_IFMT(member.external_attr >> 16)
                    require(mode in (0, stat.S_IFDIR, stat.S_IFREG), "LINK_NOT_ALLOWED")
                    require(member.filename == member.orig_filename, "INVALID_PATH")
                    if member.is_dir():
                        check_name(member.filename[:-1])
                        require(member.file_size == 0, 'INVALID_DIRECTORY')
                        continue
                    add(member.filename, member.file_size, lambda: z.read(member))
    return data, zip_hash


def verify(data):
    require('manifest.json' in data and 'project.json' in data, "INCOMPLETE_BUNDLE")
    files = obj(data['manifest.json']).get('files')
    require(isinstance(files, list) and files, "EMPTY_MANIFEST")
    listed = set()
    for entry in files:
        require(isinstance(entry, dict), "INVALID_MANIFEST")
        f = entry.get('file')
        check_name(f)
        require(f != 'manifest.json' and f not in listed, "DUPLICATE_MANIFEST_ENTRY")
        listed.add(f)
        require(f in data, "MISSING_FILE")
        require(type(entry.get('bytes')) is int and len(data[f])==entry['bytes'], 'SIZE_MISMATCH')
        require(sha256(data[f]).hexdigest() == entry.get('sha256'), 'CHECKSUM_MISMATCH')
    require(listed == set(data)-{'manifest.json'}, 'UNLISTED_FILE')
    project = obj(data['project.json'])
    require(isinstance(project.get('spec'), dict), 'MISSING_SPEC')
    return project


def known_sources(data, use_sim, legacy=False):
    # Compare, but never import arbitrary modules from a supplied archive.
    legacy_hash = sha256()
    for folder in (['firmware','sim'] if use_sim else ['firmware']):
        trusted = {folder+'/'+p.name:p for p in (ROOT/folder).iterdir()
                   if p.suffix in ('.py','.json','.ld','.c','.h','.cs')}
        require(trusted, 'LOCAL_SOURCES_MISSING')
        for name, local in sorted(trusted.items()):
            if legacy and name in TRAINING_SOURCES:
                continue
            require(data.get(name)==local.read_bytes(), 'SOURCE_MISMATCH')
            if legacy and folder=='sim' and local.suffix=='.py':
                # The original simulator hashes its own set of Python modules.
                legacy_hash.update(local.name.encode())
                legacy_hash.update(local.read_text(encoding='utf-8').encode())
    return legacy_hash.hexdigest() if legacy and use_sim else None


def scene_requests(mode, data, speed):
    suites = {'native': [('single','single'),('full','full'),('faults','faults'),('tune','tune')],
              'mcu': [('mcu','single'),('mcuFull','full'),('mcuFaults','faults')]}
    selected = []
    for name, suite in suites[mode]:
        file = name + '/report.json'
        if file in data:
            old = obj(data[file])
            require(old['suite']==suite and old['mode']==mode, 'WRONG_REPORT')
            selected.append((suite, old))
    return selected or [('full' if speed == 250 else 'single', None)]


# Load the candidate control DLL only in a disposable Python child. Windows
# releases its file lock on exit so the isolated build can be removed reliably.
WORKER = """
import sys,json
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from firmware import build
payload = json.load(sys.stdin)
if payload['mode'] in ('mcu','training'):
    import firmware.arm
build.TOOLS=Path(sys.argv[2])
if payload['mode']=='training':
    from sim.training import run
    payload.pop('mode')
    result=run(payload,emit=lambda event: None)
elif payload.get('wave'):
    from firmware.validate import replay
    meta, frames = replay(Path(payload['buildDir']))
    result = dict(**meta, waveforms=frames)
else:
    from sim.__main__ import request
    samples = []
    def collect(event):
        if event['type']=='frame':
            samples.append(event['frame'])
    result=request(payload,emit=collect)
    if payload.get('live'):
        result['frames']=samples
print(json.dumps(result,ensure_ascii=True,allow_nan=False,separators=(',',':')))
"""


def execute(tmp, request):
    proc = subprocess.run([sys.executable,'-I','-B','-c',WORKER,str(ROOT),tmp],
                          input=json.dumps(request, default=str).encode('ascii'),
                          cwd=tmp, capture_output=True, timeout=1200,
                          creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    require(proc.returncode==0, 'SIMULATION_FAILED')
    return obj(proc.stdout)


def strict_inputs(data, project):
    require(project.get('spec',{}).get('speedMmS')==250, 'ACCEPTANCE_SPEED_REQUIRED')
    required = ['single','mcu','full','mcuFull','faults','mcuFaults']
    for name in required:
        require(name+'/report.json' in data, 'MISSING_ACCEPTANCE_SUITE')
    for name in ('mcu/trace.json','single/trace.json','wave/waveforms.json','cad/checks.json',
                 'cad/review.step','cad/geometry.json','build/build.json'):
        require(name in data, 'MISSING_ACCEPTANCE_EVIDENCE')
    cad = obj(data['cad/checks.json'])
    require(cad.get('ok') and cad.get('checks') and all(c.get('ok') for c in cad['checks']), 'INVALID_CAD_RECORD')
    for desktop, firmware in (('full','mcuFull'),('faults','mcuFaults')):
        records = [obj(data[name+'/report.json'])['rows'] for name in (desktop,firmware)]
        require(len(records[0])==len(records[1])==(54 if desktop=='full' else 4), 'INCOMPLETE_CASES')
        keys = ('case','traceHash','samples','ok','code')
        require(all(a[k]==b[k] for a,b in zip(*records) for k in keys), 'PLATFORM_DIFFERS')


def sim_inputs(data, project):
    cfg = {k:project['spec'][k] for k in ('trackMm','wheelMm','probeMm','speedMmS','controlGain')}
    geom = project.get('cadMetrics')
    if 'cad/geometry.json' in data:
        exported = obj(data['cad/geometry.json'])['metrics']
        require(geom is None or geom == exported, 'CAD_RECORDS_DISAGREE')
        geom = exported
    require(geom is not None, 'MISSING_CAD_METRICS')
    return cfg, geom


def training_replay(tmp, data, project):
    """Rebuild from trusted sources and compare the complete paired record."""
    cfg, geom = sim_inputs(data, project)
    saved = obj(data['training/training.json'])
    require(saved.get('suite')=='full' and saved.get('qualified') is True and
            saved.get('total')==180 and saved.get('matched')==90 and
            saved.get('critical')==0 and saved.get('simulationOnly') is True and
            saved.get('verifiedOnHardware') is False, 'INVALID_TRAINING_RECORD')
    out = Path(tmp)/'training'
    current = execute(tmp, dict(mode='training', suite='full', config=cfg,
                                cadMetrics=geom, outDir=out))
    require(current.get('ok') is True and current.get('qualified') is True and
            current.get('matched')==90 and current.get('total')==180, 'TRAINING_FAILED')
    # Read only the newly built outputs. No archive member is executed or
    # allowed to determine a file path, a compiler option or a test scenario.
    for path in (out/'build').iterdir():
        require(path.read_bytes()==data.get('training/build/'+path.name), 'TRAINING_BUILD_CHANGED')
    for path in out.glob('*.json'):
        if path.name!='training.json':
            require(path.read_bytes()==data.get('training/'+path.name), 'TRAINING_TRACE_CHANGED')
    regenerated = obj((out/'training.json').read_bytes())
    canonical = lambda o: json.dumps(o,sort_keys=True,allow_nan=False)
    require(canonical(saved)==canonical(regenerated), 'TRAINING_REPORT_CHANGED')
    if 'training' in project.get('steps',{}):
        entry = project['steps']['training']
        require(entry.get('ok') is True and entry.get('elf')==current['trainingElf']
                and entry.get('training')==current, 'TRAINING_INDEX_CHANGED')
    return dict(rebuilt=True, identicalTrace=True, **{k:current[k] for k in (
        'qualified','passed','total','matched','critical','trainingElf','rowsHash','rulesHash')})


def replay(data, project, options, result):
    if options.strict:
        strict_inputs(data,project)
    has_training = 'training' in project.get('steps',{}) or any(k.startswith('training/') for k in data)
    training = options.training or (options.strict and has_training)
    if training:
        require('training/training.json' in data, 'MISSING_TRAINING_REPORT')
    run_sim = options.algorithm or options.mcu
    if options.rebuild or run_sim:
        require('build/build.json' in data, 'MISSING_BUILD')
    # Only the complete pre-training source layout is eligible. A partial
    # package or an altered source file does not activate compatibility mode.
    legacy = not has_training and TRAINING_SOURCES.isdisjoint(data)
    legacy_hash = known_sources(data, run_sim or training, legacy)
    local = os.environ.get('XG_FW_ROOT')
    require(not local or Path(local).is_absolute(), 'XG_FW_ROOT_MUST_BE_ABSOLUTE')
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ROOT))
    from firmware import build as fw
    if options.mcu or training:
        require((fw.TOOLS/'arm/unicorn').is_dir(), 'UNICORN_REQUIRED')
    require(fw.ZIG.is_file(), 'LOCAL_ZIG_REQUIRED')
    spec = project['spec']
    speed, gain = spec['speedMmS'], spec['controlGain']
    require(type(speed) in (float,int) and type(gain) in (float,int)
            and 120<=speed<=340 and .08<=gain<=.25, 'INVALID_CONTROL_SETTINGS')
    if training:
        with TemporaryDirectory(dir=fw.TOOLS, prefix='reproduce-training-') as tmp:
            result['training'] = training_replay(tmp, data, project)
        if not options.rebuild and not run_sim:
            return
    old_build = obj(data['build/build.json'])
    with TemporaryDirectory(dir=fw.TOOLS, prefix='reproduce-') as tmp:
        # The original Windows DLL must remain unloadable from the source bundle.
        # Use a fresh compiler cache and produce the complete firmware in isolation.
        fw.TOOLS = Path(tmp)
        target = Path(tmp)/'output'
        info = fw.build(target, speed/1000., gain)
        require(info['id']==old_build['id'], 'BUILD_ID_CHANGED')
        for name in ('follower.elf','follower.bin'):
            digest = info['sha256'][name]
            require(digest == old_build['sha256'][name] and
                    sha256(data['build/'+name]).hexdigest() == digest, 'FIRMWARE_DIFFERS')
        result.update(rebuilt=True, elf=info['sha256']['follower.elf'], bin=info['sha256']['follower.bin'])
        if not run_sim:
            return
        cfg, geom = sim_inputs(data, project)
        if options.strict:
            wave = execute(tmp, dict(mode='mcu',wave=True,buildDir=target))
            require(wave==obj(data['wave/waveforms.json']) and wave['ok'], 'WAVEFORM_CHANGED')
            result.update(waveCases=wave['cases'], comparedCaseDigests=58)
        for mode, enabled in [('native',options.algorithm),('mcu',options.mcu)]:
            if not enabled:
                continue
            for suite, old in scene_requests(mode,data,speed):
                req = dict(suite=suite, mode=mode, config=cfg, cadMetrics=geom, buildDir=target)
                if old and suite == 'single':
                    case = old['rows'][0]['case']
                    req.update(track=case['track'], seed=case['seed'], offsetMm=case['offset'], live=options.strict)
                report = execute(tmp, req)
                item = dict(mode=mode, suite=suite, passed=report['ok'],
                            cases=len(report['rows']), matched=None, identicalTrace=None)
                result['runs'].append(item)
                if options.strict and suite=='single':
                    key = 'mcu' if mode=='mcu' else 'single'
                    trace = obj(data[key+'/trace.json'])
                    require(report['frames']==trace['frames'] and trace['course']['track']==req['track'],
                            'SAVED_TRACE_CHANGED')
                    item['comparedFrames']=len(report['frames'])
                if old is not None:
                    keys = ('ok','mode','suite','config','rulesHash','firmwareId','cad')
                    require(old['sourceHash']==(legacy_hash or report['sourceHash']) and
                            all(old[k]==report[k] for k in keys), 'REPORT_INPUT_OR_STATUS_CHANGED')
                    rows = report['rows']
                    recorded = old['rows']
                    require(len(recorded)==len(rows), 'ROW_COUNT_CHANGED')
                    if suite=='tune':
                        item['matched'] = old['recommendedGain']==report['recommendedGain'] and recorded==rows
                        item['identicalTrace'] = all(a['traceHash']==b['traceHash']
                            for x,y in zip(recorded,rows) for a,b in zip(x['cases'],y['cases']))
                    else:
                        item['matched'] = all(a['case']==b['case'] and a['code']==b['code']
                                              and a['ok']==b['ok'] for a,b in zip(recorded,rows))
                        item['identicalTrace'] = all(a['traceHash']==b['traceHash']
                                                     for a,b in zip(recorded,rows))
                    require(item['matched'], 'RUN_VERDICT_CHANGED')
                    require(recorded==rows, 'TRACE_OR_MEASUREMENTS_CHANGED')
                require(item['passed'], 'RUN_DID_NOT_PASS')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path, nargs='?', default=ROOT)
    parser.add_argument('--sha256', help="external ZIP SHA-256")
    parser.add_argument('--rebuild', action='store_true', help='fresh local cross-compilation')
    parser.add_argument('--algorithm', action='store_true', help='rebuild and run native suite')
    parser.add_argument('--mcu', action='store_true', help='rebuild and run virtual firmware')
    parser.add_argument('--training', action='store_true', help='require and replay the paired optical training suite')
    parser.add_argument('--strict', action='store_true', help='require both full suites, live traces, negative controls, PWM playback and any included optical training')
    options = parser.parse_args()
    if options.strict:
        options.algorithm = options.mcu = True
    result = dict(ok=False, integrity=False, rebuilt=False, runs=[], hardwareTested=False)
    try:
        data, digest = snapshot(options.bundle, options.sha256)
        project = verify(data)
        result.update(integrity=True, zipSha256=digest, checkedFiles=len(data)-1)
        if options.rebuild or options.algorithm or options.mcu or options.training:
            replay(data,project,options,result)
        result['ok'] = True
    except Exception as exc:
        name = str(exc)
        result['error'] = name if re.fullmatch('[A-Z_0-9]{2,70}', name) else type(exc).__name__
    print(json.dumps(result, ensure_ascii=True, separators=(',',':')))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
