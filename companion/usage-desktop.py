"""Run only the usage worker on a noninteractive Windows desktop."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import subprocess
import sys

class Startup(c.Structure):
    _fields_ = [('cb', w.DWORD), ('reserved', w.LPWSTR), ('desktop', w.LPWSTR),
                ('title', w.LPWSTR), ('geometry', w.DWORD*7), ('flags', w.DWORD),
                ('show', w.WORD), ('size', w.WORD), ('ptr', c.c_void_p),
                ('stdin', w.HANDLE), ('stdout', w.HANDLE), ('stderr', w.HANDLE)]

class Process(c.Structure):
    _fields_ = [('process', w.HANDLE), ('thread', w.HANDLE), ('pid', w.DWORD), ('tid', w.DWORD)]

kernel = c.WinDLL('kernel32', use_last_error=True)
user = c.WinDLL('user32', use_last_error=True)
user.CreateDesktopW.restype = w.HANDLE
kernel.GetStdHandle.restype = w.HANDLE
name = 'RelayDeckUsage' + str(kernel.GetCurrentProcessId())
desktop = user.CreateDesktopW(name, None, None, 0, 0x1ff, None)
if not desktop:
    raise c.WinError(c.get_last_error())
si = Startup(cb=c.sizeof(Startup), desktop=name, flags=0x101)
pi = Process()
for key, number in [('stdin',-10), ('stdout',-11), ('stderr',-12)]:
    handle = kernel.GetStdHandle(number)
    if not kernel.SetHandleInformation(w.HANDLE(handle), 1, 1):
        raise c.WinError(c.get_last_error())
    setattr(si, key, handle)
exe = sys.argv[1]
cmd = c.create_unicode_buffer(subprocess.list2cmdline([exe, str(Path(__file__).with_name('usage-worker.js'))]))
if not kernel.CreateProcessW(exe, cmd, None, None, True, 0x08000000, None, None, c.byref(si), c.byref(pi)):
    raise c.WinError(c.get_last_error())
kernel.CloseHandle(w.HANDLE(pi.thread))
kernel.WaitForSingleObject(w.HANDLE(pi.process), -1)
kernel.CloseHandle(w.HANDLE(pi.process))
user.CloseDesktop(w.HANDLE(desktop))
