"""Drive buttons in a real GTK dialog by PID, title, role and label."""
import argparse
import os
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


def controls(pid, title):
    desktop = Atspi.get_desktop(0)
    for app in children(desktop):
        try:
            if app.get_process_id() != pid:
                continue
            for window in children(app):
                if (window.get_name() == title and
                        window.get_role() in (Atspi.Role.DIALOG, Atspi.Role.FRAME, Atspi.Role.ALERT)):
                    yield from descendants(window)
        except GLib.Error:
            # Elements may disappear while GTK replaces the location widget.
            continue


def choose_control(pid, title, label=None):
    for control in controls(pid, title):
        try:
            state = control.get_state_set()
            if not (state.contains(Atspi.StateType.SHOWING) and state.contains(Atspi.StateType.ENABLED)):
                continue
            if label is None:
                if (control.get_role() in (Atspi.Role.ENTRY, Atspi.Role.TEXT) and
                        state.contains(Atspi.StateType.FOCUSED) and
                        state.contains(Atspi.StateType.EDITABLE)):
                    yield control
            elif (control.get_role() == Atspi.Role.PUSH_BUTTON and
                  control.get_name().replace("_", "") == label):
                yield control
        except GLib.Error:
            continue


def wait_for_control(pid, title, label=None):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        matches = list(choose_control(pid, title, label))
        if len(matches) > 1:
            raise RuntimeError("Native dialog action is ambiguous")
        if len(matches) == 1:
            return matches[0]
        time.sleep(0.12)
    raise RuntimeError("Native location entry not found" if label is None else "Expected native dialog button not found")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prime", action="store_true")
    parser.add_argument("--pid", type=int)
    parser.add_argument("--title")
    parser.add_argument("--button")
    parser.add_argument("--selection")
    args = parser.parse_args()
    Atspi.init()
    if args.prime:
        if Atspi.get_desktop_count() < 1 or Atspi.get_desktop(0) is None:
            raise RuntimeError("AT-SPI desktop is unavailable")
        return
    if not args.pid or not args.title or not args.button:
        parser.error("pid, title and button are required")
    if args.selection is not None:
        if args.title != "Attach files" or args.button != "Open" or not os.path.isabs(args.selection):
            parser.error("selection requires an absolute path and the Open button")
        entry = wait_for_control(args.pid, args.title)
        editable = entry.get_editable_text_iface()
        text = entry.get_text_iface()
        if editable is None or text is None or not editable.set_text_contents(args.selection):
            raise RuntimeError("Native location entry did not accept the file path")
        if text.get_text(0, text.get_character_count()) != args.selection:
            raise RuntimeError("Native location entry did not retain the file path")
        print("location-verified", flush=True)
    control = wait_for_control(args.pid, args.title, args.button)
    action = control.get_action_iface()
    if action is None or action.get_n_actions() < 1 or not action.do_action(0):
        raise RuntimeError("Native dialog button did not accept its OS accessibility action")
    print("button-invoked", flush=True)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
