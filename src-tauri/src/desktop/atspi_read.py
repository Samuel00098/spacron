# Reads the control under a point, or the one with the keyboard focus, through
# AT-SPI (docs/computer-use.md, "macOS and Linux"). Looks only; prints one JSON
# object. Arguments: pid, window title, "browser" or "app", then x y for a point.
import json, sys, time
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, Gio, GLib

pid, title, browser = int(sys.argv[1]), sys.argv[2], sys.argv[3] == 'browser'
point = (int(sys.argv[4]), int(sys.argv[5])) if len(sys.argv) > 5 else None
WEB = ('document web', 'document frame')
BOXES = ('entry', 'password text', 'text', 'spin button', 'combo box')
SCAN_SECONDS, FOCUS_SECONDS = 0.8, 1.5

def quiet(call, *args, default=None):
    try:
        value = call(*args)
        return default if value is None else value
    except Exception:
        return default

def allow_reading():
    # Apps build their tree only once something asks for it.
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    bus.call_sync('org.a11y.Bus', '/org/a11y/bus', 'org.freedesktop.DBus.Properties', 'Set',
                  GLib.Variant('(ssv)', ('org.a11y.Status', 'IsEnabled', GLib.Variant('b', True))),
                  None, Gio.DBusCallFlags.NONE, 1000, None)

def role(node):
    return quiet(node.get_role_name, default='')

def children(node):
    for i in range(min(quiet(node.get_child_count, default=0), 400)):
        child = quiet(node.get_child_at_index, i)
        if child is not None:
            yield child

def has(node, state):
    states = quiet(node.get_state_set)
    return states is not None and states.contains(state)

def ident(node):
    attributes = quiet(node.get_attributes, default={}) or {}
    return attributes.get('id', ''), attributes.get('placeholder-text', '')

def described(node):
    own_id, hint = ident(node)
    return {'role': role(node), 'name': (quiet(node.get_name, default='') or hint)[:200], 'id': own_id[:200]}

def frames():
    desktop = Atspi.get_desktop(0)
    found = []
    for app in children(desktop):
        if quiet(app.get_process_id, default=0) == pid:
            found += list(children(app))
    # The granted window first: by its title, else the active one.
    named = [f for f in found if quiet(f.get_name, default='') == title]
    active = [f for f in found if has(f, Atspi.StateType.ACTIVE)]
    return named or active or found[:1]

def at_point(frame):
    node = frame
    for _ in range(60):
        component = quiet(node.get_component_iface)
        inner = component and quiet(component.get_accessible_at_point, point[0], point[1], Atspi.CoordType.SCREEN)
        if inner is None or inner == node:
            break
        node = inner
    return node if node != frame else None

def focused(frame):
    deadline = time.monotonic() + FOCUS_SECONDS
    queue, best = [frame], None
    while queue and time.monotonic() < deadline:
        node = queue.pop()
        if has(node, Atspi.StateType.FOCUSED):
            best = node  # A page has the focus along with the box in it.
            if role(node) not in WEB:
                return node
        if role(node) in WEB and not has(node, Atspi.StateType.SHOWING):
            continue  # A tab in the background.
        queue += list(children(node))
    return best

def scan(chain):
    # Outward from the control: card boxes are near the button that uses them.
    deadline, fields = time.monotonic() + SCAN_SECONDS, []
    for inner, outer in zip(chain, chain[1:]):
        queue = [c for c in children(outer) if c != inner]
        while queue:
            if time.monotonic() > deadline:
                return fields
            node = queue.pop(0)
            if role(node) in BOXES:
                own_id, hint = ident(node)
                fields.append({'name': ' '.join(filter(None, (quiet(node.get_name, default=''), hint)))[:200], 'id': own_id[:200]})
            queue += list(children(node))
    return fields

def main():
    quiet(allow_reading)
    Atspi.init()
    for frame in frames():
        node = at_point(frame) if point else focused(frame)
        if node is None:
            continue
        chain = [node]
        while len(chain) < 80:
            parent = quiet(chain[-1].get_parent)
            if parent is None or role(parent) in ('application', 'desktop frame'):
                break
            chain.append(parent)
        pages = [i for i, n in enumerate(chain) if role(n) in WEB]
        page = pages[-1] if pages else None
        out = {'chain': [described(n) for n in chain[:6]], 'web': page is not None,
               'password': role(node) == 'password text', 'url': None, 'fields': []}
        if page is not None:
            out['url'] = quiet(chain[page].get_document_attribute_value, 'DocURL')
            if browser:
                out['fields'] = scan(chain[:page + 1])
        print(json.dumps(out))
        return
    print('{}')

main()
