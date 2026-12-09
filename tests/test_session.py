# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 codo70. Scale protocols based on openScale (C) olie.xdev, GPL-3.0-or-later.
"""Offline tests with fake devices. Run: python3 tests/test_session.py custom_components/beurer_ble"""
import asyncio, struct, sys, types, importlib.util, pathlib
pkg_dir = pathlib.Path(sys.argv[1])
# stub bleak (no Home Assistant / bleak needed)
bleak = types.ModuleType("bleak"); bleak.BleakClient = object; sys.modules["bleak"] = bleak
exc = types.ModuleType("bleak.exc")
class BleakError(Exception): pass
exc.BleakError = BleakError; sys.modules["bleak.exc"] = exc; bleak.exc = exc
pkg = types.ModuleType("bf"); pkg.__path__ = [str(pkg_dir)]; sys.modules["bf"] = pkg
def load(name):
    spec = importlib.util.spec_from_file_location(f"bf.{name}", pkg_dir / f"{name}.py")
    m = importlib.util.module_from_spec(spec); sys.modules[f"bf.{name}"] = m; spec.loader.exec_module(m); return m
gatt = load("gatt"); devices = load("devices"); proto = load("sanitas_protocol"); sess = load("sanitas_session")
std = load("standard_session"); bpm = load("bpm_session")

S = 0xF7
UID = 0x65
def meas_payload(ts, kg, imp, fat, water, muscle, bone):
    return struct.pack(">IHHHHHH", ts, int(kg*1000/50), imp, int(fat*10), int(water*10), int(muscle*10), int(bone*1000/50))

class FakeScale:
    """Answers like a BF700. Only responds to start byte 0xF7."""
    def __init__(self): self.cb=None; self.acks=[]; self.writes=[]
    async def start_notify(self, uuid, cb): self.cb=cb
    def send(self, *frames):
        for f in frames: asyncio.get_running_loop().call_soon(self.cb, None, bytearray(f))
    async def write_gatt_char(self, uuid, data, response=True):
        self.writes.append(bytes(data))
        d=bytes(data)
        if d[0]==0xE6: return  # wrong family: no answer
        if d[0]==0xF6: self.send(bytes([0xF6,0x00,0x20])); return
        if d[0]==0xF9: return
        if d[1]==0xF1: self.acks.append(d); return
        cmd=d[1]
        if cmd==0x4F: self.send(bytes([S,0xF0,0x4F,0x00,87,0,0,1,0,0,0,3]))
        elif cmd==0x33:
            self.send(bytes([S,0xF0,0x33,0x00,1,8]))
            name=b"COD"
            self.send(bytes([S,0x34,1,1])+struct.pack(">Q",UID)+name+bytes([85]))
        elif cmd==0x41:
            uid=struct.unpack(">Q",d[2:10])[0]; assert uid==UID
            r1=meas_payload(1764200000,80.0,500,22.3,55.1,38.4,3.2)
            r2=meas_payload(1764300000|0x80000000,79.5,510,22.0,55.4,38.6,3.2)
            self.send(bytes([S,0xF0,0x41,4]))
            for i,r in enumerate([r1,r2]):
                self.send(bytes([S,0x42,4,2*i+1])+r[:8], bytes([S,0x42,4,2*i+2])+r[8:])

async def main():
    fake=FakeScale()
    s=sess.SanitasSession(fake, 0xE7)   # wrong guess on purpose -> fallback
    sess.ACK_TIMEOUT=0.3
    await s.run(listen_time=0.2)
    assert s.start_byte==0xF7, hex(s.start_byte)
    assert s.status.battery==87
    u=s.users[UID]; assert u.initials=="COD" and u.birth_year==1985, u
    ms=sorted(s.measurements[UID], key=lambda m:m.timestamp)
    assert len(ms)==2, ms   # refetch must not duplicate
    assert ms[1].timestamp==1764300000 and ms[1].weight_kg==79.5 and ms[1].fat_pct==22.0 and ms[1].bone_kg==3.2, ms[1]
    assert not any(w[1]==0x43 for w in fake.writes if len(w)>1), "must not delete"
    assert len(fake.acks)==1+4*2, len(fake.acks)
    print("OK", ms[1])
