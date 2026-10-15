# Builds linux/rootfs/opt/rv/webui/index.html from the rVclient admin panel (native/admin-panel.html):
# its stylesheet, icons and the functions below are copied UNCHANGED (only the listed lines are adapted to one
# server box), so the box panel looks and works like the real panel. Re-run after the admin panel changes.
import sys, re
src_path, tpl_path, out_path = sys.argv[1:4]
src = open(src_path, encoding='utf-8').read()
lines = src.split('\n')

def block(start_pat):
    """A top-level function / const from its first line to the closing '}' (or ';') at column 0."""
    for i, l in enumerate(lines):
        if re.match(start_pat, l):
            if l.rstrip().endswith(';') and not l.rstrip().endswith('{'):
                # one-line const / arrow function, possibly continued on following indented lines
                j = i
                while not lines[j].rstrip().endswith(';') or (j + 1 < len(lines) and lines[j + 1].startswith('  ') and not lines[j].rstrip().endswith(';')):
                    j += 1
                return '\n'.join(lines[i:j + 1])
            if l.count('{') == l.count('}') and l.count('{') > 0:
                return l   # a one-line function
            j = i + 1
            while j < len(lines) and lines[j] != '}':
                j += 1
            return '\n'.join(lines[i:j + 1])
    raise SystemExit('not found: ' + start_pat)

def fn(name):
    return block(r'^(async )?function ' + re.escape(name) + r'\(')

def const(name):
    for i, l in enumerate(lines):
        if l.startswith('const ' + name + ' ') or l.startswith('const ' + name + '='):
            j = i
            while not lines[j].rstrip().endswith(';'):
                j += 1
            return '\n'.join(lines[i:j + 1])
    raise SystemExit('const not found: ' + name)

def adapt(code, pairs, name):
    for a, b in pairs:
        if code.count(a) != 1:
            raise SystemExit(f'{name}: {code.count(a)} matches for {a[:80]!r}')
        code = code.replace(a, b)
    return code

style = src[src.index('<style>') + len('<style>'):src.index('</style>')].strip('\n')
icons = src[src.index('// ---- icons'):src.index('const $ = s =>')].rstrip()

parts = []
for c in ['MODE_NAMES', 'MODE_ICON', 'CONFIG_MODE', 'FLOW', 'STATUS_NAME', 'oursBox', 'relFor', 'ahead']:
    parts.append(const(c))
for f in ['toast', 'dialog', 'pageHead', 'emptyState', 'paged', 'skeleton', 'markLive', 'setLive', 'boxSummary',
          'ago', 'verNum', 'older', 'behind', 'updateLine', 'formDialog', 'permChips', 'roleOptions', 'recentHtml']:
    parts.append(fn(f))
# On its own box, a mode that's off is simply "Off" (the network panel says whose box switched it off).
parts.append(adapt(fn('serverState'), [("return ['', 'Off on their box'];", "return ['', 'Off'];")], 'serverState'))
parts.append(adapt(fn('modeChips'), [("'off on their box'", "'off'")], 'modeChips'))

parts.append(adapt(fn('modesCard'), [
    ("<p>Switching a mode off stops matchmaking offering it at once; every server running it closes after its current match. Switching it on starts them again.</p>",
     "<p>Which modes this server runs. Switching one off stops an empty server at once; one with players closes after its match. Switching it on starts it again.</p>"),
    ("can('network.modes')", "can('servers.mode')"),
    ("title=\"${on ? 'Turn off' : 'Turn on'} ${esc(MODE_NAMES[m] || m)} for the whole network\" aria-label=\"${esc(MODE_NAMES[m] || m)} for the whole network\"",
     "title=\"${on ? 'Turn off' : 'Turn on'} ${esc(MODE_NAMES[m] || m)} on this server\" aria-label=\"${esc(MODE_NAMES[m] || m)} on this server\""),
], 'modesCard'))

parts.append(adapt(fn('boxCard'), [
    # one box, this panel: every control works on it (the permissions decide)
    ("const remoteOk = !['denied', 'blocked', 'private'].includes(n.status) && (oursBox(n) || can('servers.control_community'));",
     "const remoteOk = true;   // this panel controls its own box"),
    ("n.status !== 'pending' && (n.owner === 'admin' || n.official) ? `<button class=\"btn sm\" data-srvset",
     "n.status !== 'pending' ? `<button class=\"btn sm\" data-srvset"),
    ("if (n.owner === 'community') notes.push(`<div class=\"note\">${ic('globe')} Network:",
     "if (n.owner === 'community' && n.network) notes.push(`<div class=\"note\">${ic('globe')} Network:"),
    # a private box already says "Private" in its status badge; no live view / spectate on a box panel
    (": n.owner === 'private' ? '<span class=\"badge info\">Private</span>'", ": n.owner === 'private' ? ''"),
    ("${can('live.view') && s.players > 0 ?", "${false && s.players > 0 ?"),
], 'boxCard'))

parts.append(adapt(fn('roleEditor'), [
    ("try { await post('role-save', { id: editing ? role.id : '', name, perms: chosen }); close(); toast(editing ? `Saved ${name}` : `Created ${name}`); loadAdmins(); }",
     "try { await post('/api/team/role-save', { id: editing ? role.id : '', name, perms: chosen }); close(); toast(editing ? `Saved ${name}` : `Created ${name}`); loadTeam(); }"),
], 'roleEditor'))

parts.append(adapt(fn('renderAudit'), [
    ("$('#areload').onclick = () => { $('#alist').innerHTML = skeletonRows(); loadAudit(); };",
     "$('#areload').onclick = () => { $('#alist').innerHTML = skeletonRows(); loadAudit(); };"),
], 'renderAudit'))
parts.append(const('skeletonRows'))

copied = '\n'.join(parts)
t = open(tpl_path, encoding='utf-8').read()
t = t.replace('/*STYLE*/', style).replace('/*ICONS*/', icons).replace('/*COPIED*/', copied)
open(out_path, 'w', encoding='utf-8', newline='\n').write(t)

used = set()
for m in re.finditer(r'class="([^"$]*)"', t): used.update(m.group(1).split())
st = t[:t.index('</style>')]
print('built', out_path, len(t), 'chars; classes without a style:', sorted(c for c in used if not re.search(r'\.' + re.escape(c) + r'\b', st)))
