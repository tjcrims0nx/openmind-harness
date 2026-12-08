# Real GTK accessibility action in the isolated display. Never patch Electron IPC.
import sys, time
import pyatspi

title, button = sys.argv[1:]
deadline = time.monotonic() + 35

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
    for node in descendants(desktop):
        try:
            if node.name != title or node.getRoleName() not in ('dialog', 'alert', 'frame', 'window'):
                continue
            for item in descendants(node):
                if item.name == button and item.getRoleName() in ('push button', 'button'):
                    action = item.queryAction()
                    if action.nActions and action.doAction(0):
                        print('NATIVE_BUTTON_INVOKED')
                        sys.exit(0)
        except Exception:
            continue
    time.sleep(.25)
sys.exit('Expected native dialog button not found')