asyncio.run(main())
assert proto.start_byte_for_name("BEURER BF700")==0xF7
assert proto.start_byte_for_name("BF700")==0xE7
assert proto.is_supported_name("Beurer BF710") and not proto.is_supported_name("Shelly")
print("sanitas name tests OK")

# ---------------------------------------------------------------- device detection
I = devices.identify
assert I("BEURER BF700").family == "sanitas"
assert I("BF710").family == "sanitas"
assert I("BF720").family == "standard" and I("BF720").user_list[1].startswith("00000001")
assert I("Beurer BF600").user_list[0].startswith("0000fff0")
assert I("SBF72").family == "standard" and I("SBF70").family == "sanitas"
assert I("BM85").family == "bpm" and I("Beurer BM 54").family == "bpm"
assert I("XYZ", ["00001810-0000-1000-8000-00805f9b34fb"]).family == "bpm"
assert I("BF450") is None and I("Shelly") is None and I("BMW-Key") is None
print("detection OK")

# ---------------------------------------------------------------- SFLOAT / BP parsing
assert gatt.sfloat(0x0078) == 120 and gatt.sfloat(0xF4D2) == 123.4
def bp_packet(sys_, dia, mean, dt, pulse, user, status, swap_pulse=False):
    flags = 0x02 | 0x04 | 0x08 | 0x10
    p = struct.pack("<BHHH", flags, sys_, dia, mean) + struct.pack("<HBBBBB", *dt)
    p += struct.pack(">H" if swap_pulse else "<H", pulse) + bytes([user]) + struct.pack("<H", status)
    return p
from datetime import timezone
# standard User ID is an index from 0: byte 1 = user 2
u, ts, v = bpm.parse_bp_measurement(bp_packet(128, 84, 99, (2026, 11, 27, 8, 30, 0), 66, 1, 0x0004, swap_pulse=True), timezone.utc)
assert u == 2 and v["systolic"] == 128 and v["diastolic"] == 84 and v["pulse"] == 66 and v["irregular_pulse"], v
assert ts == 1795768200, ts
print("bp parse OK", v)

# ---------------------------------------------------------------- fake GATT client
class Char:
    def __init__(self, uuid): self.uuid = uuid; self.properties = ["read", "write", "notify", "indicate"]
class Svc:
    def __init__(self, uuid, chars): self.uuid = uuid; self.chars = {c: Char(c) for c in chars}; self.characteristics = list(self.chars.values())
    def get_characteristic(self, u): return self.chars.get(u)
class Services:
    def __init__(self, svcs): self.s = {x.uuid: x for x in svcs}
    def get_service(self, u): return self.s.get(u)
    def __iter__(self): return iter(self.s.values())
class FakeGatt:
    def __init__(self, svcs): self.services = Services(svcs); self.cbs = {}; self.writes = []; self.paired = False
    def send(self, uuid, data):
        asyncio.get_running_loop().call_soon(self.cbs[uuid], None, bytearray(data))
    async def start_notify(self, char, cb): self.cbs[char.uuid] = cb
    async def read_gatt_char(self, char): return bytearray([64])
    async def pair(self): self.paired = True
    async def write_gatt_char(self, char, data, response=True):
        self.writes.append((char.uuid, bytes(data))); self.on_write(char.uuid, bytes(data))
    def on_write(self, uuid, data): pass

U = gatt.uuid16
class FakeBM85(FakeGatt):
    def __init__(self):
        super().__init__([Svc(U(0x1810), [U(0x2A35), U(0x2A08)]), Svc(U(0x180F), [U(0x2A19)])])
    async def start_notify(self, char, cb):
        await super().start_notify(char, cb)
        self.send(U(0x2A35), bp_packet(120, 80, 93, (2026, 11, 26, 7, 0, 0), 70, 0, 0, swap_pulse=True))
        self.send(U(0x2A35), bp_packet(131, 86, 101, (2026, 11, 27, 7, 5, 0), 72, 0, 0, swap_pulse=True))

