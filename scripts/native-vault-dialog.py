# Use the actual isolated X11 dialog; no IPC, app patch, or fake response.
import os, re, subprocess, sys, time
import pyatspi

title, button, message, pid, parent = sys.argv[1:]
parent = int(parent)
pid = int(pid)
deadline = time.monotonic() + 35
matched = found = 0

def command(*args):
    try:
        return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=2)
    except (subprocess.SubprocessError, OSError):
        return ''

def descendants(node, depth=0):
    if depth > 9:
        return
    yield node
    try:
        for i in range(node.childCount):
            child = node.getChildAtIndex(i)
            if child is not None:
                yield from descendants(child, depth+1)
    except Exception:
        return

while time.monotonic() < deadline:
    # X11 window type and transient owner identify the native modal even if GTK
    # exposes the app name instead of the configured title to accessibility.
    ids = command('xdotool', 'search', '--onlyvisible', '--pid', str(pid)).split()
    # GTK transient windows may omit _NET_WM_PID. Enumerate visible X11
    # windows independently, but require their transient owner to be ours.
    visible = command('xdotool', 'search', '--onlyvisible', '--name', '.*').split()
    owner_ids = {int(x) for x in ids if x.isdigit()}
    owner_ids.add(parent)
    tree = command('xwininfo', '-root', '-tree')
    tree_ids = [str(int(x, 16)) for x in re.findall(r'^\s*(0x[0-9a-fA-F]+)\s', tree, re.M)]
    candidates = []
    for wid in set(ids + visible + tree_ids):
        props = command('xprop', '-id', wid, 'WM_TRANSIENT_FOR', '_NET_WM_WINDOW_TYPE', '_NET_WM_PID', 'WM_NAME')
        owner = re.search(r'WM_TRANSIENT_FOR.*window id # (0x[0-9a-fA-F]+)', props)
        native_type = '_NET_WM_WINDOW_TYPE_DIALOG' in props
        owned = bool(owner and int(owner.group(1),16) in owner_ids)
        exact_title = command('xdotool','getwindowname',wid).strip() == title
        if int(wid) != parent and owned and exact_title:
            candidates.append(wid)
    if len(candidates) == 1:
        matched = 1
        wid = candidates[0]
        # Prefer a named accessibility action on a modal in this dedicated app.
        try:
            desktop = pyatspi.Registry.getDesktop(0)
            for node in descendants(desktop):
                try:
                    if node.getRoleName() not in ('dialog','alert'):
                        continue
                    children = list(descendants(node))
                    if node.name != title and not any(item.name == message for item in children):
                        continue
                    for item in children:
                        if item.name == button and item.getRoleName() in ('push button','button'):
                            found = 1
                            action = item.queryAction()
                            if action.nActions and action.doAction(0):
                                print('NATIVE_BUTTON_INVOKED')
                                sys.exit(0)
                except Exception:
                    continue
        except Exception:
            pass
        # GTK native message box has two buttons; Cancel is the explicit
        # default. Target only the verified transient dialog, never the page.
        # The caller independently checks cancellation/confirmation and disk
        # effects, so a wrong keyboard focus cannot produce a passing result.
        command('xdotool','windowfocus','--sync',wid)
        focused = command('xdotool','getwindowfocus').strip()
        if focused == wid:
            if button == 'Cancel':
                subprocess.check_call(['xdotool','key','--clearmodifiers','Escape'],timeout=3)
            else:
                subprocess.check_call(['xdotool','key','--clearmodifiers','Tab','Return'],timeout=3)
            print('NATIVE_BUTTON_INVOKED')
            sys.exit(0)
    time.sleep(.25)
print(f'NATIVE_DIAG:matched={matched};button={found}')
sys.exit(1)
