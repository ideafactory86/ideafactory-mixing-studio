# Ultra-lightweight Native Windows WinMM Bidirectional MIDI Bridge (v2)
# - Streams Hercules Universal DJ MIDI IN -> JSON lines on stdout
# - Receives LED / VU Meter MIDI OUT <- JSON lines on stdin
# - Detects USB unplug instantly (MIM_CLOSE + device poll) and exits cleanly on disconnect
#   so Node server spawns a fresh OS process to bypass Windows WinMM stale device caching!

import ctypes
import json
import sys
import threading
import time

winmm = ctypes.windll.winmm

CALLBACK_FUNCTION = 0x30000
MIM_CLOSE = 0x3C2
MIM_DATA = 0x3C3

# Explicit 64-bit safe WinMM signatures (prevents HMIDIIN/HMIDIOUT pointer truncation on 64-bit Python)
winmm.midiInGetNumDevs.argtypes = []
winmm.midiInGetNumDevs.restype = ctypes.c_uint32
winmm.midiOutGetNumDevs.argtypes = []
winmm.midiOutGetNumDevs.restype = ctypes.c_uint32
winmm.midiInOpen.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32]
winmm.midiInOpen.restype = ctypes.c_uint32
winmm.midiInStart.argtypes = [ctypes.c_void_p]
winmm.midiInStart.restype = ctypes.c_uint32
winmm.midiInStop.argtypes = [ctypes.c_void_p]
winmm.midiInStop.restype = ctypes.c_uint32
winmm.midiInReset.argtypes = [ctypes.c_void_p]
winmm.midiInReset.restype = ctypes.c_uint32
winmm.midiInClose.argtypes = [ctypes.c_void_p]
winmm.midiInClose.restype = ctypes.c_uint32
winmm.midiOutOpen.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32]
winmm.midiOutOpen.restype = ctypes.c_uint32
winmm.midiOutShortMsg.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
winmm.midiOutShortMsg.restype = ctypes.c_uint32
winmm.midiOutReset.argtypes = [ctypes.c_void_p]
winmm.midiOutReset.restype = ctypes.c_uint32
winmm.midiOutClose.argtypes = [ctypes.c_void_p]
winmm.midiOutClose.restype = ctypes.c_uint32


class MIDIINCAPSW(ctypes.Structure):
    _fields_ = [
        ("wMid", ctypes.c_ushort),
        ("wPid", ctypes.c_ushort),
        ("vDriverVersion", ctypes.c_uint),
        ("szPname", ctypes.c_wchar * 32),
        ("dwSupport", ctypes.c_uint),
    ]


class MIDIOUTCAPSW(ctypes.Structure):
    _fields_ = [
        ("wMid", ctypes.c_ushort),
        ("wPid", ctypes.c_ushort),
        ("vDriverVersion", ctypes.c_uint),
        ("szPname", ctypes.c_wchar * 32),
        ("wTechnology", ctypes.c_ushort),
        ("wVoices", ctypes.c_ushort),
        ("wNotes", ctypes.c_ushort),
        ("wChannelMask", ctypes.c_ushort),
        ("dwSupport", ctypes.c_uint),
    ]


MIDIINPROC = ctypes.WINFUNCTYPE(
    None,
    ctypes.c_void_p,
    ctypes.c_uint,
    ctypes.c_void_p,
    ctypes.c_ulong,
    ctypes.c_ulong,
)

write_lock = threading.Lock()


def emit(obj: dict):
    with write_lock:
        try:
            sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception:
            pass


def find_devices():
    in_id, in_name = -1, ""
    out_id, out_name = -1, ""
    in_list = []

    ni = winmm.midiInGetNumDevs()
    for i in range(ni):
        c = MIDIINCAPSW()
        if winmm.midiInGetDevCapsW(i, ctypes.byref(c), ctypes.sizeof(c)) == 0:
            name = c.szPname
            in_list.append(name)
            if "hercules" in name.lower() or "universal dj" in name.lower():
                in_id, in_name = i, name
                break
            if in_id < 0:
                in_id, in_name = i, name

    no = winmm.midiOutGetNumDevs()
    for i in range(no):
        c = MIDIOUTCAPSW()
        if winmm.midiOutGetDevCapsW(i, ctypes.byref(c), ctypes.sizeof(c)) == 0:
            name = c.szPname
            if "hercules" in name.lower() or "universal dj" in name.lower():
                out_id, out_name = i, name
                break
            if out_id < 0 and "microsoft gs" not in name.lower():
                out_id, out_name = i, name

    return in_id, in_name, out_id, out_name, ni, no, in_list