async def test_bpm():
    s = bpm.BPMSession(FakeBM85(), timezone.utc)
    task = asyncio.create_task(s.run(0))
    await asyncio.sleep(0.05); s.on_disconnect()   # monitor hangs up after sending
    await task
    ms = s.measurements["1"]
    assert len(ms) == 2 and ms[1]["systolic"] == 131 and ms[1]["pulse"] == 72, ms
    assert s.battery == 64 and s.persons == {"1": "Benutzer 1"}
    assert any(u == U(0x2A08) and len(d) == 7 for u, d in s._client.writes), "BPM clock not set"
    print("bpm session OK")
asyncio.run(test_bpm())

# ---------------------------------------------------------------- standard scale (BF720)
def weight_packet(kg, dt, user):
    return struct.pack("<BH", 0x02 | 0x04, round(kg / 0.005)) + struct.pack("<HBBBBB", *dt) + bytes([user])
def bodycomp_packet(fat, dt, user, muscle, soft_lean, water, imp):
    flags = 0x0002 | 0x0004 | 0x0010 | 0x0080 | 0x0100 | 0x0200
    return (struct.pack("<HH", flags, round(fat * 10)) + struct.pack("<HBBBBB", *dt) + bytes([user])
            + struct.pack("<HHHH", round(muscle * 10), round(soft_lean / 0.005), round(water / 0.005), round(imp * 10)))

class FakeBF720(FakeGatt):
    CODE = 4711
    def __init__(self):
        super().__init__([Svc(U(0x181D), [U(0x2A9D)]), Svc(U(0x181B), [U(0x2A9C)]), Svc(U(0x181C), [U(0x2A9F)]),
                          Svc(U(0xFFFF), [U(0x0001)]), Svc(U(0x180F), [U(0x2A19)]), Svc(U(0x1805), [U(0x2A2B)])])
    def on_write(self, uuid, d):
        if uuid == U(0x0001):
            self.send(uuid, bytes([0, 1]) + b"COD" + struct.pack("<HBBBBB", 1985, 3, 1, 180, 0, 3))
            self.send(uuid, bytes([0, 2]) + b"ANN" + struct.pack("<HBBBBB", 1988, 5, 2, 168, 1, 3))
            self.send(uuid, bytes([1]))
        elif uuid == U(0x2A9F) and d[0] == 0x02:
            slot, code = d[1], d[2] | d[3] << 8
            ok = code == self.CODE and slot == 1
            self.send(uuid, bytes([0x20, 0x02, 0x01 if ok else 0x05]))
            if ok:
                dt = (2026, 11, 27, 7, 15, 0)
                self.send(U(0x2A9D), weight_packet(81.2, dt, 1))
                self.send(U(0x2A9C), bodycomp_packet(21.5, dt, 1, 40.1, 60.5, 47.0, 512.3))

async def test_std():
    dev = FakeBF720()
    s = std.StandardSession(dev, timezone.utc, devices.identify("BF720"), {1: 4711, 2: 1111})
    await s.run(0.1)
    assert s.persons["1"] == "COD" and s.persons["2"] == "ANN", s.persons
    assert s.consent_failed == [2], s.consent_failed
    [m] = s.measurements["1"]
    assert m["weight_kg"] == 81.2 and m["fat_pct"] == 21.5 and m["muscle_pct"] == 40.1, m
    assert m["water_pct"] == round(47.0 / 81.2 * 100, 1) and m["impedance"] == 512.3, m
    assert abs(m["bone_kg"] - (81.2 * (1 - 0.215) - 60.5)) < 0.02, m
    assert "water_mass_kg" not in m and s.battery == 64
    assert any(u == U(0x2A2B) for u, _ in dev.writes), "clock not set"
    print("standard session OK", m)
asyncio.run(test_std())
print("ALL OK")

# ---------------------------------------------------------------- guest assignment by weight
const = load("const"); assign = load("assign")
pick = assign.pick_by_weight
assert pick(81.0, {"1": 80.2, "2": 62.0}) == "1"
assert pick(70.0, {"1": 80.2, "2": 62.0}) is None          # nobody close enough
assert pick(80.0, {"1": 79.5, "2": 81.0}) is None          # ambiguous
assert pick(62.5, {"2": 62.0}) == "2" and pick(62.5, {}) is None
print("guest assignment OK")

