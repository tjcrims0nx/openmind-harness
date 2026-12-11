"""Drive the real GTK chooser and emit only aggregate, sanitized structure diagnostics."""
import argparse
from collections import deque
import json
import os
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402


def children(element):
    if element is None:
        return
    for offset in range(min(128, element.get_child_count())):
        child = element.get_child_at_index(offset)
        if child is not None:
            yield child


def descendants(root, *, limit=256, depth_limit=12):
    pending = deque((child, 1) for child in children(root))
    for _ in range(limit):
        if not pending:
            return
        child, depth = pending.popleft()
        yield child
        if depth < depth_limit:
            pending.extend((node, depth + 1) for node in children(child))


def available(control):
    state = control.get_state_set()
    return state.contains(Atspi.StateType.SHOWING) and state.contains(Atspi.StateType.ENABLED)


def scope(pid, title, label):
    stats = dict(apps=0, ownedApps=0, gtkApps=0, windows=0, ownedDialogs=0,
                 exactTitle=0, foreignTitle=0, editable=0, focusedEditable=0,
                 locationLabel=0, buttons=0, expectedButton=0, scope=0)
    titled, native_dialogs = [], []
    top = Atspi.get_desktop(0)
    for app in children(top):
        stats["apps"] += 1
        try:
            if app.get_process_id() != pid:
                stats["foreignTitle"] += sum(window.get_name() == title for window in children(app))
                continue
            stats["ownedApps"] += 1
            toolkit = (app.get_toolkit_name() or "").casefold()
            gtk = "gtk" in toolkit
            stats["gtkApps"] += gtk
            # GTK can expose the picker as a child of its owner frame rather
            # than as the application's immediate top-level accessible.
            pending = deque((window, 1) for window in children(app))
            for _ in range(64):
                if not pending:
                    break
                window, depth = pending.popleft()
                role = window.get_role()
                if role in (Atspi.Role.DIALOG, Atspi.Role.FRAME, Atspi.Role.ALERT) and available(window):
                    stats["windows"] += 1
                    if window.get_name() == title:
                        titled.append(window)
                        continue
                    if gtk and role in (Atspi.Role.DIALOG, Atspi.Role.ALERT):
                        native_dialogs.append(window)
                        stats["ownedDialogs"] += 1
                        continue
                if depth < 3 and role in (Atspi.Role.FRAME, Atspi.Role.PANEL, Atspi.Role.APPLICATION,
                                           Atspi.Role.FILLER, Atspi.Role.WINDOW):
                    pending.extend((node, depth + 1) for node in children(window))
        except GLib.Error:
            continue
    stats["exactTitle"] = len(titled)
    # Never act on another process or ambiguous (including differently titled) UI.
    candidates = titled or [window for window in native_dialogs if any(
        node.get_role() == Atspi.Role.PUSH_BUTTON and available(node) and
        node.get_name().replace("_", "") == label for node in descendants(window))]
    stats["scope"] = 1 if titled else 2 if candidates else 0
    if len(candidates) != 1:
        return [], [], stats, len(candidates) > 1
    focused, named, matches = [], [], []
    for item in descendants(candidates[0]):
        try:
            if not available(item):
                continue
            role = item.get_role()
            state = item.get_state_set()
            if role in (Atspi.Role.ENTRY, Atspi.Role.TEXT) and state.contains(Atspi.StateType.EDITABLE):
                stats["editable"] += 1
                if state.contains(Atspi.StateType.FOCUSED):
                    focused.append(item)
                if item.get_name().strip().rstrip(":").casefold() == "location":
                    named.append(item)
            elif role == Atspi.Role.PUSH_BUTTON:
                stats["buttons"] += 1
                if item.get_name().replace("_", "") == label:
                    matches.append(item)
        except GLib.Error:
            continue
    stats["focusedEditable"] = len(focused)
    stats["locationLabel"] = len(named)
    stats["expectedButton"] = len(matches)
    return focused or named, matches, stats, False


def wait_for_control(pid, title, label, entry=False):
    deadline = time.monotonic() + 15
    last = {}
    while time.monotonic() < deadline:
        try:
            entries, buttons, last, ambiguous = scope(pid, title, label)
            found = entries if entry else buttons
            if ambiguous or len(found) > 1:
                diagnostic(last)
                raise RuntimeError("Native dialog action is ambiguous")
            if len(found) == 1:
                diagnostic(last)
                return found[0]
        except GLib.Error:
            pass
        time.sleep(0.16)
    diagnostic(last)
    raise RuntimeError("Native location entry not found" if entry else "Expected native dialog button not found")


def diagnostic(stats):
    # The protocol includes numeric counts of roles/states, never title text,
    # accessibility names, widget values, file paths, or document contents.
    print("OMH_GTK_PICKER=" + json.dumps(stats, sort_keys=True, separators=(",", ":")), flush=True)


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
        entry = wait_for_control(args.pid, args.title, args.button, entry=True)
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
