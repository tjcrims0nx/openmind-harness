# Real GTK accessibility action in the isolated display. Never patch Electron IPC.
import sys, time
import pyatspi

title, button, message, pid = sys.argv[1:]
pid = int(pid)
deadline = time.monotonic() + 35
matched = found = 0

def descendants(node, depth=0):
    if depth > 12:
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
    desktop = pyatspi.Registry.getDesktop(0)
    for application in descendants(desktop, 12):
        try:
            if application.get_process_id() != pid:
                continue
            for node in descendants(application):
                if node.getRoleName() not in ('dialog', 'alert', 'frame', 'window'):
                    continue
                children = list(descendants(node))
                if node.name != title and not any(item.name == message for item in children):
                    continue
                matched = 1
                for item in children:
                    if item.name == button and item.getRoleName() in ('push button', 'button'):
                        found = 1
                        action = item.queryAction()
                        if action.nActions and action.doAction(0):
                            print('NATIVE_BUTTON_INVOKED')
                            sys.exit(0)
        except Exception:
            continue
    time.sleep(.25)
print(f'NATIVE_DIAG:matched={matched};button={found}')
sys.exit(1)