# ---------------------------------------------------------------- BF700: empty scale, create user, live weight
class EmptyScale(FakeScale):
    """Reset scale: no users. Answers status late (busy weighing)."""
    async def write_gatt_char(self, uuid, data, response=True):
        d = bytes(data); self.writes.append(d)
        if d[0] == 0xF6: self.send(bytes([0xF6, 0x00, 0x09])); return
        if d[0] == 0xF9 or d[1] == 0xF1: return
        cmd = d[1]
        if cmd == 0x4F:
            self.send(bytes([S, 0x58, 0x01, 0x02, 0x2A]), bytes([S, 0x58, 0x00, 0x06, 0x36]))  # 27.7 settling, 79.5 stable
            asyncio.get_running_loop().call_later(0.2, self.cb, None, bytearray([S, 0xF0, 0x4F, 0, 75, 0, 0, 1, 1, 1, 1, 3]))
        elif cmd == 0x33: self.send(bytes([S, 0xF0, 0x33, 0x00, 0, 8]))
        elif cmd == 0x31:
            self.added = d
            self.send(bytes([S, 0xF0, 0x31, 0x00]))
        elif cmd == 0x40:
            uid = d[2:10]
            self.send(bytes([S, 0xF0, 0x40, 0x00]))
            r = meas_payload(1764400000, 80.3, 505, 21.9, 55.0, 38.9, 3.2)
            self.send(bytes([S, 0x59, 3, 1, 0]) + uid, bytes([S, 0x59, 3, 2]) + r[:10], bytes([S, 0x59, 3, 3]) + r[10:])
        elif cmd == 0x41: self.send(bytes([S, 0xF0, 0x41, 0]))

async def test_create():
    fake = EmptyScale()
    new = proto.NewUser("cod", 1985, 3, 1, 180, True, 3)
    s = sess.SanitasSession(fake, 0xF7, new)
    await s.run(listen_time=0.1)
    assert s.status.battery == 75 and s.live_weight == 79.5, (s.status, s.live_weight)
    assert s.created_uid == 101 and s.users[101].initials == "COD"
    assert fake.added[10:13] == b"COD" and fake.added[13:] == bytes([85, 2, 1, 180, 0x83]), fake.added.hex()
    [m] = s.measurements[101]
    assert m.weight_kg == 80.3 and m.fat_pct == 21.9, m
    print("bf700 create user OK", m)
asyncio.run(test_create())

# ---------------------------------------------------------------- real BF700 frame (2026-11-27, user COD)
buf = bytes.fromhex("6b098274077c01bc0111 01cc016e00f2078f0a950115".replace(" ", ""))
m = proto.parse_measurement(buf)
assert (m.weight_kg, m.impedance, m.fat_pct, m.water_pct, m.muscle_pct, m.bone_kg) == (95.8, 444, 27.3, 46.0, 36.6, 12.1), m
assert (m.bmr_kcal, m.amr_kcal, m.bmi) == (1935, 2709, 27.7), m
assert proto.Measurement.from_dict({k: v for k, v in m.as_dict().items() if k not in ("bmr_kcal", "amr_kcal", "bmi")}).bmi is None
print("real BF700 frame OK")

# ---------------------------------------------------------------- real BM 85 frame (2026-11-27)
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("568d0064000000e707020c111f0000480000 00".replace(" ", "")), timezone.utc)
assert (v["systolic"], v["diastolic"], v["pulse"], v["irregular_pulse"]) == (141, 100, 72, False), v
assert ts == 1676223060 and u == 1, (ts, u)
# user 2 (byte 01) and the big-endian status word
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("5673004f000000e907041b07020000400100 00".replace(" ", "")), timezone.utc)
assert u == 2 and v["systolic"] == 115 and v["pulse"] == 64 and v["status_raw"] == 0, (u, v)
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("56870 05e00000020 08041b0e310000510000 04".replace(" ", "")), timezone.utc)
assert u == 1 and v["irregular_pulse"] is True and v["status_raw"] == 4, (u, v)
print("real BM85 frame OK")

