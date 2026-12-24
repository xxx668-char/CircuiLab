import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const tmp = join(root, '.local', 'fw')
mkdirSync(tmp, {recursive:true})

function python(code){
  const proc = spawnSync(process.env.XG_PYTHON || 'python', ['-B','-c',code], {
    cwd:root, encoding:'utf8', windowsHide:true, timeout:120000,
    env:{...process.env,TEMP:tmp,TMP:tmp,PYTHONUTF8:'1'}
  })
  assert.ifError(proc.error)
  assert.equal(proc.status,0,(proc.stdout + proc.stderr).slice(-1200))
}

test('STM32 交付件能在全新目录重建，向量表、初始堆栈、摘要与隐私校验通过',()=>python(String.raw`
from firmware import build as fw
import tempfile, json, struct, os
from pathlib import Path
with tempfile.TemporaryDirectory(dir=fw.TOOLS) as scratch:
    s = Path(scratch)
    first = fw.build(s/'initial')
    fw.TOOLS = s
    second = fw.build(s/'again')
    assert first == second
    raw = (s/'again/follower.bin').read_bytes()
    sp,entry = struct.unpack_from('<II', raw)
    assert sp==0x20020000 and 0x8000000 < entry < 0x8100000 and entry&1
    for f in (s/'again').iterdir():
        text = f.read_bytes().lower()
        for token in ('users/', 'users'+chr(92), str(Path.cwd()), str(Path.home()), 'api_key'):
            assert token.encode().lower() not in text
    assert first['verifiedOnHardware'] is False
`))

test('交付 ELF 在 Cortex-M4 执行指令，左右五路输入与原生 C 对齐，断线减速到停止',()=>python(`
from firmware.build import TOOLS, build
from firmware.bridge import Controller
from pathlib import Path
import tempfile
with tempfile.TemporaryDirectory(dir=TOOLS) as scratch:
    for speed,gain in [(.25,.16),(.12,.25),(.34,.08)]:
        d = Path(scratch)
        build(d,speed,gain)
        with Controller('native',d) as native, Controller('mcu',d) as mcu:
            for n in range(10):
                for mask in range(32):
                    pair = mcu.step(mask)
                    assert pair == native.step(mask)
                    assert all(-1 <= x <= 1 for x in pair)
            for n in range(10):
                assert mcu.step(0) == native.step(0)
            assert mcu.step(0) == (0,0)
            mcu.reset()
            assert mcu.ticks == 0
            left,right = mcu.step(1)
            assert left < right
            left,right = mcu.step(16)
            assert left > right
`))

test('故障固件逐个构建，错误引脚复用、错误 PWM 频率和常值输出分别可识别',()=>python(`
from firmware.validate import replay
from firmware.build import TOOLS, build
from pathlib import Path
import tempfile
with tempfile.TemporaryDirectory(dir=TOOLS) as scratch:
    d=Path(scratch)
    expected = build(d)
    result, rows = replay(d,'mcu',True)
    assert result['ok'] and result['cases'] == 54 and len(rows) == 54
    assert result['elf']==expected['sha256']['follower.elf']
    probes = result['mutants']
    assert probes['wrongPin']['code'] == 'PB0_PB1_ALTERNATE_FUNCTION'
    assert probes['wrongPwm']['code'] == 'PWM_BAD_PERIOD'
    assert probes['staticDuty']['output'] == (0.,1.)
    assert all(c['ok'] for c in result['checks'])
    assert [e for e in rows[9]['edges'][0] if e[1]]
`))

