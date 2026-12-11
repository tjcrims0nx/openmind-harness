"""Drive buttons in a real GTK dialog by PID, title, role and label."""
import argparse
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402


def children(element):
    if element is None:
        return
    for offset in range(element.get_child_count()):
        child = element.get_child_at_index(offset)
        if child is not None:
            yield child


def descendants(root):
    pending = list(children(root))
    for _ in range(256):
        if not pending:
            return
        child = pending.pop()
        yield child
        pending.extend(children(child))
    raise RuntimeError("Native dialog accessibility tree exceeded the inspection budget")


def find_button(pid, title, label):
    desktop = Atspi.get_desktop(0)
    for app in children(desktop):
        try:
            if app.get_process_id() != pid:
                continue
            # Search only windows in the target Electron process, never unrelated UI.
            for window in children(app):
                if (window.get_name() == title and
                        window.get_role() in (Atspi.Role.DIALOG, Atspi.Role.FRAME, Atspi.Role.ALERT)):
                    for control in descendants(window):
                        if (control.get_role() == Atspi.Role.PUSH_BUTTON and
                                control.get_name().replace("_", "") == label and
                                control.get_state_set().contains(Atspi.StateType.SHOWING) and
                                control.get_state_set().contains(Atspi.StateType.ENABLED)):
                            yield control
        except GLib.Error:
            # Elements may disappear while enumerating transient windows.
            continue


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prime", action="store_true")
    parser.add_argument("--pid", type=int)
    parser.add_argument("--title")
    parser.add_argument("--button")
    args = parser.parse_args()
    Atspi.init()
    if args.prime:
        if Atspi.get_desktop_count() < 1 or Atspi.get_desktop(0) is None:
            raise RuntimeError("AT-SPI desktop is unavailable")
        return
    if not args.pid or not args.title or not args.button:
        parser.error("pid, title and button are required")
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        matches = list(find_button(args.pid, args.title, args.button))
        if len(matches) > 1:
            raise RuntimeError("Native dialog action is ambiguous")
        if len(matches) == 1:
            action = matches[0].get_action_iface()
            if action is None or action.get_n_actions() < 1 or not action.do_action(0):
                raise RuntimeError("Native dialog button did not accept its OS accessibility action")
            return
        time.sleep(0.12)
    raise RuntimeError("Expected native dialog button was not found")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