# ---------------------------------------------------------------- real BM 57 frames (2026-12-08)
# Standard User ID (flag 0x08) from 0: byte 00 = user 1, byte 01 = user 2.
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("1e7b004e005d00ea070c081217384f00000000"), timezone.utc)
assert u == 1 and (v["systolic"], v["diastolic"], v["pulse"]) == (123, 78, 79), (u, v)
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("1e74004f005b00ea070c08121b145000010000"), timezone.utc)
assert u == 2 and (v["systolic"], v["diastolic"], v["pulse"]) == (116, 79, 80), (u, v)
u, ts, v = bpm.parse_bp_measurement(bytes.fromhex("1e7b004e005d00ea070c081217384f00ff0000"), timezone.utc)
assert u is None, u  # 0xFF = unknown user
print("real BM57 frame OK")

# ---------------------------------------------------------------- delete a scale user
class FakeScaleTwoUsers(FakeScale):
    """Two users (COD 101, JOH 102); supports CMD_USER_DELETE (0x32)."""
    def __init__(self):
        super().__init__(); self.users={101:b"COD",102:b"JOH"}
    async def write_gatt_char(self, uuid, data, response=True):
        d=bytes(data)
        if len(d)>1 and d[0]==S and d[1]==0x33:
            self.writes.append(d)
            self.send(bytes([S,0xF0,0x33,0x00,len(self.users),8]))
            for i,(uid,name) in enumerate(sorted(self.users.items())):
                self.send(bytes([S,0x34,len(self.users),i+1])+struct.pack(">Q",uid)+name+bytes([70]))
            return
        if len(d)>1 and d[0]==S and d[1]==0x32:
            self.writes.append(d)
            uid=struct.unpack(">Q",d[2:10])[0]
            ok=self.users.pop(uid,None) is not None
            self.send(bytes([S,0xF0,0x32,0 if ok else 1])); return
        if len(d)>1 and d[0]==S and d[1]==0x41:
            self.writes.append(d); self.send(bytes([S,0xF0,0x41,0])); return
        await super().write_gatt_char(uuid, data, response)

async def delete_test():
    fake=FakeScaleTwoUsers()
    s=sess.SanitasSession(fake, 0xF7, delete_users={"joh", "XYZ"})
    await s.run(listen_time=0)
    assert s.deleted_uids=={102}, s.deleted_uids
    assert set(s.users)=={101}, s.users
    assert s.delete_errors=={"XYZ":"not_found"}, s.delete_errors
    dels=[w for w in fake.writes if len(w)>1 and w[1]==0x32]
    assert dels==[bytes([S,0x32])+struct.pack(">Q",102)], dels
    # by number, and nothing deleted without a request
    fake=FakeScaleTwoUsers()
    s=sess.SanitasSession(fake, 0xF7, delete_users={"101"})
    await s.run(listen_time=0)
    assert s.deleted_uids=={101} and set(fake.users)=={102}
    fake=FakeScaleTwoUsers()
    s=sess.SanitasSession(fake, 0xF7)
    await s.run(listen_time=0)
    assert not any(len(w)>1 and w[1]==0x32 for w in fake.writes) and len(s.users)==2
    print("delete user OK")
asyncio.run(delete_test())