test('损坏固件、伪造 DLL 摘要、失效输入、错误引擎与已关闭实例均拒绝',()=>python(`
from firmware.build import TOOLS, build, digest
from firmware.bridge import Controller
from firmware.arm import _image
import tempfile, json
from pathlib import Path
def reject(fn):
    try: fn()
    except (ValueError,RuntimeError): return
    raise AssertionError("accepted bad input")
with tempfile.TemporaryDirectory(dir=TOOLS) as scratch:
    d=Path(scratch)
    for speed,gain in [(float("nan"),.16),(.01,.16),(.25,.7)]:
        reject(lambda: build(d,speed,gain))
    info=build(d)
    reject(lambda: Controller('unknown',d))
    with Controller('mcu',d) as c:
        for mask in (-1,32,1.5,None):
            reject(lambda: c.step(mask))
    reject(lambda: c.step(4))
    reject(lambda: c.reset())
    (d/'control.dll').write_bytes(b'invalid')
    info['sha256']['control.dll']=digest(d/'control.dll')
    (d/'build.json').write_text(json.dumps(info))
    reject(lambda: Controller('native',d))
    (d/'follower.bin').write_bytes(b'invalid')
    reject(lambda: _image(d/'follower.elf'))
`))

test('源码、缓存或构建清单与当前版本不符时拒绝复用，不修改交付件',()=>python(`
from firmware import build as fw
from pathlib import Path
import json, tempfile, shutil
with tempfile.TemporaryDirectory(dir=fw.TOOLS) as scratch:
    root = Path(scratch)
    delivery = root / 'out'
    original = fw.build(delivery)
    # Isolate the local trust anchor before injecting faults into its copy.
    cached = root / 'cache' / original['id']
    shutil.copytree(delivery, cached)
    fw.TOOLS = root
    assert fw.verify(delivery) == (cached, original)
    for place in (delivery, cached):
        for item in (*fw.FILES, *fw.OUTPUTS, 'build.json'):
            file = place / item
            data = file.read_bytes()
            if item == 'build.json':
                file.write_text(json.dumps(dict(original,verifiedOnHardware=True)))
            else:
                file.write_bytes(data+b'!')
            before = file.read_bytes()
            try:
                fw.verify(delivery)
            except ValueError as e:
                assert str(e) == 'FIRMWARE_INVALID_OR_STALE'
            else:
                raise AssertionError(item)
            assert file.read_bytes() == before
            file.write_bytes(data)
    assert fw.verify(delivery) == (cached, original)
`))

test('离线工具安装只写项目目录，重复执行不覆盖，摘要错误时拒绝',()=>python(String.raw`
import importlib.util, pathlib, tempfile, hashlib, zipfile
from firmware.build import TOOLS
spec=importlib.util.spec_from_file_location('setup_fw','scripts/prepare-fw.py')
setup=importlib.util.module_from_spec(spec)
spec.loader.exec_module(setup)
def no_network(*args, **kwargs):
    raise AssertionError('unexpected network access')
setup.urlopen=no_network
with tempfile.TemporaryDirectory(dir=TOOLS) as scratch:
    root=pathlib.Path(scratch)
    setup.TARGET=root/'.local'/'fw'
    whl=root/'tool.whl'
    with zipfile.ZipFile(whl,'w') as z:
        z.writestr('example/test.txt',b'example')
    h=hashlib.sha256
    data=whl.read_bytes()
    expected=h(b'example/test.txt\0'+h(b'example').digest()).hexdigest()
    setup.PACKAGES={'tool': ('example', 'https://example.org/tool.whl',len(data),h(data).hexdigest(),expected)}
    def expect_failure(fn,code):
        try: fn()
        except ValueError as err:
            assert str(err) == code, str(err)
        else:
            raise AssertionError(code)
    whl.write_bytes(data[:-1]+b'!')
    expect_failure(lambda: setup.install(wheels=root),'FW_WHEEL_MISMATCH_example')
    assert not (setup.TARGET/'tool').exists()
    whl.write_bytes(data)
    setup.install(wheels=root)
    whl.unlink()
    setup.install(check_only=True)
    setup.install()
    file=setup.TARGET/'tool'/'example'/'test.txt'
    file.write_bytes(b'changed')
    expect_failure(setup.install, 'FW_PACKAGE_MISMATCH_example')
    assert file.read_bytes()==b'changed'
`))