class MidiBridge:
    def __init__(self):
        self.h_in = ctypes.c_void_p()
        self.h_out = ctypes.c_void_p()
        self.in_open = False
        self.out_open = False
        self.device_name = ""
        self.running = True
        self.out_lock = threading.Lock()
        self._cb_ref = MIDIINPROC(self._on_midi_in)
        self.last_reason = "not_plugged"
        self.last_error = ""
        self.out_sent_count = 0
        self.last_out_err = 0

    def _on_midi_in(self, h, msg, inst, p1, p2):
        if msg == MIM_CLOSE:
            self.in_open = False
            self.running = False
            return
        if msg != MIM_DATA:
            return
        status = p1 & 0xFF
        d1 = (p1 >> 8) & 0xFF
        d2 = (p1 >> 16) & 0xFF
        emit({"type": "midi_in", "s": status, "d1": d1, "d2": d2})

    def open_ports(self):
        in_id, in_name, out_id, out_name, ni, no, in_list = find_devices()
        if in_id < 0:
            self.last_reason = "not_plugged"
            self.last_error = ""
            emit({
                "type": "status",
                "connected": False,
                "deviceName": "",
                "hasOutput": False,
                "inCount": ni,
                "outCount": no,
                "reason": "not_plugged",
                "transport": "WinMM",
            })
            return False

        self.close_ports(silent=True)

        res_in = winmm.midiInOpen(ctypes.byref(self.h_in), in_id, ctypes.cast(self._cb_ref, ctypes.c_void_p), None, CALLBACK_FUNCTION)
        if res_in != 0:
            self.last_reason = "busy_other_app" if res_in == 4 else "open_error"
            self.last_error = f"midiInOpen={res_in}"
            emit({
                "type": "status",
                "connected": False,
                "deviceName": in_name,
                "hasOutput": False,
                "inCount": ni,
                "outCount": no,
                "reason": self.last_reason,
                "error": self.last_error,
                "transport": "WinMM",
            })
            return False

        winmm.midiInStart(self.h_in)
        self.in_open = True
        self.device_name = in_name
        self.last_reason = "connected"
        self.last_error = ""

        if out_id >= 0:
            with self.out_lock:
                res_out = winmm.midiOutOpen(ctypes.byref(self.h_out), out_id, None, None, 0)
                if res_out == 0:
                    self.out_open = True
                else:
                    self.last_out_err = int(res_out)

        emit({
            "type": "status",
            "connected": True,
            "deviceName": self.device_name,
            "hasOutput": self.out_open,
            "inCount": ni,
            "outCount": no,
            "reason": "connected",
            "outSent": self.out_sent_count,
            "lastOutErr": self.last_out_err,
            "transport": "WinMM",
        })
        return True

    def close_ports(self, silent=False):
        was_open = self.in_open or self.out_open
        if self.in_open:
            try:
                winmm.midiInStop(self.h_in)
                winmm.midiInReset(self.h_in)
                winmm.midiInClose(self.h_in)
            except Exception:
                pass
            self.in_open = False
        with self.out_lock:
            if self.out_open:
                try:
                    winmm.midiOutReset(self.h_out)
                    winmm.midiOutClose(self.h_out)
                except Exception:
                    pass
                self.out_open = False
        self.device_name = ""
        if was_open and not silent:
            emit({
                "type": "status",
                "connected": False,
                "deviceName": "",
                "hasOutput": False,
                "reason": "unplugged",
                "transport": "WinMM",
            })

    def send_short(self, status: int, d1: int, d2: int):
        with self.out_lock:
            if not self.out_open:
                return
            packed = (status & 0xFF) | ((d1 & 0xFF) << 8) | ((d2 & 0xFF) << 16)
            res = winmm.midiOutShortMsg(self.h_out, packed)
            self.out_sent_count += 1
            if res != 0:
                self.last_out_err = int(res)

    def stdin_loop(self):
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                cmd = json.loads(line)
            except Exception:
                continue
            t = cmd.get("type")
            if t == "midi_out":
                msgs = cmd.get("msgs") or []
                for m in msgs:
                    if isinstance(m, list) and len(m) >= 3:
                        self.send_short(int(m[0]), int(m[1]), int(m[2]))
            elif t == "reconnect":
                # Exit so Node respawns a completely fresh process (clears Windows WinMM cache!)
                self.running = False
                break
            elif t == "sync_controls":
                if self.out_open:
                    self.send_short(0xB0, 0x7F, 0x7F)
            elif t == "ping":
                emit({
                    "type": "status",
                    "connected": self.in_open,
                    "deviceName": self.device_name,
                    "hasOutput": self.out_open,
                    "reason": self.last_reason,
                    "error": self.last_error,
                    "outSent": self.out_sent_count,
                    "lastOutErr": self.last_out_err,
                    "transport": "WinMM",
                })
            elif t == "quit":
                self.running = False
                break
        self.running = False

    def run(self):
        t = threading.Thread(target=self.stdin_loop, daemon=True)
        t.start()

        if not self.open_ports():
            # Exit cleanly after emitting not_plugged/busy status so server can respawn fresh on retry
            return

        while self.running:
            time.sleep(1.5)
            in_id, _, _, _, _, _, _ = find_devices()
            if self.in_open and in_id < 0:
                self.close_ports(silent=False)
                break

        self.close_ports(silent=True)


if __name__ == "__main__":
    MidiBridge().run()