# Beurer PO 60: notifications captured from a real device (09.12.2026, debug log)
po60 = load("po60_session")
PO60_CAPTURE = """
e0 05 17 00 17 00 13
e9 00 13 01 01 00 00 1a 13 01 01 00 01 08 00 00 2b 63 5d 5f
55 51 52 78 e9 01 1a 06 11 0d 24 0b 1a 06 11 0d 24 23 00 00
19 62 5e 5f 53 51 51 09 e9 02 1a 06 11 0f 1f 25 1a 06 11 0f
1f 2e 00 00 0a 61 60 60 4e 4e 4e 11 e9 03 1a 06 11 0f 1f 3a
1a 06 11 0f 20 06 00 00 09 5f 5d 5d 4d 4c 4c 72 e9 04 1a 06
11 12 0d 08 1a 06 11 12 0d 11 00 00 0a 62 61 61 4f 4d 4e 3e
e9 05 1a 06 11 12 17 38 1a 06 11 12 18 0d 00 00 12 5a 5a 5a
56 56 56 0a e9 06 1a 06 11 12 18 2b 1a 06 11 12 19 0a 00 00
1c 5d 55 5b 5b 5b 5b 15 e9 07 1a 06 11 12 1c 0b 1a 06 11 12
1c 11 00 00 07 61 61 61 54 53 53 6e e9 08 1a 06 11 12 33 2a
1a 06 11 12 35 15 00 00 64 60 5a 5b 4e 4a 4b 7a e9 09 1a 06
11 15 0d 38 1a 06 11 15 0e 19 00 00 1e 62 5d 5f 4d 4a 4b 08
"""
PO60_PAGE1 = """
e9 00 1a 06 1a 08 1b 0d 1a 06 1a 08 1b 1e 00 00 12 62 61 61
4c 4b 4b 66 e9 01 1a 06 1d 09 14 0b 1a 06 1d 09 14 15 00 00
0b 60 5f 5f 4e 4c 4d 4e e9 02 1a 07 13 13 0b 21 1a 07 13 13
0b 38 00 00 18 62 62 62 4b 48 49 02 e9 03 1a 09 19 13 33 08
1a 09 19 13 33 0e 00 00 07 63 63 63 49 49 49 11 e9 04 1a 09
19 13 35 1e 1a 09 19 13 35 21 00 00 04 60 60 60 4a 49 49 34
e9 05 1a 09 19 13 36 1e 1a 09 19 13 36 30 00 00 13 52 52 52
45 45 45 1e e9 06 1a 0b 19 12 2c 0c 1a 0b 19 12 2c 23 38 00
18 3d 3c 3c 1f 10 11 5b e9 07 1a 0b 19 12 2c 36 1a 0b 19 12
2d 05 00 00 0c 61 60 60 48 48 48 29 e9 08 1a 0c 07 12 22 20
1a 0c 07 12 23 14 00 00 31 63 5e 60 4f 4d 4d 23 e9 09 1a 0c
09 14 19 09 1a 0c 09 14 19 16 00 00 0e 63 63 63 4d 4b 4b 63
"""
PO60_NOTES = [bytes.fromhex(l) for l in PO60_CAPTURE.strip().splitlines()]
class _Char:
    def __init__(self, uuid, props): self.uuid=uuid; self.properties=props
class _Svc:
    def __init__(self, chars): self.characteristics=chars
def _po60_rec(i, y, mo, d, h, mi, s, spo2, pr):
    b = bytearray([0xE9, i, y-2000, mo, d, h, mi, s, y-2000, mo, d, h, mi, s, 0, 0, 5, *spo2, *pr])
    return bytes(b + bytes([sum(b) & 0x7F]))
class FakePO60:
    """Real device behaviour: 99 00 -> info + first 10, each 99 01 -> next page (or the last one again)."""
    def __init__(self, extra=()):
        self.cb=None; self.writes=[]
        hdr=bytes([0xE0,0x05,20+len(extra),0,20+len(extra),0]); hdr+=bytes([sum(hdr)&0x7F])
        p0=[hdr]+[bytes.fromhex(l) for l in PO60_CAPTURE.strip().splitlines()[1:]]
        p1=[bytes.fromhex(l) for l in PO60_PAGE1.strip().splitlines()]
        stream=b"".join(extra); p2=[stream[i:i+20] for i in range(0, len(stream), 20)]
        self.pages=[p0, p1] + ([p2] if extra else []); self.at=0
        self.services=[_Svc([_Char(po60.CHR_WRITE, ["write"]), _Char(po60.CHR_NOTIFY, ["notify"])])]
    async def start_notify(self, char, cb): self.cb=cb
    async def write_gatt_char(self, char, data, response=True):
        data=bytes(data); self.writes.append(data)
        if data[0]!=0x99: return
        if data[1]==0: self.at=0
        elif data[1]==1: self.at=min(self.at+1, len(self.pages)-1)
        loop=asyncio.get_running_loop()
        for f in self.pages[self.at]: loop.call_soon(self.cb, None, bytearray(f))
async def po60_test():
    from datetime import timezone
    assert po60.CMD_START==bytes([0x90,0x05,0x15]) and po60.CMD_READ==bytes([0x99,0x00,0x19])
    frames, rejected = po60.split_frames(PO60_NOTES)
    assert not rejected, rejected
    assert [f[0] for f in frames]==[0xE0]+[0xE9]*10 and all(len(f)==24 for f in frames[1:])
    NEXT=bytes([0x99,0x01,0x1A])
    po60.asyncio.sleep=(lambda o: (lambda t: o(0)))(asyncio.sleep)
    # 20 stored: page 0, page 1, stop (count reached)
    fake=FakePO60(); s=po60.PO60Session(fake, timezone.utc); s._log_services=lambda: None
    s._drain=(lambda o: (lambda h, idle, total: o(h, 0.2, 1)))(s._drain)
    await s.run(0)
    assert fake.writes==[po60.CMD_START, po60.CMD_READ, NEXT], fake.writes
    assert len(s.measurements["1"])==20
    # 22 stored: a third page with 2
    extra=(_po60_rec(0,2026,12,9,22,0,5,[97,95,96],[80,78,79]), _po60_rec(1,2026,12,9,22,3,0,[98,96,97],[76,74,75]))
    fake=FakePO60(extra); s=po60.PO60Session(fake, timezone.utc); s._log_services=lambda: None
    s._drain=(lambda o: (lambda h, idle, total: o(h, 0.2, 1)))(s._drain)
    await s.run(0)
    assert fake.writes==[po60.CMD_START, po60.CMD_READ, NEXT, NEXT], fake.writes
    ms=s.measurements["1"]; assert len(ms)==22, len(ms)
    newest=max(ms, key=lambda m: m["device_ts"]); assert newest["spo2"]==97 and newest["pulse_ox"]==75, newest
    # header lies (says 30): stops when a page repeats
    s2=po60.PO60Session(FakePO60(extra), timezone.utc); s2._log_services=lambda: None
    s2._client.pages[0][0]=bytes([0xE0,5,30,0,30,0,(0xE0+5+30+30)&0x7F])
    s2._drain=(lambda o: (lambda h, idle, total: o(h, 0.2, 1)))(s2._drain)
    await s2.run(0); assert len(s2.measurements["1"])==22
    ms=[m for m in ms if m["device_ts"] < newest["device_ts"]-1000]
    ms=sorted(ms, key=lambda m: m["device_ts"])[:10]
    last=max(ms, key=lambda m: m["device_ts"])
    assert (last["spo2_max"], last["spo2_min"], last["spo2"])==(98, 93, 95), last
    assert (last["pulse_ox_max"], last["pulse_ox_min"], last["pulse_ox"])==(77, 74, 75), last
    from datetime import datetime
    assert datetime.fromtimestamp(last["device_ts"], timezone.utc)==datetime(2026,6,17,21,14,25,tzinfo=timezone.utc)
    m5=ms[5]; assert (m5["spo2"], m5["pulse_ox"])==(90, 86), m5
    # a broken checksum is rejected, not misread
    bad=bytearray(PO60_NOTES[1]); bad[17]^=1
    assert po60.split_frames([bad, PO60_NOTES[2][:4]])[0]==[]
    assert po60.parse_record(bytes([0xE9])+bytes(23), timezone.utc) is None
    assert devices.identify(None, ["0000ff12-0000-1000-8000-00805f9b34fb"], [0x0611]).model=="PO60"
    assert devices.identify(None, ["0000ff12-0000-1000-8000-00805f9b34fb"], [0x004C]) is None
    assert devices.identify("PO60").family==devices.FAMILY_OXIMETER
    assert devices.identify("Beurer F8:33:31:C5:90:1C", ["00001810-0000-1000-8000-00805f9b34fb"]).family==devices.FAMILY_BPM
    print("PO60 OK")
asyncio.run(po60_test())
